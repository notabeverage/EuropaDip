import type {
  EuropaMap,
  LayerId,
  LayerShellBounds,
  PowerDef,
  ProvinceDef,
  TerrainType,
  TunnelLink,
  Vec3Tuple,
} from './types.ts';

export const LAYER_SHELLS: Record<LayerId, LayerShellBounds> = {
  ocean: { inner: 2.1, outer: 3.25 },
  caves: { inner: 3.254, outer: 3.85 },
  surface: { inner: 3.854, outer: 4.35 },
};

export const LAYER_RADII: Record<LayerId, number> = {
  ocean: LAYER_SHELLS.ocean.outer,
  caves: LAYER_SHELLS.caves.outer,
  surface: LAYER_SHELLS.surface.outer,
};

export const POWERS: PowerDef[] = [
  { id: 'jovian', code: 'JOV', name: 'Jovian Directorate', color: '#00E5FF', accentColor: '#80F3FF', homeLayer: 'surface' },
  { id: 'thrace', code: 'THR', name: 'Thrace Ice Syndicate', color: '#FFD400', accentColor: '#FFE875', homeLayer: 'surface' },
  { id: 'conamara', code: 'CON', name: 'Conamara Vanguard', color: '#FF2A40', accentColor: '#FF8592', homeLayer: 'surface' },
  { id: 'galileo', code: 'GAL', name: 'Galileo Pact', color: '#00E676', accentColor: '#80F5B8', homeLayer: 'surface' },
  { id: 'pelagic', code: 'PEL', name: 'Pelagic Cartel', color: '#9D4EDD', accentColor: '#C77DFF', homeLayer: 'surface' },
  { id: 'tycho', code: 'TYC', name: 'Tycho Borealis', color: '#2E6BFF', accentColor: '#82A8FF', homeLayer: 'surface' },
  { id: 'subcrustal', code: 'SUB', name: 'Sub-Crustal Commune', color: '#FF3DC8', accentColor: '#FF9CE3', homeLayer: 'surface' },
];

// 56 Surface Provinces (2x original 28)
const SURFACE_NAMES: Array<[string, string]> = [
  ['CON', 'Conamara Chaos'], ['THR', 'Thrace Macula'], ['TYC', 'Tyre Basin'], ['CAL', 'Callanish Ring'],
  ['PWI', 'Pwyll Crater'], ['CIL', 'Cilix Frost'], ['MAN', 'Manannan Ice'], ['TAL', 'Taliesin Shelf'],
  ['AGE', 'Agenor Linea'], ['CAD', 'Cadmus Ridge'], ['AST', 'Asterius Fracture'], ['BEL', 'Belus Mare'],
  ['MIN', 'Minos Drift'], ['RAD', 'Rhadamanthus'], ['SAR', 'Sarpedon Bay'], ['PHO', 'Phoenix Trench'],
  ['COR', 'Corick Reach'], ['HAR', 'Harmonia Crest'], ['SID', 'Sidon Sea'], ['LYB', 'Libya Flats'],
  ['THB', 'Thebes Shelf'], ['BOE', 'Boeotia Basin'], ['DEL', 'Delphi Ice'], ['ARG', 'Argos Plain'],
  ['AND', 'Androgeos'], ['EUR', 'Europa Prime'], ['ZEU', 'Zeus Escarpment'], ['NIO', 'Niobe Glacier'],
  ['ALC', 'Alcmena Reach'], ['AMN', 'Ammon Sea'], ['ANT', 'Antiopa Ridge'], ['ARC', 'Arcadia Scarp'],
  ['BAC', 'Bacchus Basin'], ['BRE', 'Bres Shelf'], ['CHA', 'Chaos North'], ['CLY', 'Clymene Bay'],
  ['COR2', 'Corinth Ice'], ['DAN', 'Danae Rift'], ['DIR', 'Dirce Mare'], ['ECH', 'Echion Flats'],
  ['ELE', 'Electra Sound'], ['EUP', 'Euphemus Crest'], ['GLF', 'Galatea Ice'], ['HEL', 'Helike Deep'],
  ['HYP', 'Hyperion Shelf'], ['IOB', 'Iobates Plain'], ['KRA', 'Kratos Ridge'], ['LAB', 'Labdacus Bay'],
  ['LAO', 'Laodice Flats'], ['MED', 'Medea Sea'], ['MEI', 'Meion Glacier'], ['MOR', 'Morpheus Ice'],
  ['NYX', 'Nyx Fracture'], ['ORH', 'Orpheus Drift'], ['POL', 'Polydorus Bay'], ['TEL', 'Telephassa'],
];

// 60 Ice Caves Provinces (2.5x original 24)
const CAVES_NAMES: Array<[string, string]> = [
  ['C01', 'Cryo Vault Alpha'], ['C02', 'Brine Grotto'], ['C03', 'Nadir Crevasse'], ['C04', 'Shatter Gallery'],
  ['C05', 'Frost Labyrinth'], ['C06', 'Halite Hollow'], ['C07', 'Glacial Chimney'], ['C08', 'Basal Cavern'],
  ['C09', 'Tidal Fracture'], ['C10', 'Rime Conduit'], ['C11', 'Shear Chamber'], ['C12', 'Icefall Vault'],
  ['C13', 'Permafrost Deep'], ['C14', 'Vortex Sink'], ['C15', 'Crystal Cleft'], ['C16', 'Echo Sub-Dome'],
  ['C17', 'Siphon Gallery'], ['C18', 'Drift Tunnel'], ['C19', 'Aether Hollow'], ['C20', 'Boreal Rift'],
  ['C21', 'Krakow Vault'], ['C22', 'Cinder Cavern'], ['C23', 'Prism Sinkhole'], ['C24', 'Abyssal Gate'],
  ['C25', 'Stalactite Hall'], ['C26', 'Basalt Ice Sink'], ['C27', 'Maelstrom Flume'], ['C28', 'Sub-Chaos Vault'],
  ['C29', 'Fissure Nine'], ['C30', 'Crevasse East'], ['C31', 'Polar Undervault'], ['C32', 'Frostbite Tube'],
  ['C33', 'Shiver Alcove'], ['C34', 'Tectonic Well'], ['C35', 'Vitreous Pit'], ['C36', 'Pillar Cavern'],
  ['C37', 'Shattered Dome'], ['C38', 'Blue Ice Crypt'], ['C39', 'Conduit West'], ['C40', 'Pressure Lock'],
  ['C41', 'Brine Cascade'], ['C42', 'Hollow Spires'], ['C43', 'Deep Wedge'], ['C44', 'Sunken Vault'],
  ['C45', 'Thermal Pocket'], ['C46', 'Crystalline Arch'], ['C47', 'Chasm Gallery'], ['C48', 'Vein Tunnel'],
  ['C49', 'Gossamer Cave'], ['C50', 'Silent Grotto'], ['C51', 'Basal Fracture'], ['C52', 'Glacier Heart'],
  ['C53', 'Ice-Vein Nexus'], ['C54', 'Salt Crystal Bay'], ['C55', 'Shadow Sink'], ['C56', 'Borehole Echo'],
  ['C57', 'Serrated Cleft'], ['C58', 'Rift Passage'], ['C59', 'Sub-Crust Core'], ['C60', 'Frozen Nadir'],
];

// 20 Subsurface Ocean Provinces (unchanged density)
const OCEAN_NAMES: Array<[string, string]> = [
  ['OC1', 'Abyssal Hadal'], ['OC2', 'Pelagic Core'], ['OC3', 'Hydrothermal Crown'], ['OC4', 'Siren Basin'],
  ['OC5', 'Benthic Rift'], ['OC6', 'Hadal Spire'], ['OC7', 'Leviathan Deep'], ['OC8', 'Thermal Bloom'],
  ['OC9', 'Nautilus Plain'], ['O10', 'Trench Horizon'], ['O11', 'Silicate Floor'], ['O12', 'Vortex Gyre'],
  ['O13', 'Mantle Seep'], ['O14', 'Bathyal Shelf'], ['O15', 'Chasm Current'], ['O16', 'Plume Caldera'],
  ['O17', 'Dark Current'], ['O18', 'Tidal Core'], ['O19', 'Sunken Ridge'], ['O20', 'Krakens Reach'],
];

function createSeededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function normalize(v: Vec3Tuple): Vec3Tuple {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dot(a: Vec3Tuple, b: Vec3Tuple): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function cross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function tangentBasis(n: Vec3Tuple): { u: Vec3Tuple; v: Vec3Tuple } {
  const ref: Vec3Tuple = Math.abs(n.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const u = normalize(cross(ref, n));
  const v = normalize(cross(n, u));
  return { u, v };
}

function generateSphericalSeeds(count: number, seed: number): Vec3Tuple[] {
  const rng = createSeededRandom(seed);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  let points: Vec3Tuple[] = [];

  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i + (rng() - 0.5) * 0.28;
    const raw: Vec3Tuple = {
      x: Math.cos(theta) * radiusAtY + (rng() - 0.5) * 0.12,
      y: y + (rng() - 0.5) * 0.11,
      z: Math.sin(theta) * radiusAtY + (rng() - 0.5) * 0.12,
    };
    points.push(normalize(raw));
  }

  for (let iter = 0; iter < 4; iter++) {
    const nextPoints: Vec3Tuple[] = points.map((p) => ({ ...p }));
    for (let i = 0; i < count; i++) {
      let fx = 0;
      let fy = 0;
      let fz = 0;
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const dx = points[i].x - points[j].x;
        const dy = points[i].y - points[j].y;
        const dz = points[i].z - points[j].z;
        const d2 = dx * dx + dy * dy + dz * dz + 0.01;
        const force = 0.06 / d2;
        fx += dx * force;
        fy += dy * force;
        fz += dz * force;
      }
      nextPoints[i] = normalize({
        x: points[i].x + fx * 0.14,
        y: points[i].y + fy * 0.14,
        z: points[i].z + fz * 0.14,
      });
    }
    points = nextPoints;
  }

  return points;
}

interface GnomonicVertex {
  X: number;
  Y: number;
}

function clipPolygonByHalfPlane(
  poly: GnomonicVertex[],
  A: number,
  B: number,
  C: number
): GnomonicVertex[] {
  if (poly.length === 0) return [];
  const out: GnomonicVertex[] = [];
  const EPS = -1e-7;

  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const currVal = A * curr.X + B * curr.Y + C;
    const prevVal = A * prev.X + B * prev.Y + C;
    const currInside = currVal >= EPS;
    const prevInside = prevVal >= EPS;

    if (currInside !== prevInside) {
      const denom = prevVal - currVal;
      const t = Math.abs(denom) > 1e-10 ? prevVal / denom : 0.5;
      out.push({
        X: prev.X + t * (curr.X - prev.X),
        Y: prev.Y + t * (curr.Y - prev.Y),
      });
    }
    if (currInside) {
      out.push(curr);
    }
  }
  return out;
}

function dedupePolygon(verts: GnomonicVertex[]): GnomonicVertex[] {
  const result: GnomonicVertex[] = [];
  for (const v of verts) {
    const last = result[result.length - 1];
    if (!last || Math.hypot(v.X - last.X, v.Y - last.Y) > 1e-4) {
      result.push(v);
    }
  }
  if (result.length > 2) {
    const first = result[0];
    const last = result[result.length - 1];
    if (Math.hypot(first.X - last.X, first.Y - last.Y) <= 1e-4) {
      result.pop();
    }
  }
  return result;
}

interface CellBuildResult {
  seed: Vec3Tuple;
  centroid: Vec3Tuple;
  polygon: Vec3Tuple[];
  neighborIndices: number[];
}

function computeSphericalVoronoiCells(seeds: Vec3Tuple[]): CellBuildResult[] {
  const results: CellBuildResult[] = [];

  for (let i = 0; i < seeds.length; i++) {
    const p = seeds[i];
    const { u, v } = tangentBasis(p);

    let poly: GnomonicVertex[] = [
      { X: -2.4, Y: -2.4 },
      { X: 2.4, Y: -2.4 },
      { X: 2.4, Y: 2.4 },
      { X: -2.4, Y: 2.4 },
    ];

    const clipPlanes: Array<{ j: number; A: number; B: number; C: number }> = [];

    for (let j = 0; j < seeds.length; j++) {
      if (i === j) continue;
      const q = seeds[j];
      const diff = sub(p, q);
      const A = dot(u, diff);
      const B = dot(v, diff);
      const C = dot(p, diff);
      clipPlanes.push({ j, A, B, C });
      poly = clipPolygonByHalfPlane(poly, A, B, C);
    }

    poly = dedupePolygon(poly);

    const neighborIndices: number[] = [];
    for (const plane of clipPlanes) {
      let touchingCount = 0;
      for (const vert of poly) {
        const dist = Math.abs(plane.A * vert.X + plane.B * vert.Y + plane.C);
        if (dist < 1e-3) {
          touchingCount++;
        }
      }
      if (touchingCount >= 2) {
        neighborIndices.push(plane.j);
      }
    }

    const spherePoly: Vec3Tuple[] = poly.map((vert) =>
      normalize({
        x: p.x + vert.X * u.x + vert.Y * v.x,
        y: p.y + vert.X * u.y + vert.Y * v.y,
        z: p.z + vert.X * u.z + vert.Y * v.z,
      })
    );

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const sv of spherePoly) {
      cx += sv.x;
      cy += sv.y;
      cz += sv.z;
    }
    const centroid = spherePoly.length > 0 ? normalize({ x: cx, y: cy, z: cz }) : p;

    results.push({ seed: p, centroid, polygon: spherePoly, neighborIndices });
  }

  for (let i = 0; i < results.length; i++) {
    for (const j of results[i].neighborIndices) {
      if (!results[j].neighborIndices.includes(i)) {
        results[j].neighborIndices.push(i);
      }
    }
  }

  return results;
}

interface LayerBuildOutput {
  provinces: ProvinceDef[];
  seedsById: Map<string, Vec3Tuple>;
}

function buildLayerProvinces(
  layer: LayerId,
  names: Array<[string, string]>,
  seedOffset: number,
  terrainAssigner: (index: number, centroid: Vec3Tuple) => TerrainType,
  supplyCenterChecker: (index: number, terrain: TerrainType) => boolean
): LayerBuildOutput {
  const seeds = generateSphericalSeeds(names.length, seedOffset);
  const cells = computeSphericalVoronoiCells(seeds);
  const seedsById = new Map<string, Vec3Tuple>();

  const provinces = cells.map((cell, idx) => {
    const [code, name] = names[idx];
    const id = `${layer}-${code.toLowerCase()}`;
    const terrain = terrainAssigner(idx, cell.centroid);
    seedsById.set(id, cell.seed);
    return {
      id,
      code,
      name,
      layer,
      terrain,
      isCoastal: false,
      isSupplyCenter: supplyCenterChecker(idx, terrain),
      centroid: cell.centroid,
      polygon: cell.polygon,
      neighbors: cell.neighborIndices.map((nIdx) => `${layer}-${names[nIdx][0].toLowerCase()}`),
      tunnelsTo: [],
    };
  });

  return { provinces, seedsById };
}

/**
 * Finds the exact Voronoi cell in `candidates` that contains `direction`
 * (maximizing dot(direction, cellSeed)). This guarantees a purely vertical radial shaft
 * drawn along `direction` pierces straight through both cells without diagonal slant.
 */
function findContainingVoronoiProvince(
  direction: Vec3Tuple,
  candidates: ProvinceDef[],
  seedsById: Map<string, Vec3Tuple>
): ProvinceDef {
  let best = candidates[0];
  let bestDot = -Infinity;
  for (const cand of candidates) {
    const seed = seedsById.get(cand.id) ?? cand.centroid;
    const d = dot(direction, seed);
    if (d > bestDot) {
      bestDot = d;
      best = cand;
    }
  }
  return best;
}

/**
 * Greedy farthest-point spherical dispersion so supply centers and vertical tunnels
 * are spread evenly across every hemisphere instead of clustering along index order.
 */
function pickEvenlySpacedProvinces(
  candidates: ProvinceDef[],
  count: number,
  seedIndex = 0
): ProvinceDef[] {
  if (candidates.length === 0 || count <= 0) return [];
  const targetCount = Math.min(count, candidates.length);
  const startIdx = ((seedIndex % candidates.length) + candidates.length) % candidates.length;
  const chosen: ProvinceDef[] = [candidates[startIdx]];
  const chosenIds = new Set<string>([candidates[startIdx].id]);

  while (chosen.length < targetCount) {
    let best: ProvinceDef | null = null;
    let bestMinDist = -Infinity;

    for (const cand of candidates) {
      if (chosenIds.has(cand.id)) continue;
      let minDist = Infinity;
      for (const s of chosen) {
        // 1 - dot(a, b) increases strictly with spherical angle in [0, pi]
        const angularDist = 1 - dot(cand.centroid, s.centroid);
        if (angularDist < minDist) minDist = angularDist;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        best = cand;
      }
    }

    if (!best) break;
    chosen.push(best);
    chosenIds.add(best.id);
  }

  return chosen;
}

function pointInConvexPoly2D(
  px: number,
  py: number,
  poly: Array<{ x: number; y: number }>
): boolean {
  if (poly.length < 3) return false;
  let pos = false;
  let neg = false;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const crossVal = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (crossVal > 1e-6) pos = true;
    else if (crossVal < -1e-6) neg = true;
    if (pos && neg) return false;
  }
  return true;
}

function segmentsIntersect2D(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number }
): boolean {
  const ccw = (p1: { x: number; y: number }, p2: { x: number; y: number }, p3: { x: number; y: number }) =>
    (p3.y - p1.y) * (p2.x - p1.x) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = ccw(b1, b2, a1);
  const d2 = ccw(b1, b2, a2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);
  if (((d1 > 1e-7 && d2 < -1e-7) || (d1 < -1e-7 && d2 > 1e-7)) &&
      ((d3 > 1e-7 && d4 < -1e-7) || (d3 < -1e-7 && d4 > 1e-7))) {
    return true;
  }
  return false;
}

function projectToPlane2D(
  verts: Vec3Tuple[],
  origin: Vec3Tuple,
  u: Vec3Tuple,
  v: Vec3Tuple
): Array<{ x: number; y: number }> {
  return verts.map((p) => {
    const denom = Math.max(0.2, dot(p, origin));
    return {
      x: dot(p, u) / denom,
      y: dot(p, v) / denom,
    };
  });
}

/**
 * Tests whether two spherical Voronoi cells from different layers geometrically overlap
 * radially (along unit-sphere rays from Europa's center).
 */
export function doSphericalCellsOverlap(provA: ProvinceDef, provB: ProvinceDef): boolean {
  if (dot(provA.centroid, provB.centroid) < 0.35) return false;
  const mid = normalize({
    x: provA.centroid.x + provB.centroid.x,
    y: provA.centroid.y + provB.centroid.y,
    z: provA.centroid.z + provB.centroid.z,
  });
  const { u, v } = tangentBasis(mid);
  const polyA = projectToPlane2D(provA.polygon, mid, u, v);
  const polyB = projectToPlane2D(provB.polygon, mid, u, v);

  for (const pt of polyA) {
    if (pointInConvexPoly2D(pt.x, pt.y, polyB)) return true;
  }
  for (const pt of polyB) {
    if (pointInConvexPoly2D(pt.x, pt.y, polyA)) return true;
  }
  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      if (segmentsIntersect2D(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

function signedArea2D(poly: Array<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function clipConvexPolygon2D(
  subjectPoly: Array<{ x: number; y: number }>,
  clipPoly: Array<{ x: number; y: number }>
): Array<{ x: number; y: number }> {
  if (subjectPoly.length < 3 || clipPoly.length < 3) return [];
  const ccwSubject = signedArea2D(subjectPoly) >= 0 ? subjectPoly : [...subjectPoly].reverse();
  const ccwClip = signedArea2D(clipPoly) >= 0 ? clipPoly : [...clipPoly].reverse();
  let output = [...ccwSubject];

  for (let i = 0; i < ccwClip.length; i++) {
    if (output.length === 0) break;
    const edgeA = ccwClip[i];
    const edgeB = ccwClip[(i + 1) % ccwClip.length];
    const input = output;
    output = [];

    const isInside = (p: { x: number; y: number }) =>
      (edgeB.x - edgeA.x) * (p.y - edgeA.y) - (edgeB.y - edgeA.y) * (p.x - edgeA.x) >= -1e-9;

    const intersect = (p1: { x: number; y: number }, p2: { x: number; y: number }) => {
      const dx1 = p2.x - p1.x;
      const dy1 = p2.y - p1.y;
      const dx2 = edgeB.x - edgeA.x;
      const dy2 = edgeB.y - edgeA.y;
      const denom = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(denom) < 1e-12) return p1;
      const t = ((edgeA.x - p1.x) * dy2 - (edgeA.y - p1.y) * dx2) / denom;
      return { x: p1.x + t * dx1, y: p1.y + t * dy1 };
    };

    for (let j = 0; j < input.length; j++) {
      const curr = input[j];
      const prev = input[(j + input.length - 1) % input.length];
      const currIn = isInside(curr);
      const prevIn = isInside(prev);
      if (currIn) {
        if (!prevIn) output.push(intersect(prev, curr));
        output.push(curr);
      } else if (prevIn) {
        output.push(intersect(prev, curr));
      }
    }
  }

  return output;
}

/**
 * Computes a clean vertical radial anchor direction through the exact area centroid
 * of the overlapping region of two intersecting spherical provinces.
 */
export function computeOverlapAnchorDirection(provA: ProvinceDef, provB: ProvinceDef): Vec3Tuple {
  const sum = {
    x: provA.centroid.x + provB.centroid.x,
    y: provA.centroid.y + provB.centroid.y,
    z: provA.centroid.z + provB.centroid.z,
  };
  const mid =
    sum.x * sum.x + sum.y * sum.y + sum.z * sum.z > 1e-6
      ? normalize(sum)
      : normalize(provA.centroid);
  const { u, v } = tangentBasis(mid);
  const polyA = projectToPlane2D(provA.polygon, mid, u, v);
  const polyB = projectToPlane2D(provB.polygon, mid, u, v);
  const interPoly = clipConvexPolygon2D(polyA, polyB);

  if (interPoly.length >= 3) {
    let twiceArea = 0;
    let cxSum = 0;
    let cySum = 0;
    for (let i = 0; i < interPoly.length; i++) {
      const p0 = interPoly[i];
      const p1 = interPoly[(i + 1) % interPoly.length];
      const cross = p0.x * p1.y - p1.x * p0.y;
      twiceArea += cross;
      cxSum += (p0.x + p1.x) * cross;
      cySum += (p0.y + p1.y) * cross;
    }
    let avgX: number;
    let avgY: number;
    if (Math.abs(twiceArea) > 1e-9) {
      avgX = cxSum / (3 * twiceArea);
      avgY = cySum / (3 * twiceArea);
    } else {
      avgX = interPoly.reduce((acc, p) => acc + p.x, 0) / interPoly.length;
      avgY = interPoly.reduce((acc, p) => acc + p.y, 0) / interPoly.length;
    }
    return normalize({
      x: mid.x + avgX * u.x + avgY * v.x,
      y: mid.y + avgX * u.y + avgY * v.y,
      z: mid.z + avgX * u.z + avgY * v.z,
    });
  }

  if (interPoly.length > 0) {
    const avgX = interPoly.reduce((acc, p) => acc + p.x, 0) / interPoly.length;
    const avgY = interPoly.reduce((acc, p) => acc + p.y, 0) / interPoly.length;
    return normalize({
      x: mid.x + avgX * u.x + avgY * v.x,
      y: mid.y + avgX * u.y + avgY * v.y,
      z: mid.z + avgX * u.z + avgY * v.z,
    });
  }

  return mid;
}

const overlapSurfaceToCavesCache = new Map<string, string[]>();
const overlapOceanToCavesCache = new Map<string, string[]>();

export function getIntersectingCavesForSurface(surfaceProvId: string, map: EuropaMap): ProvinceDef[] {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  let cachedIds = overlapSurfaceToCavesCache.get(surfaceProvId);
  if (!cachedIds) {
    const sProv = byId.get(surfaceProvId);
    if (!sProv || sProv.layer !== 'surface') return [];
    cachedIds = map.provinces
      .filter((c) => c.layer === 'caves' && doSphericalCellsOverlap(sProv, c))
      .map((c) => c.id);
    overlapSurfaceToCavesCache.set(surfaceProvId, cachedIds);
  }
  return cachedIds.map((id) => byId.get(id)).filter((p): p is ProvinceDef => Boolean(p));
}

export function getIntersectingCavesForOcean(oceanProvId: string, map: EuropaMap): ProvinceDef[] {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  let cachedIds = overlapOceanToCavesCache.get(oceanProvId);
  if (!cachedIds) {
    const oProv = byId.get(oceanProvId);
    if (!oProv || oProv.layer !== 'ocean') return [];
    cachedIds = map.provinces
      .filter((c) => c.layer === 'caves' && doSphericalCellsOverlap(oProv, c))
      .map((c) => c.id);
    overlapOceanToCavesCache.set(oceanProvId, cachedIds);
  }
  return cachedIds.map((id) => byId.get(id)).filter((p): p is ProvinceDef => Boolean(p));
}

/**
 * Reconstructs an EuropaMap instance whose province `tunnelsTo` arrays match the supplied
 * dynamic tunnel link list (used by rooms that bore or fill Surface<->Cave tunnels).
 */
export function buildRoomMap(tunnels: TunnelLink[]): EuropaMap {
  const base = getEuropaDemoMap();
  const baseById = new Map(base.provinces.map((p) => [p.id, p]));
  const tunnelsByProv = new Map<string, Set<string>>();
  for (const t of tunnels) {
    if (!tunnelsByProv.has(t.fromProvinceId)) tunnelsByProv.set(t.fromProvinceId, new Set());
    if (!tunnelsByProv.has(t.toProvinceId)) tunnelsByProv.set(t.toProvinceId, new Set());
    tunnelsByProv.get(t.fromProvinceId)!.add(t.toProvinceId);
    tunnelsByProv.get(t.toProvinceId)!.add(t.fromProvinceId);
  }
  return {
    ...base,
    provinces: base.provinces.map((p) => ({
      ...p,
      tunnelsTo: Array.from(tunnelsByProv.get(p.id) ?? []),
    })),
    tunnels: tunnels.map((t) => {
      const pFrom = baseById.get(t.fromProvinceId);
      const pTo = baseById.get(t.toProvinceId);
      const anchorDirection =
        pFrom && pTo ? computeOverlapAnchorDirection(pFrom, pTo) : { ...t.anchorDirection };
      return {
        ...t,
        anchorDirection,
      };
    }),
  };
}

let cachedMap: EuropaMap | null = null;

export function getEuropaDemoMap(): EuropaMap {
  if (cachedMap) return cachedMap;

  // Surface: 56 ice-land provinces (21 evenly distributed supply centers)
  const surfaceBuilt = buildLayerProvinces(
    'surface',
    SURFACE_NAMES,
    1337,
    () => 'ice-land',
    () => false
  );
  const surfaceProvinces = surfaceBuilt.provinces;
  for (const scProv of pickEvenlySpacedProvinces(surfaceProvinces, 21, 12)) {
    scProv.isSupplyCenter = true;
  }

  // Ice Caves: 60 caverns (39 supply centers: all 12 flooded caverns + 27 evenly distributed dry caverns)
  const cavesBuilt = buildLayerProvinces(
    'caves',
    CAVES_NAMES,
    4242,
    () => 'dry-cavern',
    () => false
  );
  const cavesProvinces = cavesBuilt.provinces;

  // Subsurface Ocean: 20 abyssal ocean provinces (0 supply centers; hydrothermal vents removed)
  const oceanBuilt = buildLayerProvinces(
    'ocean',
    OCEAN_NAMES,
    9001,
    () => 'abyssal-ocean',
    () => false
  );
  const oceanProvinces = oceanBuilt.provinces;

  const tunnels: TunnelLink[] = [];
  const allById = new Map<string, ProvinceDef>(
    [...surfaceProvinces, ...cavesProvinces, ...oceanProvinces].map((p) => [p.id, p])
  );

  // Connect 14 evenly dispersed strictly vertical Surface <-> Ice Caves tunnels
  const surfaceTunnelAnchors = pickEvenlySpacedProvinces(surfaceProvinces, 20, 5);
  const usedCaveIds = new Set<string>();

  for (const sProv of surfaceTunnelAnchors) {
    if (tunnels.length >= 14) break;
    const probe = surfaceBuilt.seedsById.get(sProv.id) ?? sProv.centroid;
    const cProv = findContainingVoronoiProvince(probe, cavesProvinces, cavesBuilt.seedsById);
    if (usedCaveIds.has(cProv.id)) continue;
    usedCaveIds.add(cProv.id);

    const anchor = computeOverlapAnchorDirection(sProv, cProv);
    sProv.tunnelsTo.push(cProv.id);
    cProv.tunnelsTo.push(sProv.id);

    tunnels.push({
      id: `tun-sc-${tunnels.length + 1}`,
      fromProvinceId: sProv.id,
      toProvinceId: cProv.id,
      fromLayer: 'surface',
      toLayer: 'caves',
      anchorDirection: anchor,
      label: `${sProv.code} ↕ ${cProv.code}`,
    });
  }

  // Connect 12 evenly dispersed strictly vertical Ice Caves <-> Subsurface Ocean tunnels;
  // every flooded cavern is also a Supply Center.
  const caveOceanCandidates = cavesProvinces.filter((c) => !usedCaveIds.has(c.id));
  const caveTunnelAnchors = pickEvenlySpacedProvinces(caveOceanCandidates, 12, 11);

  for (const cProv of caveTunnelAnchors) {
    cProv.terrain = 'flooded-cavern';
    cProv.isSupplyCenter = true;
    const probe = cavesBuilt.seedsById.get(cProv.id) ?? cProv.centroid;
    const oProv = findContainingVoronoiProvince(probe, oceanProvinces, oceanBuilt.seedsById);
    const anchor = computeOverlapAnchorDirection(cProv, oProv);

    cProv.tunnelsTo.push(oProv.id);
    oProv.tunnelsTo.push(cProv.id);

    tunnels.push({
      id: `tun-co-${tunnels.length + 1}`,
      fromProvinceId: cProv.id,
      toProvinceId: oProv.id,
      fromLayer: 'caves',
      toLayer: 'ocean',
      anchorDirection: anchor,
      label: `${cProv.code} ↕ ${oProv.code}`,
    });
  }

  // Pick 27 evenly spaced dry-caverns as Supply Centers (12 flooded + 27 dry = 39 Cave SCs; 60 total SCs)
  const dryCaveCandidates = cavesProvinces.filter((c) => c.terrain === 'dry-cavern');
  for (const scProv of pickEvenlySpacedProvinces(dryCaveCandidates, 27, 7)) {
    scProv.isSupplyCenter = true;
  }

  for (const prov of allById.values()) {
    prov.tunnelsTo = Array.from(new Set(prov.tunnelsTo));
  }

  cachedMap = {
    id: 'europa-voronoi-v3',
    name: 'Europa Spherical Theatre (Scaled Voronoi)',
    layerRadii: LAYER_RADII,
    layerShells: LAYER_SHELLS,
    provinces: [...surfaceProvinces, ...cavesProvinces, ...oceanProvinces],
    tunnels,
  };

  return cachedMap;
}
