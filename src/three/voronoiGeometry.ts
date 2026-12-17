import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { LayerId, TerrainType, Vec3Tuple } from '../shared/types.ts';

const _segUp = new THREE.Vector3(0, 1, 0);
const _segDir = new THREE.Vector3();
const _segMid = new THREE.Vector3();
const _segQuat = new THREE.Quaternion();
const _segMatrix = new THREE.Matrix4();
const _segScale = new THREE.Vector3(1, 1, 1);

function normalizeTuple(v: Vec3Tuple): Vec3Tuple {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function sphericalReliefOffset(
  dir: Vec3Tuple,
  relief: { layer: LayerId; terrain: TerrainType } | undefined,
  kind: 'centroid' | 'mid'
): number {
  if (!relief) return 0;

  // Multi-frequency deterministic spherical waves for natural ridges/chaos/seamounts
  const ridgeA = Math.sin(dir.x * 7.3 + dir.y * 5.9 + dir.z * 4.1);
  const ridgeB = Math.cos(dir.y * 11.2 - dir.z * 8.4 + dir.x * 3.7);
  const micro = Math.sin(dir.z * 16.5 + dir.x * 13.1 - dir.y * 9.8);
  const ridgePattern = Math.abs(ridgeA * 0.6 + ridgeB * 0.4); // sharp linea-style crest

  if (relief.layer === 'surface') {
    const plain = (ridgeA * 0.45 + ridgeB * 0.35 + micro * 0.2) * 0.016;
    const linea = (ridgePattern - 0.42) * 0.018;
    const raw = plain + linea;
    return kind === 'centroid' ? raw * 0.42 : raw;
  }

  if (relief.layer === 'caves') {
    if (kind === 'centroid') {
      // Recessed cavern vault floor so units rest inside sculpted caverns
      return relief.terrain === 'flooded-cavern' ? -0.016 : -0.011;
    }
    // Raised crystalline cavern rims around the interior perimeter
    return 0.016 + (ridgeA * 0.5 + micro * 0.5) * 0.008;
  }

  // Ocean layer
  if (relief.terrain === 'hydrothermal-vent') {
    if (kind === 'centroid') {
      // Vent chimney crater lip
      return 0.007;
    }
    // Seamount volcanic shoulder
    return 0.019 + (ridgeB * 0.5 + micro * 0.5) * 0.006;
  }

  // Abyssal ocean trench/basin contour
  const abyss = (ridgeA * 0.5 + ridgeB * 0.5) * 0.009;
  return kind === 'centroid' ? abyss * 0.45 : abyss;
}

function buildRingPoints(
  polygon: Vec3Tuple[],
  centroid: Vec3Tuple,
  edgeSubdivisions: number
): { ringPoints: Vec3Tuple[]; midRing: Vec3Tuple[] } {
  const ringPoints: Vec3Tuple[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    for (let s = 0; s < edgeSubdivisions; s++) {
      const t = s / edgeSubdivisions;
      ringPoints.push(
        normalizeTuple({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
        })
      );
    }
  }

  const midRing: Vec3Tuple[] = ringPoints.map((pt) =>
    normalizeTuple({
      x: centroid.x * 0.45 + pt.x * 0.55,
      y: centroid.y * 0.45 + pt.y * 0.55,
      z: centroid.z * 0.45 + pt.z * 0.55,
    })
  );

  return { ringPoints, midRing };
}

/**
 * Ensures consistent counter-clockwise winding when viewed from outside the sphere
 * (so faceNormal · centroid > 0).
 */
function ensureOutwardPolygonOrder(
  polygon: Vec3Tuple[],
  centroid: Vec3Tuple
): Vec3Tuple[] {
  if (polygon.length < 3) return polygon;
  const v0 = new THREE.Vector3(polygon[0].x, polygon[0].y, polygon[0].z);
  const v1 = new THREE.Vector3(polygon[1].x, polygon[1].y, polygon[1].z);
  const v2 = new THREE.Vector3(polygon[2].x, polygon[2].y, polygon[2].z);
  const faceNormal = new THREE.Vector3()
    .subVectors(v1, v0)
    .cross(new THREE.Vector3().subVectors(v2, v0));
  const cVec = new THREE.Vector3(centroid.x, centroid.y, centroid.z);
  if (faceNormal.dot(cVec) < 0) {
    return [...polygon].reverse();
  }
  return polygon;
}

/**
 * Builds a closed 3D spherical wedge/prism BufferGeometry spanning [innerRadius, outerRadius]
 * with sculpted outer spherical cap, inner spherical cap, and radial side walls so concentric layers
 * physically touch, show geological thickness, and stay watertight along shared borders.
 */
export function createSphericalShellCellGeometry(
  polygon: Vec3Tuple[],
  centroid: Vec3Tuple,
  innerRadius: number,
  outerRadius: number,
  edgeSubdivisions = 4,
  relief?: { layer: LayerId; terrain: TerrainType }
): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  if (polygon.length < 3) return geom;

  const orderedPoly = ensureOutwardPolygonOrder(polygon, centroid);
  const { ringPoints, midRing } = buildRingPoints(orderedPoly, centroid, edgeSubdivisions);
  const nPts = ringPoints.length;

  // Precompute displaced outer-cap positions (borders stay locked at exact outerRadius)
  const rCentroid = outerRadius + sphericalReliefOffset(centroid, relief, 'centroid');
  const outerCentroid: Vec3Tuple = {
    x: centroid.x * rCentroid,
    y: centroid.y * rCentroid,
    z: centroid.z * rCentroid,
  };
  const outerMid: Vec3Tuple[] = midRing.map((m) => {
    const r = outerRadius + sphericalReliefOffset(m, relief, 'mid');
    return { x: m.x * r, y: m.y * r, z: m.z * r };
  });
  const outerRing: Vec3Tuple[] = ringPoints.map((rPt) => ({
    x: rPt.x * outerRadius,
    y: rPt.y * outerRadius,
    z: rPt.z * outerRadius,
  }));

  // Accumulate smooth normals from sculpted outer-cap triangles
  const accumCentroid: Vec3Tuple = { x: 0, y: 0, z: 0 };
  const accumMid: Vec3Tuple[] = Array.from({ length: nPts }, () => ({ x: 0, y: 0, z: 0 }));
  const accumRing: Vec3Tuple[] = Array.from({ length: nPts }, () => ({ x: 0, y: 0, z: 0 }));

  const addTriNormal = (
    p1: Vec3Tuple,
    p2: Vec3Tuple,
    p3: Vec3Tuple,
    acc1: Vec3Tuple,
    acc2: Vec3Tuple,
    acc3: Vec3Tuple
  ) => {
    const ux = p2.x - p1.x;
    const uy = p2.y - p1.y;
    const uz = p2.z - p1.z;
    const vx = p3.x - p1.x;
    const vy = p3.y - p1.y;
    const vz = p3.z - p1.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    acc1.x += nx; acc1.y += ny; acc1.z += nz;
    acc2.x += nx; acc2.y += ny; acc2.z += nz;
    acc3.x += nx; acc3.y += ny; acc3.z += nz;
  };

  for (let i = 0; i < nPts; i++) {
    const next = (i + 1) % nPts;
    addTriNormal(outerCentroid, outerMid[i], outerMid[next], accumCentroid, accumMid[i], accumMid[next]);
    addTriNormal(outerMid[i], outerRing[i], outerRing[next], accumMid[i], accumRing[i], accumRing[next]);
    addTriNormal(outerMid[i], outerRing[next], outerMid[next], accumMid[i], accumRing[next], accumMid[next]);
  }

  const normCentroid = normalizeTuple(
    accumCentroid.x === 0 && accumCentroid.y === 0 && accumCentroid.z === 0 ? centroid : accumCentroid
  );
  const normMid = accumMid.map((acc, idx) =>
    normalizeTuple(acc.x === 0 && acc.y === 0 && acc.z === 0 ? midRing[idx] : acc)
  );
  // Blend border vertex normals subtly toward unit outward direction so adjacent cells shade smoothly
  const normRing = accumRing.map((acc, idx) => {
    const raw = acc.x === 0 && acc.y === 0 && acc.z === 0 ? ringPoints[idx] : normalizeTuple(acc);
    return normalizeTuple({
      x: raw.x * 0.65 + ringPoints[idx].x * 0.35,
      y: raw.y * 0.65 + ringPoints[idx].y * 0.35,
      z: raw.z * 0.65 + ringPoints[idx].z * 0.35,
    });
  });

  const positions: number[] = [];
  const normals: number[] = [];
  const capFactors: number[] = [];

  const pushTriAbs = (
    p1: Vec3Tuple,
    p2: Vec3Tuple,
    p3: Vec3Tuple,
    n1: Vec3Tuple,
    n2: Vec3Tuple,
    n3: Vec3Tuple,
    c1: number,
    c2: number,
    c3: number
  ) => {
    positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z);
    normals.push(n1.x, n1.y, n1.z, n2.x, n2.y, n2.z, n3.x, n3.y, n3.z);
    capFactors.push(c1, c2, c3);
  };

  const pushTriScaled = (
    p1: Vec3Tuple,
    r1: number,
    p2: Vec3Tuple,
    r2: number,
    p3: Vec3Tuple,
    r3: number,
    n1: Vec3Tuple,
    n2: Vec3Tuple,
    n3: Vec3Tuple
  ) => {
    positions.push(
      p1.x * r1, p1.y * r1, p1.z * r1,
      p2.x * r2, p2.y * r2, p2.z * r2,
      p3.x * r3, p3.y * r3, p3.z * r3
    );
    normals.push(
      n1.x, n1.y, n1.z,
      n2.x, n2.y, n2.z,
      n3.x, n3.y, n3.z
    );
    capFactors.push(0, 0, 0);
  };

  const neg = (v: Vec3Tuple): Vec3Tuple => ({ x: -v.x, y: -v.y, z: -v.z });

  for (let i = 0; i < nPts; i++) {
    const next = (i + 1) % nPts;
    const mA = midRing[i];
    const mB = midRing[next];
    const rA = ringPoints[i];
    const rB = ringPoints[next];

    // 1. Sculpted Outer Spherical Cap (outward normals + capFactor gradient)
    pushTriAbs(outerCentroid, outerMid[i], outerMid[next], normCentroid, normMid[i], normMid[next], 1.0, 0.55, 0.55);
    pushTriAbs(outerMid[i], outerRing[i], outerRing[next], normMid[i], normRing[i], normRing[next], 0.55, 0.0, 0.0);
    pushTriAbs(outerMid[i], outerRing[next], outerMid[next], normMid[i], normRing[next], normMid[next], 0.55, 0.0, 0.55);

    // 2. Inner Spherical Cap (inward normals, reversed winding)
    pushTriScaled(centroid, innerRadius, mB, innerRadius, mA, innerRadius, neg(centroid), neg(mB), neg(mA));
    pushTriScaled(mA, innerRadius, rB, innerRadius, rA, innerRadius, neg(mA), neg(rB), neg(rA));
    pushTriScaled(mA, innerRadius, mB, innerRadius, rB, innerRadius, neg(mA), neg(mB), neg(rB));

    // 3. Radial Side Wall Quad along edge (rA -> rB)
    const edgeX = rB.x - rA.x;
    const edgeY = rB.y - rA.y;
    const edgeZ = rB.z - rA.z;
    const edgeMid = normalizeTuple({ x: rA.x + rB.x, y: rA.y + rB.y, z: rA.z + rB.z });
    const latNormal = normalizeTuple({
      x: edgeY * edgeMid.z - edgeZ * edgeMid.y,
      y: edgeZ * edgeMid.x - edgeX * edgeMid.z,
      z: edgeX * edgeMid.y - edgeY * edgeMid.x,
    });

    pushTriScaled(rA, innerRadius, rB, innerRadius, rB, outerRadius, latNormal, latNormal, latNormal);
    pushTriScaled(rA, innerRadius, rB, outerRadius, rA, outerRadius, latNormal, latNormal, latNormal);
  }

  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aCapFactor', new THREE.Float32BufferAttribute(capFactors, 1));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds crisp 3D cell wireframe edges: outer spherical border loop, inner/bottom spherical
 * border loop (offset cleanly above innerRadius so it never clips into the lower shell),
 * and radial corner pillars connecting bottom <-> top.
 */
export function createSphericalShellWireframeGeometry(
  polygon: Vec3Tuple[],
  innerRadius: number,
  outerRadius: number,
  edgeSubdivisions = 4
): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const rTop = outerRadius + 0.008;
  const rBottom = innerRadius + 0.008;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    for (let s = 0; s < edgeSubdivisions; s++) {
      const t0 = s / edgeSubdivisions;
      const t1 = (s + 1) / edgeSubdivisions;
      const n0 = normalizeTuple({
        x: a.x + (b.x - a.x) * t0,
        y: a.y + (b.y - a.y) * t0,
        z: a.z + (b.z - a.z) * t0,
      });
      const n1 = normalizeTuple({
        x: a.x + (b.x - a.x) * t1,
        y: a.y + (b.y - a.y) * t1,
        z: a.z + (b.z - a.z) * t1,
      });
      // Outer (top) perimeter segment
      pts.push(
        new THREE.Vector3(n0.x * rTop, n0.y * rTop, n0.z * rTop),
        new THREE.Vector3(n1.x * rTop, n1.y * rTop, n1.z * rTop)
      );
      // Inner (bottom) perimeter segment
      pts.push(
        new THREE.Vector3(n0.x * rBottom, n0.y * rBottom, n0.z * rBottom),
        new THREE.Vector3(n1.x * rBottom, n1.y * rBottom, n1.z * rBottom)
      );
    }

    // Radial corner pillar connecting bottom <-> top
    pts.push(
      new THREE.Vector3(a.x * rBottom, a.y * rBottom, a.z * rBottom),
      new THREE.Vector3(a.x * rTop, a.y * rTop, a.z * rTop)
    );
  }

  return new THREE.BufferGeometry().setFromPoints(pts);
}

/**
 * Builds a sharp, genuinely bold 3D polygonal outline along the outer perimeter of a spherical
 * Voronoi cell using straight cylinder segments and corner joint spheres (zero spline overshoot).
 */
export function createBoldBorderTubeGeometry(
  polygon: Vec3Tuple[],
  outerRadius: number,
  tubeRadius = 0.015,
  edgeSubdivisions = 4
): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const rEdge = outerRadius + 0.016;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    for (let s = 0; s < edgeSubdivisions; s++) {
      const t = s / edgeSubdivisions;
      const n = normalizeTuple({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
      });
      pts.push(new THREE.Vector3(n.x * rEdge, n.y * rEdge, n.z * rEdge));
    }
  }

  if (pts.length < 3) return new THREE.BufferGeometry();

  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    _segDir.subVectors(p1, p0);
    const len = _segDir.length();
    if (len > 1e-5) {
      _segDir.divideScalar(len);
      _segMid.addVectors(p0, p1).multiplyScalar(0.5);
      _segQuat.setFromUnitVectors(_segUp, _segDir);
      _segMatrix.compose(_segMid, _segQuat, _segScale);

      const segGeom = new THREE.CylinderGeometry(tubeRadius, tubeRadius, len, 6, 1, false);
      segGeom.applyMatrix4(_segMatrix);
      parts.push(segGeom);
    }

    const capGeom = new THREE.SphereGeometry(tubeRadius * 1.04, 6, 5);
    capGeom.translate(p0.x, p0.y, p0.z);
    parts.push(capGeom);
  }

  const merged = mergeGeometries(parts, false);
  for (const g of parts) {
    g.dispose();
  }
  if (!merged) return new THREE.BufferGeometry();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds an equilateral triangle outline in the XY plane with uniform tube thickness
 * and rounded corner joints, used to distinguish Convoy orders from circular Hold rings.
 */
export function createTriangleRingGeometry(
  circumRadius = 0.215,
  tubeRadius = 0.018
): THREE.BufferGeometry {
  const verts = [
    new THREE.Vector3(0, circumRadius, 0),
    new THREE.Vector3(-0.8660254 * circumRadius, -0.5 * circumRadius, 0),
    new THREE.Vector3(0.8660254 * circumRadius, -0.5 * circumRadius, 0),
  ];

  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const p0 = verts[i];
    const p1 = verts[(i + 1) % 3];
    _segDir.subVectors(p1, p0);
    const len = _segDir.length();
    if (len > 1e-5) {
      _segDir.divideScalar(len);
      _segMid.addVectors(p0, p1).multiplyScalar(0.5);
      _segQuat.setFromUnitVectors(_segUp, _segDir);
      _segMatrix.compose(_segMid, _segQuat, _segScale);

      const edgeGeom = new THREE.CylinderGeometry(tubeRadius, tubeRadius, len, 8, 1, false);
      edgeGeom.applyMatrix4(_segMatrix);
      parts.push(edgeGeom);
    }

    const jointGeom = new THREE.SphereGeometry(tubeRadius * 1.03, 8, 6);
    jointGeom.translate(p0.x, p0.y, p0.z);
    parts.push(jointGeom);
  }

  const merged = mergeGeometries(parts, false);
  for (const g of parts) {
    g.dispose();
  }
  if (!merged) return new THREE.BufferGeometry();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds a low-poly hexagonal outline in the XY plane with uniform tube thickness
 * and rounded corner joints, replacing circular rings for hold orders to reduce poly count.
 */
export function createHexagonRingGeometry(
  circumRadius = 0.185,
  tubeRadius = 0.016
): THREE.BufferGeometry {
  const verts: THREE.Vector3[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3 - Math.PI / 6;
    verts.push(new THREE.Vector3(Math.cos(angle) * circumRadius, Math.sin(angle) * circumRadius, 0));
  }

  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const p0 = verts[i];
    const p1 = verts[(i + 1) % 6];
    _segDir.subVectors(p1, p0);
    const len = _segDir.length();
    if (len > 1e-5) {
      _segDir.divideScalar(len);
      _segMid.addVectors(p0, p1).multiplyScalar(0.5);
      _segQuat.setFromUnitVectors(_segUp, _segDir);
      _segMatrix.compose(_segMid, _segQuat, _segScale);

      const edgeGeom = new THREE.CylinderGeometry(tubeRadius, tubeRadius, len, 4, 1, false);
      edgeGeom.applyMatrix4(_segMatrix);
      parts.push(edgeGeom);
    }

    const jointGeom = new THREE.SphereGeometry(tubeRadius * 1.02, 6, 4);
    jointGeom.translate(p0.x, p0.y, p0.z);
    parts.push(jointGeom);
  }

  const merged = mergeGeometries(parts, false);
  for (const g of parts) {
    g.dispose();
  }
  if (!merged) return new THREE.BufferGeometry();
  merged.computeBoundingSphere();
  return merged;
}

