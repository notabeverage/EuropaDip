import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { computeOverlapAnchorDirection } from '../shared/europaMap.ts';
import {
  angularDistance,
  buildConsistentCameraBasis,
  buildEqualEarthPolygonRings,
  clamp,
  clampPolarDir,
  dot3,
  EE_MAX_X,
  EE_MAX_Y,
  equalEarthGraticuleNorm,
  equalEarthOvalOutlineNorm,
  normalizeVec3,
  projectEqualEarthNorm,
  projectVec3EqualEarthNorm,
  slerpVec3,
  splitEqualEarthPolyline,
  type NormPoint2D,
} from '../shared/mapProjections.ts';
import {
  findAnyConvoyPath,
  findLivePreviewConvoyPath,
  findLivePreviewConvoyPathForRoute,
  orderVisibleConvoyWaypoints,
} from '../shared/rules.ts';
import type {
  CameraBasis,
  LayerId,
  Map2DProjectionMode,
  Order,
  OrderResolutionStatus,
  PowerDef,
  ProvinceDef,
  ResolvedOrderRecord,
  ResolvedRetreatRecord,
  RetreatOrder,
  TerrainType,
  TheatreProvinceView,
  TheatreViewState,
  UnitType,
  Vec3Tuple,
} from '../shared/types.ts';
import type { LayerViewMode, ProvinceClickModifiers } from './EuropaGlobe.tsx';

interface LocalProjectionMapProps {
  viewState: TheatreViewState;
  projectionMode: Map2DProjectionMode;
  cameraBasis: CameraBasis;
  fovDeg?: number;
  equalEarthZoom?: number;
  equalEarthPan?: { x: number; y: number };
  safeInsets?: { left: number; right: number };
  variant?: 'inset' | 'fullscreen';
  layerMode: LayerViewMode;
  hoverDepthLayer: LayerId;
  showTunnels: boolean;
  hiddenProvinceIds: Set<string>;
  selectedProvinceId: string | null;
  selectedUnitId: string | null;
  supportSourceProvinceId: string | null;
  convoyArmyProvinceId?: string | null;
  hoveredProvinceId: string | null;
  highlightedTargetIds: Set<string>;
  previewOrder: Order | null;
  hideLiveOrders?: boolean;
  showPingAlerts?: boolean;
  pingRevealedProvinceIds?: string[];
  historicalOrders?: ResolvedOrderRecord[];
  historicalRetreats?: ResolvedRetreatRecord[];
  onDragBasis?: (nextBasis: CameraBasis) => void;
  onChangeFovDeg?: (nextFovDeg: number) => void;
  onChangeEqualEarthZoom?: (nextZoom: number) => void;
  onChangeEqualEarthPan?: (nextPan: { x: number; y: number }) => void;
  onSelectProvince: (provinceId: string | null, modifiers: ProvinceClickModifiers) => void;
  onHoverProvince: (province: TheatreProvinceView | null) => void;
}

const LAYER_ORDER: LayerId[] = ['ocean', 'caves', 'surface'];
const LAYER_RANK: Record<LayerId, number> = {
  ocean: 0,
  caves: 1,
  surface: 2,
};

const TERRAIN_COLORS: Record<TerrainType, string> = {
  'ice-land': '#1A2636',
  'dry-cavern': '#131C28',
  'flooded-cavern': '#0B2B3A',
  'abyssal-ocean': '#061322',
};

const FOG_TERRAIN_HEX = '#020305';
const FOG_BORDER_HEX = '#E2E8F0';
const ORDER_CORE_HEX = '#05070B';
const ORDER_OUTLINE_HEX = '#E2E8F0';

interface Vec2 {
  x: number;
  y: number;
}

function projectAzimuthal(
  pInput: Vec3Tuple,
  basis: CameraBasis,
  cx: number,
  cy: number,
  mapRadius: number,
  angularRadiusRad: number
): { pt: Vec2; angle: number } {
  const p = normalizeVec3(pInput);
  const angle = Math.acos(clamp(dot3(p, basis.dir), -1, 1));
  if (angle < 1e-6) {
    return { pt: { x: cx, y: cy }, angle: 0 };
  }

  const tx = dot3(p, basis.east);
  const ty = dot3(p, basis.north);
  const tLen = Math.hypot(tx, ty);
  const rPx = (angle / angularRadiusRad) * mapRadius;

  if (tLen < 1e-7) {
    return { pt: { x: cx, y: cy }, angle };
  }
  return {
    pt: {
      x: cx + (tx / tLen) * rPx,
      y: cy - (ty / tLen) * rPx,
    },
    angle,
  };
}

function lerpHexColor(hexA: string, hexB: string, t: number): string {
  const parse = (hex: string) => {
    const clean = hex.replace('#', '');
    const n = parseInt(clean, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function trimPolylineEnd(pts: Vec2[], pullbackPx: number): Vec2[] {
  if (pts.length < 2) return pts;
  const target = pts[pts.length - 1];
  const minKeep = Math.max(2, Math.floor(pts.length * 0.3));
  const out: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const d = Math.hypot(p.x - target.x, p.y - target.y);
    if (i >= minKeep && d <= pullbackPx) {
      const prev = pts[i - 1];
      const prevD = Math.hypot(prev.x - target.x, prev.y - target.y);
      if (prevD > pullbackPx) {
        const alpha = clamp((prevD - pullbackPx) / Math.max(1e-4, prevD - d), 0, 1);
        out.push({
          x: prev.x + (p.x - prev.x) * alpha,
          y: prev.y + (p.y - prev.y) * alpha,
        });
      }
      break;
    }
    out.push(p);
  }
  return out.length >= 2 ? out : pts.slice(0, 2);
}

function trimPolylineEnds(pts: Vec2[], startPullPx: number, endPullPx: number): Vec2[] {
  if (pts.length < 2) return pts;
  const start = pts[0];
  let startIdx = 0;
  while (
    startIdx < pts.length - 2 &&
    Math.hypot(pts[startIdx].x - start.x, pts[startIdx].y - start.y) < startPullPx
  ) {
    startIdx++;
  }
  const sliced = pts.slice(Math.max(0, startIdx));
  return trimPolylineEnd(sliced, endPullPx);
}

function polylineToSvgPath(pts: Vec2[], closed = false): string {
  if (pts.length === 0) return '';
  const body = pts
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  return closed ? `${body} Z` : body;
}

function computeArrowheadPoints(endPt: Vec2, prevPt: Vec2, size = 8.5): string {
  const dx = endPt.x - prevPt.x;
  const dy = endPt.y - prevPt.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const tip = { x: endPt.x + ux * (size * 0.65), y: endPt.y + uy * (size * 0.65) };
  const baseLeft = {
    x: endPt.x - ux * (size * 0.45) + px * (size * 0.48),
    y: endPt.y - uy * (size * 0.45) + py * (size * 0.48),
  };
  const baseRight = {
    x: endPt.x - ux * (size * 0.45) - px * (size * 0.48),
    y: endPt.y - uy * (size * 0.45) - py * (size * 0.48),
  };
  return `${tip.x.toFixed(1)},${tip.y.toFixed(1)} ${baseLeft.x.toFixed(1)},${baseLeft.y.toFixed(1)} ${baseRight.x.toFixed(1)},${baseRight.y.toFixed(1)}`;
}

function sampleCubicBezier2D(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  steps = 22
): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const omt = 1 - t;
    pts.push({
      x:
        omt * omt * omt * p0.x +
        3 * omt * omt * t * p1.x +
        3 * omt * t * t * p2.x +
        t * t * t * p3.x,
      y:
        omt * omt * omt * p0.y +
        3 * omt * omt * t * p1.y +
        3 * omt * t * t * p2.y +
        t * t * t * p3.y,
    });
  }
  return pts;
}

function UnitGlyph({
  x,
  y,
  scale,
  unitType,
  color,
  powerCode,
  isSelected,
  isDislodged,
  isPingRevealed,
  opacity,
}: {
  x: number;
  y: number;
  scale: number;
  unitType: UnitType;
  color: string;
  powerCode: string;
  isSelected: boolean;
  isDislodged?: boolean;
  isPingRevealed?: boolean;
  opacity: number;
}) {
  return (
    <g
      transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${scale.toFixed(2)})`}
      opacity={opacity}
    >
      {(isSelected || isDislodged) && (
        <circle
          cx={0}
          cy={0}
          r={12.5}
          fill="none"
          stroke={isSelected ? '#FFFFFF' : '#FBBF24'}
          strokeWidth={isSelected ? 2 : 1.75}
        />
      )}
      {unitType === 'army' ? (
        <polygon
          points="0,-9 9,0 0,9 -9,0"
          fill={color}
          stroke="#05070B"
          strokeWidth={1.6}
        />
      ) : unitType === 'cruiser' ? (
        <polygon
          points="0,-9.5 8,7.5 0,4 -8,7.5"
          fill={color}
          stroke="#05070B"
          strokeWidth={1.6}
          strokeLinejoin="round"
        />
      ) : (
        <rect
          x={-10}
          y={-5.5}
          width={20}
          height={11}
          rx={5.5}
          fill={color}
          stroke="#05070B"
          strokeWidth={1.6}
        />
      )}
      <text
        x={0}
        y={1}
        textAnchor="middle"
        dominantBaseline="middle"
        fill="#05070B"
        fontSize={7}
        fontWeight={800}
        fontFamily="JetBrains Mono, ui-monospace, monospace"
      >
        {powerCode[0]}
      </text>
      {isPingRevealed && (
        <g transform="translate(0, -15)">
          <circle cx={0} cy={0} r={5.5} fill="#DC2626" stroke="#05070B" strokeWidth={1.4} />
          <text
            x={0}
            y={0.8}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="#FFFFFF"
            fontSize={8.5}
            fontWeight={900}
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            !
          </text>
        </g>
      )}
    </g>
  );
}

export function LocalProjectionMap({
  viewState,
  projectionMode,
  cameraBasis,
  fovDeg = 60,
  equalEarthZoom = 1.5,
  equalEarthPan = { x: 0, y: 0 },
  safeInsets = { left: 0, right: 0 },
  variant = 'inset',
  layerMode,
  hoverDepthLayer,
  showTunnels,
  hiddenProvinceIds,
  selectedProvinceId,
  selectedUnitId,
  supportSourceProvinceId,
  convoyArmyProvinceId,
  hoveredProvinceId,
  highlightedTargetIds,
  previewOrder,
  hideLiveOrders = false,
  showPingAlerts = true,
  pingRevealedProvinceIds,
  historicalOrders,
  historicalRetreats,
  onDragBasis,
  onChangeFovDeg,
  onChangeEqualEarthZoom,
  onChangeEqualEarthPan,
  onSelectProvince,
  onHoverProvince,
}: LocalProjectionMapProps) {
  const clipId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [viewportSize, setViewportSize] = useState({ w: 1200, h: 760 });

  const isFullscreen = variant === 'fullscreen';
  const isEqualEarth = projectionMode === 'equal-earth';

  useEffect(() => {
    if (!isFullscreen) return;
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      const w = Math.max(240, Math.round(el.clientWidth));
      const h = Math.max(240, Math.round(el.clientHeight));
      setViewportSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [isFullscreen]);

  const SVG_W = isFullscreen ? viewportSize.w : 360;
  const SVG_H = isFullscreen ? viewportSize.h : 360;
  const CX = SVG_W / 2;
  const CY = SVG_H / 2;

  // Azimuthal dimensions (contained inside unobstructed viewport)
  const MAP_RADIUS = isFullscreen ? Math.max(120, Math.min(SVG_W, SVG_H) * 0.41) : 156;
  const ANGULAR_RADIUS_RAD = (fovDeg * Math.PI) / 180;
  const POLYGON_INCLUDE_RAD = Math.min(Math.PI - 0.05, ANGULAR_RADIUS_RAD + (18 * Math.PI) / 180);

  // Equal Earth dimensions: vertical fit inside globe's clear area, horizontal pan bounds clear of side menus
  const eePadX = isFullscreen ? 18 : 8;
  const eePadY = isFullscreen ? 20 : 12;
  const eeBaseScale = isFullscreen
    ? Math.max(20, (SVG_H - 2 * eePadY) / (2 * EE_MAX_Y))
    : Math.min((SVG_W - 2 * eePadX) / (2 * EE_MAX_X), (SVG_H - 2 * eePadY) / (2 * EE_MAX_Y));
  const eeScale = eeBaseScale * equalEarthZoom;

  const visLeft = isFullscreen && isEqualEarth ? clamp(safeInsets.left, 0, Math.max(0, SVG_W - 220)) : 0;
  const visRight = isFullscreen && isEqualEarth ? clamp(SVG_W - safeInsets.right, visLeft + 200, SVG_W) : SVG_W;
  const eeOriginX = isFullscreen && isEqualEarth ? (visLeft + visRight) * 0.5 : CX;
  const safeVisW = isFullscreen && isEqualEarth ? Math.max(180, visRight - visLeft) : SVG_W;

  const eeHalfVisW = Math.max(0, (safeVisW * 0.5 - eePadX) / eeScale);
  const eeHalfVisH = Math.max(0, (SVG_H * 0.5 - eePadY) / eeScale);
  const eeMaxPanX = Math.max(0, EE_MAX_X - eeHalfVisW);
  const eeMaxPanY = Math.max(0, EE_MAX_Y - eeHalfVisH);
  const clampedPan = useMemo(
    () => ({
      x: clamp(equalEarthPan.x, -eeMaxPanX, eeMaxPanX),
      y: clamp(equalEarthPan.y, -eeMaxPanY, eeMaxPanY),
    }),
    [equalEarthPan.x, equalEarthPan.y, eeMaxPanX, eeMaxPanY]
  );

  const visualScale = isEqualEarth
    ? isFullscreen
      ? clamp(0.78 + (equalEarthZoom - 1) * 0.24, 0.78, 1.55)
      : clamp(0.56 + (equalEarthZoom - 1) * 0.16, 0.56, 1.15)
    : isFullscreen
    ? clamp((60 / fovDeg) * 1.45, 0.85, 1.7)
    : 1.0;

  const dragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    startX: number;
    startY: number;
    lastBasis: CameraBasis;
    lastPan: { x: number; y: number };
    dragging: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);

  const provViewById = useMemo(
    () => new Map(viewState.provinces.map((pv) => [pv.province.id, pv])),
    [viewState.provinces]
  );
  const powerById = useMemo(
    () => new Map<string, PowerDef>(viewState.powers.map((p) => [p.id, p])),
    [viewState.powers]
  );
  const unitById = useMemo(
    () => new Map(viewState.units.map((u) => [u.id, u])),
    [viewState.units]
  );

  // Precompute normalized Equal Earth province geometry once per map load
  const staticEqualEarthGeom = useMemo(() => {
    const out = new Map<
      string,
      {
        rings: NormPoint2D[][];
        centroidNorm: NormPoint2D;
      }
    >();
    for (const pv of viewState.provinces) {
      out.set(pv.province.id, {
        rings: buildEqualEarthPolygonRings(pv.province.polygon, pv.province.centroid),
        centroidNorm: projectVec3EqualEarthNorm(pv.province.centroid),
      });
    }
    return out;
  }, [viewState.provinces]);

  const staticEeOvalNorm = useMemo(() => equalEarthOvalOutlineNorm(72), []);
  const staticEeGraticuleNorm = useMemo(() => equalEarthGraticuleNorm(), []);

  const eeNormToSvg = useMemo(
    () =>
      (n: NormPoint2D): Vec2 => ({
        x: eeOriginX + (n.x - clampedPan.x) * eeScale,
        y: CY - (n.y - clampedPan.y) * eeScale,
      }),
    [eeOriginX, CY, clampedPan.x, clampedPan.y, eeScale]
  );

  const eeOvalPathD = useMemo(
    () => polylineToSvgPath(staticEeOvalNorm.map(eeNormToSvg), true),
    [staticEeOvalNorm, eeNormToSvg]
  );

  // Graticule arcs for whichever projection mode is active
  const graticulePaths = useMemo(() => {
    if (isEqualEarth) {
      return staticEeGraticuleNorm.map((line) => polylineToSvgPath(line.map(eeNormToSvg)));
    }

    const paths: string[] = [];
    const latLines = [-60, -30, 0, 30, 60];
    const lonSteps = 56;
    for (const latDeg of latLines) {
      const lat = (latDeg * Math.PI) / 180;
      const cosLat = Math.cos(lat);
      const sinLat = Math.sin(lat);
      let segment: Vec2[] = [];
      for (let i = 0; i <= lonSteps; i++) {
        const lon = (i / lonSteps) * Math.PI * 2;
        const vec: Vec3Tuple = {
          x: cosLat * Math.cos(lon),
          y: sinLat,
          z: cosLat * Math.sin(lon),
        };
        const { pt, angle } = projectAzimuthal(
          vec,
          cameraBasis,
          CX,
          CY,
          MAP_RADIUS,
          ANGULAR_RADIUS_RAD
        );
        if (angle <= POLYGON_INCLUDE_RAD) {
          segment.push(pt);
        } else {
          if (segment.length >= 2) paths.push(polylineToSvgPath(segment));
          segment = [];
        }
      }
      if (segment.length >= 2) paths.push(polylineToSvgPath(segment));
    }

    const latSteps = 44;
    for (let lonDeg = 0; lonDeg < 360; lonDeg += 30) {
      const lon = (lonDeg * Math.PI) / 180;
      const cosLon = Math.cos(lon);
      const sinLon = Math.sin(lon);
      let segment: Vec2[] = [];
      for (let i = 0; i <= latSteps; i++) {
        const lat = -Math.PI / 2 + (i / latSteps) * Math.PI;
        const cosLat = Math.cos(lat);
        const vec: Vec3Tuple = {
          x: cosLat * cosLon,
          y: Math.sin(lat),
          z: cosLat * sinLon,
        };
        const { pt, angle } = projectAzimuthal(
          vec,
          cameraBasis,
          CX,
          CY,
          MAP_RADIUS,
          ANGULAR_RADIUS_RAD
        );
        if (angle <= POLYGON_INCLUDE_RAD) {
          segment.push(pt);
        } else {
          if (segment.length >= 2) paths.push(polylineToSvgPath(segment));
          segment = [];
        }
      }
      if (segment.length >= 2) paths.push(polylineToSvgPath(segment));
    }
    return paths;
  }, [
    isEqualEarth,
    staticEeGraticuleNorm,
    eeNormToSvg,
    cameraBasis,
    CX,
    CY,
    MAP_RADIUS,
    ANGULAR_RADIUS_RAD,
    POLYGON_INCLUDE_RAD,
  ]);

  const adjacentToSelected = useMemo(() => {
    const set = new Set<string>();
    if (!selectedProvinceId) return set;
    const selPv = provViewById.get(selectedProvinceId);
    if (!selPv) return set;
    for (const nid of selPv.province.neighbors) set.add(nid);
    for (const tid of selPv.province.tunnelsTo) set.add(tid);
    return set;
  }, [selectedProvinceId, provViewById]);

  const visibleLayers = useMemo<LayerId[]>(() => {
    if (layerMode === 'all') return LAYER_ORDER;
    return [layerMode];
  }, [layerMode]);

  const activeLabelLayer: LayerId = layerMode === 'all' ? hoverDepthLayer : layerMode;
  const activeRank = LAYER_RANK[activeLabelLayer];

  // Collect projected provinces grouped by layer
  const projectedByLayer = useMemo(() => {
    const grouped: Record<
      LayerId,
      Array<{
        pv: TheatreProvinceView;
        pathD: string;
        centroid2D: Vec2;
        inViewport: boolean;
      }>
    > = {
      ocean: [],
      caves: [],
      surface: [],
    };

    for (const pv of viewState.provinces) {
      if (hiddenProvinceIds.has(pv.province.id)) continue;
      if (layerMode !== 'all' && pv.province.layer !== layerMode) continue;

      if (isEqualEarth) {
        const ee = staticEqualEarthGeom.get(pv.province.id);
        if (!ee || ee.rings.length === 0) continue;
        const pathD = ee.rings
          .map((ring) => polylineToSvgPath(ring.map(eeNormToSvg), true))
          .join(' ');
        const centroid2D = eeNormToSvg(ee.centroidNorm);
        grouped[pv.province.layer].push({
          pv,
          pathD,
          centroid2D,
          inViewport: true,
        });
      } else {
        const cProj = projectAzimuthal(
          pv.province.centroid,
          cameraBasis,
          CX,
          CY,
          MAP_RADIUS,
          ANGULAR_RADIUS_RAD
        );
        let minAngle = cProj.angle;
        for (const v of pv.province.polygon) {
          const a = angularDistance(v, cameraBasis.dir);
          if (a < minAngle) minAngle = a;
        }
        if (minAngle > POLYGON_INCLUDE_RAD) continue;

        const pts2D: Vec2[] = [];
        for (let i = 0; i < pv.province.polygon.length; i++) {
          pts2D.push(
            projectAzimuthal(
              pv.province.polygon[i],
              cameraBasis,
              CX,
              CY,
              MAP_RADIUS,
              ANGULAR_RADIUS_RAD
            ).pt
          );
        }
        if (pts2D.length === 0) continue;

        grouped[pv.province.layer].push({
          pv,
          pathD: polylineToSvgPath(pts2D, true),
          centroid2D: cProj.pt,
          inViewport: cProj.angle <= ANGULAR_RADIUS_RAD - 0.03,
        });
      }
    }
    return grouped;
  }, [
    viewState.provinces,
    hiddenProvinceIds,
    layerMode,
    isEqualEarth,
    staticEqualEarthGeom,
    eeNormToSvg,
    cameraBasis,
    CX,
    CY,
    MAP_RADIUS,
    ANGULAR_RADIUS_RAD,
    POLYGON_INCLUDE_RAD,
  ]);

  const unitByProvId = useMemo(() => {
    const map = new Map<string, TheatreProvinceView['units']>();
    for (const u of viewState.units) {
      const list = map.get(u.provinceId) ?? [];
      list.push(u);
      map.set(u.provinceId, list);
    }
    return map;
  }, [viewState.units]);

  // Unified point projection helper for orders/tunnels/retreats
  const projectPoint2D = useMemo(
    () =>
      (vec: Vec3Tuple): { pt: Vec2; inView: boolean } => {
        if (isEqualEarth) {
          return {
            pt: eeNormToSvg(projectVec3EqualEarthNorm(vec)),
            inView: true,
          };
        }
        const res = projectAzimuthal(
          vec,
          cameraBasis,
          CX,
          CY,
          MAP_RADIUS,
          ANGULAR_RADIUS_RAD
        );
        return { pt: res.pt, inView: res.angle <= ANGULAR_RADIUS_RAD };
      },
    [isEqualEarth, eeNormToSvg, cameraBasis, CX, CY, MAP_RADIUS, ANGULAR_RADIUS_RAD]
  );

  // Precompute order trajectories (live, preview, or historical)
  const orderVisuals = useMemo(() => {
    const sampleGreatCircleSegments = (
      aVec: Vec3Tuple,
      bVec: Vec3Tuple,
      curveBias = 0,
      steps = 18
    ): Vec2[][] => {
      const samples: Vec3Tuple[] = [];
      for (let i = 0; i <= steps; i++) {
        samples.push(slerpVec3(aVec, bVec, i / steps));
      }

      if (isEqualEarth) {
        const normSegs = splitEqualEarthPolyline(samples);
        return normSegs.map((seg) => {
          const pxPts = seg.map(eeNormToSvg);
          if (pxPts.length < 2 || curveBias === 0) return pxPts;
          const p0 = pxPts[0];
          const p1 = pxPts[pxPts.length - 1];
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          return pxPts.map((pt, idx) => {
            const t = idx / (pxPts.length - 1);
            const arc = Math.sin(Math.PI * t) * curveBias;
            return { x: pt.x + nx * arc, y: pt.y + ny * arc };
          });
        });
      }

      const pA = projectAzimuthal(aVec, cameraBasis, CX, CY, MAP_RADIUS, ANGULAR_RADIUS_RAD).pt;
      const pB = projectAzimuthal(bVec, cameraBasis, CX, CY, MAP_RADIUS, ANGULAR_RADIUS_RAD).pt;
      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      const segLen = Math.hypot(dx, dy) || 1;
      const nx = -dy / segLen;
      const ny = dx / segLen;

      const pts: Vec2[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const { pt } = projectAzimuthal(
          samples[i],
          cameraBasis,
          CX,
          CY,
          MAP_RADIUS,
          ANGULAR_RADIUS_RAD
        );
        const arc = Math.sin(Math.PI * t) * curveBias;
        pts.push({ x: pt.x + nx * arc, y: pt.y + ny * arc });
      }
      return [pts];
    };

    if (hideLiveOrders) {
      return {
        orderSegments: [] as Array<{
          key: string;
          kind: 'hold' | 'convoy' | 'move' | 'support' | 'disband' | 'ping' | 'bore';
          pathD?: string;
          arrowPoints?: string;
          ringPt?: Vec2;
          ringRadius?: number;
          outlineHex: string;
          isGhost: boolean;
          isPlaceholder?: boolean;
        }>,
        guides: [] as Array<{ key: string; ringPt: Vec2; pathD: string; color: string }>,
      };
    }

    type Entry = {
      order: Order;
      isGhost: boolean;
      status?: OrderResolutionStatus;
      convoyPathProvinceIds?: string[];
    };
    const isHistoricalOrdersMode = Boolean(historicalOrders && historicalOrders.length > 0);
    const visibleRealOrders: Order[] = [];
    const entries: Entry[] = [];

    if (isHistoricalOrdersMode && historicalOrders) {
      for (const rec of historicalOrders) {
        visibleRealOrders.push(rec.order);
        entries.push({
          order: rec.order,
          isGhost: false,
          status: rec.status,
          convoyPathProvinceIds: rec.convoyPathProvinceIds,
        });
      }
    } else if (!historicalRetreats) {
      if (viewState.role === 'gm' && viewState.allOrdersByPower) {
        for (const sheet of Object.values(viewState.allOrdersByPower)) {
          for (const ord of Object.values(sheet)) {
            visibleRealOrders.push(ord);
            entries.push({ order: ord, isGhost: false });
          }
        }
      } else {
        for (const ord of Object.values(viewState.friendlyOrders)) {
          visibleRealOrders.push(ord);
          entries.push({ order: ord, isGhost: false });
        }
      }
    }

    if (previewOrder && !historicalOrders && !historicalRetreats) {
      const existing = viewState.friendlyOrders[previewOrder.unitId];
      const sameAsExisting =
        existing &&
        existing.type === previewOrder.type &&
        existing.targetProvinceId === previewOrder.targetProvinceId &&
        existing.auxiliaryProvinceId === previewOrder.auxiliaryProvinceId &&
        Boolean(existing.viaConvoy) === Boolean(previewOrder.viaConvoy);
      if (!sameAsExisting) {
        entries.push({ order: previewOrder, isGhost: true });
      }
    }

    const orderSegments: Array<{
      key: string;
      kind: 'hold' | 'convoy' | 'move' | 'support' | 'disband' | 'ping' | 'bore';
      pathD?: string;
      arrowPoints?: string;
      ringPt?: Vec2;
      ringRadius?: number;
      outlineHex: string;
      isGhost: boolean;
      isPlaceholder?: boolean;
    }> = [];

    const outlineColorForStatus = (status?: OrderResolutionStatus) =>
      status && status !== 'succeeded' ? '#F87171' : ORDER_OUTLINE_HEX;

    const withinCapMargin = (prov: ProvinceDef): boolean => {
      if (isEqualEarth) return true;
      return angularDistance(prov.centroid, cameraBasis.dir) <= POLYGON_INCLUDE_RAD;
    };

    const pullStart = 6 * visualScale;
    const pullEnd = 15 * visualScale;

    entries.forEach(({ order, isGhost, status, convoyPathProvinceIds }, idx) => {
      const unit = unitById.get(order.unitId);
      if (!unit) return;
      const originPv = provViewById.get(unit.provinceId);
      if (!originPv || hiddenProvinceIds.has(originPv.province.id)) return;
      const outlineHex = outlineColorForStatus(status);

      if (order.type === 'hold' || order.type === 'convoy' || order.type === 'ping') {
        if (layerMode !== 'all' && originPv.province.layer !== layerMode) return;
        if (!withinCapMargin(originPv.province)) return;
        const { pt } = projectPoint2D(originPv.province.centroid);
        if (order.type === 'ping') {
          orderSegments.push({
            key: `ord-${idx}-ping`,
            kind: 'ping',
            ringPt: pt,
            ringRadius: 15 * visualScale,
            outlineHex: status && status !== 'succeeded' ? '#F87171' : '#22D3EE',
            isGhost,
          });
          return;
        }
        const isConvoy = order.type === 'convoy';
        orderSegments.push({
          key: `ord-${idx}-${isConvoy ? 'conv' : 'hold'}`,
          kind: isConvoy ? 'convoy' : 'hold',
          ringPt: pt,
          ringRadius: (isConvoy ? 17 : 13.5) * visualScale,
          outlineHex,
          isGhost,
        });
        return;
      }

      if (!order.targetProvinceId) return;
      const targetPv = provViewById.get(order.targetProvinceId);
      if (!targetPv || hiddenProvinceIds.has(targetPv.province.id)) return;

      if (
        layerMode !== 'all' &&
        originPv.province.layer !== layerMode &&
        targetPv.province.layer !== layerMode
      ) {
        return;
      }

      if (
        !withinCapMargin(originPv.province) &&
        !withinCapMargin(targetPv.province)
      ) {
        return;
      }

      if (order.type === 'bore') {
        const existingTunnel = viewState.map.tunnels.find(
          (t) =>
            (t.fromProvinceId === originPv.province.id && t.toProvinceId === targetPv.province.id) ||
            (t.toProvinceId === originPv.province.id && t.fromProvinceId === targetPv.province.id)
        );
        const boreOutline =
          status && status !== 'succeeded' ? '#F87171' : existingTunnel ? '#FB7185' : '#F59E0B';
        const boreAnchor =
          existingTunnel?.anchorDirection ??
          computeOverlapAnchorDirection(originPv.province, targetPv.province);
        const pOverlap = projectPoint2D(boreAnchor).pt;
        const segs = sampleGreatCircleSegments(originPv.province.centroid, boreAnchor, 0, 10);
        const pathD = segs.map((s) => polylineToSvgPath(s)).join(' ');
        orderSegments.push({
          key: `ord-${idx}-bore`,
          kind: 'bore',
          pathD: pathD || undefined,
          ringPt: pOverlap,
          ringRadius: 11 * visualScale,
          outlineHex: boreOutline,
          isGhost,
        });
        return;
      }

      if (order.type === 'support' && order.auxiliaryProvinceId) {
        const supPv = provViewById.get(order.auxiliaryProvinceId);
        if (!supPv) return;
        if (supPv.province.id === targetPv.province.id) {
          const segs = sampleGreatCircleSegments(
            originPv.province.centroid,
            supPv.province.centroid,
            5 * visualScale,
            16
          );
          segs.forEach((raw, sIdx) => {
            const isLast = sIdx === segs.length - 1;
            const trimmed = trimPolylineEnds(
              raw,
              sIdx === 0 ? pullStart : 0,
              isLast ? pullEnd * 0.85 : 0
            );
            if (trimmed.length >= 2) {
              orderSegments.push({
                key: `ord-${idx}-suphold-${sIdx}`,
                kind: 'support',
                pathD: polylineToSvgPath(trimmed),
                outlineHex,
                isGhost,
              });
            }
          });
        } else {
          // In Azimuthal or single-hemisphere Equal Earth use Cubic Bezier aligned B->C; if seam-split, fall back to split trajectory
          const p0 = projectPoint2D(originPv.province.centroid).pt;
          const p1 = projectPoint2D(supPv.province.centroid).pt;
          const p3 = projectPoint2D(targetPv.province.centroid).pt;
          const crossesSeam =
            isEqualEarth &&
            (Math.abs(
              Math.atan2(originPv.province.centroid.x, originPv.province.centroid.z) -
                Math.atan2(supPv.province.centroid.x, supPv.province.centroid.z)
            ) > Math.PI ||
              Math.abs(
                Math.atan2(supPv.province.centroid.x, supPv.province.centroid.z) -
                  Math.atan2(targetPv.province.centroid.x, targetPv.province.centroid.z)
              ) > Math.PI);

          if (crossesSeam) {
            const segs = [
              ...sampleGreatCircleSegments(originPv.province.centroid, supPv.province.centroid, 4 * visualScale, 12),
              ...sampleGreatCircleSegments(supPv.province.centroid, targetPv.province.centroid, 4 * visualScale, 12),
            ];
            segs.forEach((seg, sIdx) => {
              if (seg.length >= 2) {
                orderSegments.push({
                  key: `ord-${idx}-supmove-seam-${sIdx}`,
                  kind: 'support',
                  pathD: polylineToSvgPath(seg),
                  outlineHex,
                  isGhost,
                });
              }
            });
          } else {
            const p2 = {
              x: p1.x + (p3.x - p1.x) * 0.58,
              y: p1.y + (p3.y - p1.y) * 0.58,
            };
            const raw = sampleCubicBezier2D(p0, p1, p2, p3, 22);
            const trimmed = trimPolylineEnds(raw, pullStart, pullEnd * 1.15);
            if (trimmed.length >= 2) {
              orderSegments.push({
                key: `ord-${idx}-supmove`,
                kind: 'support',
                pathD: polylineToSvgPath(trimmed),
                outlineHex,
                isGhost,
              });
            }
          }
        }
        return;
      }

      if (order.type === 'move' && order.viaConvoy) {
        let carrierProvs: ProvinceDef[] | null = null;
        if (isHistoricalOrdersMode) {
          if (convoyPathProvinceIds !== undefined) {
            carrierProvs = convoyPathProvinceIds
              .map((id) => provViewById.get(id)?.province)
              .filter((p): p is ProvinceDef => Boolean(p));
          } else {
            const visibleCarriers: string[] = [];
            for (const e of entries) {
              if (
                e.order.type === 'convoy' &&
                e.order.auxiliaryProvinceId === originPv.province.id &&
                e.order.targetProvinceId === targetPv.province.id
              ) {
                const cu = unitById.get(e.order.unitId);
                if (cu) visibleCarriers.push(cu.provinceId);
              }
            }
            carrierProvs = orderVisibleConvoyWaypoints(
              originPv.province.id,
              targetPv.province.id,
              visibleCarriers,
              viewState.map
            );
          }
        } else {
          const preferredCarriers = new Set<string>();
          for (const e of entries) {
            if (
              e.order.type === 'convoy' &&
              e.order.auxiliaryProvinceId === originPv.province.id &&
              e.order.targetProvinceId === targetPv.province.id
            ) {
              const cu = unitById.get(e.order.unitId);
              if (cu) preferredCarriers.add(cu.provinceId);
            }
          }
          carrierProvs =
            viewState.role === 'gm'
              ? findAnyConvoyPath(
                  originPv.province.id,
                  targetPv.province.id,
                  viewState.units,
                  viewState.map,
                  preferredCarriers
                )
              : findLivePreviewConvoyPath(
                  unit,
                  targetPv.province.id,
                  viewState.units,
                  viewState.map,
                  preferredCarriers
                );
        }
        if (carrierProvs && carrierProvs.length > 0) {
          const waypoints = [originPv.province, ...carrierProvs, targetPv.province];
          const allSegments: Vec2[][] = [];
          for (let w = 0; w < waypoints.length - 1; w++) {
            const hopSegs = sampleGreatCircleSegments(
              waypoints[w].centroid,
              waypoints[w + 1].centroid,
              5 * visualScale,
              12
            );
            allSegments.push(...hopSegs);
          }
          allSegments.forEach((seg, sIdx) => {
            const isFirst = sIdx === 0;
            const isLast = sIdx === allSegments.length - 1;
            const trimmed = trimPolylineEnds(
              seg,
              isFirst ? pullStart : 0,
              isLast ? pullEnd : 0
            );
            if (trimmed.length >= 2) {
              orderSegments.push({
                key: `ord-${idx}-convoy-${sIdx}`,
                kind: 'move',
                pathD: polylineToSvgPath(trimmed),
                arrowPoints: isLast
                  ? computeArrowheadPoints(
                      trimmed[trimmed.length - 1],
                      trimmed[trimmed.length - 2],
                      8.5 * visualScale
                    )
                  : undefined,
                outlineHex,
                isGhost,
              });
            }
          });
          return;
        }
      }

      const segs = sampleGreatCircleSegments(
        originPv.province.centroid,
        targetPv.province.centroid,
        7 * visualScale,
        18
      );
      segs.forEach((raw, sIdx) => {
        const isFirst = sIdx === 0;
        const isLast = sIdx === segs.length - 1;
        const trimmed = trimPolylineEnds(raw, isFirst ? pullStart : 0, isLast ? pullEnd : 0);
        if (trimmed.length >= 2) {
          orderSegments.push({
            key: `ord-${idx}-move-${sIdx}`,
            kind: 'move',
            pathD: polylineToSvgPath(trimmed),
            arrowPoints: isLast
              ? computeArrowheadPoints(
                  trimmed[trimmed.length - 1],
                  trimmed[trimmed.length - 2],
                  8.5 * visualScale
                )
              : undefined,
            outlineHex,
            isGhost,
          });
        }
      });
    });

    // Transparent placeholder move arrows for Support-Move and Convoy orders whose
    // receiving unit is not performing that move or belongs to another power
    const placeholderMap = new Map<
      string,
      {
        auxProvId: string;
        targetProvId: string;
        viaConvoy: boolean;
        preferredCarriers: Set<string>;
        status?: OrderResolutionStatus;
      }
    >();

    const hasMatchingVisibleMove = (
      auxProvId: string,
      targetProvId: string,
      requireViaConvoy: boolean
    ): boolean => {
      const unitAtAux = viewState.units.find((u) => u.provinceId === auxProvId);
      if (!unitAtAux) return false;
      return visibleRealOrders.some(
        (ord) =>
          ord.unitId === unitAtAux.id &&
          ord.type === 'move' &&
          ord.targetProvinceId === targetProvId &&
          (!requireViaConvoy || Boolean(ord.viaConvoy))
      );
    };

    for (const { order, status } of entries) {
      const isConvoyOrder = order.type === 'convoy';
      const isSupportMoveOrder =
        order.type === 'support' &&
        Boolean(order.auxiliaryProvinceId) &&
        Boolean(order.targetProvinceId) &&
        order.auxiliaryProvinceId !== order.targetProvinceId;

      if (!isConvoyOrder && !isSupportMoveOrder) continue;
      const auxId = order.auxiliaryProvinceId;
      const targetId = order.targetProvinceId;
      if (!auxId || !targetId || auxId === targetId) continue;
      if (hasMatchingVisibleMove(auxId, targetId, isConvoyOrder)) continue;

      const key = `${auxId}->${targetId}`;
      let ph = placeholderMap.get(key);
      if (!ph) {
        ph = {
          auxProvId: auxId,
          targetProvId: targetId,
          viaConvoy: isConvoyOrder,
          preferredCarriers: new Set<string>(),
          status,
        };
        placeholderMap.set(key, ph);
      } else if (isConvoyOrder) {
        ph.viaConvoy = true;
      }

      if (isConvoyOrder) {
        const carrierUnit = unitById.get(order.unitId);
        if (carrierUnit) ph.preferredCarriers.add(carrierUnit.provinceId);
      }
    }

    let phIdx = 0;
    for (const ph of placeholderMap.values()) {
      const auxPv = provViewById.get(ph.auxProvId);
      const targetPv = provViewById.get(ph.targetProvId);
      if (!auxPv || !targetPv) continue;
      if (hiddenProvinceIds.has(auxPv.province.id) || hiddenProvinceIds.has(targetPv.province.id)) {
        continue;
      }
      if (
        layerMode !== 'all' &&
        auxPv.province.layer !== layerMode &&
        targetPv.province.layer !== layerMode
      ) {
        continue;
      }
      if (!withinCapMargin(auxPv.province) && !withinCapMargin(targetPv.province)) {
        continue;
      }

      const phOutline = ph.status && ph.status !== 'succeeded' ? '#F87171' : '#93C5FD';
      const curIdx = phIdx++;

      if (ph.viaConvoy) {
        const preferred = new Set<string>(ph.preferredCarriers);
        for (const ord of visibleRealOrders) {
          if (
            ord.type === 'convoy' &&
            ord.auxiliaryProvinceId === auxPv.province.id &&
            ord.targetProvinceId === targetPv.province.id
          ) {
            const cu = unitById.get(ord.unitId);
            if (cu) preferred.add(cu.provinceId);
          }
        }
        const carrierProvs = isHistoricalOrdersMode
          ? orderVisibleConvoyWaypoints(
              auxPv.province.id,
              targetPv.province.id,
              Array.from(preferred),
              viewState.map
            )
          : viewState.role === 'gm'
            ? findAnyConvoyPath(
                auxPv.province.id,
                targetPv.province.id,
                viewState.units,
                viewState.map,
                preferred
              )
            : findLivePreviewConvoyPathForRoute(
                auxPv.province.id,
                targetPv.province.id,
                viewState.viewerPowerId ?? undefined,
                viewState.units,
                viewState.map,
                preferred
              );
        if (carrierProvs && carrierProvs.length > 0) {
          const waypoints = [auxPv.province, ...carrierProvs, targetPv.province];
          const allSegments: Vec2[][] = [];
          for (let w = 0; w < waypoints.length - 1; w++) {
            const hopSegs = sampleGreatCircleSegments(
              waypoints[w].centroid,
              waypoints[w + 1].centroid,
              5 * visualScale,
              12
            );
            allSegments.push(...hopSegs);
          }
          allSegments.forEach((seg, sIdx) => {
            const isFirst = sIdx === 0;
            const isLast = sIdx === allSegments.length - 1;
            const trimmed = trimPolylineEnds(
              seg,
              isFirst ? pullStart : 0,
              isLast ? pullEnd : 0
            );
            if (trimmed.length >= 2) {
              orderSegments.push({
                key: `ph-${curIdx}-convoy-${sIdx}`,
                kind: 'move',
                pathD: polylineToSvgPath(trimmed),
                arrowPoints: isLast
                  ? computeArrowheadPoints(
                      trimmed[trimmed.length - 1],
                      trimmed[trimmed.length - 2],
                      8.5 * visualScale
                    )
                  : undefined,
                outlineHex: phOutline,
                isGhost: false,
                isPlaceholder: true,
              });
            }
          });
          continue;
        }
      }

      const segs = sampleGreatCircleSegments(
        auxPv.province.centroid,
        targetPv.province.centroid,
        7 * visualScale,
        18
      );
      segs.forEach((raw, sIdx) => {
        const isFirst = sIdx === 0;
        const isLast = sIdx === segs.length - 1;
        const trimmed = trimPolylineEnds(raw, isFirst ? pullStart : 0, isLast ? pullEnd : 0);
        if (trimmed.length >= 2) {
          orderSegments.push({
            key: `ph-${curIdx}-move-${sIdx}`,
            kind: 'move',
            pathD: polylineToSvgPath(trimmed),
            arrowPoints: isLast
              ? computeArrowheadPoints(
                  trimmed[trimmed.length - 1],
                  trimmed[trimmed.length - 2],
                  8.5 * visualScale
                )
              : undefined,
            outlineHex: phOutline,
            isGhost: false,
            isPlaceholder: true,
          });
        }
      });
    }

    // Retreat orders (Live Retreat phase or Timeline Retreat Snapshot)
    if (!historicalOrders || historicalOrders.length === 0) {
      const retreatEntries: Array<{
        originProvinceId: string;
        order: RetreatOrder;
        failed?: boolean;
      }> = [];
      if (historicalRetreats && historicalRetreats.length > 0) {
        for (const rr of historicalRetreats) {
          retreatEntries.push({
            originProvinceId: rr.originProvinceId,
            order: rr.order,
            failed: rr.status !== 'succeeded',
          });
        }
      } else if (viewState.phase === 'Retreat') {
        const dislodgedOriginByUnit = new Map(
          (viewState.dislodgedUnits ?? []).map((d) => [d.unit.id, d.dislodgedFromProvinceId])
        );
        if (viewState.role === 'gm' && viewState.allRetreatOrdersByPower) {
          for (const sheet of Object.values(viewState.allRetreatOrdersByPower)) {
            for (const rOrd of Object.values(sheet)) {
              const origId = dislodgedOriginByUnit.get(rOrd.unitId);
              if (origId) retreatEntries.push({ originProvinceId: origId, order: rOrd });
            }
          }
        } else {
          for (const rOrd of Object.values(viewState.friendlyRetreatOrders ?? {})) {
            const origId = dislodgedOriginByUnit.get(rOrd.unitId);
            if (origId) retreatEntries.push({ originProvinceId: origId, order: rOrd });
          }
        }
      }

      retreatEntries.forEach((rEntry, rIdx) => {
        const originPv = provViewById.get(rEntry.originProvinceId);
        if (!originPv || originPv.fogged) return;
        if (rEntry.order.action === 'disband') {
          if (layerMode !== 'all' && originPv.province.layer !== layerMode) return;
          if (!withinCapMargin(originPv.province)) return;
          const { pt } = projectPoint2D(originPv.province.centroid);
          orderSegments.push({
            key: `ret-dis-${rIdx}`,
            kind: 'disband',
            ringPt: pt,
            ringRadius: 14.5 * visualScale,
            outlineHex: '#F87171',
            isGhost: false,
          });
        } else if (rEntry.order.targetProvinceId) {
          const targetPv = provViewById.get(rEntry.order.targetProvinceId);
          if (!targetPv) return;
          if (
            layerMode !== 'all' &&
            originPv.province.layer !== layerMode &&
            targetPv.province.layer !== layerMode
          ) {
            return;
          }
          const segs = sampleGreatCircleSegments(
            originPv.province.centroid,
            targetPv.province.centroid,
            7 * visualScale,
            16
          );
          segs.forEach((raw, sIdx) => {
            const isFirst = sIdx === 0;
            const isLast = sIdx === segs.length - 1;
            const trimmed = trimPolylineEnds(raw, isFirst ? pullStart : 0, isLast ? pullEnd : 0);
            if (trimmed.length >= 2) {
              orderSegments.push({
                key: `ret-mov-${rIdx}-${sIdx}`,
                kind: 'move',
                pathD: polylineToSvgPath(trimmed),
                arrowPoints: isLast
                  ? computeArrowheadPoints(
                      trimmed[trimmed.length - 1],
                      trimmed[trimmed.length - 2],
                      8.5 * visualScale
                    )
                  : undefined,
                outlineHex: rEntry.failed ? '#F87171' : '#FBBF24',
                isGhost: false,
              });
            }
          });
        }
      });
    }

    // Active multi-step Support / Convoy targeting guide lines
    const guides: Array<{ key: string; ringPt: Vec2; pathD: string; color: string }> = [];
    if (selectedProvinceId) {
      const originPv = provViewById.get(selectedProvinceId);
      if (originPv) {
        if (supportSourceProvinceId) {
          const supPv = provViewById.get(supportSourceProvinceId);
          if (supPv) {
            const pSup = projectPoint2D(supPv.province.centroid).pt;
            const segs = sampleGreatCircleSegments(
              originPv.province.centroid,
              supPv.province.centroid,
              4 * visualScale,
              14
            );
            guides.push({
              key: 'sup-guide',
              ringPt: pSup,
              pathD: segs.map((s) => polylineToSvgPath(s)).join(' '),
              color: '#34D399',
            });
          }
        }
        if (convoyArmyProvinceId) {
          const armyPv = provViewById.get(convoyArmyProvinceId);
          if (armyPv) {
            const pArmy = projectPoint2D(armyPv.province.centroid).pt;
            const segs = sampleGreatCircleSegments(
              originPv.province.centroid,
              armyPv.province.centroid,
              4 * visualScale,
              14
            );
            guides.push({
              key: 'conv-guide',
              ringPt: pArmy,
              pathD: segs.map((s) => polylineToSvgPath(s)).join(' '),
              color: '#C084FC',
            });
          }
        }
      }
    }

    return { orderSegments, guides };
  }, [
    isEqualEarth,
    eeNormToSvg,
    projectPoint2D,
    hideLiveOrders,
    historicalOrders,
    historicalRetreats,
    viewState,
    previewOrder,
    unitById,
    provViewById,
    hiddenProvinceIds,
    layerMode,
    cameraBasis,
    CX,
    CY,
    MAP_RADIUS,
    ANGULAR_RADIUS_RAD,
    POLYGON_INCLUDE_RAD,
    visualScale,
    selectedProvinceId,
    supportSourceProvinceId,
    convoyArmyProvinceId,
  ]);

  // Visible vertical tunnels inside view
  const visibleTunnels = useMemo(() => {
    if (!showTunnels) return [];
    return viewState.map.tunnels.filter((t) => {
      if (hiddenProvinceIds.has(t.fromProvinceId) || hiddenProvinceIds.has(t.toProvinceId)) {
        return false;
      }
      if (layerMode !== 'all' && layerMode !== t.fromLayer && layerMode !== t.toLayer) {
        return false;
      }
      const fromPv = provViewById.get(t.fromProvinceId);
      const toPv = provViewById.get(t.toProvinceId);
      if (!fromPv || !toPv) return false;
      if (isEqualEarth) return true;
      return angularDistance(t.anchorDirection, cameraBasis.dir) <= ANGULAR_RADIUS_RAD;
    });
  }, [
    showTunnels,
    isEqualEarth,
    viewState.map.tunnels,
    hiddenProvinceIds,
    layerMode,
    provViewById,
    cameraBasis,
    ANGULAR_RADIUS_RAD,
  ]);

  // Dynamic angular range rings (Azimuthal mode only)
  const rangeRingsDeg = useMemo(() => {
    if (isEqualEarth) return [];
    const step = fovDeg > 70 ? 30 : 20;
    const rings: number[] = [];
    for (let d = step; d < fovDeg - 5; d += step) {
      rings.push(d);
    }
    return rings;
  }, [isEqualEarth, fovDeg]);

  function handlePointerDown(e: React.PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
    if (!isEqualEarth && !onDragBasis) return;
    if (isEqualEarth && !onChangeEqualEarthPan) return;

    dragRef.current = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      lastBasis: cameraBasis,
      lastPan: clampedPan,
      dragging: false,
    };
  }

  function handlePointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag) return;

    if (!drag.dragging) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
      drag.dragging = true;
      setIsDragging(true);
      try {
        svgRef.current?.setPointerCapture(drag.pointerId);
      } catch {
        // Ignore if capture unavailable
      }
    }

    const dx = e.clientX - drag.lastX;
    const dy = e.clientY - drag.lastY;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;

    const rect = svgRef.current?.getBoundingClientRect();

    if (isEqualEarth) {
      if (!onChangeEqualEarthPan) return;
      const pxPerSvg = rect ? Math.min(rect.width / SVG_W, rect.height / SVG_H) : 1;
      const svgDx = dx / Math.max(0.2, pxPerSvg);
      const svgDy = dy / Math.max(0.2, pxPerSvg);
      const nextPan = {
        x: clamp(drag.lastPan.x - svgDx / eeScale, -eeMaxPanX, eeMaxPanX),
        y: clamp(drag.lastPan.y + svgDy / eeScale, -eeMaxPanY, eeMaxPanY),
      };
      drag.lastPan = nextPan;
      onChangeEqualEarthPan(nextPan);
      return;
    }

    if (!onDragBasis) return;
    const minDim = rect ? Math.min(rect.width, rect.height) : Math.min(SVG_W, SVG_H);
    const pxRadius = Math.max(60, minDim * (MAP_RADIUS / Math.min(SVG_W, SVG_H)));

    const deltaEast = -(dx / pxRadius) * ANGULAR_RADIUS_RAD;
    const deltaNorth = (dy / pxRadius) * ANGULAR_RADIUS_RAD;
    const alpha = Math.hypot(deltaEast, deltaNorth);
    if (alpha < 1e-6) return;

    const cur = drag.lastBasis;
    const ux = (deltaEast * cur.east.x + deltaNorth * cur.north.x) / alpha;
    const uy = (deltaEast * cur.east.y + deltaNorth * cur.north.y) / alpha;
    const uz = (deltaEast * cur.east.z + deltaNorth * cur.north.z) / alpha;
    const cosA = Math.cos(alpha);
    const sinA = Math.sin(alpha);

    const rawNext = normalizeVec3({
      x: cur.dir.x * cosA + ux * sinA,
      y: cur.dir.y * cosA + uy * sinA,
      z: cur.dir.z * cosA + uz * sinA,
    });
    const clampedDir = clampPolarDir(rawNext);
    const nextBasis = buildConsistentCameraBasis(clampedDir, cur.east);
    drag.lastBasis = nextBasis;
    onDragBasis(nextBasis);
  }

  function finishDrag(e: React.PointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.dragging) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 60);
      try {
        if (svgRef.current?.hasPointerCapture(drag.pointerId)) {
          svgRef.current.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore
      }
    }
    dragRef.current = null;
    setIsDragging(false);
    void e;
  }

  function handleWheel(e: React.WheelEvent<SVGSVGElement>) {
    if (isEqualEarth) {
      if (!onChangeEqualEarthZoom) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.88 : 1.14;
      const nextZoom = clamp(Number((equalEarthZoom * factor).toFixed(2)), 1.0, 5.0);
      onChangeEqualEarthZoom(nextZoom);
      return;
    }
    if (!onChangeFovDeg) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? 7 : -7;
    onChangeFovDeg(clamp(Math.round(fovDeg + delta), 45, 130));
  }

  // Subtle 3D camera crosshair marker in Equal Earth fullscreen/inset so users see where 3D globe points
  const globeTargetPt2D = useMemo(() => {
    if (!isEqualEarth) return null;
    return eeNormToSvg(projectVec3EqualEarthNorm(cameraBasis.dir));
  }, [isEqualEarth, eeNormToSvg, cameraBasis.dir]);

  return (
    <div
      ref={containerRef}
      className={
        isFullscreen
          ? 'w-full h-full bg-transparent flex items-center justify-center overflow-hidden select-none'
          : 'relative w-full aspect-square bg-[#05080D] rounded-lg border border-slate-800/90 overflow-hidden select-none'
      }
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ touchAction: 'none' }}
        className={`w-full h-full block ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onWheel={handleWheel}
        onMouseLeave={() => onHoverProvince(null)}
      >
        <defs>
          <clipPath id={clipId}>
            {isEqualEarth ? (
              <path d={eeOvalPathD} />
            ) : (
              <circle cx={CX} cy={CY} r={MAP_RADIUS} />
            )}
          </clipPath>
        </defs>

        {/* Map Backdrop */}
        {isEqualEarth ? (
          <path d={eeOvalPathD} fill="#060B12" />
        ) : (
          <circle cx={CX} cy={CY} r={MAP_RADIUS} fill="#060B12" />
        )}

        {/* Clipped Projection Content */}
        <g clipPath={`url(#${clipId})`}>
          {/* Latitude / Longitude Cartographic Graticule */}
          <g fill="none" stroke="#94A3B8" strokeOpacity={0.14} strokeWidth={0.85}>
            {graticulePaths.map((d, i) => (
              <path key={`grat-${i}`} d={d} />
            ))}
          </g>

          {/* Concentric Angular Range Rings (Azimuthal mode only) */}
          {rangeRingsDeg.map((deg) => (
            <circle
              key={`ring-${deg}`}
              cx={CX}
              cy={CY}
              r={(deg / fovDeg) * MAP_RADIUS}
              fill="none"
              stroke="#64748B"
              strokeOpacity={0.22}
              strokeDasharray="3 4"
              strokeWidth={0.85}
            />
          ))}

          {/* Overlaid Translucent Layer Plates (Ocean -> Caves -> Surface) */}
          {visibleLayers.map((lid) => {
            const list = projectedByLayer[lid];
            const isAboveFocus = layerMode === 'all' && LAYER_RANK[lid] > activeRank;
            const basePlateOpacity =
              layerMode !== 'all'
                ? 1.0
                : isAboveFocus
                ? 0.28
                : lid === 'surface'
                ? 0.86
                : lid === 'caves'
                ? 0.88
                : 1.0;
            const lineFade = layerMode === 'all' && isAboveFocus ? 0.36 : 1.0;

            return (
              <g key={`vis-${lid}`}>
                {list.map(({ pv, pathD, centroid2D, inViewport }) => {
                  const isSelected = pv.province.id === selectedProvinceId;
                  const isHovered = pv.province.id === hoveredProvinceId;
                  const isSupSource = pv.province.id === supportSourceProvinceId;
                  const isTarget = highlightedTargetIds.has(pv.province.id);
                  const isFocusGroup =
                    !selectedProvinceId ||
                    isSelected ||
                    adjacentToSelected.has(pv.province.id) ||
                    isTarget ||
                    isSupSource;

                  let fillHex = pv.fogged ? FOG_TERRAIN_HEX : TERRAIN_COLORS[pv.province.terrain];
                  const owner = pv.ownerPowerId ? powerById.get(pv.ownerPowerId) : undefined;
                  if (owner && !pv.fogged) {
                    fillHex = lerpHexColor(fillHex, owner.color, 0.26);
                  }

                  let fillOp = basePlateOpacity;
                  if (layerMode !== 'all' || lid === 'ocean') {
                    fillOp = 1.0;
                    if (selectedProvinceId && !isFocusGroup && !isHovered) {
                      fillHex = lerpHexColor(fillHex, '#04070B', 0.36);
                    }
                  } else if (isSelected) {
                    fillOp = basePlateOpacity * 0.50;
                  } else if (isHovered) {
                    fillOp = Math.min(0.98, basePlateOpacity * 1.12);
                  } else if (selectedProvinceId) {
                    fillOp = isFocusGroup
                      ? Math.min(0.96, basePlateOpacity * 1.08)
                      : basePlateOpacity * 0.62;
                  }

                  let strokeHex = pv.fogged
                    ? FOG_BORDER_HEX
                    : owner
                    ? owner.accentColor
                    : lid === 'surface'
                    ? '#64748B'
                    : lid === 'caves'
                    ? '#475569'
                    : '#334155';
                  let strokeW = 1.0 * visualScale;
                  let strokeOp = (isFocusGroup || isHovered ? 0.9 : 0.32) * lineFade;

                  if (isSelected) {
                    strokeHex = '#FFFFFF';
                    strokeW = 2.4 * visualScale;
                    strokeOp = 0.98 * lineFade;
                  } else if (isSupSource) {
                    strokeHex = '#34D399';
                    strokeW = 2.2 * visualScale;
                    strokeOp = 0.98 * lineFade;
                  } else if (isHovered) {
                    strokeHex = isTarget ? '#FCD34D' : '#7DD3FC';
                    strokeW = 2.0 * visualScale;
                    strokeOp = 0.98 * lineFade;
                  } else if (isTarget) {
                    strokeHex = '#F59E0B';
                    strokeW = 1.85 * visualScale;
                    strokeOp = 0.92 * lineFade;
                  } else if (selectedProvinceId && adjacentToSelected.has(pv.province.id)) {
                    strokeHex = '#38BDF8';
                    strokeW = 1.45 * visualScale;
                    strokeOp = 0.72 * lineFade;
                  }

                  return (
                    <g key={pv.province.id} pointerEvents="none">
                      <path
                        d={pathD}
                        fill={fillHex}
                        fillOpacity={fillOp}
                        stroke={strokeHex}
                        strokeWidth={strokeW}
                        strokeOpacity={strokeOp}
                        strokeLinejoin="round"
                      />
                      {pv.province.isSupplyCenter && inViewport && (
                        <circle
                          cx={centroid2D.x}
                          cy={centroid2D.y + 8 * visualScale}
                          r={3.2 * visualScale}
                          fill={owner && !pv.fogged ? owner.color : '#FFFFFF'}
                          fillOpacity={(isFocusGroup || isHovered ? 0.96 : 0.32) * lineFade}
                          stroke="#05070B"
                          strokeWidth={0.9 * visualScale}
                          strokeOpacity={lineFade}
                        />
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}

          {/* Vertical Tunnels centered in the overlap of connected provinces */}
          {visibleTunnels.length > 0 && (
            <g pointerEvents="none">
              {visibleTunnels.map((t) => {
                const { pt, inView } = projectPoint2D(t.anchorDirection);
                if (!inView) return null;
                const isSurfaceTunnel = t.fromLayer === 'surface' || t.toLayer === 'surface';
                const tunnelColor = isSurfaceTunnel ? '#FBBF24' : '#22D3EE';
                return (
                  <g key={t.id} opacity={0.95}>
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={5.8 * visualScale}
                      fill="#070B10"
                      fillOpacity={0.92}
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={4.6 * visualScale}
                      fill="none"
                      stroke={tunnelColor}
                      strokeWidth={1.6 * visualScale}
                    />
                    <circle cx={pt.x} cy={pt.y} r={2.1 * visualScale} fill={tunnelColor} />
                  </g>
                );
              })}
            </g>
          )}

          {/* Units & Dislodged Units */}
          <g pointerEvents="none">
            {(() => {
              const pingSet = new Set(
                showPingAlerts ? pingRevealedProvinceIds ?? viewState.pingRevealedProvinceIds ?? [] : []
              );
              return (
                <>
                  {visibleLayers.map((lid) => {
                    const isAboveFocus = layerMode === 'all' && LAYER_RANK[lid] > activeRank;
                    const unitOp = isAboveFocus ? 0.35 : 0.98;
                    return projectedByLayer[lid].map(({ pv, centroid2D }) => {
                      if (pv.fogged) return null;
                      if (
                        !isEqualEarth &&
                        angularDistance(pv.province.centroid, cameraBasis.dir) > ANGULAR_RADIUS_RAD
                      ) {
                        return null;
                      }
                      const unitsHere = unitByProvId.get(pv.province.id) ?? [];
                      return unitsHere.map((u, idx) => {
                        const power = powerById.get(u.powerId);
                        if (!power) return null;
                        return (
                          <UnitGlyph
                            key={u.id}
                            x={centroid2D.x + idx * 9 * visualScale}
                            y={centroid2D.y - 3 * visualScale}
                            scale={visualScale}
                            unitType={u.type}
                            color={power.color}
                            powerCode={power.code}
                            isSelected={selectedUnitId === u.id}
                            isPingRevealed={pingSet.has(pv.province.id)}
                            opacity={unitOp}
                          />
                        );
                      });
                    });
                  })}

                  {(viewState.dislodgedUnits ?? []).map((d) => {
                    const pv = provViewById.get(d.dislodgedFromProvinceId);
                    if (!pv || pv.fogged || hiddenProvinceIds.has(pv.province.id)) return null;
                    if (layerMode !== 'all' && pv.province.layer !== layerMode) return null;
                    const { pt, inView } = projectPoint2D(pv.province.centroid);
                    if (!inView) return null;
                    const power = powerById.get(d.unit.powerId);
                    if (!power) return null;
                    const isAboveFocus =
                      layerMode === 'all' && LAYER_RANK[pv.province.layer] > activeRank;
                    return (
                      <UnitGlyph
                        key={`disl-${d.unit.id}`}
                        x={pt.x + 11 * visualScale}
                        y={pt.y + 6 * visualScale}
                        scale={visualScale}
                        unitType={d.unit.type}
                        color={power.color}
                        powerCode={power.code}
                        isSelected={selectedUnitId === d.unit.id}
                        isDislodged
                        isPingRevealed={pingSet.has(pv.province.id)}
                        opacity={isAboveFocus ? 0.35 : 0.98}
                      />
                    );
                  })}
                </>
              );
            })()}
          </g>

          {/* Province Abbreviation Labels on Active Depth Layer */}
          <g pointerEvents="none">
            {projectedByLayer[activeLabelLayer].map(({ pv, centroid2D, inViewport }) => {
              if (!inViewport) return null;
              const isSelected = pv.province.id === selectedProvinceId;
              const isHovered = pv.province.id === hoveredProvinceId;
              const isTarget = highlightedTargetIds.has(pv.province.id);
              const isFocusGroup =
                !selectedProvinceId ||
                isSelected ||
                adjacentToSelected.has(pv.province.id) ||
                isTarget ||
                pv.province.id === supportSourceProvinceId;
              const hasUnit = !pv.fogged && (unitByProvId.get(pv.province.id)?.length ?? 0) > 0;
              const yOffset = (hasUnit ? -17 : pv.province.isSupplyCenter ? -5 : 1) * visualScale;
              const labelOp =
                isSelected || isHovered
                  ? 0.98
                  : selectedProvinceId && !isFocusGroup
                  ? 0.34
                  : pv.fogged
                  ? 0.62
                  : 0.88;

              return (
                <text
                  key={`lbl-${pv.province.id}`}
                  x={centroid2D.x}
                  y={centroid2D.y + yOffset}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill={isSelected ? '#FFFFFF' : isTarget ? '#FDE68A' : '#E2E8F0'}
                  fillOpacity={labelOp}
                  stroke="#05070B"
                  strokeWidth={2.6 * visualScale}
                  paintOrder="stroke"
                  fontSize={(isSelected || isHovered ? 10 : 9) * visualScale}
                  fontWeight={700}
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  {pv.province.code}
                </text>
              );
            })}
          </g>

          {/* Order Arrows, Support Dashed Arcs, Holds & Guides */}
          <g pointerEvents="none">
            {orderVisuals.orderSegments.map((seg) => {
              const op = seg.isPlaceholder ? 0.3 : seg.isGhost ? 0.62 : 0.98;
              if (seg.kind === 'hold' && seg.ringPt) {
                return (
                  <g key={seg.key} opacity={op}>
                    <circle
                      cx={seg.ringPt.x}
                      cy={seg.ringPt.y - 3 * visualScale}
                      r={seg.ringRadius ?? 13.5 * visualScale}
                      fill="none"
                      stroke={seg.outlineHex}
                      strokeWidth={5.4 * visualScale}
                    />
                    <circle
                      cx={seg.ringPt.x}
                      cy={seg.ringPt.y - 3 * visualScale}
                      r={seg.ringRadius ?? 13.5 * visualScale}
                      fill="none"
                      stroke={ORDER_CORE_HEX}
                      strokeWidth={2.2 * visualScale}
                    />
                  </g>
                );
              }
              if (seg.kind === 'convoy' && seg.ringPt) {
                const cx = seg.ringPt.x;
                const cy = seg.ringPt.y - 2 * visualScale;
                const r = seg.ringRadius ?? 17 * visualScale;
                const triPts = `${cx},${cy - r} ${cx + r * 0.866},${cy + r * 0.5} ${cx - r * 0.866},${cy + r * 0.5}`;
                return (
                  <g key={seg.key} opacity={op}>
                    <polygon
                      points={triPts}
                      fill="none"
                      stroke={seg.outlineHex}
                      strokeWidth={5.4 * visualScale}
                      strokeLinejoin="round"
                    />
                    <polygon
                      points={triPts}
                      fill="none"
                      stroke={ORDER_CORE_HEX}
                      strokeWidth={2.2 * visualScale}
                      strokeLinejoin="round"
                    />
                  </g>
                );
              }
              if (seg.kind === 'ping' && seg.ringPt) {
                const rInner = (seg.ringRadius ?? 15 * visualScale) * 0.88;
                const rOuter = (seg.ringRadius ?? 15 * visualScale) * 1.28;
                return (
                  <g key={seg.key} opacity={op}>
                    <circle
                      cx={seg.ringPt.x}
                      cy={seg.ringPt.y - 3 * visualScale}
                      r={rInner}
                      fill="none"
                      stroke={seg.outlineHex}
                      strokeWidth={3.6 * visualScale}
                    />
                    <circle
                      cx={seg.ringPt.x}
                      cy={seg.ringPt.y - 3 * visualScale}
                      r={rInner}
                      fill="none"
                      stroke={ORDER_CORE_HEX}
                      strokeWidth={1.4 * visualScale}
                    />
                    <circle
                      cx={seg.ringPt.x}
                      cy={seg.ringPt.y - 3 * visualScale}
                      r={rOuter}
                      fill="none"
                      stroke={seg.outlineHex}
                      strokeWidth={2.4 * visualScale}
                      strokeDasharray={`${4 * visualScale} ${3 * visualScale}`}
                    />
                  </g>
                );
              }
              if (seg.kind === 'bore') {
                return (
                  <g key={seg.key} opacity={op}>
                    {seg.pathD && (
                      <>
                        <path
                          d={seg.pathD}
                          fill="none"
                          stroke={seg.outlineHex}
                          strokeWidth={4.8 * visualScale}
                          strokeDasharray={`${4 * visualScale} ${3 * visualScale}`}
                          strokeLinecap="round"
                        />
                        <path
                          d={seg.pathD}
                          fill="none"
                          stroke={ORDER_CORE_HEX}
                          strokeWidth={1.9 * visualScale}
                          strokeDasharray={`${4 * visualScale} ${3 * visualScale}`}
                          strokeLinecap="round"
                        />
                      </>
                    )}
                    {seg.ringPt && (
                      <circle
                        cx={seg.ringPt.x}
                        cy={seg.ringPt.y}
                        r={seg.ringRadius ?? 11 * visualScale}
                        fill="none"
                        stroke={seg.outlineHex}
                        strokeWidth={3.2 * visualScale}
                      />
                    )}
                  </g>
                );
              }
              if (seg.kind === 'disband' && seg.ringPt) {
                return (
                  <circle
                    key={seg.key}
                    cx={seg.ringPt.x}
                    cy={seg.ringPt.y}
                    r={seg.ringRadius ?? 14.5 * visualScale}
                    fill="none"
                    stroke="#F87171"
                    strokeWidth={2.4 * visualScale}
                    strokeDasharray="4 3"
                  />
                );
              }
              if (seg.kind === 'support' && seg.pathD) {
                return (
                  <g key={seg.key} opacity={op}>
                    <path
                      d={seg.pathD}
                      fill="none"
                      stroke={seg.outlineHex}
                      strokeWidth={5.4 * visualScale}
                      strokeDasharray={`${6 * visualScale} ${4 * visualScale}`}
                      strokeLinecap="round"
                    />
                    <path
                      d={seg.pathD}
                      fill="none"
                      stroke={ORDER_CORE_HEX}
                      strokeWidth={2.2 * visualScale}
                      strokeDasharray={`${6 * visualScale} ${4 * visualScale}`}
                      strokeLinecap="round"
                    />
                  </g>
                );
              }
              if (seg.kind === 'move' && seg.pathD) {
                return (
                  <g key={seg.key} opacity={op}>
                    <path
                      d={seg.pathD}
                      fill="none"
                      stroke={seg.outlineHex}
                      strokeWidth={5.8 * visualScale}
                      strokeLinecap="round"
                    />
                    <path
                      d={seg.pathD}
                      fill="none"
                      stroke={ORDER_CORE_HEX}
                      strokeWidth={2.5 * visualScale}
                      strokeLinecap="round"
                    />
                    {seg.arrowPoints && (
                      <>
                        <polygon
                          points={seg.arrowPoints}
                          fill={seg.outlineHex}
                          stroke={seg.outlineHex}
                          strokeWidth={3.4 * visualScale}
                          strokeLinejoin="round"
                        />
                        <polygon
                          points={seg.arrowPoints}
                          fill={ORDER_CORE_HEX}
                          stroke={ORDER_CORE_HEX}
                          strokeWidth={0.6 * visualScale}
                          strokeLinejoin="round"
                        />
                      </>
                    )}
                  </g>
                );
              }
              return null;
            })}

            {orderVisuals.guides.map((g) => (
              <g key={g.key} opacity={0.82}>
                <path
                  d={g.pathD}
                  fill="none"
                  stroke={g.color}
                  strokeWidth={2 * visualScale}
                  strokeDasharray="4 3"
                />
                <circle
                  cx={g.ringPt.x}
                  cy={g.ringPt.y - 3 * visualScale}
                  r={14 * visualScale}
                  fill="none"
                  stroke={g.color}
                  strokeWidth={2 * visualScale}
                />
              </g>
            ))}

            {/* Quiet 3D camera crosshair indicator in Equal Earth mode */}
            {globeTargetPt2D && (
              <g
                transform={`translate(${globeTargetPt2D.x.toFixed(1)}, ${globeTargetPt2D.y.toFixed(1)})`}
                opacity={0.45}
              >
                <line x1={-6} y1={0} x2={6} y2={0} stroke="#38BDF8" strokeWidth={1.1} />
                <line x1={0} y1={-6} x2={0} y2={6} stroke="#38BDF8" strokeWidth={1.1} />
                <circle cx={0} cy={0} r={3.5} fill="none" stroke="#38BDF8" strokeWidth={1} />
              </g>
            )}
          </g>

          {/* Interactive Click / Hover Target Layer matching Globe Layer Depth Priority */}
          {visibleLayers
            .filter((lid) => (layerMode === 'all' ? LAYER_RANK[lid] <= activeRank : lid === layerMode))
            .map((lid) => (
              <g key={`hit-${lid}`}>
                {projectedByLayer[lid].map(({ pv, pathD }) => (
                  <path
                    key={`hit-${pv.province.id}`}
                    d={pathD}
                    fill="transparent"
                    className={isDragging ? 'cursor-grabbing' : 'cursor-pointer'}
                    onMouseEnter={() => {
                      if (!isDragging) onHoverProvince(pv);
                    }}
                    onMouseLeave={() => onHoverProvince(null)}
                    onContextMenu={(e) => e.preventDefault()}
                    onMouseUp={(e) => {
                      if (e.button === 2 && !suppressNextClickRef.current) {
                        e.preventDefault();
                        onSelectProvince(pv.province.id, {
                          button: 2,
                          shiftKey: e.shiftKey,
                          ctrlKey: e.ctrlKey || e.metaKey,
                        });
                      }
                    }}
                    onClick={(e) => {
                      if (suppressNextClickRef.current) {
                        suppressNextClickRef.current = false;
                        return;
                      }
                      onSelectProvince(pv.province.id, {
                        button: 0,
                        shiftKey: e.shiftKey,
                        ctrlKey: e.ctrlKey || e.metaKey,
                      });
                    }}
                  />
                ))}
              </g>
            ))}
        </g>

        {/* Perimeter Bezel & Labels */}
        {isEqualEarth ? (
          <path d={eeOvalPathD} fill="none" stroke="#334155" strokeWidth={1.5} />
        ) : (
          <>
            <circle cx={CX} cy={CY} r={MAP_RADIUS} fill="none" stroke="#334155" strokeWidth={1.5} />
            {[
              { label: 'N', x: CX, y: CY - MAP_RADIUS - (isFullscreen ? 14 : 11) },
              { label: 'S', x: CX, y: CY + MAP_RADIUS + (isFullscreen ? 15 : 12) },
              { label: 'E', x: CX + MAP_RADIUS + (isFullscreen ? 14 : 11), y: CY + 1 },
              { label: 'W', x: CX - MAP_RADIUS - (isFullscreen ? 14 : 11), y: CY + 1 },
            ].map((tick) => (
              <text
                key={tick.label}
                x={tick.x}
                y={tick.y}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#64748B"
                fontSize={isFullscreen ? 12 : 9}
                fontWeight={600}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {tick.label}
              </text>
            ))}
            {rangeRingsDeg.map((deg) => (
              <text
                key={`ring-lbl-${deg}`}
                x={CX + 5}
                y={CY - (deg / fovDeg) * MAP_RADIUS + (isFullscreen ? 13 : 9)}
                fill="#64748B"
                fillOpacity={0.65}
                fontSize={isFullscreen ? 10 : 7.5}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {deg}°
              </text>
            ))}
            <text
              x={CX + 5}
              y={CY - MAP_RADIUS + (isFullscreen ? 15 : 11)}
              fill="#94A3B8"
              fillOpacity={0.75}
              fontSize={isFullscreen ? 10.5 : 7.5}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              {Math.round(fovDeg)}°
            </text>
          </>
        )}
      </svg>
    </div>
  );
}
