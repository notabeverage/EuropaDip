import type { CameraBasis, Vec3Tuple } from './types.ts';

export const MIN_POLAR_RAD = 0.022;
export const DEFAULT_CAMERA_DIR: Vec3Tuple = (() => {
  const len = Math.hypot(0, 4.4, 11.8);
  return { x: 0, y: 4.4 / len, z: 11.8 / len };
})();

// Equal Earth (Savric, Patterson, Jenny 2018) constants
const EE_A1 = 1.340264;
const EE_A2 = -0.081106;
const EE_A3 = 0.000893;
const EE_A4 = 0.003796;
const EE_M = Math.sqrt(3) / 2;

export const EE_MAX_X = (2 * Math.sqrt(3) * Math.PI) / (3 * EE_A1);
export const EE_MAX_Y = (() => {
  const thetaMax = Math.asin(EE_M);
  const t2 = thetaMax * thetaMax;
  const t6 = t2 * t2 * t2;
  return thetaMax * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2));
})();

export interface NormPoint2D {
  x: number;
  y: number;
}

interface LonLat {
  lon: number;
  lat: number;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function normalizeVec3(v: Vec3Tuple): Vec3Tuple {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-8) return { ...DEFAULT_CAMERA_DIR };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function angularDistance(a: Vec3Tuple, b: Vec3Tuple): number {
  return Math.acos(clamp(dot3(a, b), -1, 1));
}

export function slerpVec3(aInput: Vec3Tuple, bInput: Vec3Tuple, t: number): Vec3Tuple {
  const a = normalizeVec3(aInput);
  const b = normalizeVec3(bInput);
  const omega = Math.acos(clamp(dot3(a, b), -1, 1));
  if (omega < 1e-4) {
    return normalizeVec3({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
    });
  }
  const sinO = Math.sin(omega);
  const wA = Math.sin((1 - t) * omega) / sinO;
  const wB = Math.sin(t * omega) / sinO;
  return normalizeVec3({
    x: a.x * wA + b.x * wB,
    y: a.y * wA + b.y * wB,
    z: a.z * wA + b.z * wB,
  });
}

/**
 * Clamps a unit direction's polar angle away from the exact +/-Y poles to match
 * OrbitControls (minPolarAngle = 0.02), guaranteeing smooth azimuthal behavior.
 */
export function clampPolarDir(dirInput: Vec3Tuple, minPolarRad = MIN_POLAR_RAD): Vec3Tuple {
  const d = normalizeVec3(dirInput);
  const maxY = Math.cos(minPolarRad);
  if (Math.abs(d.y) <= maxY) return d;
  const clampedY = d.y > 0 ? maxY : -maxY;
  const horizLen = Math.hypot(d.x, d.z);
  const targetHoriz = Math.sqrt(Math.max(0, 1 - clampedY * clampedY));
  if (horizLen < 1e-7) {
    return { x: 0, y: clampedY, z: targetHoriz };
  }
  return {
    x: (d.x / horizLen) * targetHoriz,
    y: clampedY,
    z: (d.z / horizLen) * targetHoriz,
  };
}

/**
 * Builds an orthonormal camera tangent basis aligned with world +Y (matching Three.js OrbitControls),
 * without any discontinuous threshold flips near the poles.
 */
export function buildConsistentCameraBasis(
  dirInput: Vec3Tuple,
  fallbackEast?: Vec3Tuple
): CameraBasis {
  const dir = normalizeVec3(dirInput);
  const worldUp: Vec3Tuple = { x: 0, y: 1, z: 0 };
  const rawEast = cross3(worldUp, dir);
  const eastLen = Math.hypot(rawEast.x, rawEast.y, rawEast.z);

  let east: Vec3Tuple;
  if (eastLen > 1e-6) {
    east = { x: rawEast.x / eastLen, y: rawEast.y / eastLen, z: rawEast.z / eastLen };
  } else if (fallbackEast) {
    const dotE = dot3(fallbackEast, dir);
    const ortho = {
      x: fallbackEast.x - dotE * dir.x,
      y: fallbackEast.y - dotE * dir.y,
      z: fallbackEast.z - dotE * dir.z,
    };
    const oLen = Math.hypot(ortho.x, ortho.y, ortho.z);
    east = oLen > 1e-6 ? { x: ortho.x / oLen, y: ortho.y / oLen, z: ortho.z / oLen } : { x: 1, y: 0, z: 0 };
  } else {
    east = { x: 1, y: 0, z: 0 };
  }

  const north = normalizeVec3(cross3(dir, east));
  return { dir, east, north };
}

export function vec3ToLonLat(vInput: Vec3Tuple): LonLat {
  const v = normalizeVec3(vInput);
  return {
    lon: Math.atan2(v.x, v.z),
    lat: Math.asin(clamp(v.y, -1, 1)),
  };
}

export function projectEqualEarthNorm(lon: number, lat: number): NormPoint2D {
  const clampedLon = clamp(lon, -Math.PI, Math.PI);
  const clampedLat = clamp(lat, -Math.PI / 2, Math.PI / 2);
  const theta = Math.asin(clamp(EE_M * Math.sin(clampedLat), -1, 1));
  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const denom = 3 * (EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2));
  return {
    x: (2 * Math.sqrt(3) * clampedLon * Math.cos(theta)) / denom,
    y: theta * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2)),
  };
}

export function projectVec3EqualEarthNorm(vInput: Vec3Tuple): NormPoint2D {
  const { lon, lat } = vec3ToLonLat(vInput);
  return projectEqualEarthNorm(lon, lat);
}

export function equalEarthOvalOutlineNorm(steps = 72): NormPoint2D[] {
  const pts: NormPoint2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const lat = -Math.PI / 2 + (i / steps) * Math.PI;
    pts.push(projectEqualEarthNorm(Math.PI, lat));
  }
  for (let i = 0; i <= steps; i++) {
    const lat = Math.PI / 2 - (i / steps) * Math.PI;
    pts.push(projectEqualEarthNorm(-Math.PI, lat));
  }
  return pts;
}

export function equalEarthGraticuleNorm(): NormPoint2D[][] {
  const lines: NormPoint2D[][] = [];
  const latDegs = [-60, -30, 0, 30, 60];
  for (const deg of latDegs) {
    const lat = (deg * Math.PI) / 180;
    const pts: NormPoint2D[] = [];
    for (let i = 0; i <= 48; i++) {
      const lon = -Math.PI + (i / 48) * Math.PI * 2;
      pts.push(projectEqualEarthNorm(lon, lat));
    }
    lines.push(pts);
  }
  for (let lonDeg = -150; lonDeg <= 150; lonDeg += 30) {
    const lon = (lonDeg * Math.PI) / 180;
    const pts: NormPoint2D[] = [];
    for (let i = 0; i <= 40; i++) {
      const lat = -Math.PI / 2 + (i / 40) * Math.PI;
      pts.push(projectEqualEarthNorm(lon, lat));
    }
    lines.push(pts);
  }
  return lines;
}

function wrapDeltaLon(d: number): number {
  let out = d;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function densifySpherePolygon(verts: Vec3Tuple[], subSteps = 3): Vec3Tuple[] {
  if (verts.length < 3) return verts;
  const out: Vec3Tuple[] = [];
  for (let i = 0; i < verts.length; i++) {
    const a = normalizeVec3(verts[i]);
    const b = normalizeVec3(verts[(i + 1) % verts.length]);
    out.push(a);
    const omega = angularDistance(a, b);
    const steps = omega > 0.25 ? subSteps : 1;
    for (let s = 1; s < steps; s++) {
      out.push(slerpVec3(a, b, s / steps));
    }
  }
  return out;
}

function clipPolygonXMin(poly: LonLat[], minX: number): LonLat[] {
  if (poly.length === 0) return [];
  const out: LonLat[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const aIn = a.lon >= minX;
    const bIn = b.lon >= minX;
    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = (minX - a.lon) / (b.lon - a.lon || 1e-9);
      out.push({ lon: minX, lat: a.lat + (b.lat - a.lat) * t });
    } else if (!aIn && bIn) {
      const t = (minX - a.lon) / (b.lon - a.lon || 1e-9);
      out.push({ lon: minX, lat: a.lat + (b.lat - a.lat) * t });
      out.push(b);
    }
  }
  return out;
}

function clipPolygonXMax(poly: LonLat[], maxX: number): LonLat[] {
  if (poly.length === 0) return [];
  const out: LonLat[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const aIn = a.lon <= maxX;
    const bIn = b.lon <= maxX;
    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = (maxX - a.lon) / (b.lon - a.lon || 1e-9);
      out.push({ lon: maxX, lat: a.lat + (b.lat - a.lat) * t });
    } else if (!aIn && bIn) {
      const t = (maxX - a.lon) / (b.lon - a.lon || 1e-9);
      out.push({ lon: maxX, lat: a.lat + (b.lat - a.lat) * t });
      out.push(b);
    }
  }
  return out;
}

function clipPolygonBand(poly: LonLat[], minX: number, maxX: number): LonLat[] {
  return clipPolygonXMax(clipPolygonXMin(poly, minX), maxX);
}

function densifyVerticalLimbEdges(poly: LonLat[]): LonLat[] {
  if (poly.length < 3) return poly;
  const out: LonLat[] = [];
  const EPS = 1e-4;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    out.push(a);
    if (
      (Math.abs(a.lon - Math.PI) < EPS && Math.abs(b.lon - Math.PI) < EPS) ||
      (Math.abs(a.lon + Math.PI) < EPS && Math.abs(b.lon + Math.PI) < EPS)
    ) {
      const dLat = Math.abs(b.lat - a.lat);
      if (dLat > 0.08) {
        const steps = Math.min(10, Math.ceil(dLat / 0.12));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          out.push({ lon: a.lon, lat: a.lat + (b.lat - a.lat) * t });
        }
      }
    }
  }
  return out;
}

/**
 * Projects a spherical polygon into 1+ closed normalized Equal Earth rings,
 * cleanly splitting polygons that cross +/-180 deg and properly capping polar-enclosing cells.
 */
export function buildEqualEarthPolygonRings(
  rawPolygon: Vec3Tuple[],
  centroid: Vec3Tuple
): NormPoint2D[][] {
  if (rawPolygon.length < 3) return [];
  const dense = densifySpherePolygon(rawPolygon, 3);
  const rawLL = dense.map(vec3ToLonLat);

  // Measure net azimuthal winding to detect cells enclosing North or South Pole
  let closedTurn = 0;
  let seamIndex = -1;
  let seamDelta = 0;
  for (let i = 0; i < rawLL.length; i++) {
    const a = rawLL[i];
    const b = rawLL[(i + 1) % rawLL.length];
    const dl = wrapDeltaLon(b.lon - a.lon);
    closedTurn += dl;
    if (Math.abs(b.lon - a.lon) > Math.PI && seamIndex === -1) {
      seamIndex = i;
      seamDelta = dl;
    }
  }

  // Case 1: Polar-enclosing cell (contains +Y or -Y pole)
  if (Math.abs(closedTurn) > Math.PI) {
    const poleLat = centroid.y >= 0 ? Math.PI / 2 : -Math.PI / 2;
    const ordered: LonLat[] = [];
    const start = seamIndex >= 0 ? (seamIndex + 1) % rawLL.length : 0;
    for (let k = 0; k < rawLL.length; k++) {
      ordered.push(rawLL[(start + k) % rawLL.length]);
    }
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const dl = seamIndex >= 0 ? seamDelta : wrapDeltaLon(first.lon - last.lon);
    const leftLimbLon = dl >= 0 ? -Math.PI : Math.PI;
    const rightLimbLon = -leftLimbLon;

    // Interpolate exact crossing latitude on the +/-pi meridian
    const distToRight = Math.abs(rightLimbLon - last.lon);
    const distFromLeft = Math.abs(first.lon - leftLimbLon);
    const tSeam = distToRight / Math.max(1e-6, distToRight + distFromLeft);
    const seamLat = last.lat + (first.lat - last.lat) * clamp(tSeam, 0, 1);

    const ringLL: LonLat[] = [
      { lon: leftLimbLon, lat: seamLat },
      ...ordered,
      { lon: rightLimbLon, lat: seamLat },
      { lon: rightLimbLon, lat: poleLat },
      { lon: 0, lat: poleLat },
      { lon: leftLimbLon, lat: poleLat },
    ];
    const densified = densifyVerticalLimbEdges(ringLL);
    return [densified.map((pt) => projectEqualEarthNorm(pt.lon, pt.lat))];
  }

  // Case 2: Standard or antimeridian-crossing cell
  const unwrapped: LonLat[] = [rawLL[0]];
  for (let i = 1; i < rawLL.length; i++) {
    const prev = unwrapped[i - 1];
    const dl = wrapDeltaLon(rawLL[i].lon - prev.lon);
    unwrapped.push({ lon: prev.lon + dl, lat: rawLL[i].lat });
  }

  const minLon = Math.min(...unwrapped.map((p) => p.lon));
  const maxLon = Math.max(...unwrapped.map((p) => p.lon));

  if (minLon >= -Math.PI && maxLon <= Math.PI) {
    return [unwrapped.map((pt) => projectEqualEarthNorm(pt.lon, pt.lat))];
  }

  const slices: LonLat[][] = [];
  for (const [bandMin, bandMax, shift] of [
    [-Math.PI * 3, -Math.PI, Math.PI * 2],
    [-Math.PI, Math.PI, 0],
    [Math.PI, Math.PI * 3, -Math.PI * 2],
  ] as const) {
    const clipped = clipPolygonBand(unwrapped, bandMin, bandMax);
    if (clipped.length >= 3) {
      const shifted = clipped.map((p) => ({ lon: clamp(p.lon + shift, -Math.PI, Math.PI), lat: p.lat }));
      slices.push(densifyVerticalLimbEdges(shifted));
    }
  }

  return slices.map((ring) => ring.map((pt) => projectEqualEarthNorm(pt.lon, pt.lat)));
}

/**
 * Splits a sampled spherical trajectory into clean continuous Equal Earth polylines
 * whenever the path crosses the +/-180 deg antimeridian.
 */
export function splitEqualEarthPolyline(samples: Vec3Tuple[]): NormPoint2D[][] {
  if (samples.length < 2) return [];
  const ll = samples.map(vec3ToLonLat);
  const segments: NormPoint2D[][] = [];
  let current: NormPoint2D[] = [projectEqualEarthNorm(ll[0].lon, ll[0].lat)];

  for (let i = 1; i < ll.length; i++) {
    const a = ll[i - 1];
    const b = ll[i];
    const diff = b.lon - a.lon;
    if (Math.abs(diff) > Math.PI) {
      // Crosses antimeridian
      const exitLon = a.lon >= 0 ? Math.PI : -Math.PI;
      const enterLon = -exitLon;
      const dl = wrapDeltaLon(diff);
      const distA = Math.abs(exitLon - a.lon);
      const t = distA / Math.max(1e-6, Math.abs(dl));
      const crossLat = a.lat + (b.lat - a.lat) * clamp(t, 0, 1);

      current.push(projectEqualEarthNorm(exitLon, crossLat));
      if (current.length >= 2) segments.push(current);
      current = [projectEqualEarthNorm(enterLon, crossLat)];
    }
    current.push(projectEqualEarthNorm(b.lon, b.lat));
  }

  if (current.length >= 2) segments.push(current);
  return segments;
}
