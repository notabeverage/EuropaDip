import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  CameraBasis,
  LayerId,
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
  Vec3Tuple,
} from '../shared/types.ts';
import { computeOverlapAnchorDirection } from '../shared/europaMap.ts';
import { clampPolarDir } from '../shared/mapProjections.ts';
import {
  findAnyConvoyPath,
  findLivePreviewConvoyPath,
  findLivePreviewConvoyPathForRoute,
  orderVisibleConvoyWaypoints,
} from '../shared/rules.ts';
import { createUnitModelGroup } from '../three/unitModels.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createBoldBorderTubeGeometry,
  createHexagonRingGeometry,
  createSphericalShellCellGeometry,
  createSphericalShellWireframeGeometry,
  createTriangleRingGeometry,
} from '../three/voronoiGeometry.ts';

export type LayerViewMode = 'all' | LayerId;

export interface ProvinceClickModifiers {
  button: number;
  shiftKey: boolean;
  ctrlKey?: boolean;
}

interface EuropaGlobeProps {
  viewState: TheatreViewState;
  layerMode: LayerViewMode;
  hoverDepthLayer: LayerId;
  showTunnels: boolean;
  hiddenProvinceIds: Set<string>;
  selectedProvinceId: string | null;
  selectedUnitId: string | null;
  supportSourceProvinceId: string | null;
  convoyArmyProvinceId?: string | null;
  externalHoveredProvinceId: string | null;
  highlightedTargetIds: Set<string>;
  previewOrder: Order | null;
  hideLiveOrders?: boolean;
  showPingAlerts?: boolean;
  pingRevealedProvinceIds?: string[];
  historicalOrders?: ResolvedOrderRecord[];
  historicalRetreats?: ResolvedRetreatRecord[];
  cameraResetTrigger: number;
  focusProvinceTrigger: { provinceId: string; seq: number; useDefaultZoom?: boolean } | null;
  externalCameraDir?: { dir: Vec3Tuple; seq: number; instant?: boolean } | null;
  onCameraDirectionChange?: (dir: Vec3Tuple) => void;
  onCameraBasisChange?: (basis: CameraBasis) => void;
  onSelectProvince: (provinceId: string | null, modifiers: ProvinceClickModifiers) => void;
  onHoverProvince: (province: TheatreProvinceView | null, screenPos?: { x: number; y: number }) => void;
  /** Small docked locator view: hides unit tags and province labels. */
  inset?: boolean;
}

const TERRAIN_COLORS: Record<TerrainType, string> = {
  'ice-land': '#1A2636',
  'dry-cavern': '#131C28',
  'flooded-cavern': '#0B2B3A',
  'abyssal-ocean': '#061322',
};

const LAYER_RANK: Record<LayerId, number> = {
  ocean: 0,
  caves: 1,
  surface: 2,
};

const FOG_TERRAIN_COLOR = new THREE.Color('#020305');
const FOCUS_DIM_COLOR = new THREE.Color('#04070B');
const FOG_BORDER_COLOR = new THREE.Color('#E2E8F0');
const ORDER_CORE_COLOR = '#05070B';
const ORDER_OUTLINE_COLOR = '#E2E8F0';

const _upVec = new THREE.Vector3(0, 1, 0);
const _dirVec = new THREE.Vector3();
const _curDir = new THREE.Vector3();
const _goalDir = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _targetCamPos = new THREE.Vector3();
const DEFAULT_CAMERA_POS = new THREE.Vector3(0, 4.4, 11.8);

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function disposeObjectSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).geometry) {
      (obj as THREE.Mesh).geometry.dispose();
    }
    const mat = (obj as THREE.Mesh).material;
    if (mat) {
      if (Array.isArray(mat)) {
        mat.forEach((m) => {
          const anyMat = m as THREE.MeshStandardMaterial & { map?: THREE.Texture | null };
          anyMat.map?.dispose();
          m.dispose();
        });
      } else {
        const anyMat = mat as THREE.MeshStandardMaterial & { map?: THREE.Texture | null };
        anyMat.map?.dispose();
        mat.dispose();
      }
    }
  });
}

function slerpDirection(uA: THREE.Vector3, uB: THREE.Vector3, t: number): THREE.Vector3 {
  const dot = THREE.MathUtils.clamp(uA.dot(uB), -1, 1);
  const omega = Math.acos(dot);
  if (omega < 1e-4) {
    return uA.clone().lerp(uB, t).normalize();
  }
  const sinOmega = Math.sin(omega);
  const wA = Math.sin((1 - t) * omega) / sinOmega;
  const wB = Math.sin(t * omega) / sinOmega;
  return new THREE.Vector3(
    uA.x * wA + uB.x * wB,
    uA.y * wA + uB.y * wB,
    uA.z * wA + uB.z * wB
  ).normalize();
}

function trimCurvePointsShortOfTarget(
  pts: THREE.Vector3[],
  targetPt: THREE.Vector3,
  pullbackDist = 0.28
): THREE.Vector3[] {
  if (pts.length < 3) return pts;
  const minKeepCount = Math.max(3, Math.floor(pts.length * 0.35));
  const out: THREE.Vector3[] = [];

  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const dist = pt.distanceTo(targetPt);
    if (i >= minKeepCount && dist <= pullbackDist) {
      const prev = pts[i - 1];
      const prevDist = prev.distanceTo(targetPt);
      if (prevDist > pullbackDist) {
        const alpha = (prevDist - pullbackDist) / Math.max(1e-5, prevDist - dist);
        out.push(prev.clone().lerp(pt, THREE.MathUtils.clamp(alpha, 0, 1)));
      }
      break;
    }
    out.push(pt);
  }

  if (out.length < 2) {
    return pts.slice(0, Math.max(2, minKeepCount));
  }
  return out;
}

/**
 * Picks an off-center unit direction inside a spherical Voronoi cell that maximizes clearance
 * from both the centroid (where units anchor) and any incident vertical tunnel shafts.
 */
function computeOffCenterScDirection(
  prov: ProvinceDef,
  incidentTunnelDirs: THREE.Vector3[]
): THREE.Vector3 {
  const centroidDir = new THREE.Vector3(
    prov.centroid.x,
    prov.centroid.y,
    prov.centroid.z
  ).normalize();

  if (prov.polygon.length === 0) return centroidDir;

  const avoidDirs = [centroidDir, ...incidentTunnelDirs];
  const candidates: THREE.Vector3[] = [];

  for (let i = 0; i < prov.polygon.length; i++) {
    const vA = prov.polygon[i];
    const vB = prov.polygon[(i + 1) % prov.polygon.length];
    const vertDir = new THREE.Vector3(vA.x, vA.y, vA.z).normalize();
    const midDir = new THREE.Vector3(
      vA.x + vB.x,
      vA.y + vB.y,
      vA.z + vB.z
    ).normalize();
    candidates.push(centroidDir.clone().lerp(vertDir, 0.44).normalize());
    candidates.push(centroidDir.clone().lerp(midDir, 0.48).normalize());
  }

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const cand of candidates) {
    let minClearance = Infinity;
    for (let idx = 0; idx < avoidDirs.length; idx++) {
      const dist = cand.angleTo(avoidDirs[idx]) * (idx === 0 ? 1.0 : 1.15);
      if (dist < minClearance) minClearance = dist;
    }
    if (minClearance > bestScore) {
      bestScore = minClearance;
      best = cand;
    }
  }

  return best;
}

/**
 * Picks an off-center unit direction inside a Voronoi cell for the province name label,
 * maximizing angular clearance from units (centroid), SC octahedra, and tunnel shafts.
 */
function computeOffCenterLabelDirection(
  prov: ProvinceDef,
  avoidDirs: THREE.Vector3[]
): THREE.Vector3 {
  const centroidDir = new THREE.Vector3(
    prov.centroid.x,
    prov.centroid.y,
    prov.centroid.z
  ).normalize();

  if (prov.polygon.length === 0) return centroidDir;

  const candidates: THREE.Vector3[] = [];
  for (let i = 0; i < prov.polygon.length; i++) {
    const vA = prov.polygon[i];
    const vB = prov.polygon[(i + 1) % prov.polygon.length];
    const vertDir = new THREE.Vector3(vA.x, vA.y, vA.z).normalize();
    const midDir = new THREE.Vector3(
      vA.x + vB.x,
      vA.y + vB.y,
      vA.z + vB.z
    ).normalize();
    candidates.push(centroidDir.clone().lerp(vertDir, 0.38).normalize());
    candidates.push(centroidDir.clone().lerp(midDir, 0.42).normalize());
  }

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const cand of candidates) {
    let minClearance = Infinity;
    for (let idx = 0; idx < avoidDirs.length; idx++) {
      const weight = idx === 0 ? 1.15 : 1.05;
      const dist = cand.angleTo(avoidDirs[idx]) * weight;
      if (dist < minClearance) minClearance = dist;
    }
    if (minClearance > bestScore) {
      bestScore = minClearance;
      best = cand;
    }
  }

  return best;
}

function createProvinceLabelSprite(code: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = '800 54px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(4, 7, 11, 0.96)';
  ctx.lineWidth = 10;
  ctx.strokeText(code, 128, 48, 232);
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText(code, 128, 48, 232);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    opacity: 0.8,
    depthTest: true,
    depthWrite: false,
  });

  const sprite = new THREE.Sprite(mat);
  // Bottom-center anchor elevated above curved shells prevents ground clipping; sized comparable to unit tags
  sprite.center.set(0.5, 0.0);
  sprite.scale.set(0.49, 0.184, 1);
  return sprite;
}

function createPingAlertSprite(): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.beginPath();
  ctx.arc(48, 48, 34, 0, Math.PI * 2);
  ctx.fillStyle = '#DC2626';
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#05070B';
  ctx.stroke();

  ctx.font = '900 54px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('!', 48, 50);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    opacity: 0.98,
    depthTest: true,
    depthWrite: false,
  });

  const sprite = new THREE.Sprite(mat);
  sprite.name = 'ping-alert-badge';
  sprite.center.set(0.5, 0.0);
  sprite.scale.set(0.18, 0.18, 1);
  return sprite;
}

export function EuropaGlobe({
  viewState,
  layerMode,
  hoverDepthLayer,
  showTunnels,
  hiddenProvinceIds,
  selectedProvinceId,
  selectedUnitId,
  supportSourceProvinceId,
  convoyArmyProvinceId = null,
  externalHoveredProvinceId,
  highlightedTargetIds,
  previewOrder,
  hideLiveOrders = false,
  showPingAlerts = true,
  pingRevealedProvinceIds,
  historicalOrders,
  historicalRetreats,
  cameraResetTrigger,
  focusProvinceTrigger,
  externalCameraDir = null,
  onCameraDirectionChange,
  onCameraBasisChange,
  onSelectProvince,
  onHoverProvince,
  inset,
}: EuropaGlobeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const callbacksRef = useRef({
    onSelectProvince,
    onHoverProvince,
    onCameraDirectionChange,
    onCameraBasisChange,
  });
  callbacksRef.current = {
    onSelectProvince,
    onHoverProvince,
    onCameraDirectionChange,
    onCameraBasisChange,
  };

  const stateRef = useRef({
    viewState,
    layerMode,
    hoverDepthLayer,
    showTunnels,
    hiddenProvinceIds,
    selectedProvinceId,
    selectedUnitId,
    supportSourceProvinceId,
    convoyArmyProvinceId,
    externalHoveredProvinceId,
    highlightedTargetIds,
    previewOrder,
    hideLiveOrders,
    showPingAlerts,
    pingRevealedProvinceIds,
    historicalOrders,
    historicalRetreats,
    inset,
  });
  stateRef.current = {
    viewState,
    layerMode,
    hoverDepthLayer,
    showTunnels,
    hiddenProvinceIds,
    selectedProvinceId,
    selectedUnitId,
    supportSourceProvinceId,
    convoyArmyProvinceId,
    externalHoveredProvinceId,
    highlightedTargetIds,
    previewOrder,
    hideLiveOrders,
    showPingAlerts,
    pingRevealedProvinceIds,
    historicalOrders,
    historicalRetreats,
    inset,
  };

  const sceneApiRef = useRef<{
    syncVisualState: () => void;
    syncHoverOnly: () => void;
    syncPreviewOnly: () => void;
    focusOnProvince: (provinceId: string, useDefaultZoom?: boolean) => void;
    applyExternalDirection: (dir: Vec3Tuple, instant?: boolean) => void;
    resetCamera: () => void;
  } | null>(null);

  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareGl();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#04070B');
    scene.fog = new THREE.FogExp2(0x04070b, 0.012);

    const width = mount.clientWidth || window.innerWidth;
    const height = mount.clientHeight || window.innerHeight;

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 140);
    const fitDistance = (w: number, h: number) => {
      const radiusPx = stateRef.current.inset
        ? Math.min(w, h) * 0.45
        : Math.max(120, Math.min(h / 2 - 118, w / 2 - 16));
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const angle = Math.atan((radiusPx / (h / 2)) * tanHalfFov);
      const surfaceRadius = stateRef.current.viewState.map.layerShells.surface.outer;
      return THREE.MathUtils.clamp(surfaceRadius / Math.sin(angle), 4.9, 22);
    };
    let defaultDist = fitDistance(width, height);
    camera.position.copy(DEFAULT_CAMERA_POS).setLength(defaultDist);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    mount.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0xa5d8ff, 0x0b1018, 0.9);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1e0, 1.65);
    keyLight.position.set(9, 10, 9);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.95);
    rimLight.position.set(-9, -4, -8);
    scene.add(rimLight);

    // Deep-space starfield
    const starCount = 480;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 34 + ((i * 73) % 24);
      const theta = i * 2.39996;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / starCount);
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({ color: 0x64748b, size: 0.11, sizeAttenuation: true });
    const stars = new THREE.Points(starGeom, starMat);
    stars.frustumCulled = false;
    scene.add(stars);

    const map = stateRef.current.viewState.map;

    // Inner planetary silicate core touching bottom of the Subsurface Ocean
    const coreRadius = Math.max(0.8, map.layerShells.ocean.inner - 0.01);
    const coreGeom = new THREE.SphereGeometry(coreRadius, 40, 28);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0x0a0e14,
      roughness: 0.82,
      metalness: 0.25,
    });
    const innerCore = new THREE.Mesh(coreGeom, coreMat);
    scene.add(innerCore);

    const layerGroups: Record<LayerId, THREE.Group> = {
      ocean: new THREE.Group(),
      caves: new THREE.Group(),
      surface: new THREE.Group(),
    };
    scene.add(layerGroups.ocean, layerGroups.caves, layerGroups.surface);

    const boldBordersGroup = new THREE.Group();
    const hoverBorderGroup = new THREE.Group();
    const tunnelsGroup = new THREE.Group();
    const unitsGroup = new THREE.Group();
    const ordersGroup = new THREE.Group();
    const previewOrdersGroup = new THREE.Group();
    scene.add(
      boldBordersGroup,
      hoverBorderGroup,
      tunnelsGroup,
      unitsGroup,
      ordersGroup,
      previewOrdersGroup
    );

    const provinceEntries = new Map<
      string,
      {
        province: ProvinceDef;
        mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        border: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
        scMarker: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshStandardMaterial> | null;
        labelSprite: THREE.Sprite;
      }
    >();

    const tunnelDirsByProvince = new Map<string, THREE.Vector3[]>();
    for (const tun of map.tunnels) {
      const td = new THREE.Vector3(
        tun.anchorDirection.x,
        tun.anchorDirection.y,
        tun.anchorDirection.z
      ).normalize();
      const fromList = tunnelDirsByProvince.get(tun.fromProvinceId) ?? [];
      fromList.push(td);
      tunnelDirsByProvince.set(tun.fromProvinceId, fromList);

      const toList = tunnelDirsByProvince.get(tun.toProvinceId) ?? [];
      toList.push(td);
      tunnelDirsByProvince.set(tun.toProvinceId, toList);
    }

    const raycastMeshes: THREE.Object3D[] = [];

    for (const prov of map.provinces) {
      const shell = map.layerShells[prov.layer];
      const cellGeom = createSphericalShellCellGeometry(
        prov.polygon,
        prov.centroid,
        shell.inner,
        shell.outer,
        4
      );
      const cellMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(TERRAIN_COLORS[prov.terrain]),
        roughness: prov.layer === 'surface' ? 0.42 : 0.56,
        metalness: 0.12,
        transparent: true,
        opacity: 1,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });

      const mesh = new THREE.Mesh(cellGeom, cellMat);
      mesh.userData.provinceId = prov.id;
      mesh.userData.layerId = prov.layer;
      mesh.layers.enable(1);
      raycastMeshes.push(mesh);

      const borderGeom = createSphericalShellWireframeGeometry(
        prov.polygon,
        shell.inner,
        shell.outer,
        4
      );
      const borderMat = new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      const border = new THREE.LineSegments(borderGeom, borderMat);

      const tunnelDirs = tunnelDirsByProvince.get(prov.id) ?? [];
      let scDir: THREE.Vector3 | null = null;
      let scMarker: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshStandardMaterial> | null = null;
      if (prov.isSupplyCenter) {
        const scGeom = new THREE.OctahedronGeometry(0.088, 0);
        const scMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          emissive: 0xcbd5e1,
          emissiveIntensity: 0.45,
          roughness: 0.22,
          metalness: 0.45,
          transparent: true,
          opacity: 0.98,
          depthWrite: false,
        });
        scMarker = new THREE.Mesh(scGeom, scMat);
        scDir = computeOffCenterScDirection(prov, tunnelDirs);
        scMarker.position.copy(scDir).multiplyScalar(shell.outer + 0.058);
        scMarker.quaternion.setFromUnitVectors(_upVec, scDir);
        layerGroups[prov.layer].add(scMarker);
      }

      const centroidDir = new THREE.Vector3(
        prov.centroid.x,
        prov.centroid.y,
        prov.centroid.z
      ).normalize();
      const labelAvoidDirs = scDir
        ? [centroidDir, scDir, ...tunnelDirs]
        : [centroidDir, ...tunnelDirs];
      const labelDir = computeOffCenterLabelDirection(prov, labelAvoidDirs);
      const labelSprite = createProvinceLabelSprite(prov.code);
      labelSprite.position.copy(labelDir).multiplyScalar(shell.outer + 0.052);

      layerGroups[prov.layer].add(mesh, border, labelSprite);
      provinceEntries.set(prov.id, { province: prov, mesh, border, scMarker, labelSprite });
    }

    // Build Strictly Vertical (Radial) Tunnel Shafts dynamically when tunnels change (Bore/Fill)
    let tunnelEntries: Array<{
      fromLayer: LayerId;
      toLayer: LayerId;
      fromId: string;
      toId: string;
      group: THREE.Group;
      tubeMat: THREE.MeshStandardMaterial;
      collarMat: THREE.MeshBasicMaterial;
    }> = [];
    let lastTunnelsFingerprint = '';

    function rebuildTunnels(mapToRender: typeof map) {
      const fp = mapToRender.tunnels.map((t) => t.id).join('|');
      if (fp === lastTunnelsFingerprint && tunnelEntries.length === mapToRender.tunnels.length) {
        return;
      }
      lastTunnelsFingerprint = fp;
      disposeObjectSubtree(tunnelsGroup);
      tunnelsGroup.clear();
      tunnelEntries = [];

      for (const tun of mapToRender.tunnels) {
        const fromShell = mapToRender.layerShells[tun.fromLayer];
        const toShell = mapToRender.layerShells[tun.toLayer];
        const upperOuter = Math.max(fromShell.outer, toShell.outer);
        const lowerMid =
          Math.min(fromShell.inner, toShell.inner) * 0.35 +
          Math.min(fromShell.outer, toShell.outer) * 0.65;

        const dir = new THREE.Vector3(
          tun.anchorDirection.x,
          tun.anchorDirection.y,
          tun.anchorDirection.z
        ).normalize();

        const pBottom = dir.clone().multiplyScalar(lowerMid);
        const pTop = dir.clone().multiplyScalar(upperOuter + 0.04);

        const isUpper = tun.fromLayer === 'surface' || tun.toLayer === 'surface';
        const shaftColor = isUpper ? 0xf59e0b : 0x06b6d4;
        const shaftEmissive = isUpper ? 0xb45309 : 0x0e7490;

        const shaftGroup = new THREE.Group();
        const curve = new THREE.LineCurve3(pBottom, pTop);
        const tubeGeom = new THREE.TubeGeometry(curve, 2, 0.022, 8, false);
        const tubeMat = new THREE.MeshStandardMaterial({
          color: shaftColor,
          emissive: shaftEmissive,
          emissiveIntensity: 0.85,
          transparent: true,
          opacity: 0.94,
          roughness: 0.2,
          metalness: 0.5,
        });
        const tubeMesh = new THREE.Mesh(tubeGeom, tubeMat);
        shaftGroup.add(tubeMesh);

        const collarGeom = new THREE.TorusGeometry(0.055, 0.011, 6, 18);
        const collarMat = new THREE.MeshBasicMaterial({
          color: shaftColor,
          transparent: true,
          opacity: 0.96,
        });

        const topCollar = new THREE.Mesh(collarGeom, collarMat);
        topCollar.position.copy(dir).multiplyScalar(upperOuter + 0.018);
        topCollar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);

        const lowerOuter = Math.min(fromShell.outer, toShell.outer);
        const lowCollar = new THREE.Mesh(collarGeom, collarMat);
        lowCollar.position.copy(dir).multiplyScalar(lowerOuter + 0.018);
        lowCollar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);

        shaftGroup.add(topCollar, lowCollar);
        tunnelsGroup.add(shaftGroup);

        tunnelEntries.push({
          fromLayer: tun.fromLayer,
          toLayer: tun.toLayer,
          fromId: tun.fromProvinceId,
          toId: tun.toProvinceId,
          group: shaftGroup,
          tubeMat,
          collarMat,
        });
      }
    }

    rebuildTunnels(map);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: null,
    };
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.rotateSpeed = 0.72;
    controls.zoomSpeed = 0.9;
    controls.minDistance = 4.9;
    controls.maxDistance = 22.0;
    controls.minPolarAngle = 0.02;
    controls.maxPolarAngle = Math.PI - 0.02;

    // Balanced All Layers opacity for depth readability without washed-out shells
    const currentLayerOpacity: Record<LayerId, number> = { ocean: 1.0, caves: 0.88, surface: 0.86 };
    const targetLayerOpacity: Record<LayerId, number> = { ocean: 1.0, caves: 0.88, surface: 0.86 };
    let pointerHoveredProvId: string | null = null;
    let cameraGoalActive = false;
    let cameraGoalDist = defaultDist;

    controls.addEventListener('start', () => {
      cameraGoalActive = false;
    });

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let lastTime = performance.now();

    function getActiveHoverId(): string | null {
      return stateRef.current.externalHoveredProvinceId ?? pointerHoveredProvId;
    }

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const _camDirFade = new THREE.Vector3();

    function applyLayerOpacityToMeshes() {
      const {
        viewState: vs,
        layerMode: lm,
        hoverDepthLayer: depthLayer,
        showTunnels: st,
        hiddenProvinceIds: hidden,
        selectedProvinceId: selProv,
        supportSourceProvinceId: supSrc,
        highlightedTargetIds: targets,
      } = stateRef.current;

      const activeHoverId = getActiveHoverId();
      const activeLabelLayer = lm === 'all' ? depthLayer : lm;
      const activeDepthRank = LAYER_RANK[activeLabelLayer];

      const adjacentToSelected = new Set<string>();
      if (selProv) {
        const selPv = vs.provinces.find((p) => p.province.id === selProv);
        if (selPv) {
          for (const nId of selPv.province.neighbors) adjacentToSelected.add(nId);
          for (const tId of selPv.province.tunnelsTo) adjacentToSelected.add(tId);
        }
      }

      (['ocean', 'caves', 'surface'] as LayerId[]).forEach((lid, idx) => {
        const op = currentLayerOpacity[lid];
        const visible = op > 0.015;
        layerGroups[lid].visible = visible;
        if (!visible) return;

        // Synchronized fade factor so wireframes, markers & labels fade smoothly with cell interiors
        const lineFade = THREE.MathUtils.clamp(op / 0.55, 0, 1);
        const isAboveActiveDepth = lm === 'all' && LAYER_RANK[lid] > activeDepthRank;

        for (const pv of vs.provinces) {
          if (pv.province.layer !== lid) continue;
          const entry = provinceEntries.get(pv.province.id);
          if (!entry) continue;

          const isHiddenByUser = hidden.has(pv.province.id);
          entry.mesh.visible = !isHiddenByUser;
          entry.border.visible = !isHiddenByUser;
          if (entry.scMarker) {
            // Never let outer-layer SC dots block or clutter inner layers when viewing deeper shells
            entry.scMarker.visible = !isHiddenByUser && !isAboveActiveDepth;
          }
          if (isHiddenByUser) {
            entry.labelSprite.visible = false;
            continue;
          }

          const isSelected = pv.province.id === selProv;
          const isHovered = pv.province.id === activeHoverId;
          const isSupSource = pv.province.id === supSrc;
          const isFocusGroup =
            !selProv ||
            isSelected ||
            adjacentToSelected.has(pv.province.id) ||
            targets.has(pv.province.id) ||
            isSupSource;

          let fillOp: number;
          if (lm !== 'all' || lid === 'ocean') {
            // Single isolated layer & innermost ocean floor stay solid opaque (dimming non-focus via color)
            fillOp = op;
          } else if (isSelected) {
            // X-ray transparent interior reveals connected underlying provinces cleanly
            fillOp = op * 0.50;
          } else if (isHovered) {
            fillOp = Math.min(0.98, op * 1.14);
          } else if (selProv) {
            fillOp = isFocusGroup ? Math.min(0.96, op * 1.08) : op * 0.62;
          } else {
            fillOp = op;
          }

          const mat = entry.mesh.material;
          const shouldBeTransparent = fillOp < 0.995;
          if (mat.transparent !== shouldBeTransparent) {
            mat.transparent = shouldBeTransparent;
            mat.needsUpdate = true;
          }
          mat.opacity = shouldBeTransparent ? fillOp : 1.0;
          mat.depthWrite = !shouldBeTransparent || (fillOp > 0.90 && !isSelected);
          entry.mesh.renderOrder = shouldBeTransparent ? idx * 2 + 1 : 0;

          const bMat = entry.border.material;
          const baseLineOp = isFocusGroup || isHovered ? (pv.fogged ? 0.92 : 0.95) : 0.22;
          bMat.opacity = baseLineOp * lineFade;
          entry.border.renderOrder = idx * 2 + 2;

          if (entry.scMarker) {
            entry.scMarker.renderOrder = idx * 2 + 2;
            entry.scMarker.material.opacity = (isFocusGroup || isHovered ? 1.0 : 0.25) * lineFade;
          }

          // Draw after this layer's cells but before any shell above, so outer shells tint it.
          entry.labelSprite.renderOrder = idx * 2 + 2;

          const showLabel = lid === activeLabelLayer && op > 0.03;
          entry.labelSprite.visible = showLabel;
          if (showLabel) {
            const baseLabelOp =
              isSelected || isHovered
                ? 0.96
                : selProv && !isFocusGroup
                ? 0.28
                : pv.fogged
                ? 0.56
                : 0.80;
            entry.labelSprite.material.opacity = baseLabelOp * lineFade;
          }
        }
      });

      // Synchronized fade for bold selection/neighbor borders
      for (const child of boldBordersGroup.children) {
        const mesh = child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
        const lid = mesh.userData.layerId as LayerId | undefined;
        if (!lid) continue;
        const op = currentLayerOpacity[lid];
        mesh.visible = op > 0.015;
        mesh.renderOrder = LAYER_RANK[lid] * 2 + 2;
        mesh.material.opacity = THREE.MathUtils.clamp(op / 0.5, 0, 1);
      }

      // Synchronized fade for hover border
      for (const child of hoverBorderGroup.children) {
        const mesh = child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
        const lid = mesh.userData.layerId as LayerId | undefined;
        if (!lid) continue;
        const op = currentLayerOpacity[lid];
        mesh.visible = op > 0.015;
        mesh.renderOrder = LAYER_RANK[lid] * 2 + 2;
        mesh.material.opacity = THREE.MathUtils.clamp(op / 0.45, 0, 1);
      }

      // Synchronized fade for vertical tunnels
      for (const te of tunnelEntries) {
        const hiddenEndpoint = hidden.has(te.fromId) || hidden.has(te.toId);
        const layerRelevant = lm === 'all' || lm === te.fromLayer || lm === te.toLayer;
        const opFactor = Math.max(
          currentLayerOpacity[te.fromLayer],
          currentLayerOpacity[te.toLayer]
        );
        const fade = THREE.MathUtils.clamp(opFactor / 0.55, 0, 1);
        te.group.visible = st && !hiddenEndpoint && layerRelevant && fade > 0.02;
        te.tubeMat.opacity = 0.94 * fade;
        te.collarMat.opacity = 0.96 * fade;
      }
    }

    // Province labels and SC markers are drawn after their own shell so they stay crisp on the near
    // side, which also means that shell never covers them on the far side. Fade them there by the
    // shell's opacity, matching how it tints units. Outer shells already tint them via renderOrder.
    // Must run after applyLayerOpacityToMeshes, which resets the base opacities.
    function applyInsetDeclutter() {
      const inset = Boolean(stateRef.current.inset);
      for (const group of [unitsGroup, ordersGroup, previewOrdersGroup]) {
        group.traverse((obj) => {
          if (obj.name === 'unit-badge') obj.visible = !inset;
        });
      }
      // Restored by applyLayerOpacityToMeshes on the next frame once no longer inset
      if (inset) {
        for (const entry of provinceEntries.values()) entry.labelSprite.visible = false;
      }
    }

    // Implied arrows are translucent, so they draw after the shells. To stay occluded like other
    // orders, each fragment is dimmed by the opacity of every shell between it and the camera.
    const impliedUniforms = {
      uShellRadius: { value: new THREE.Vector3() },
      uShellOpacity: { value: new THREE.Vector3() },
    };

    function updateImpliedOrderUniforms() {
      const shells = stateRef.current.viewState.map.layerShells;
      impliedUniforms.uShellRadius.value.set(
        shells.ocean.outer,
        shells.caves.outer,
        shells.surface.outer
      );
      const op = currentLayerOpacity;
      impliedUniforms.uShellOpacity.value.set(op.ocean, op.caves, op.surface);
    }

    function createImpliedOrderMaterial(
      color: THREE.ColorRepresentation,
      opacity: number,
      side: THREE.Side
    ) {
      const mat = new THREE.MeshBasicMaterial({
        color,
        side,
        opacity,
        transparent: true,
        depthWrite: false,
      });
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, impliedUniforms);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
          .replace(
            '#include <project_vertex>',
            '#include <project_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
varying vec3 vWorldPos;
uniform vec3 uShellRadius;
uniform vec3 uShellOpacity;`
          )
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
vec3 ray = vWorldPos - cameraPosition;
float rayLen = length(ray);
float b = dot(cameraPosition, ray / rayLen);
for (int i = 0; i < 3; i++) {
  float r = uShellRadius[i];
  float disc = b * b - (dot(cameraPosition, cameraPosition) - r * r);
  if (disc > 0.0 && -b - sqrt(disc) < rayLen) diffuseColor.a *= 1.0 - uShellOpacity[i];
}`
          );
      };
      return mat;
    }

    function applyHorizonFade() {
      const vs = stateRef.current.viewState;
      const camDist = camera.position.length();
      _camDirFade.copy(camera.position).normalize();

      for (const entry of provinceEntries.values()) {
        const lid = entry.province.layer;
        if (!layerGroups[lid].visible) continue;
        const shellRadius = vs.map.layerShells[lid].outer;

        for (const item of [entry.labelSprite, entry.scMarker]) {
          if (!item || !item.visible) continue;
          const radius = item.position.length();
          const angle = Math.acos(
            THREE.MathUtils.clamp(item.position.dot(_camDirFade) / radius, -1, 1)
          );
          // Angle from the view axis at which the shell starts to block an item at this height
          const horizon =
            Math.acos(Math.min(1, shellRadius / camDist)) +
            Math.acos(Math.min(1, shellRadius / radius));
          const behind = THREE.MathUtils.smoothstep(angle, horizon - 0.07, horizon + 0.05);
          item.material.opacity *= 1 - behind * currentLayerOpacity[lid];
        }
      }
    }

    function updateHoverEmissiveAndBorder() {
      const {
        viewState: vs,
        layerMode: lm,
        hiddenProvinceIds: hidden,
        selectedProvinceId: selProv,
        supportSourceProvinceId: supSrc,
        highlightedTargetIds: targets,
      } = stateRef.current;

      const activeHoverId = getActiveHoverId();

      for (const pv of vs.provinces) {
        const entry = provinceEntries.get(pv.province.id);
        if (!entry) continue;
        const isSelected = selProv === pv.province.id;
        const isHovered = activeHoverId === pv.province.id;
        const isSupSource = supSrc === pv.province.id;

        if (isSelected) {
          entry.mesh.material.emissive.set('#0284C7');
          entry.mesh.material.emissiveIntensity = 0.25;
        } else if (isSupSource) {
          entry.mesh.material.emissive.set('#10B981');
          entry.mesh.material.emissiveIntensity = 0.36;
        } else if (isHovered) {
          entry.mesh.material.emissive.set(targets.has(pv.province.id) ? '#F59E0B' : '#38BDF8');
          entry.mesh.material.emissiveIntensity = 0.34;
        } else {
          entry.mesh.material.emissive.set('#000000');
          entry.mesh.material.emissiveIntensity = 0;
        }
      }

      disposeObjectSubtree(hoverBorderGroup);
      hoverBorderGroup.clear();

      if (activeHoverId && activeHoverId !== selProv && !hidden.has(activeHoverId)) {
        const pv = vs.provinces.find((p) => p.province.id === activeHoverId);
        if (pv && (lm === 'all' || pv.province.layer === lm)) {
          const rOuter = vs.map.layerShells[pv.province.layer].outer;
          const color =
            activeHoverId === supSrc
              ? 0x34d399
              : targets.has(activeHoverId)
              ? 0xfcd34d
              : 0x7dd3fc;
          const tubeGeom = createBoldBorderTubeGeometry(pv.province.polygon, rOuter, 0.015, 4);
          const tubeMat = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 1,
            depthWrite: false,
          });
          const mesh = new THREE.Mesh(tubeGeom, tubeMat);
          mesh.userData.layerId = pv.province.layer;
          hoverBorderGroup.add(mesh);
        }
      }

      applyLayerOpacityToMeshes();
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame((now) => {
        if (disposed) return;
        renderDirty = false;
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;

        let needsMore = false;

        (['ocean', 'caves', 'surface'] as LayerId[]).forEach((lid) => {
          const diff = Math.abs(currentLayerOpacity[lid] - targetLayerOpacity[lid]);
          if (diff > 0.004) {
            currentLayerOpacity[lid] = THREE.MathUtils.damp(
              currentLayerOpacity[lid],
              targetLayerOpacity[lid],
              10,
              dt
            );
            needsMore = true;
          } else {
            currentLayerOpacity[lid] = targetLayerOpacity[lid];
          }
        });
        applyLayerOpacityToMeshes();

        if (cameraGoalActive) {
          const distToGoal = camera.position.distanceTo(_targetCamPos);
          if (distToGoal > 0.03) {
            _curDir.copy(camera.position).normalize();
            _goalDir.copy(_targetCamPos).normalize();
            if (_curDir.dot(_goalDir) < -0.995) {
              _curDir.addScaledVector(_upVec, 0.02).normalize();
            }
            const alpha = 1 - Math.exp(-7 * dt);
            const nextDir = slerpDirection(_curDir, _goalDir, alpha);
            const nextLen = THREE.MathUtils.damp(camera.position.length(), cameraGoalDist, 7, dt);
            camera.position.copy(nextDir).multiplyScalar(nextLen);
            needsMore = true;
          } else {
            camera.position.copy(_targetCamPos);
            cameraGoalActive = false;
          }
        }

        const controlsChanged = controls.update();
        if (controlsChanged && controls.enableDamping) {
          needsMore = true;
        }

        applyHorizonFade();
        applyInsetDeclutter();
        updateImpliedOrderUniforms();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || needsMore) {
            requestRender();
          }
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    let suppressCamEmit = false;
    const lastEmittedCamDir = DEFAULT_CAMERA_POS.clone().normalize();
    const lastEmittedEast = new THREE.Vector3(1, 0, 0);
    const _emitTmpDir = new THREE.Vector3();
    const _emitTmpEast = new THREE.Vector3();
    const _emitTmpNorth = new THREE.Vector3();

    function maybeEmitCameraBasis(force = false) {
      if (suppressCamEmit) return;
      camera.updateMatrixWorld();
      _emitTmpDir.copy(camera.position).normalize();
      _emitTmpEast.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      _emitTmpNorth.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      if (
        force ||
        _emitTmpDir.distanceToSquared(lastEmittedCamDir) > 1e-6 ||
        _emitTmpEast.distanceToSquared(lastEmittedEast) > 1e-6
      ) {
        lastEmittedCamDir.copy(_emitTmpDir);
        lastEmittedEast.copy(_emitTmpEast);
        const dirTuple = { x: _emitTmpDir.x, y: _emitTmpDir.y, z: _emitTmpDir.z };
        callbacksRef.current.onCameraDirectionChange?.(dirTuple);
        callbacksRef.current.onCameraBasisChange?.({
          dir: dirTuple,
          east: { x: _emitTmpEast.x, y: _emitTmpEast.y, z: _emitTmpEast.z },
          north: { x: _emitTmpNorth.x, y: _emitTmpNorth.y, z: _emitTmpNorth.z },
        });
      }
    }

    controls.addEventListener('change', () => {
      maybeEmitCameraBasis();
      requestRender();
    });

    function rebuildDynamicUnitsAndOrders() {
      const {
        viewState: vs,
        layerMode: lm,
        hoverDepthLayer: depthLayer,
        hiddenProvinceIds: hidden,
        selectedProvinceId: selProv,
        supportSourceProvinceId: supSrc,
        highlightedTargetIds: targets,
        showPingAlerts: showPingAlertsFlag,
        pingRevealedProvinceIds: pingIdsProp,
      } = stateRef.current;

      rebuildTunnels(vs.map);

      const powerById = new Map<string, PowerDef>(vs.powers.map((p) => [p.id, p]));
      const provViewById = new Map(vs.provinces.map((pv) => [pv.province.id, pv]));
      const activePingSet = new Set<string>(
        showPingAlertsFlag !== false ? pingIdsProp ?? vs.pingRevealedProvinceIds ?? [] : []
      );

      const adjacentToSelected = new Set<string>();
      if (selProv) {
        const selPv = provViewById.get(selProv);
        if (selPv) {
          for (const nId of selPv.province.neighbors) adjacentToSelected.add(nId);
          for (const tId of selPv.province.tunnelsTo) adjacentToSelected.add(tId);
        }
      }

      if (lm === 'all') {
        const activeRank = LAYER_RANK[depthLayer];
        targetLayerOpacity.surface = LAYER_RANK.surface > activeRank ? 0.28 : 0.86;
        targetLayerOpacity.caves = LAYER_RANK.caves > activeRank ? 0.28 : 0.88;
        targetLayerOpacity.ocean = 1.0;
      } else {
        targetLayerOpacity.surface = lm === 'surface' ? 1.0 : 0;
        targetLayerOpacity.caves = lm === 'caves' ? 1.0 : 0;
        targetLayerOpacity.ocean = lm === 'ocean' ? 1.0 : 0;
      }

      if (isSoftwareGl) {
        currentLayerOpacity.surface = targetLayerOpacity.surface;
        currentLayerOpacity.caves = targetLayerOpacity.caves;
        currentLayerOpacity.ocean = targetLayerOpacity.ocean;
      }

      // Color each province darker for strong contrast against units, tunnels & white neutral SCs
      for (const pv of vs.provinces) {
        const entry = provinceEntries.get(pv.province.id);
        if (!entry) continue;

        const baseColor = new THREE.Color(TERRAIN_COLORS[pv.province.terrain]);
        const owner = pv.ownerPowerId ? powerById.get(pv.ownerPowerId) : undefined;
        if (owner && !pv.fogged) {
          baseColor.lerp(new THREE.Color(owner.color), 0.26);
        }

        if (pv.fogged) {
          baseColor.copy(FOG_TERRAIN_COLOR);
        }

        if (
          selProv &&
          (lm !== 'all' || pv.province.layer === 'ocean') &&
          pv.province.id !== selProv &&
          pv.province.id !== supSrc &&
          !adjacentToSelected.has(pv.province.id) &&
          !targets.has(pv.province.id)
        ) {
          baseColor.lerp(FOCUS_DIM_COLOR, 0.35);
        }

        if (pv.fogged) {
          entry.border.material.color.copy(FOG_BORDER_COLOR);
        } else if (owner) {
          entry.border.material.color.set(owner.accentColor);
        } else {
          entry.border.material.color.set(
            pv.province.layer === 'surface'
              ? '#64748B'
              : pv.province.layer === 'caves'
              ? '#475569'
              : '#334155'
          );
        }

        entry.mesh.material.color.copy(baseColor);

        if (entry.scMarker) {
          if (owner && !pv.fogged) {
            entry.scMarker.material.color.set(owner.color);
            entry.scMarker.material.emissive.set(owner.color);
            entry.scMarker.material.emissiveIntensity = 0.45;
          } else {
            // Unowned (and fogged) supply centers render pure neutral white for crisp contrast
            entry.scMarker.material.color.set('#FFFFFF');
            entry.scMarker.material.emissive.set('#CBD5E1');
            entry.scMarker.material.emissiveIntensity = 0.48;
          }
        }
      }

      // Bold polygonal outlines for selected province, support source & neighboring / target provinces
      disposeObjectSubtree(boldBordersGroup);
      boldBordersGroup.clear();

      if (selProv) {
        const outlineIds = new Set<string>([selProv, ...adjacentToSelected, ...targets]);
        if (supSrc) outlineIds.add(supSrc);
        for (const oid of outlineIds) {
          const pv = provViewById.get(oid);
          if (!pv || hidden.has(oid)) continue;
          if (lm !== 'all' && pv.province.layer !== lm) continue;

          const rOuter = vs.map.layerShells[pv.province.layer].outer;
          const isSel = oid === selProv;
          const isSup = oid === supSrc;
          const isTarget = targets.has(oid);
          const color = isSel ? 0xffffff : isSup ? 0x34d399 : isTarget ? 0xfbbf24 : 0x38bdf8;
          const tubeGeom = createBoldBorderTubeGeometry(
            pv.province.polygon,
            rOuter,
            isSel ? 0.018 : isSup ? 0.017 : 0.014,
            4
          );
          const tubeMat = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 1,
            depthWrite: false,
          });
          const mesh = new THREE.Mesh(tubeGeom, tubeMat);
          mesh.userData.layerId = pv.province.layer;
          boldBordersGroup.add(mesh);
        }
      }

      // Rebuild enlarged visible Units seated flush on each cell's outer shell surface
      disposeObjectSubtree(unitsGroup);
      unitsGroup.clear();

      for (const unit of vs.units) {
        const pv = provViewById.get(unit.provinceId);
        if (!pv || pv.fogged) continue;
        if (hidden.has(pv.province.id)) continue;
        if (lm !== 'all' && pv.province.layer !== lm) continue;

        const power = powerById.get(unit.powerId);
        if (!power) continue;

        const rOuter = vs.map.layerShells[pv.province.layer].outer;
        const model = createUnitModelGroup(unit.type, power.color, power.code);
        model.scale.setScalar(1.62);

        _dirVec.set(pv.province.centroid.x, pv.province.centroid.y, pv.province.centroid.z).normalize();
        model.position.copy(_dirVec).multiplyScalar(rOuter + 0.01);
        _quat.setFromUnitVectors(_upVec, _dirVec);
        model.quaternion.copy(_quat);

        if (stateRef.current.selectedUnitId === unit.id) {
          const ringGeom = new THREE.RingGeometry(0.135, 0.175, 24);
          const ringMat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
          });
          const ring = new THREE.Mesh(ringGeom, ringMat);
          ring.rotation.x = -Math.PI / 2;
          ring.position.y = 0.014;
          model.add(ring);
        }

        if (activePingSet.has(pv.province.id)) {
          const pingBadge = createPingAlertSprite();
          pingBadge.position.set(0, 0.21, 0);
          model.add(pingBadge);
        }

        unitsGroup.add(model);
      }

      for (const d of vs.dislodgedUnits ?? []) {
        const pv = provViewById.get(d.dislodgedFromProvinceId);
        if (!pv || pv.fogged) continue;
        if (hidden.has(pv.province.id)) continue;
        if (lm !== 'all' && pv.province.layer !== lm) continue;

        const power = powerById.get(d.unit.powerId);
        if (!power) continue;

        const rOuter = vs.map.layerShells[pv.province.layer].outer;
        const model = createUnitModelGroup(d.unit.type, power.color, power.code);
        model.scale.setScalar(1.42);

        _dirVec.set(pv.province.centroid.x, pv.province.centroid.y, pv.province.centroid.z).normalize();
        const tangent = new THREE.Vector3(0, 1, 0).cross(_dirVec);
        if (tangent.lengthSq() < 1e-4) tangent.set(1, 0, 0).cross(_dirVec);
        tangent.normalize();

        model.position
          .copy(_dirVec)
          .multiplyScalar(rOuter + 0.05)
          .addScaledVector(tangent, 0.16);
        _quat.setFromUnitVectors(_upVec, _dirVec);
        model.quaternion.copy(_quat);

        const dislodgedRing = new THREE.Mesh(
          new THREE.TorusGeometry(0.14, 0.015, 8, 24),
          new THREE.MeshBasicMaterial({
            color: stateRef.current.selectedUnitId === d.unit.id ? 0xffffff : 0xfbbf24,
          })
        );
        dislodgedRing.rotation.x = Math.PI / 2;
        dislodgedRing.position.y = 0.016;
        model.add(dislodgedRing);

        if (activePingSet.has(pv.province.id)) {
          const pingBadge = createPingAlertSprite();
          pingBadge.position.set(0, 0.21, 0);
          model.add(pingBadge);
        }

        unitsGroup.add(model);
      }

      // Rebuild Order Trajectory Arcs
      renderOrdersIntoGroup(ordersGroup, false);
      renderOrdersIntoGroup(previewOrdersGroup, true);

      updateHoverEmissiveAndBorder();
      requestRender();
    }

    let lastOrdersFingerprint = '';
    let lastGhostFingerprint = '';

    function renderOrdersIntoGroup(targetGroup: THREE.Group, ghostOnly: boolean) {
      const {
        viewState: vs,
        layerMode: lm,
        selectedProvinceId: selProv,
        supportSourceProvinceId: supSrc,
        convoyArmyProvinceId: convoyArmyProv,
        previewOrder: ghostOrder,
        hideLiveOrders: hideOrdersFlag,
        historicalOrders: histOrders,
        historicalRetreats: histRetreats,
      } = stateRef.current;

      const ordersFingerprint = JSON.stringify({
        phase: vs.phase,
        layerMode: lm,
        tunnels: vs.map.tunnels.map((t) => t.id),
        selProv,
        supSrc,
        convoyArmyProv,
        hideOrdersFlag,
        histOrders: histOrders?.map((r) => [
          r.order.unitId,
          r.order.type,
          r.order.targetProvinceId,
          r.order.auxiliaryProvinceId,
          r.status,
          r.convoyPathProvinceIds,
        ]),
        friendlyOrders: vs.friendlyOrders,
        allOrders: vs.allOrdersByPower,
        friendlyRetreats: vs.friendlyRetreatOrders,
        allRetreats: vs.allRetreatOrdersByPower,
        dislodged: vs.dislodgedUnits?.map((d) => d.unit.id),
        ghostOrder: ghostOnly ? ghostOrder : null,
      });

      if (ghostOnly) {
        if (ordersFingerprint === lastGhostFingerprint && targetGroup.children.length > 0) {
          return;
        }
        lastGhostFingerprint = ordersFingerprint;
      } else {
        if (ordersFingerprint === lastOrdersFingerprint && targetGroup.children.length > 0) {
          return;
        }
        lastOrdersFingerprint = ordersFingerprint;
      }

      disposeObjectSubtree(targetGroup);
      targetGroup.clear();

      if (hideOrdersFlag) {
        return;
      }

      const powerById = new Map<string, PowerDef>(vs.powers.map((p) => [p.id, p]));
      const provViewById = new Map(vs.provinces.map((pv) => [pv.province.id, pv]));
      const unitById = new Map(vs.units.map((u) => [u.id, u]));

      type RenderOrderEntry = {
        order: Order;
        isGhost: boolean;
        status?: OrderResolutionStatus;
        convoyPathProvinceIds?: string[];
      };
      const ordersToRender: RenderOrderEntry[] = [];

      const isHistoricalOrdersMode = Boolean(histOrders && histOrders.length > 0);
      const allVisibleOrders: Order[] = [];
      if (isHistoricalOrdersMode && histOrders) {
        for (const rec of histOrders) {
          allVisibleOrders.push(rec.order);
        }
      } else if (!histRetreats) {
        if (vs.role === 'gm' && vs.allOrdersByPower) {
          for (const sheet of Object.values(vs.allOrdersByPower)) {
            for (const ord of Object.values(sheet)) {
              allVisibleOrders.push(ord);
            }
          }
        } else {
          for (const ord of Object.values(vs.friendlyOrders)) {
            allVisibleOrders.push(ord);
          }
        }
      }

      if (!ghostOnly) {
        if (isHistoricalOrdersMode && histOrders) {
          for (const rec of histOrders) {
            ordersToRender.push({
              order: rec.order,
              isGhost: false,
              status: rec.status,
              convoyPathProvinceIds: rec.convoyPathProvinceIds,
            });
          }
        } else if (!histRetreats) {
          for (const ord of allVisibleOrders) {
            ordersToRender.push({ order: ord, isGhost: false });
          }
        }
      } else if (ghostOrder && !histOrders && !histRetreats) {
        const existing = vs.friendlyOrders[ghostOrder.unitId];
        const sameAsExisting =
          existing &&
          existing.type === ghostOrder.type &&
          existing.targetProvinceId === ghostOrder.targetProvinceId &&
          existing.auxiliaryProvinceId === ghostOrder.auxiliaryProvinceId &&
          Boolean(existing.viaConvoy) === Boolean(ghostOrder.viaConvoy);
        if (!sameAsExisting) {
          ordersToRender.push({ order: ghostOrder, isGhost: true });
        }
      }

      const pointAtShellHeight = (pv: TheatreProvinceView, lift = 0.08) => {
        const r = vs.map.layerShells[pv.province.layer].outer + lift;
        return new THREE.Vector3(
          pv.province.centroid.x * r,
          pv.province.centroid.y * r,
          pv.province.centroid.z * r
        );
      };

      const outlineColorForStatus = (status?: OrderResolutionStatus) =>
        status && status !== 'succeeded' ? '#F87171' : ORDER_OUTLINE_COLOR;

      const coreGeoms: THREE.BufferGeometry[] = [];
      const outlineGeomsByColor = new Map<string, THREE.BufferGeometry[]>();

      const addGeo = (geom: THREE.BufferGeometry, outlineHex: string, isOutline: boolean) => {
        if (isOutline) {
          const list = outlineGeomsByColor.get(outlineHex) ?? [];
          list.push(geom);
          outlineGeomsByColor.set(outlineHex, list);
        } else {
          coreGeoms.push(geom);
        }
      };

      const addImplied = (geom: THREE.BufferGeometry, color: string, isOutline: boolean) => {
        const mesh = new THREE.Mesh(
          geom,
          createImpliedOrderMaterial(
            color,
            isOutline ? 0.4 : 0.35,
            isOutline ? THREE.BackSide : THREE.FrontSide
          )
        );
        mesh.renderOrder = isOutline ? 10 : 11;
        targetGroup.add(mesh);
      };

      const renderOutlinedArcWithArrow = (
        pts: THREE.Vector3[],
        destinationPt: THREE.Vector3,
        isGhost: boolean,
        pullback = 0.30,
        outlineHex = ORDER_OUTLINE_COLOR,
        isPlaceholder = false
      ) => {
        const trimmed = trimCurvePointsShortOfTarget(pts, destinationPt, pullback);
        if (trimmed.length < 2) return;
        const safeCurve = new THREE.CatmullRomCurve3(trimmed);
        const segs = Math.max(10, Math.min(20, trimmed.length));
        const add = (geom: THREE.BufferGeometry, isOutline: boolean) => {
          if (isPlaceholder) {
            addImplied(geom, isOutline ? outlineHex : ORDER_CORE_COLOR, isOutline);
          } else {
            addGeo(geom, outlineHex, isOutline);
          }
        };
        const coreRadius = 0.018;
        const outlineRadius = 0.032;

        const coreTubeGeom = new THREE.TubeGeometry(safeCurve, segs, coreRadius, 4, false);
        add(coreTubeGeom, false);

        const outlineTubeGeom = new THREE.TubeGeometry(safeCurve, segs, outlineRadius, 4, false);
        add(outlineTubeGeom, true);

        const endPt = trimmed[trimmed.length - 1];
        const tangent = safeCurve.getTangent(1).normalize();

        const coreConeGeom = new THREE.ConeGeometry(0.052, 0.125, 6);
        coreConeGeom.translate(0, 0.0625, 0);
        coreConeGeom.rotateX(Math.PI / 2);
        coreConeGeom.lookAt(tangent);
        coreConeGeom.translate(endPt.x + tangent.x * 0.04, endPt.y + tangent.y * 0.04, endPt.z + tangent.z * 0.04);
        add(coreConeGeom, false);

        const outlineConeGeom = new THREE.ConeGeometry(0.08, 0.17, 6);
        outlineConeGeom.translate(0, 0.085, 0);
        outlineConeGeom.rotateX(Math.PI / 2);
        outlineConeGeom.lookAt(tangent);
        outlineConeGeom.translate(endPt.x + tangent.x * 0.028, endPt.y + tangent.y * 0.028, endPt.z + tangent.z * 0.028);
        add(outlineConeGeom, true);
      };

      const renderDashedOutlinedArc = (
        pts: THREE.Vector3[],
        destinationPt: THREE.Vector3,
        isGhost: boolean,
        pullback = 0.24,
        outlineHex = ORDER_OUTLINE_COLOR
      ) => {
        const trimmed = trimCurvePointsShortOfTarget(pts, destinationPt, pullback);
        const baseCurve = new THREE.CatmullRomCurve3(trimmed);
        const totalLen = baseCurve.getLength();
        if (totalLen < 0.03) return;

        const numDashes = Math.max(3, Math.round(totalLen / 0.22));
        const dashDuty = 0.58;
        const coreRadius = isGhost ? 0.014 : 0.019;
        const outlineRadius = isGhost ? 0.027 : 0.034;

        const coreMat = new THREE.MeshBasicMaterial({
          color: ORDER_CORE_COLOR,
          transparent: isGhost,
          opacity: isGhost ? 0.62 : 1.0,
          depthWrite: !isGhost,
        });
        const outlineMat = new THREE.MeshBasicMaterial({
          color: outlineHex,
          side: THREE.BackSide,
          transparent: isGhost,
          opacity: isGhost ? 0.55 : 1.0,
          depthWrite: !isGhost,
        });

        for (let d = 0; d < numDashes; d++) {
          const u0 = d / numDashes;
          const u1 = Math.min(1, u0 + dashDuty / numDashes);
          if (u1 - u0 < 0.01) continue;

          const segPts: THREE.Vector3[] = [];
          for (let s = 0; s <= 4; s++) {
            segPts.push(baseCurve.getPointAt(THREE.MathUtils.lerp(u0, u1, s / 4)));
          }
          const segCurve = new THREE.CatmullRomCurve3(segPts);

          const coreMesh = new THREE.Mesh(
            new THREE.TubeGeometry(segCurve, 6, coreRadius, 6, false),
            coreMat
          );
          coreMesh.renderOrder = 11;

          const outlineMesh = new THREE.Mesh(
            new THREE.TubeGeometry(segCurve, 6, outlineRadius, 6, false),
            outlineMat
          );
          outlineMesh.renderOrder = 10;

          targetGroup.add(outlineMesh, coreMesh);
        }
      };

      const activeConvoyCarrierIdsFor = (
        originProvId: string,
        targetProvId: string
      ): Set<string> => {
        const preferred = new Set<string>();
        const checkOrder = (ord: Order) => {
          if (
            ord.type === 'convoy' &&
            ord.auxiliaryProvinceId === originProvId &&
            ord.targetProvinceId === targetProvId
          ) {
            const carrierUnit = unitById.get(ord.unitId);
            if (carrierUnit) {
              preferred.add(carrierUnit.provinceId);
            }
          }
        };
        for (const { order: o } of ordersToRender) checkOrder(o);
        for (const o of Object.values(vs.friendlyOrders)) checkOrder(o);
        return preferred;
      };

      for (const { order, isGhost, status, convoyPathProvinceIds } of ordersToRender) {
        const unit = unitById.get(order.unitId);
        if (!unit) continue;
        const originPv = provViewById.get(unit.provinceId);
        if (!originPv) continue;
        if (lm !== 'all' && originPv.province.layer !== lm && !order.targetProvinceId) continue;

        const outlineHex = outlineColorForStatus(status);
        const pStart = pointAtShellHeight(originPv, 0.08);

        if (order.type === 'hold' || order.type === 'convoy' || order.type === 'ping') {
          if (lm !== 'all' && originPv.province.layer !== lm) continue;
          const norm = new THREE.Vector3(
            originPv.province.centroid.x,
            originPv.province.centroid.y,
            originPv.province.centroid.z
          ).normalize();

          const mat4 = new THREE.Matrix4();
          const east = new THREE.Vector3().crossVectors(_upVec, norm);
          if (east.lengthSq() < 1e-6) east.set(1, 0, 0);
          east.normalize();
          const north = new THREE.Vector3().crossVectors(norm, east);
          mat4.makeBasis(east, north, norm).setPosition(pStart);

          if (order.type === 'ping') {
            const pingOutline = status && status !== 'succeeded' ? '#F87171' : '#22D3EE';
            for (const ringR of [0.185, 0.275]) {
              const coreRing = new THREE.TorusGeometry(ringR, 0.015, 8, 28);
              const outlineRing = new THREE.TorusGeometry(ringR, 0.028, 8, 28);
              coreRing.applyMatrix4(mat4);
              outlineRing.applyMatrix4(mat4);
              addGeo(coreRing, pingOutline, false);
              addGeo(outlineRing, pingOutline, true);
            }
          } else {
            const isConvoy = order.type === 'convoy';
            const coreGeom = isConvoy
              ? createTriangleRingGeometry(0.215, 0.018)
              : new THREE.TorusGeometry(0.165, 0.018, 8, 16);
            const outlineGeom = isConvoy
              ? createTriangleRingGeometry(0.215, 0.033)
              : new THREE.TorusGeometry(0.165, 0.033, 8, 16);

            coreGeom.applyMatrix4(mat4);
            outlineGeom.applyMatrix4(mat4);

            addGeo(coreGeom, outlineHex, false);
            addGeo(outlineGeom, outlineHex, true);
          }
          continue;
        }

        if (!order.targetProvinceId) continue;
        const targetPv = provViewById.get(order.targetProvinceId);
        if (!targetPv) continue;

        if (lm !== 'all' && originPv.province.layer !== lm && targetPv.province.layer !== lm) {
          continue;
        }

        const pTarget = pointAtShellHeight(targetPv, 0.08);

        if (order.type === 'bore') {
          const existingTunnel = vs.map.tunnels.find(
            (t) =>
              (t.fromProvinceId === originPv.province.id && t.toProvinceId === targetPv.province.id) ||
              (t.toProvinceId === originPv.province.id && t.fromProvinceId === targetPv.province.id)
          );
          const boreOutline =
            status && status !== 'succeeded' ? '#F87171' : existingTunnel ? '#FB7185' : '#F59E0B';
          const boreAnchor =
            existingTunnel?.anchorDirection ??
            computeOverlapAnchorDirection(originPv.province, targetPv.province);
          const tNorm = new THREE.Vector3(boreAnchor.x, boreAnchor.y, boreAnchor.z).normalize();
          const pBoreTop = tNorm
            .clone()
            .multiplyScalar(vs.map.layerShells[originPv.province.layer].outer + 0.08);
          const pBoreBottom = tNorm
            .clone()
            .multiplyScalar(vs.map.layerShells[targetPv.province.layer].outer + 0.08);
          const shaftPts: THREE.Vector3[] = [];
          for (let i = 0; i <= 14; i++) {
            shaftPts.push(pBoreTop.clone().lerp(pBoreBottom, i / 14));
          }
          renderDashedOutlinedArc(shaftPts, pBoreBottom, isGhost, 0.08, boreOutline);

          const collarMat4 = new THREE.Matrix4();
          const tEast = new THREE.Vector3().crossVectors(_upVec, tNorm);
          if (tEast.lengthSq() < 1e-6) tEast.set(1, 0, 0);
          tEast.normalize();
          const tNorth = new THREE.Vector3().crossVectors(tNorm, tEast);
          collarMat4.makeBasis(tEast, tNorth, tNorm).setPosition(pBoreBottom);
          const cCore = new THREE.TorusGeometry(0.13, 0.015, 8, 22);
          const cOut = new THREE.TorusGeometry(0.13, 0.028, 8, 22);
          cCore.applyMatrix4(collarMat4);
          cOut.applyMatrix4(collarMat4);
          addGeo(cCore, boreOutline, false);
          addGeo(cOut, boreOutline, true);
          continue;
        }

        if (order.type === 'support' && order.auxiliaryProvinceId) {
          const supPv = provViewById.get(order.auxiliaryProvinceId);
          if (supPv) {
            const pSupported = pointAtShellHeight(supPv, 0.12);
            const uStart = pStart.clone().normalize();
            const uSup = pSupported.clone().normalize();
            const uTarget = pTarget.clone().normalize();
            const rStart = pStart.length();
            const rSup = pSupported.length();
            const rTarget = pTarget.length();
            const segments = 52;

            if (supPv.province.id === targetPv.province.id) {
              const angle = uStart.angleTo(uSup);
              const pts: THREE.Vector3[] = [];
              if (angle < 1e-4) {
                for (let i = 0; i <= 12; i++) {
                  pts.push(pStart.clone().lerp(pSupported, i / 12));
                }
                renderDashedOutlinedArc(pts, pSupported, isGhost, 0.18, outlineHex);
              } else {
                const arcLift = Math.min(0.4, 0.14 + angle * 0.22);
                const maxEndR = Math.max(rStart, rSup);
                for (let i = 0; i <= segments; i++) {
                  const t = i / segments;
                  const dir = slerpDirection(uStart, uSup, t);
                  const baseR = THREE.MathUtils.lerp(rStart, rSup, t);
                  const r = Math.max(baseR, Math.min(rStart, rSup)) + Math.sin(Math.PI * t) * arcLift;
                  const safeR = originPv.province.layer === supPv.province.layer ? Math.max(maxEndR, r) : r;
                  pts.push(dir.multiplyScalar(safeR));
                }
                renderDashedOutlinedArc(pts, pSupported, isGhost, 0.24, outlineHex);
              }
            } else {
              // Support Move: Spherical Cubic Bezier aligned to B -> C, rendered as dashed line without arrowhead
              const angleBC = uSup.angleTo(uTarget);
              const pMidBC =
                angleBC < 1e-4 ? uSup.clone() : slerpDirection(uSup, uTarget, 0.58);
              const arcLiftBC = Math.min(0.45, 0.14 + angleBC * 0.24);
              const rMidBC =
                THREE.MathUtils.lerp(rSup, rTarget, 0.58) + Math.sin(Math.PI * 0.58) * arcLiftBC;

              const dirBezier = new THREE.CubicBezierCurve3(uStart, uSup, pMidBC, uTarget);
              const pts: THREE.Vector3[] = [];
              const sameLayer =
                originPv.province.layer === supPv.province.layer &&
                supPv.province.layer === targetPv.province.layer;
              const minSurfaceFloor = Math.max(rStart, rSup, rTarget);

              for (let i = 0; i <= segments; i++) {
                const t = i / segments;
                const omt = 1 - t;
                const bPt = dirBezier.getPoint(t);
                const dir = bPt.lengthSq() > 1e-5 ? bPt.normalize() : uSup.clone();
                const cubicR =
                  omt * omt * omt * rStart +
                  3 * omt * omt * t * rSup +
                  3 * omt * t * t * rMidBC +
                  t * t * t * rTarget +
                  Math.sin(Math.PI * t) * 0.10;
                const finalR = sameLayer ? Math.max(minSurfaceFloor, cubicR) : cubicR;
                pts.push(dir.multiplyScalar(finalR));
              }
              renderDashedOutlinedArc(pts, pTarget, isGhost, 0.34, outlineHex);
            }
            continue;
          }
        }

        // Dynamic multi-hop Bezier routing:
        // - Historical mode: trace strictly through FoW-filtered adjudicated convoy carriers
        // - Live / preview mode: trace through friendly convoying units (even on mixed-power bridges)
        if (order.type === 'move' && order.viaConvoy) {
          let carrierProvs: ProvinceDef[] | null = null;
          if (isHistoricalOrdersMode) {
            if (convoyPathProvinceIds !== undefined) {
              carrierProvs = convoyPathProvinceIds
                .map((id) => provViewById.get(id)?.province)
                .filter((p): p is ProvinceDef => Boolean(p));
            } else {
              const visibleCarriers = Array.from(
                activeConvoyCarrierIdsFor(originPv.province.id, targetPv.province.id)
              );
              carrierProvs = orderVisibleConvoyWaypoints(
                originPv.province.id,
                targetPv.province.id,
                visibleCarriers,
                vs.map
              );
            }
          } else {
            const preferredCarriers = activeConvoyCarrierIdsFor(
              originPv.province.id,
              targetPv.province.id
            );
            carrierProvs =
              vs.role === 'gm'
                ? findAnyConvoyPath(
                    originPv.province.id,
                    targetPv.province.id,
                    vs.units,
                    vs.map,
                    preferredCarriers
                  )
                : findLivePreviewConvoyPath(
                    unit,
                    targetPv.province.id,
                    vs.units,
                    vs.map,
                    preferredCarriers
                  );
          }

          if (carrierProvs && carrierProvs.length > 0) {
            const waypointPvs = [
              originPv,
              ...carrierProvs
                .map((cp) => provViewById.get(cp.id))
                .filter((pv): pv is TheatreProvinceView => Boolean(pv)),
              targetPv,
            ];

            if (waypointPvs.length >= 3) {
              const anchors: THREE.Vector3[] = [];
              for (let w = 0; w < waypointPvs.length; w++) {
                const pvA = waypointPvs[w];
                const ptA = pointAtShellHeight(
                  pvA,
                  w === 0 || w === waypointPvs.length - 1 ? 0.08 : 0.15
                );
                anchors.push(ptA);

                if (w < waypointPvs.length - 1) {
                  const pvB = waypointPvs[w + 1];
                  const ptB = pointAtShellHeight(
                    pvB,
                    w + 1 === waypointPvs.length - 1 ? 0.08 : 0.15
                  );
                  const uA = ptA.clone().normalize();
                  const uB = ptB.clone().normalize();
                  const hopAngle = uA.angleTo(uB);
                  if (hopAngle > 0.04) {
                    const uMid = slerpDirection(uA, uB, 0.5);
                    const hopLift = Math.min(0.32, 0.10 + hopAngle * 0.18);
                    const baseR =
                      pvA.province.layer === pvB.province.layer
                        ? Math.max(ptA.length(), ptB.length())
                        : THREE.MathUtils.lerp(ptA.length(), ptB.length(), 0.5);
                    anchors.push(uMid.multiplyScalar(baseR + hopLift));
                  }
                }
              }

              const multiHopCurve = new THREE.CatmullRomCurve3(anchors, false, 'centripetal', 0.45);
              const totalSamples = Math.max(44, (waypointPvs.length - 1) * 18);
              const allSameLayer = waypointPvs.every(
                (pv) => pv.province.layer === originPv.province.layer
              );
              const minShellR = allSameLayer
                ? vs.map.layerShells[originPv.province.layer].outer + 0.07
                : Math.min(
                    ...waypointPvs.map((pv) => vs.map.layerShells[pv.province.layer].outer)
                  ) + 0.05;
              const pts: THREE.Vector3[] = [];
              for (let i = 0; i <= totalSamples; i++) {
                const pt = multiHopCurve.getPoint(i / totalSamples);
                if (pt.length() < minShellR) {
                  pt.setLength(minShellR);
                }
                pts.push(pt);
              }
              renderOutlinedArcWithArrow(pts, pTarget, isGhost, 0.30, outlineHex);
              continue;
            }
          }
        }

        const uStart = pStart.clone().normalize();
        const uTarget = pTarget.clone().normalize();
        const rStart = pStart.length();
        const rTarget = pTarget.length();
        const angle = uStart.angleTo(uTarget);
        const pts: THREE.Vector3[] = [];

        if (angle < 1e-4) {
          for (let i = 0; i <= 14; i++) {
            pts.push(pStart.clone().lerp(pTarget, i / 14));
          }
          renderOutlinedArcWithArrow(pts, pTarget, isGhost, 0.18, outlineHex);
        } else {
          const segments = 42;
          const arcLift = Math.min(0.45, 0.14 + angle * 0.24);
          const sameLayer = originPv.province.layer === targetPv.province.layer;
          const maxLayerR = Math.max(rStart, rTarget);
          for (let i = 0; i <= segments; i++) {
            const t = i / segments;
            const dir = slerpDirection(uStart, uTarget, t);
            const baseR = THREE.MathUtils.lerp(rStart, rTarget, t);
            const liftedR = baseR + Math.sin(Math.PI * t) * arcLift;
            const r = sameLayer ? Math.max(maxLayerR, liftedR) : liftedR;
            pts.push(dir.multiplyScalar(r));
          }
          renderOutlinedArcWithArrow(pts, pTarget, isGhost, 0.30, outlineHex);
        }
      }

      // Render transparent placeholder move arrows for Support-Move and Convoy orders
      // whose receiving unit is either not doing that order or belongs to another power
      const hiddenProvs = stateRef.current.hiddenProvinceIds;
      const placeholderMoves = new Map<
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
        const unitAtAux = vs.units.find((u) => u.provinceId === auxProvId);
        if (!unitAtAux) return false;
        return allVisibleOrders.some(
          (ord) =>
            ord.unitId === unitAtAux.id &&
            ord.type === 'move' &&
            ord.targetProvinceId === targetProvId &&
            (!requireViaConvoy || Boolean(ord.viaConvoy))
        );
      };

      for (const { order, status } of ordersToRender) {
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
        if (
          ghostOnly &&
          allVisibleOrders.some(
            (ord) =>
              ord.auxiliaryProvinceId === auxId &&
              ord.targetProvinceId === targetId &&
              (ord.type === 'convoy' ||
                (ord.type === 'support' && ord.auxiliaryProvinceId !== ord.targetProvinceId))
          )
        ) {
          continue;
        }

        const key = `${auxId}->${targetId}`;
        let entry = placeholderMoves.get(key);
        if (!entry) {
          entry = {
            auxProvId: auxId,
            targetProvId: targetId,
            viaConvoy: isConvoyOrder,
            preferredCarriers: new Set<string>(),
            status,
          };
          placeholderMoves.set(key, entry);
        } else if (isConvoyOrder) {
          entry.viaConvoy = true;
        }

        if (isConvoyOrder) {
          const carrierUnit = unitById.get(order.unitId);
          if (carrierUnit) entry.preferredCarriers.add(carrierUnit.provinceId);
        }
      }

      for (const ph of placeholderMoves.values()) {
        const auxPv = provViewById.get(ph.auxProvId);
        const targetPv = provViewById.get(ph.targetProvId);
        if (!auxPv || !targetPv) continue;
        if (hiddenProvs.has(auxPv.province.id) || hiddenProvs.has(targetPv.province.id)) continue;
        if (
          lm !== 'all' &&
          auxPv.province.layer !== lm &&
          targetPv.province.layer !== lm
        ) {
          continue;
        }

        const phOutline =
          ph.status && ph.status !== 'succeeded' ? '#F87171' : '#93C5FD';
        const pAuxStart = pointAtShellHeight(auxPv, 0.08);
        const pAuxTarget = pointAtShellHeight(targetPv, 0.08);

        if (ph.viaConvoy) {
          const preferred = activeConvoyCarrierIdsFor(
            auxPv.province.id,
            targetPv.province.id
          );
          for (const cid of ph.preferredCarriers) preferred.add(cid);
          const carrierProvs = isHistoricalOrdersMode
            ? orderVisibleConvoyWaypoints(
                auxPv.province.id,
                targetPv.province.id,
                Array.from(preferred),
                vs.map
              )
            : vs.role === 'gm'
              ? findAnyConvoyPath(
                  auxPv.province.id,
                  targetPv.province.id,
                  vs.units,
                  vs.map,
                  preferred
                )
              : findLivePreviewConvoyPathForRoute(
                  auxPv.province.id,
                  targetPv.province.id,
                  vs.viewerPowerId ?? undefined,
                  vs.units,
                  vs.map,
                  preferred
                );
          if (carrierProvs && carrierProvs.length > 0) {
            const waypointPvs = [
              auxPv,
              ...carrierProvs
                .map((cp) => provViewById.get(cp.id))
                .filter((pv): pv is TheatreProvinceView => Boolean(pv)),
              targetPv,
            ];
            if (waypointPvs.length >= 3) {
              const anchors: THREE.Vector3[] = [];
              for (let w = 0; w < waypointPvs.length; w++) {
                const pvA = waypointPvs[w];
                const ptA = pointAtShellHeight(
                  pvA,
                  w === 0 || w === waypointPvs.length - 1 ? 0.08 : 0.15
                );
                anchors.push(ptA);

                if (w < waypointPvs.length - 1) {
                  const pvB = waypointPvs[w + 1];
                  const ptB = pointAtShellHeight(
                    pvB,
                    w + 1 === waypointPvs.length - 1 ? 0.08 : 0.15
                  );
                  const uA = ptA.clone().normalize();
                  const uB = ptB.clone().normalize();
                  const hopAngle = uA.angleTo(uB);
                  if (hopAngle > 0.04) {
                    const uMid = slerpDirection(uA, uB, 0.5);
                    const hopLift = Math.min(0.32, 0.10 + hopAngle * 0.18);
                    const baseR =
                      pvA.province.layer === pvB.province.layer
                        ? Math.max(ptA.length(), ptB.length())
                        : THREE.MathUtils.lerp(ptA.length(), ptB.length(), 0.5);
                    anchors.push(uMid.multiplyScalar(baseR + hopLift));
                  }
                }
              }

              const multiHopCurve = new THREE.CatmullRomCurve3(anchors, false, 'centripetal', 0.45);
              const totalSamples = Math.max(44, (waypointPvs.length - 1) * 18);
              const allSameLayer = waypointPvs.every(
                (pv) => pv.province.layer === auxPv.province.layer
              );
              const minShellR = allSameLayer
                ? vs.map.layerShells[auxPv.province.layer].outer + 0.07
                : Math.min(
                    ...waypointPvs.map((pv) => vs.map.layerShells[pv.province.layer].outer)
                  ) + 0.05;
              const pts: THREE.Vector3[] = [];
              for (let i = 0; i <= totalSamples; i++) {
                const pt = multiHopCurve.getPoint(i / totalSamples);
                if (pt.length() < minShellR) {
                  pt.setLength(minShellR);
                }
                pts.push(pt);
              }
              renderOutlinedArcWithArrow(pts, pAuxTarget, false, 0.30, phOutline, true);
              continue;
            }
          }
        }

        const uStart = pAuxStart.clone().normalize();
        const uTarget = pAuxTarget.clone().normalize();
        const rStart = pAuxStart.length();
        const rTarget = pAuxTarget.length();
        const angle = uStart.angleTo(uTarget);
        const pts: THREE.Vector3[] = [];

        if (angle < 1e-4) {
          for (let i = 0; i <= 14; i++) {
            pts.push(pAuxStart.clone().lerp(pAuxTarget, i / 14));
          }
          renderOutlinedArcWithArrow(pts, pAuxTarget, false, 0.18, phOutline, true);
        } else {
          const segments = 42;
          const arcLift = Math.min(0.45, 0.14 + angle * 0.24);
          const sameLayer = auxPv.province.layer === targetPv.province.layer;
          const maxLayerR = Math.max(rStart, rTarget);
          for (let i = 0; i <= segments; i++) {
            const t = i / segments;
            const dir = slerpDirection(uStart, uTarget, t);
            const baseR = THREE.MathUtils.lerp(rStart, rTarget, t);
            const liftedR = baseR + Math.sin(Math.PI * t) * arcLift;
            const r = sameLayer ? Math.max(maxLayerR, liftedR) : liftedR;
            pts.push(dir.multiplyScalar(r));
          }
          renderOutlinedArcWithArrow(pts, pAuxTarget, false, 0.30, phOutline, true);
        }
      }

      // Render Retreat Orders (Live Retreat Phase or Timeline Retreat Snapshot)
      if (!ghostOnly && (!histOrders || histOrders.length === 0)) {
        const retreatEntries: Array<{
          originProvinceId: string;
          order: RetreatOrder;
          failed?: boolean;
        }> = [];
        if (histRetreats && histRetreats.length > 0) {
          for (const rr of histRetreats) {
            retreatEntries.push({
              originProvinceId: rr.originProvinceId,
              order: rr.order,
              failed: rr.status !== 'succeeded',
            });
          }
        } else if (vs.phase === 'Retreat') {
          const dislodgedOriginByUnit = new Map(
            (vs.dislodgedUnits ?? []).map((d) => [d.unit.id, d.dislodgedFromProvinceId])
          );
          if (vs.role === 'gm' && vs.allRetreatOrdersByPower) {
            for (const sheet of Object.values(vs.allRetreatOrdersByPower)) {
              for (const rOrd of Object.values(sheet)) {
                const origId = dislodgedOriginByUnit.get(rOrd.unitId);
                if (origId) retreatEntries.push({ originProvinceId: origId, order: rOrd });
              }
            }
          } else {
            for (const rOrd of Object.values(vs.friendlyRetreatOrders ?? {})) {
              const origId = dislodgedOriginByUnit.get(rOrd.unitId);
              if (origId) retreatEntries.push({ originProvinceId: origId, order: rOrd });
            }
          }
        }

        for (const rEntry of retreatEntries) {
          const originPv = provViewById.get(rEntry.originProvinceId);
          if (!originPv || originPv.fogged) continue;
          if (rEntry.order.action === 'retreat' && rEntry.order.targetProvinceId) {
            const targetPv = provViewById.get(rEntry.order.targetProvinceId);
            if (!targetPv) continue;
            if (lm !== 'all' && originPv.province.layer !== lm && targetPv.province.layer !== lm) {
              continue;
            }
            const pStart = pointAtShellHeight(originPv, 0.11);
            const pTarget = pointAtShellHeight(targetPv, 0.11);
            const uStart = pStart.clone().normalize();
            const uTarget = pTarget.clone().normalize();
            const rStart = pStart.length();
            const rTarget = pTarget.length();
            const angle = uStart.angleTo(uTarget);
            const pts: THREE.Vector3[] = [];
            const segs = 32;
            const arcLift = Math.min(0.45, 0.14 + angle * 0.24);
            const sameLayer = originPv.province.layer === targetPv.province.layer;
            const maxLayerR = Math.max(rStart, rTarget);
            for (let i = 0; i <= segs; i++) {
              const t = i / segs;
              const dir = slerpDirection(uStart, uTarget, t);
              const baseR = THREE.MathUtils.lerp(rStart, rTarget, t);
              const liftedR = baseR + Math.sin(Math.PI * t) * arcLift;
              pts.push(dir.multiplyScalar(sameLayer ? Math.max(maxLayerR, liftedR) : liftedR));
            }
            renderOutlinedArcWithArrow(
              pts,
              pTarget,
              false,
              0.28,
              rEntry.failed ? '#F87171' : '#FBBF24'
            );
          } else if (rEntry.order.action === 'disband') {
            if (lm !== 'all' && originPv.province.layer !== lm) continue;
            const pStart = pointAtShellHeight(originPv, 0.10);
            const norm = new THREE.Vector3(
              originPv.province.centroid.x,
              originPv.province.centroid.y,
              originPv.province.centroid.z
            ).normalize();
            const disbandHalo = new THREE.Mesh(
              new THREE.TorusGeometry(0.18, 0.02, 8, 28),
              new THREE.MeshBasicMaterial({ color: 0xf87171 })
            );
            disbandHalo.position.copy(pStart);
            disbandHalo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), norm);
            targetGroup.add(disbandHalo);
          }
        }
      }

      if (!ghostOnly && supSrc && selProv) {
        const originPv = provViewById.get(selProv);
        const supPv = provViewById.get(supSrc);
        if (originPv && supPv) {
          const pSup = pointAtShellHeight(supPv, 0.04);
          const haloGeom = new THREE.TorusGeometry(0.16, 0.016, 8, 28);
          const haloMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
          const halo = new THREE.Mesh(haloGeom, haloMat);
          const norm = new THREE.Vector3(
            supPv.province.centroid.x,
            supPv.province.centroid.y,
            supPv.province.centroid.z
          ).normalize();
          halo.position.copy(pSup);
          halo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), norm);
          targetGroup.add(halo);

          const pOrigin = pointAtShellHeight(originPv, 0.09);
          const pSupTop = pointAtShellHeight(supPv, 0.09);
          const uA = pOrigin.clone().normalize();
          const uB = pSupTop.clone().normalize();
          const angle = uA.angleTo(uB);
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i <= 24; i++) {
            const t = i / 24;
            const dir = slerpDirection(uA, uB, t);
            const r =
              THREE.MathUtils.lerp(pOrigin.length(), pSupTop.length(), t) +
              Math.sin(Math.PI * t) * Math.min(0.32, 0.1 + angle * 0.18);
            pts.push(dir.multiplyScalar(r));
          }
          const guideCurve = new THREE.CatmullRomCurve3(pts);
          const guideGeom = new THREE.TubeGeometry(guideCurve, 24, 0.011, 5, false);
          const guideMat = new THREE.MeshBasicMaterial({
            color: 0x34d399,
            transparent: true,
            opacity: 0.65,
          });
          targetGroup.add(new THREE.Mesh(guideGeom, guideMat));
        }
      }

      if (!ghostOnly && convoyArmyProv && selProv) {
        const originPv = provViewById.get(selProv);
        const armyPv = provViewById.get(convoyArmyProv);
        if (originPv && armyPv) {
          const pArmy = pointAtShellHeight(armyPv, 0.04);
          const haloGeom = new THREE.TorusGeometry(0.17, 0.017, 8, 28);
          const haloMat = new THREE.MeshBasicMaterial({ color: 0xc084fc });
          const halo = new THREE.Mesh(haloGeom, haloMat);
          const norm = new THREE.Vector3(
            armyPv.province.centroid.x,
            armyPv.province.centroid.y,
            armyPv.province.centroid.z
          ).normalize();
          halo.position.copy(pArmy);
          halo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), norm);
          targetGroup.add(halo);

          const pOrigin = pointAtShellHeight(originPv, 0.09);
          const pArmyTop = pointAtShellHeight(armyPv, 0.09);
          const uA = pOrigin.clone().normalize();
          const uB = pArmyTop.clone().normalize();
          const angle = uA.angleTo(uB);
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i <= 24; i++) {
            const t = i / 24;
            const dir = slerpDirection(uA, uB, t);
            const r =
              THREE.MathUtils.lerp(pOrigin.length(), pArmyTop.length(), t) +
              Math.sin(Math.PI * t) * Math.min(0.32, 0.1 + angle * 0.18);
            pts.push(dir.multiplyScalar(r));
          }
          const guideCurve = new THREE.CatmullRomCurve3(pts);
          const guideGeom = new THREE.TubeGeometry(guideCurve, 24, 0.011, 5, false);
          const guideMat = new THREE.MeshBasicMaterial({
            color: 0xc084fc,
            transparent: true,
            opacity: 0.72,
          });
          targetGroup.add(new THREE.Mesh(guideGeom, guideMat));
        }
      }

      if (coreGeoms.length > 0) {
        const mergedCore = mergeGeometries(coreGeoms, false);
        for (const g of coreGeoms) g.dispose();
        if (mergedCore) {
          const coreMesh = new THREE.Mesh(
            mergedCore,
            new THREE.MeshBasicMaterial({
              color: ORDER_CORE_COLOR,
              transparent: ghostOnly,
              opacity: ghostOnly ? 0.62 : 1.0,
              depthWrite: !ghostOnly,
            })
          );
          coreMesh.renderOrder = 11;
          targetGroup.add(coreMesh);
        }
      }

      for (const [outlineHex, geoms] of outlineGeomsByColor.entries()) {
        if (geoms.length === 0) continue;
        const mergedOutline = mergeGeometries(geoms, false);
        for (const g of geoms) g.dispose();
        if (mergedOutline) {
          const outlineMesh = new THREE.Mesh(
            mergedOutline,
            new THREE.MeshBasicMaterial({
              color: outlineHex,
              side: THREE.BackSide,
              transparent: ghostOnly,
              opacity: ghostOnly ? 0.55 : 1.0,
              depthWrite: !ghostOnly,
            })
          );
          outlineMesh.renderOrder = 10;
          targetGroup.add(outlineMesh);
        }
      }

      // Render Staged Build / Disband indicators during Build Phase
      if (!ghostOnly && vs.phase === 'Build') {
        const buildEntries: Array<{ powerId: string; order: TheatreViewState['friendlyBuildOrders'][string] }> = [];
        if (vs.role === 'gm' && vs.allBuildOrdersByPower) {
          for (const [pId, sheet] of Object.entries(vs.allBuildOrdersByPower)) {
            for (const ord of Object.values(sheet)) {
              buildEntries.push({ powerId: pId, order: ord });
            }
          }
        } else if (vs.viewerPowerId) {
          for (const ord of Object.values(vs.friendlyBuildOrders)) {
            buildEntries.push({ powerId: vs.viewerPowerId, order: ord });
          }
        }

        for (const { powerId, order: bOrd } of buildEntries) {
          if (!bOrd.provinceId) continue;
          const pv = provViewById.get(bOrd.provinceId);
          if (!pv || pv.fogged) continue;
          if (lm !== 'all' && pv.province.layer !== lm) continue;
          const power = powerById.get(powerId);
          if (!power) continue;

          const rOuter = vs.map.layerShells[pv.province.layer].outer;
          const norm = new THREE.Vector3(
            pv.province.centroid.x,
            pv.province.centroid.y,
            pv.province.centroid.z
          ).normalize();

          if (bOrd.action === 'build' && bOrd.unitType) {
            const ghostUnit = createUnitModelGroup(bOrd.unitType, power.color, power.code);
            ghostUnit.scale.setScalar(1.52);
            ghostUnit.position.copy(norm).multiplyScalar(rOuter + 0.015);
            ghostUnit.quaternion.setFromUnitVectors(_upVec, norm);
            ghostUnit.traverse((obj) => {
              if ((obj as THREE.Mesh).isMesh) {
                const m = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
                if (m) {
                  m.transparent = true;
                  m.opacity = 0.65;
                }
              }
            });

            const buildRing = new THREE.Mesh(
              new THREE.TorusGeometry(0.19, 0.018, 8, 28),
              new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
            );
            buildRing.position.copy(norm).multiplyScalar(rOuter + 0.05);
            buildRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), norm);
            targetGroup.add(ghostUnit, buildRing);
          } else if (bOrd.action === 'disband') {
            const disbandRing = new THREE.Mesh(
              new THREE.TorusGeometry(0.19, 0.02, 8, 28),
              new THREE.MeshBasicMaterial({ color: 0xf87171 })
            );
            disbandRing.position.copy(norm).multiplyScalar(rOuter + 0.05);
            disbandRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), norm);
            targetGroup.add(disbandRing);
          }
        }
      }
    }

    sceneApiRef.current = {
      syncVisualState: rebuildDynamicUnitsAndOrders,
      syncHoverOnly() {
        updateHoverEmissiveAndBorder();
        requestRender();
      },
      syncPreviewOnly() {
        renderOrdersIntoGroup(previewOrdersGroup, true);
        requestRender();
      },
      focusOnProvince(provinceId: string, useDefaultZoom = false) {
        const pv = stateRef.current.viewState.provinces.find((p) => p.province.id === provinceId);
        if (!pv) return;
        const rOuter = stateRef.current.viewState.map.layerShells[pv.province.layer].outer;
        cameraGoalDist = useDefaultZoom ? defaultDist : Math.max(6.8, rOuter + 4.4);
        _targetCamPos
          .set(pv.province.centroid.x, pv.province.centroid.y, pv.province.centroid.z)
          .normalize()
          .multiplyScalar(cameraGoalDist);
        cameraGoalActive = true;
        requestRender();
      },
      applyExternalDirection(dir: Vec3Tuple, instant = true) {
        const len = Math.max(4.5, camera.position.length());
        const clamped = clampPolarDir(dir);
        _goalDir.set(clamped.x, clamped.y, clamped.z).normalize();
        if (instant) {
          cameraGoalActive = false;
          suppressCamEmit = true;
          camera.position.copy(_goalDir).multiplyScalar(len);
          controls.update();
          camera.updateMatrixWorld();
          lastEmittedCamDir.copy(_goalDir);
          lastEmittedEast.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
          suppressCamEmit = false;
          requestRender();
        } else {
          cameraGoalDist = len;
          _targetCamPos.copy(_goalDir).multiplyScalar(len);
          cameraGoalActive = true;
          requestRender();
        }
      },
      resetCamera() {
        cameraGoalDist = defaultDist;
        _targetCamPos.copy(DEFAULT_CAMERA_POS).setLength(defaultDist);
        cameraGoalActive = true;
        requestRender();
      },
    };

    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let downButton = 0;
    let lastHoverCheck = 0;

    function pickProvinceId(clientX: number, clientY: number): string | null {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(pointer, camera);
      const { layerMode: lm, hoverDepthLayer: depthLayer } = stateRef.current;
      const maxRank = lm === 'all' ? LAYER_RANK[depthLayer] : LAYER_RANK[lm];

      const activeMeshes = raycastMeshes.filter((m) => {
        if (!m.visible || !m.parent?.visible) return false;
        const lid = m.userData.layerId as LayerId | undefined;
        if (!lid) return false;
        if (lm === 'all') {
          return LAYER_RANK[lid] <= maxRank;
        }
        return lid === lm;
      });

      const hits = raycaster.intersectObjects(activeMeshes, false);
      if (hits.length === 0) return null;

      return (hits[0].object.userData.provinceId as string) ?? null;
    }

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
      downButton = e.button;
    };

    const onPointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (dist > 6) return;
      const button = e.button ?? downButton;
      if (button !== 0 && button !== 2) return;
      const provId = pickProvinceId(e.clientX, e.clientY);
      callbacksRef.current.onSelectProvince(provId, {
        button,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey || e.metaKey,
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 35) return;
      lastHoverCheck = now;

      const provId = pickProvinceId(e.clientX, e.clientY);
      if (provId !== pointerHoveredProvId) {
        pointerHoveredProvId = provId;
        updateHoverEmissiveAndBorder();
        requestRender();
      }

      if (!provId) {
        renderer.domElement.style.cursor = 'grab';
        callbacksRef.current.onHoverProvince(null);
        return;
      }
      renderer.domElement.style.cursor = 'pointer';
      const pv = stateRef.current.viewState.provinces.find((p) => p.province.id === provId) ?? null;
      callbacksRef.current.onHoverProvince(pv, { x: e.clientX, y: e.clientY });
    };

    const onPointerLeave = () => {
      if (pointerHoveredProvId !== null) {
        pointerHoveredProvId = null;
        updateHoverEmissiveAndBorder();
        requestRender();
      }
      callbacksRef.current.onHoverProvince(null);
    };

    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    const onResize = () => {
      if (!mount) return;
      const w = Math.max(120, mount.clientWidth || window.innerWidth);
      const h = Math.max(120, mount.clientHeight || window.innerHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      // Refit on resize or inset swap, unless the player has chosen their own zoom
      const nextDefault = fitDistance(w, h);
      if (Math.abs(camera.position.length() - defaultDist) < 0.05) {
        camera.position.setLength(nextDefault);
        cameraGoalDist = nextDefault;
      }
      defaultDist = nextDefault;
      requestRender();
    };
    window.addEventListener('resize', onResize);
    const resizeObserver = new ResizeObserver(() => onResize());
    resizeObserver.observe(mount);

    controls.update();
    maybeEmitCameraBasis(true);
    rebuildDynamicUnitsAndOrders();
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      controls.dispose();
      disposeObjectSubtree(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
      sceneApiRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneApiRef.current?.syncVisualState();
  }, [
    viewState,
    layerMode,
    hoverDepthLayer,
    showTunnels,
    hiddenProvinceIds,
    selectedProvinceId,
    selectedUnitId,
    supportSourceProvinceId,
    convoyArmyProvinceId,
    highlightedTargetIds,
    hideLiveOrders,
    showPingAlerts,
    pingRevealedProvinceIds,
    historicalOrders,
    historicalRetreats,
  ]);

  useEffect(() => {
    // Also refits the camera, then redraws with or without labels
    window.dispatchEvent(new Event('resize'));
  }, [inset]);

  useEffect(() => {
    sceneApiRef.current?.syncPreviewOnly();
  }, [previewOrder]);

  useEffect(() => {
    sceneApiRef.current?.syncHoverOnly();
  }, [externalHoveredProvinceId]);

  useEffect(() => {
    if (cameraResetTrigger > 0) {
      sceneApiRef.current?.resetCamera();
    }
  }, [cameraResetTrigger]);

  useEffect(() => {
    if (focusProvinceTrigger) {
      sceneApiRef.current?.focusOnProvince(
        focusProvinceTrigger.provinceId,
        focusProvinceTrigger.useDefaultZoom
      );
    }
  }, [focusProvinceTrigger]);

  useEffect(() => {
    if (externalCameraDir) {
      sceneApiRef.current?.applyExternalDirection(
        externalCameraDir.dir,
        externalCameraDir.instant ?? true
      );
    }
  }, [externalCameraDir]);

  return <div ref={containerRef} className="w-full h-full relative outline-none" />;
}
