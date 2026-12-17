import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Redis } from '@upstash/redis';
import {
  adjudicateBuildPhase,
  adjudicateOrdersPhase,
  adjudicateRetreatsPhase,
  updateSupplyOwnershipAfterFall,
} from '../shared/adjudicator.ts';
import { buildRoomMap, getEuropaDemoMap, POWERS } from '../shared/europaMap.ts';
import {
  canUnitOccupyProvince,
  computeOceanPingRevealedIds,
  computeVisibleProvinceIds,
  generateValidBuildOptions,
  generateValidOrdersForUnit,
  generateValidRetreatOptionsForUnit,
} from '../shared/rules.ts';
import type {
  BuildOrder,
  DislodgedUnitState,
  EuropaMap,
  GamePhase,
  Order,
  PowerSubmissionSummary,
  ResolvedBuildRecord,
  ResolvedOrderRecord,
  ResolvedRetreatRecord,
  RetreatOrder,
  RoomCredentialsPayload,
  Season,
  TheatreProvinceView,
  TheatreViewState,
  TimelineSnapshotView,
  TunnelLink,
  UnitState,
  UnitType,
  ValidBuildOption,
  ValidOrderOption,
  ValidRetreatOption,
} from '../shared/types.ts';

const SOLO_VICTORY_SC_THRESHOLD = 31;
const DEFAULT_DEADLINE_HOURS = 72;
const GRACE_PERIOD_HOURS = 24;

interface StoredPowerCredential {
  powerId: string;
  passcodeHash: string;
}

interface StoredTimelineSnapshot {
  id: string;
  turnIndex: number;
  year: number;
  season: Season;
  phase: GamePhase;
  turnLabel: string;
  resolvedAt: string;
  preUnits: UnitState[];
  preOwnership: Record<string, string | null>;
  preTunnels?: TunnelLink[];
  postUnits: UnitState[];
  postOwnership: Record<string, string | null>;
  postTunnels?: TunnelLink[];
  pingRevealedByPower?: Record<string, string[]>;
  resolvedOrders: ResolvedOrderRecord[];
  resolvedRetreats: ResolvedRetreatRecord[];
  resolvedBuilds: ResolvedBuildRecord[];
  resolutionLog: string[];
}

interface StoredRoom {
  roomCode: string;
  roomName: string;
  createdAt: string;
  year: number;
  season: Season;
  turnLabel: string;
  phase: GamePhase;
  gameMasterPasscodeHash: string;
  powerCredentials: StoredPowerCredential[];
  units: UnitState[];
  dislodgedUnits: DislodgedUnitState[];
  contestedProvinceIds: string[];
  tunnels: TunnelLink[];
  ownership: Record<string, string | null>;
  ordersByPower: Record<string, Record<string, Order>>;
  retreatOrdersByPower: Record<string, Record<string, RetreatOrder>>;
  buildOrdersByPower: Record<string, Record<string, BuildOrder>>;
  submittedByPower: Record<string, string | null>;
  nmrCountByPower: Record<string, number>;
  consecutiveNmrByPower: Record<string, number>;
  civilDisorderByPower: Record<string, boolean>;
  drawVotesByPower: Record<string, boolean>;
  activePingRevealedByPower: Record<string, string[]>;
  ordersDeadlineHours: number;
  retreatBuildDeadlineHours: number;
  phaseDeadlineAt: string | null;
  inGracePeriod: boolean;
  paused: boolean;
  pauseReason: string | null;
  winnerPowerId: string | null;
  drawConcluded: boolean;
  timeline: StoredTimelineSnapshot[];
}

export interface SessionInfo {
  token: string;
  roomCode: string;
  role: 'power' | 'gm';
  powerId: string | null;
  createdAt: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const ROOMS_FILE = path.join(DATA_DIR, 'europa-rooms.json');

const rooms = new Map<string, StoredRoom>();
const sessions = new Map<string, SessionInfo>();

function formatTurnLabel(year: number, season: Season): string {
  return `Orbit ${year} · ${season}`;
}

function clampDeadlineHours(val: unknown): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_DEADLINE_HOURS;
  return Math.max(1, Math.min(720, Math.round(num)));
}

function normalizeRoom(raw: Partial<StoredRoom> & { roomCode: string }): StoredRoom {
  const ordersByPower: Record<string, Record<string, Order>> = raw.ordersByPower ?? {};
  const retreatOrdersByPower: Record<string, Record<string, RetreatOrder>> =
    raw.retreatOrdersByPower ?? {};
  const buildOrdersByPower: Record<string, Record<string, BuildOrder>> =
    raw.buildOrdersByPower ?? {};
  const submittedByPower: Record<string, string | null> = raw.submittedByPower ?? {};
  const nmrCountByPower: Record<string, number> = raw.nmrCountByPower ?? {};
  const consecutiveNmrByPower: Record<string, number> = raw.consecutiveNmrByPower ?? {};
  const civilDisorderByPower: Record<string, boolean> = raw.civilDisorderByPower ?? {};
  const drawVotesByPower: Record<string, boolean> = raw.drawVotesByPower ?? {};
  const activePingRevealedByPower: Record<string, string[]> = raw.activePingRevealedByPower ?? {};

  for (const power of POWERS) {
    if (!ordersByPower[power.id]) ordersByPower[power.id] = {};
    if (!retreatOrdersByPower[power.id]) retreatOrdersByPower[power.id] = {};
    if (!buildOrdersByPower[power.id]) buildOrdersByPower[power.id] = {};
    if (!(power.id in submittedByPower)) submittedByPower[power.id] = null;
    if (typeof nmrCountByPower[power.id] !== 'number') nmrCountByPower[power.id] = 0;
    if (typeof consecutiveNmrByPower[power.id] !== 'number') consecutiveNmrByPower[power.id] = 0;
    if (typeof civilDisorderByPower[power.id] !== 'boolean') {
      civilDisorderByPower[power.id] = false;
    }
    if (typeof drawVotesByPower[power.id] !== 'boolean') {
      drawVotesByPower[power.id] = false;
    }
    if (!Array.isArray(activePingRevealedByPower[power.id])) {
      activePingRevealedByPower[power.id] = [];
    }
  }

  const season: Season =
    raw.season === 'Fall' || raw.season === 'Winter' || raw.season === 'Spring'
      ? raw.season
      : 'Spring';
  const year = typeof raw.year === 'number' && Number.isFinite(raw.year) ? raw.year : 2184;
  const phase: GamePhase =
    raw.phase === 'Retreat' || raw.phase === 'Build' || raw.phase === 'Orders'
      ? raw.phase
      : 'Orders';

  const baseMap = getEuropaDemoMap();
  const tunnels =
    Array.isArray(raw.tunnels) && raw.tunnels.length > 0
      ? raw.tunnels
      : baseMap.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } }));

  const ordersDeadlineHours = clampDeadlineHours(raw.ordersDeadlineHours);
  const retreatBuildDeadlineHours = clampDeadlineHours(raw.retreatBuildDeadlineHours);
  const paused = Boolean(raw.paused);
  const winnerPowerId = typeof raw.winnerPowerId === 'string' ? raw.winnerPowerId : null;
  const drawConcluded = Boolean(raw.drawConcluded);
  const defaultDeadlineHours = phase === 'Orders' ? ordersDeadlineHours : retreatBuildDeadlineHours;
  const phaseDeadlineAt =
    paused || winnerPowerId || drawConcluded
      ? null
      : typeof raw.phaseDeadlineAt === 'string'
      ? raw.phaseDeadlineAt
      : new Date(Date.now() + defaultDeadlineHours * 3600 * 1000).toISOString();

  return {
    roomCode: raw.roomCode,
    roomName: raw.roomName ?? `Operation Europa ${raw.roomCode}`,
    createdAt: raw.createdAt ?? new Date().toISOString(),
    year,
    season,
    turnLabel: raw.turnLabel ?? formatTurnLabel(year, season),
    phase,
    gameMasterPasscodeHash: raw.gameMasterPasscodeHash ?? '',
    powerCredentials: raw.powerCredentials ?? [],
    units: Array.isArray(raw.units) ? raw.units : [],
    dislodgedUnits: Array.isArray(raw.dislodgedUnits) ? raw.dislodgedUnits : [],
    contestedProvinceIds: Array.isArray(raw.contestedProvinceIds) ? raw.contestedProvinceIds : [],
    tunnels,
    ownership: raw.ownership ?? {},
    ordersByPower,
    retreatOrdersByPower,
    buildOrdersByPower,
    submittedByPower,
    nmrCountByPower,
    consecutiveNmrByPower,
    civilDisorderByPower,
    drawVotesByPower,
    activePingRevealedByPower,
    ordersDeadlineHours,
    retreatBuildDeadlineHours,
    phaseDeadlineAt,
    inGracePeriod: Boolean(raw.inGracePeriod),
    paused,
    pauseReason: typeof raw.pauseReason === 'string' ? raw.pauseReason : null,
    winnerPowerId,
    drawConcluded,
    timeline: Array.isArray(raw.timeline) ? raw.timeline : [],
  };
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

const REDIS_KEY = 'europadip:rooms';

const redis =
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      })
    : null;

function hydrateRooms(parsed: unknown): void {
  if (!Array.isArray(parsed)) return;
  for (const room of parsed) {
    if (room && typeof room.roomCode === 'string') {
      rooms.set(room.roomCode, normalizeRoom(room));
    }
  }
}

export async function initRoomStore(): Promise<void> {
  if (redis) {
    try {
      const stored = await redis.get<Array<Partial<StoredRoom> & { roomCode: string }>>(REDIS_KEY);
      if (Array.isArray(stored) && stored.length > 0) {
        hydrateRooms(stored);
        console.log(`Loaded ${rooms.size} room(s) from Upstash Redis.`);
        return;
      }
      // First-time boot: seed Redis with existing disk file if present
      loadRoomsFromDisk();
      if (rooms.size > 0) {
        await redis.set(REDIS_KEY, Array.from(rooms.values()));
        console.log(`Seeded Upstash Redis with ${rooms.size} room(s) from disk.`);
      }
      return;
    } catch (err) {
      console.error('Failed to load rooms from Upstash Redis, falling back to disk:', err);
    }
  }
  loadRoomsFromDisk();
}

function loadRoomsFromDisk(): void {
  try {
    ensureDataDir();
    if (!fs.existsSync(ROOMS_FILE)) return;
    const raw = fs.readFileSync(ROOMS_FILE, 'utf8');
    hydrateRooms(JSON.parse(raw));
  } catch (err) {
    console.error('Failed to load rooms from disk:', err);
  }
}

let persistTimer: NodeJS.Timeout | null = null;

function persistRoomsToDisk(): void {
  // Always keep local disk copy updated as a fallback
  try {
    ensureDataDir();
    const payload = JSON.stringify(Array.from(rooms.values()), null, 2);
    const tmpFile = `${ROOMS_FILE}.tmp`;
    fs.writeFileSync(tmpFile, payload, 'utf8');
    fs.renameSync(tmpFile, ROOMS_FILE);
  } catch (err) {
    console.error('Failed to persist rooms to disk:', err);
  }

  // Debounced sync to Upstash Redis (batches rapid clicks into 1 write every 500ms)
  if (redis) {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      try {
        await redis.set(REDIS_KEY, Array.from(rooms.values()));
      } catch (err) {
        console.error('Failed to persist rooms to Upstash Redis:', err);
      }
    }, 500);
  }
}

loadRoomsFromDisk();

function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscode(passcode: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(passcode, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function generateRandomCode(length: number): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function getRoomMap(room: StoredRoom): EuropaMap {
  return buildRoomMap(room.tunnels);
}

function generateInitialDeployment(): {
  units: UnitState[];
  ownership: Record<string, string | null>;
} {
  const map = getEuropaDemoMap();
  const occupiedProvinces = new Set<string>();
  const ownership: Record<string, string | null> = {};
  const units: UnitState[] = [];

  for (const prov of map.provinces) {
    ownership[prov.id] = null;
  }

  // Spread 7 flooded-cavern SCs evenly across the Caves layer for starting Submarines
  const floodedCaverns = map.provinces.filter(
    (p) => p.layer === 'caves' && p.terrain === 'flooded-cavern' && p.isSupplyCenter
  );
  const spreadSubSites: typeof floodedCaverns = [];
  if (floodedCaverns.length > 0) {
    spreadSubSites.push(floodedCaverns[0]);
    const used = new Set([floodedCaverns[0].id]);
    while (spreadSubSites.length < POWERS.length && spreadSubSites.length < floodedCaverns.length) {
      let best = floodedCaverns.find((c) => !used.has(c.id))!;
      let bestMinDist = -Infinity;
      for (const cand of floodedCaverns) {
        if (used.has(cand.id)) continue;
        let minDist = Infinity;
        for (const s of spreadSubSites) {
          const d =
            1 -
            (cand.centroid.x * s.centroid.x +
              cand.centroid.y * s.centroid.y +
              cand.centroid.z * s.centroid.z);
          if (d < minDist) minDist = d;
        }
        if (minDist > bestMinDist) {
          bestMinDist = minDist;
          best = cand;
        }
      }
      spreadSubSites.push(best);
      used.add(best.id);
    }
  }

  const pickNearestUnoccupied = (
    candidates: typeof map.provinces,
    anchor: { x: number; y: number; z: number }
  ) => {
    const avail = candidates.filter((p) => !occupiedProvinces.has(p.id));
    if (avail.length === 0) return undefined;
    avail.sort((a, b) => {
      const da = a.centroid.x * anchor.x + a.centroid.y * anchor.y + a.centroid.z * anchor.z;
      const db = b.centroid.x * anchor.x + b.centroid.y * anchor.y + b.centroid.z * anchor.z;
      return db - da;
    });
    return avail[0];
  };

  POWERS.forEach((power, idx) => {
    const subProv =
      spreadSubSites[idx] ??
      pickNearestUnoccupied(
        map.provinces.filter(
          (p) => p.layer === 'caves' && canUnitOccupyProvince('submarine', p) && p.isSupplyCenter
        ),
        { x: 0, y: 1, z: 0 }
      );
    if (!subProv) return;

    occupiedProvinces.add(subProv.id);
    const assignedForPower: Array<{ type: UnitType; provId: string }> = [
      { type: 'submarine', provId: subProv.id },
    ];

    // 2. Cave Army on nearest unoccupied dry-cavern SC (or any unoccupied Cave SC)
    const caveArmyProv =
      pickNearestUnoccupied(
        map.provinces.filter(
          (p) => p.layer === 'caves' && p.terrain === 'dry-cavern' && p.isSupplyCenter
        ),
        subProv.centroid
      ) ??
      pickNearestUnoccupied(
        map.provinces.filter(
          (p) => p.layer === 'caves' && canUnitOccupyProvince('army', p) && p.isSupplyCenter
        ),
        subProv.centroid
      );
    if (caveArmyProv) {
      occupiedProvinces.add(caveArmyProv.id);
      assignedForPower.push({ type: 'army', provId: caveArmyProv.id });
    }

    // 3. Surface Cruiser on nearest unoccupied Surface SC
    const surfaceCruiserProv = pickNearestUnoccupied(
      map.provinces.filter(
        (p) => p.layer === 'surface' && p.isSupplyCenter && canUnitOccupyProvince('cruiser', p)
      ),
      subProv.centroid
    );
    if (surfaceCruiserProv) {
      occupiedProvinces.add(surfaceCruiserProv.id);
      assignedForPower.push({ type: 'cruiser', provId: surfaceCruiserProv.id });
    }

    // 4. Surface Army on nearest unoccupied Surface SC to the Surface Cruiser
    const surfaceArmyProv = pickNearestUnoccupied(
      map.provinces.filter(
        (p) => p.layer === 'surface' && p.isSupplyCenter && canUnitOccupyProvince('army', p)
      ),
      surfaceCruiserProv?.centroid ?? subProv.centroid
    );
    if (surfaceArmyProv) {
      occupiedProvinces.add(surfaceArmyProv.id);
      assignedForPower.push({ type: 'army', provId: surfaceArmyProv.id });
    }

    assignedForPower.forEach((slot, uIdx) => {
      ownership[slot.provId] = power.id;
      units.push({
        id: `${power.id}-u${uIdx + 1}`,
        powerId: power.id,
        type: slot.type,
        provinceId: slot.provId,
      });
    });
  });

  return { units, ownership };
}

function getSupplyCountForPower(room: StoredRoom, powerId: string, map: EuropaMap): number {
  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  return Object.entries(room.ownership).filter(
    ([provId, owner]) => owner === powerId && provById.get(provId)?.isSupplyCenter
  ).length;
}

function getAdjustmentDeltaForPower(room: StoredRoom, powerId: string, map: EuropaMap): number {
  const unitCount = room.units.filter((u) => u.powerId === powerId).length;
  return getSupplyCountForPower(room, powerId, map) - unitCount;
}

function getSurvivingPowerIds(room: StoredRoom, map: EuropaMap): string[] {
  return POWERS.filter((power) => {
    const unitCount = room.units.filter((u) => u.powerId === power.id).length;
    const supplyCount = getSupplyCountForPower(room, power.id, map);
    return unitCount > 0 || supplyCount > 0;
  }).map((p) => p.id);
}

function doesPowerRequireSubmission(room: StoredRoom, powerId: string, map: EuropaMap): boolean {
  if (room.civilDisorderByPower[powerId]) return false;
  if (room.phase === 'Orders') {
    return room.units.some((u) => u.powerId === powerId);
  }
  if (room.phase === 'Retreat') {
    return room.dislodgedUnits.some((d) => d.unit.powerId === powerId);
  }
  return getAdjustmentDeltaForPower(room, powerId, map) !== 0;
}

function didPowerIssueAnyOrder(room: StoredRoom, powerId: string): boolean {
  if (room.submittedByPower[powerId]) return true;
  if (room.phase === 'Orders') {
    return Object.keys(room.ordersByPower[powerId] ?? {}).length > 0;
  }
  if (room.phase === 'Retreat') {
    return Object.keys(room.retreatOrdersByPower[powerId] ?? {}).length > 0;
  }
  return Object.keys(room.buildOrdersByPower[powerId] ?? {}).length > 0;
}

function schedulePhaseDeadline(room: StoredRoom): void {
  if (room.paused || room.winnerPowerId || room.drawConcluded) {
    room.phaseDeadlineAt = null;
    room.inGracePeriod = false;
    return;
  }
  const hours =
    room.phase === 'Orders' ? room.ordersDeadlineHours : room.retreatBuildDeadlineHours;
  room.inGracePeriod = false;
  room.phaseDeadlineAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

function evaluateVictoryAndDraws(room: StoredRoom, map: EuropaMap): string[] {
  const logs: string[] = [];
  for (const power of POWERS) {
    const scCount = getSupplyCountForPower(room, power.id, map);
    if (scCount >= SOLO_VICTORY_SC_THRESHOLD) {
      room.winnerPowerId = power.id;
      room.paused = false;
      room.pauseReason = null;
      room.inGracePeriod = false;
      room.phaseDeadlineAt = null;
      logs.push(
        `SOLO VICTORY: ${power.name} (${power.code}) controls ${scCount}/${SOLO_VICTORY_SC_THRESHOLD} required Supply Centers!`
      );
      return logs;
    }
  }

  const survivors = getSurvivingPowerIds(room, map);
  for (const p of POWERS) {
    if (!survivors.includes(p.id)) {
      room.drawVotesByPower[p.id] = false;
    }
  }
  if (survivors.length > 0 && survivors.every((id) => Boolean(room.drawVotesByPower[id]))) {
    room.drawConcluded = true;
    room.paused = false;
    room.pauseReason = null;
    room.inGracePeriod = false;
    room.phaseDeadlineAt = null;
    logs.push('DIPLOMATIC DRAW CONCLUDED by unanimous vote of all surviving powers.');
  }
  return logs;
}

function resetRoomPhaseDrafts(room: StoredRoom): void {
  for (const power of POWERS) {
    room.ordersByPower[power.id] = {};
    room.retreatOrdersByPower[power.id] = {};
    room.buildOrdersByPower[power.id] = {};
    room.submittedByPower[power.id] = null;
  }
}

/**
 * Records an NMR ONLY when a required power issued zero orders (neither locked nor staged any
 * partial order/retreat/build). NMRs accumulate non-consecutively across the game.
 */
function applyNmrCheckForCurrentPhase(room: StoredRoom, map: EuropaMap): {
  logs: string[];
  nmrTriggered: boolean;
  hitMaxNmrPowers: string[];
} {
  const logs: string[] = [];
  const hitMaxNmrPowers: string[] = [];
  let nmrTriggered = false;

  for (const power of POWERS) {
    if (!doesPowerRequireSubmission(room, power.id, map)) continue;
    const issuedAny = didPowerIssueAnyOrder(room, power.id);

    if (!issuedAny) {
      nmrTriggered = true;
      room.nmrCountByPower[power.id] = (room.nmrCountByPower[power.id] ?? 0) + 1;
      room.consecutiveNmrByPower[power.id] = room.nmrCountByPower[power.id];
      const totalNmrs = room.nmrCountByPower[power.id];
      logs.push(`${power.code} recorded an NMR (total ${totalNmrs}/3; 0 orders issued).`);
      if (totalNmrs >= 3) {
        hitMaxNmrPowers.push(power.code);
      }
    }
  }
  return { logs, nmrTriggered, hitMaxNmrPowers };
}

function advanceSeasonAfterMovementOrRetreat(
  room: StoredRoom,
  map: EuropaMap
): { capturesLog: string[]; nextYear: number; nextSeason: Season; nextPhase: GamePhase } {
  let capturesLog: string[] = [];
  if (room.season === 'Fall') {
    const capRes = updateSupplyOwnershipAfterFall(map, room.units, room.ownership);
    room.ownership = capRes.nextOwnership;
    capturesLog = capRes.capturesLog;
  }

  if (room.season === 'Spring') {
    return {
      capturesLog,
      nextYear: room.year,
      nextSeason: 'Fall',
      nextPhase: 'Orders',
    };
  }

  const anyAdjustment = POWERS.some((p) => getAdjustmentDeltaForPower(room, p.id, map) !== 0);
  if (anyAdjustment) {
    return {
      capturesLog,
      nextYear: room.year,
      nextSeason: 'Winter',
      nextPhase: 'Build',
    };
  }

  return {
    capturesLog,
    nextYear: room.year + 1,
    nextSeason: 'Spring',
    nextPhase: 'Orders',
  };
}

/**
 * Executes DATC adjudication for the room's active phase, applies Ping reveals & Bore/Fill tunnel
 * mutations, checks partial-order NMR accumulation, checks 31-SC Solo Victory, records a
 * timeline snapshot, clears staged orders, and advances to the next seasonal phase.
 */
export function runAdjudicationForRoom(
  room: StoredRoom,
  options: { checkNmrs?: boolean } = { checkNmrs: true }
): { resolutionLog: string[] } {
  const map = getRoomMap(room);
  const preTunnels = room.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } }));
  const nmrCheck =
    options.checkNmrs === false
      ? { logs: [], nmrTriggered: false, hitMaxNmrPowers: [] }
      : applyNmrCheckForCurrentPhase(room, map);
  const nmrLogs = [...nmrCheck.logs];
  if (nmrCheck.hitMaxNmrPowers.length > 0) {
    room.paused = true;
    room.pauseReason = `${nmrCheck.hitMaxNmrPowers.join(', ')} reached 3 accumulated NMRs — paused awaiting Game Master intervention.`;
    nmrLogs.push(room.pauseReason);
  }

  const preUnits = room.units.map((u) => ({ ...u }));
  const preOwnership = { ...room.ownership };
  const turnIndex = room.timeline.length + 1;
  const resolvedAt = new Date().toISOString();

  if (room.phase === 'Orders') {
    const effectiveOrders: Record<string, Record<string, Order>> = {};
    for (const power of POWERS) {
      effectiveOrders[power.id] = room.civilDisorderByPower[power.id]
        ? {}
        : { ...(room.ordersByPower[power.id] ?? {}) };
    }

    const res = adjudicateOrdersPhase({
      map,
      turnLabel: room.turnLabel,
      units: room.units,
      ordersByPower: effectiveOrders,
    });

    room.units = res.units;
    room.tunnels = res.nextTunnels;
    const postMap = getRoomMap(room);

    // Refresh post-move Ping reveals for this movement turn only
    const pingRevealedByPower: Record<string, string[]> = {};
    for (const power of POWERS) {
      const originIds = res.successfulPingOriginIdsByPower[power.id] ?? [];
      pingRevealedByPower[power.id] =
        originIds.length > 0 ? computeOceanPingRevealedIds(originIds, postMap) : [];
    }
    room.activePingRevealedByPower = pingRevealedByPower;

    const combinedLog = [...res.resolutionLog, ...nmrLogs];

    if (res.dislodgedUnits.length > 0) {
      room.dislodgedUnits = res.dislodgedUnits;
      room.contestedProvinceIds = res.contestedProvinceIds;
      combinedLog.push(`${res.dislodgedUnits.length} unit(s) dislodged — entering Retreat Phase.`);

      room.timeline.push({
        id: `turn-${turnIndex}-${room.year}-${room.season}-orders`,
        turnIndex,
        year: room.year,
        season: room.season,
        phase: 'Orders',
        turnLabel: room.turnLabel,
        resolvedAt,
        preUnits,
        preOwnership,
        preTunnels,
        postUnits: room.units.map((u) => ({ ...u })),
        postOwnership: { ...room.ownership },
        postTunnels: room.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } })),
        pingRevealedByPower,
        resolvedOrders: res.resolvedOrders,
        resolvedRetreats: [],
        resolvedBuilds: [],
        resolutionLog: combinedLog,
      });

      resetRoomPhaseDrafts(room);
      room.phase = 'Retreat';
      schedulePhaseDeadline(room);
    } else {
      room.dislodgedUnits = [];
      room.contestedProvinceIds = [];
      const adv = advanceSeasonAfterMovementOrRetreat(room, postMap);
      combinedLog.push(...adv.capturesLog);
      const victoryLogs = evaluateVictoryAndDraws(room, postMap);
      combinedLog.push(...victoryLogs);

      room.timeline.push({
        id: `turn-${turnIndex}-${room.year}-${room.season}-orders`,
        turnIndex,
        year: room.year,
        season: room.season,
        phase: 'Orders',
        turnLabel: room.turnLabel,
        resolvedAt,
        preUnits,
        preOwnership,
        preTunnels,
        postUnits: room.units.map((u) => ({ ...u })),
        postOwnership: { ...room.ownership },
        postTunnels: room.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } })),
        pingRevealedByPower,
        resolvedOrders: res.resolvedOrders,
        resolvedRetreats: [],
        resolvedBuilds: [],
        resolutionLog: combinedLog,
      });

      resetRoomPhaseDrafts(room);
      if (!room.winnerPowerId && !room.drawConcluded) {
        room.year = adv.nextYear;
        room.season = adv.nextSeason;
        room.phase = adv.nextPhase;
        room.turnLabel = formatTurnLabel(room.year, room.season);
        schedulePhaseDeadline(room);
      }
    }

    persistRoomsToDisk();
    return { resolutionLog: combinedLog };
  }

  if (room.phase === 'Retreat') {
    const effectiveRetreats: Record<string, Record<string, RetreatOrder>> = {};
    for (const power of POWERS) {
      effectiveRetreats[power.id] = room.civilDisorderByPower[power.id]
        ? {}
        : { ...(room.retreatOrdersByPower[power.id] ?? {}) };
    }

    const res = adjudicateRetreatsPhase({
      map,
      turnLabel: room.turnLabel,
      units: room.units,
      dislodgedUnits: room.dislodgedUnits,
      contestedProvinceIds: room.contestedProvinceIds,
      retreatOrdersByPower: effectiveRetreats,
    });

    room.units = res.units;
    room.dislodgedUnits = [];
    room.contestedProvinceIds = [];

    const adv = advanceSeasonAfterMovementOrRetreat(room, map);
    const combinedLog = [...res.resolutionLog, ...adv.capturesLog, ...nmrLogs];
    const victoryLogs = evaluateVictoryAndDraws(room, map);
    combinedLog.push(...victoryLogs);

    room.timeline.push({
      id: `turn-${turnIndex}-${room.year}-${room.season}-retreat`,
      turnIndex,
      year: room.year,
      season: room.season,
      phase: 'Retreat',
      turnLabel: `${room.turnLabel} Retreats`,
      resolvedAt,
      preUnits,
      preOwnership,
      preTunnels,
      postUnits: room.units.map((u) => ({ ...u })),
      postOwnership: { ...room.ownership },
      postTunnels: room.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } })),
      resolvedOrders: [],
      resolvedRetreats: res.resolvedRetreats,
      resolvedBuilds: [],
      resolutionLog: combinedLog,
    });

    resetRoomPhaseDrafts(room);
    if (!room.winnerPowerId && !room.drawConcluded) {
      room.year = adv.nextYear;
      room.season = adv.nextSeason;
      room.phase = adv.nextPhase;
      room.turnLabel = formatTurnLabel(room.year, room.season);
      schedulePhaseDeadline(room);
    }
    persistRoomsToDisk();
    return { resolutionLog: combinedLog };
  }

  // BUILD PHASE (Build Anywhere)
  const effectiveBuilds: Record<string, Record<string, BuildOrder>> = {};
  for (const power of POWERS) {
    effectiveBuilds[power.id] = room.civilDisorderByPower[power.id]
      ? {}
      : { ...(room.buildOrdersByPower[power.id] ?? {}) };
  }

  const res = adjudicateBuildPhase({
    map,
    turnLabel: room.turnLabel,
    units: room.units,
    ownership: room.ownership,
    buildOrdersByPower: effectiveBuilds,
    civilDisorderByPower: room.civilDisorderByPower,
    powerIds: POWERS.map((p) => p.id),
    nextUnitId: (powerId, idx) =>
      `${powerId}-u${Date.now().toString(36)}-${idx}-${generateRandomCode(3)}`,
  });

  room.units = res.units;
  room.dislodgedUnits = [];
  room.contestedProvinceIds = [];
  const combinedLog = [...res.resolutionLog, ...nmrLogs];
  const victoryLogs = evaluateVictoryAndDraws(room, map);
  combinedLog.push(...victoryLogs);

  room.timeline.push({
    id: `turn-${turnIndex}-${room.year}-winter-build`,
    turnIndex,
    year: room.year,
    season: room.season,
    phase: 'Build',
    turnLabel: `${room.turnLabel} Builds`,
    resolvedAt,
    preUnits,
    preOwnership,
    preTunnels,
    postUnits: room.units.map((u) => ({ ...u })),
    postOwnership: { ...room.ownership },
    postTunnels: room.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } })),
    resolvedOrders: [],
    resolvedRetreats: [],
    resolvedBuilds: res.resolvedBuilds,
    resolutionLog: combinedLog,
  });

  resetRoomPhaseDrafts(room);
  if (!room.winnerPowerId && !room.drawConcluded) {
    room.year += 1;
    room.season = 'Spring';
    room.phase = 'Orders';
    room.turnLabel = formatTurnLabel(room.year, room.season);
    schedulePhaseDeadline(room);
  }
  persistRoomsToDisk();
  return { resolutionLog: combinedLog };
}

function checkAndAutoAdjudicate(room: StoredRoom): { adjudicated: boolean; resolutionLog?: string[] } {
  if (room.paused || room.winnerPowerId || room.drawConcluded) {
    return { adjudicated: false };
  }
  const map = getRoomMap(room);
  const requiredPowers = POWERS.filter((p) => doesPowerRequireSubmission(room, p.id, map));
  if (requiredPowers.length === 0) {
    return { adjudicated: false };
  }
  const allLocked = requiredPowers.every((p) => Boolean(room.submittedByPower[p.id]));
  if (!allLocked) {
    return { adjudicated: false };
  }
  const res = runAdjudicationForRoom(room, { checkNmrs: false });
  return { adjudicated: true, resolutionLog: res.resolutionLog };
}

/**
 * Evaluates expired phase deadlines:
 * - If no required active power issued 0 orders, adjudicates immediately.
 * - If any required active power issued 0 orders, increments their accumulated nmrCount:
 *   - If any power reaches 3 accumulated NMRs, pauses the game for GM intervention.
 *   - Otherwise enters/repeats a 24h grace period.
 */
function processExpiredDeadlineForRoom(room: StoredRoom): boolean {
  if (room.paused || room.winnerPowerId || room.drawConcluded || !room.phaseDeadlineAt) {
    return false;
  }
  const deadlineMs = Date.parse(room.phaseDeadlineAt);
  if (!Number.isFinite(deadlineMs) || Date.now() < deadlineMs) {
    return false;
  }

  const map = getRoomMap(room);
  const nmrCheck = applyNmrCheckForCurrentPhase(room, map);
  if (!nmrCheck.nmrTriggered) {
    runAdjudicationForRoom(room, { checkNmrs: false });
    return true;
  }

  if (nmrCheck.hitMaxNmrPowers.length > 0) {
    room.paused = true;
    room.inGracePeriod = false;
    room.phaseDeadlineAt = null;
    room.pauseReason = `${nmrCheck.hitMaxNmrPowers.join(', ')} reached 3 accumulated NMRs — paused awaiting Game Master intervention.`;
  } else {
    room.inGracePeriod = true;
    room.phaseDeadlineAt = new Date(Date.now() + GRACE_PERIOD_HOURS * 3600 * 1000).toISOString();
  }
  persistRoomsToDisk();
  return true;
}

let deadlineSchedulerHandle: NodeJS.Timeout | null = null;

export function startDeadlineScheduler(onRoomUpdated: (roomCode: string) => void): void {
  if (deadlineSchedulerHandle) clearInterval(deadlineSchedulerHandle);
  deadlineSchedulerHandle = setInterval(() => {
    for (const room of rooms.values()) {
      if (processExpiredDeadlineForRoom(room)) {
        onRoomUpdated(room.roomCode);
      }
    }
  }, 15_000);
}

export function createRoom(
  roomNameInput?: string,
  ordersDeadlineHoursInput?: number,
  retreatBuildDeadlineHoursInput?: number
): RoomCredentialsPayload {
  let roomCode = generateRandomCode(6);
  while (rooms.has(roomCode)) {
    roomCode = generateRandomCode(6);
  }

  const sanitizedName =
    typeof roomNameInput === 'string' && roomNameInput.trim().length > 0
      ? roomNameInput.trim().slice(0, 48)
      : `Operation Europa ${roomCode}`;

  const ordersDeadlineHours = clampDeadlineHours(ordersDeadlineHoursInput);
  const retreatBuildDeadlineHours = clampDeadlineHours(retreatBuildDeadlineHoursInput);

  const gameMasterPasscode = `GM-${generateRandomCode(6)}`;
  const powerPasscodes: RoomCredentialsPayload['powerPasscodes'] = [];
  const powerCredentials: StoredPowerCredential[] = [];

  for (const power of POWERS) {
    const passcode = `${power.code}-${generateRandomCode(5)}`;
    powerPasscodes.push({
      powerId: power.id,
      code: power.code,
      name: power.name,
      color: power.color,
      passcode,
    });
    powerCredentials.push({
      powerId: power.id,
      passcodeHash: hashPasscode(passcode),
    });
  }

  const baseMap = getEuropaDemoMap();
  const { units, ownership } = generateInitialDeployment();
  const ordersByPower: Record<string, Record<string, Order>> = {};
  const retreatOrdersByPower: Record<string, Record<string, RetreatOrder>> = {};
  const buildOrdersByPower: Record<string, Record<string, BuildOrder>> = {};
  const submittedByPower: Record<string, string | null> = {};
  const nmrCountByPower: Record<string, number> = {};
  const consecutiveNmrByPower: Record<string, number> = {};
  const civilDisorderByPower: Record<string, boolean> = {};
  const drawVotesByPower: Record<string, boolean> = {};
  const activePingRevealedByPower: Record<string, string[]> = {};

  for (const power of POWERS) {
    ordersByPower[power.id] = {};
    retreatOrdersByPower[power.id] = {};
    buildOrdersByPower[power.id] = {};
    submittedByPower[power.id] = null;
    nmrCountByPower[power.id] = 0;
    consecutiveNmrByPower[power.id] = 0;
    civilDisorderByPower[power.id] = false;
    drawVotesByPower[power.id] = false;
    activePingRevealedByPower[power.id] = [];
  }

  const room: StoredRoom = {
    roomCode,
    roomName: sanitizedName,
    createdAt: new Date().toISOString(),
    year: 2184,
    season: 'Spring',
    turnLabel: formatTurnLabel(2184, 'Spring'),
    phase: 'Orders',
    gameMasterPasscodeHash: hashPasscode(gameMasterPasscode),
    powerCredentials,
    units,
    dislodgedUnits: [],
    contestedProvinceIds: [],
    tunnels: baseMap.tunnels.map((t) => ({ ...t, anchorDirection: { ...t.anchorDirection } })),
    ownership,
    ordersByPower,
    retreatOrdersByPower,
    buildOrdersByPower,
    submittedByPower,
    nmrCountByPower,
    consecutiveNmrByPower,
    civilDisorderByPower,
    drawVotesByPower,
    activePingRevealedByPower,
    ordersDeadlineHours,
    retreatBuildDeadlineHours,
    phaseDeadlineAt: new Date(Date.now() + ordersDeadlineHours * 3600 * 1000).toISOString(),
    inGracePeriod: false,
    paused: false,
    pauseReason: null,
    winnerPowerId: null,
    drawConcluded: false,
    timeline: [],
  };

  rooms.set(roomCode, room);
  persistRoomsToDisk();

  return {
    roomCode,
    roomName: room.roomName,
    gameMasterPasscode,
    powerPasscodes,
  };
}

export function authenticateRoomJoin(
  roomCodeInput: string,
  passcodeInput: string
): { session: SessionInfo; view: TheatreViewState } | null {
  const roomCode = roomCodeInput.trim().toUpperCase();
  const passcode = passcodeInput.trim();
  if (!roomCode || !passcode) return null;

  const room = rooms.get(roomCode);
  if (!room) return null;

  let role: 'power' | 'gm' | null = null;
  let powerId: string | null = null;

  if (verifyPasscode(passcode, room.gameMasterPasscodeHash)) {
    role = 'gm';
  } else {
    for (const cred of room.powerCredentials) {
      if (verifyPasscode(passcode, cred.passcodeHash)) {
        role = 'power';
        powerId = cred.powerId;
        break;
      }
    }
  }

  if (!role) return null;

  const token = crypto.randomBytes(32).toString('hex');
  const session: SessionInfo = {
    token,
    roomCode: room.roomCode,
    role,
    powerId,
    createdAt: Date.now(),
  };
  sessions.set(token, session);

  const view = buildTheatreViewState(room, session);
  return { session, view };
}

export function getSessionByToken(token: string | undefined): SessionInfo | null {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (!rooms.has(session.roomCode)) return null;
  return session;
}

export function getRoomViewForSession(session: SessionInfo): TheatreViewState | null {
  const room = rooms.get(session.roomCode);
  if (!room) return null;
  return buildTheatreViewState(room, session);
}

export function stageOrderForSession(
  session: SessionInfo,
  orderInput: Order
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Game Master accounts inspect and adjudicate rather than issuing unit orders.' };
  }
  if (room.phase !== 'Orders') {
    return { ok: false, error: 'Movement orders can only be staged during the Orders phase.' };
  }
  if (room.civilDisorderByPower[session.powerId]) {
    return { ok: false, error: 'Power is in Civil Disorder awaiting Game Master takeover.' };
  }

  const unit = room.units.find((u) => u.id === orderInput.unitId && u.powerId === session.powerId);
  if (!unit) {
    return { ok: false, error: 'Unit does not belong to your power.' };
  }

  const map = getRoomMap(room);
  const baseVisibleIds = computeVisibleProvinceIds(
    session.powerId,
    room.units,
    map,
    room.ownership
  );
  const visibleIds = new Set([
    ...baseVisibleIds,
    ...(room.activePingRevealedByPower[session.powerId] ?? []),
  ]);
  const visibleUnits = room.units.filter((u) => visibleIds.has(u.provinceId));
  const validOptions = generateValidOrdersForUnit(unit, visibleUnits, map);

  const matched = validOptions.find(
    (opt) =>
      opt.order.type === orderInput.type &&
      opt.order.targetProvinceId === orderInput.targetProvinceId &&
      opt.order.auxiliaryProvinceId === orderInput.auxiliaryProvinceId &&
      Boolean(opt.order.viaConvoy) === Boolean(orderInput.viaConvoy)
  );

  if (!matched) {
    return { ok: false, error: 'Order is not legal under current Europa movement and visibility rules.' };
  }

  if (!room.ordersByPower[session.powerId]) {
    room.ordersByPower[session.powerId] = {};
  }
  room.ordersByPower[session.powerId][unit.id] = matched.order;
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function clearOrderForSession(
  session: SessionInfo,
  unitId: string
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can clear unit orders.' };
  }

  const unit = room.units.find((u) => u.id === unitId && u.powerId === session.powerId);
  if (!unit) return { ok: false, error: 'Unit does not belong to your power.' };

  if (room.ordersByPower[session.powerId]) {
    delete room.ordersByPower[session.powerId][unitId];
  }
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function clearAllOrdersForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can clear unit orders.' };
  }

  room.ordersByPower[session.powerId] = {};
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function stageRetreatOrderForSession(
  session: SessionInfo,
  retreatInput: RetreatOrder
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can issue retreat orders.' };
  }
  if (room.phase !== 'Retreat') {
    return { ok: false, error: 'Retreat orders can only be staged during the Retreat phase.' };
  }
  if (room.civilDisorderByPower[session.powerId]) {
    return { ok: false, error: 'Power is in Civil Disorder awaiting Game Master takeover.' };
  }

  const dislodged = room.dislodgedUnits.find(
    (d) => d.unit.id === retreatInput.unitId && d.unit.powerId === session.powerId
  );
  if (!dislodged) {
    return { ok: false, error: 'No matching dislodged unit for your power.' };
  }

  const map = getRoomMap(room);
  const occupied = new Set(room.units.map((u) => u.provinceId));
  const contested = new Set(room.contestedProvinceIds);
  const options = generateValidRetreatOptionsForUnit(dislodged, occupied, contested, map);

  const matched = options.find(
    (opt) =>
      opt.order.action === retreatInput.action &&
      opt.order.targetProvinceId === retreatInput.targetProvinceId
  );

  if (!matched) {
    return { ok: false, error: 'Selected retreat destination is not legal.' };
  }

  if (!room.retreatOrdersByPower[session.powerId]) {
    room.retreatOrdersByPower[session.powerId] = {};
  }
  room.retreatOrdersByPower[session.powerId][dislodged.unit.id] = matched.order;
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function clearRetreatOrderForSession(
  session: SessionInfo,
  unitId: string
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can clear retreat orders.' };
  }

  if (room.retreatOrdersByPower[session.powerId]) {
    delete room.retreatOrdersByPower[session.powerId][unitId];
  }
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function clearAllRetreatOrdersForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can clear retreat orders.' };
  }

  room.retreatOrdersByPower[session.powerId] = {};
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function clearAllBuildOrdersForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can clear build orders.' };
  }

  room.buildOrdersByPower[session.powerId] = {};
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function submitOrdersForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState; adjudicated: boolean } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can submit orders.' };
  }
  if (room.civilDisorderByPower[session.powerId]) {
    return { ok: false, error: 'Power is in Civil Disorder until a GM executes Takeover.' };
  }

  room.submittedByPower[session.powerId] = new Date().toISOString();
  const autoRes = checkAndAutoAdjudicate(room);
  persistRoomsToDisk();

  return {
    ok: true,
    view: buildTheatreViewState(room, session),
    adjudicated: autoRes.adjudicated,
  };
}

export function stageBuildOrderForSession(
  session: SessionInfo,
  slotKey: string,
  buildOrderInput: BuildOrder
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can stage build or disband selections.' };
  }
  if (room.phase !== 'Build') {
    return { ok: false, error: 'Build orders can only be staged during the Build phase.' };
  }
  if (room.civilDisorderByPower[session.powerId]) {
    return { ok: false, error: 'Power is in Civil Disorder awaiting Game Master takeover.' };
  }

  const slotIdx = Number(slotKey.replace('slot-', ''));
  const map = getRoomMap(room);
  const { adjustmentDelta, options } = generateValidBuildOptions(
    session.powerId,
    room.units,
    room.ownership,
    map
  );

  const slotCount = Math.abs(adjustmentDelta);
  if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= slotCount) {
    return { ok: false, error: 'Build adjustment slot is out of range.' };
  }

  const matched = options.find(
    (opt) =>
      opt.order.action === buildOrderInput.action &&
      opt.order.unitType === buildOrderInput.unitType &&
      opt.order.provinceId === buildOrderInput.provinceId &&
      opt.order.unitId === buildOrderInput.unitId
  );

  if (!matched) {
    return { ok: false, error: 'Selected build or disband action is not valid.' };
  }

  if (!room.buildOrdersByPower[session.powerId]) {
    room.buildOrdersByPower[session.powerId] = {};
  }

  for (const [existingKey, existingOrd] of Object.entries(room.buildOrdersByPower[session.powerId])) {
    if (existingKey === slotKey) continue;
    if (
      matched.order.action === 'build' &&
      existingOrd.action === 'build' &&
      existingOrd.provinceId === matched.order.provinceId
    ) {
      return { ok: false, error: 'Another slot already builds in that supply center.' };
    }
    if (
      matched.order.action === 'disband' &&
      existingOrd.action === 'disband' &&
      existingOrd.unitId === matched.order.unitId
    ) {
      return { ok: false, error: 'Another slot already disbands that unit.' };
    }
  }

  room.buildOrdersByPower[session.powerId][slotKey] = matched.order;
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function clearBuildOrderForSession(
  session: SessionInfo,
  slotKey: string
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (room.paused) {
    return { ok: false, error: 'Operation is currently paused awaiting Game Master action.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only powers can clear build orders.' };
  }

  if (room.buildOrdersByPower[session.powerId]) {
    delete room.buildOrdersByPower[session.powerId][slotKey];
  }
  room.submittedByPower[session.powerId] = null;
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function toggleDrawVoteForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }
  if (session.role !== 'power' || !session.powerId) {
    return { ok: false, error: 'Only surviving powers may vote for a Draw.' };
  }
  const map = getRoomMap(room);
  const survivors = getSurvivingPowerIds(room, map);
  if (!survivors.includes(session.powerId)) {
    return { ok: false, error: 'Eliminated powers cannot participate in draw votes.' };
  }

  room.drawVotesByPower[session.powerId] = !room.drawVotesByPower[session.powerId];
  evaluateVictoryAndDraws(room, map);
  persistRoomsToDisk();
  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function gmTogglePauseForSession(
  session: SessionInfo,
  desiredPaused?: boolean
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can pause or resume the match.' };
  }
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }

  const nextPaused = typeof desiredPaused === 'boolean' ? desiredPaused : !room.paused;
  room.paused = nextPaused;
  if (nextPaused) {
    room.pauseReason = 'Paused manually by Game Master.';
    room.phaseDeadlineAt = null;
    room.inGracePeriod = false;
  } else {
    room.pauseReason = null;
    schedulePhaseDeadline(room);
  }
  persistRoomsToDisk();
  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function setRoomPhaseForSession(
  session: SessionInfo,
  phase: GamePhase
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can switch turn phases.' };
  }
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }

  room.phase = phase;
  if (phase === 'Build') {
    room.season = 'Winter';
  } else if (room.season === 'Winter') {
    room.season = 'Spring';
  }
  room.turnLabel = formatTurnLabel(room.year, room.season);
  for (const power of POWERS) {
    room.submittedByPower[power.id] = null;
  }
  schedulePhaseDeadline(room);
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function adjustPowerSupplyForTest(
  session: SessionInfo,
  powerId: string,
  delta: 1 | -1
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can adjust supply center ownership.' };
  }

  const map = getRoomMap(room);
  const occupied = new Set(room.units.map((u) => u.provinceId));

  if (delta > 0) {
    const candidate =
      map.provinces.find(
        (p) => p.isSupplyCenter && !room.ownership[p.id] && !occupied.has(p.id)
      ) ??
      map.provinces.find((p) => p.isSupplyCenter && room.ownership[p.id] !== powerId && !occupied.has(p.id));
    if (!candidate) {
      return { ok: false, error: 'No unoccupied supply center available to assign.' };
    }
    room.ownership[candidate.id] = powerId;
  } else {
    const ownedSc = map.provinces.find(
      (p) => p.isSupplyCenter && room.ownership[p.id] === powerId
    );
    if (!ownedSc) {
      return { ok: false, error: 'Power owns no supply centers to remove.' };
    }
    room.ownership[ownedSc.id] = null;
  }

  room.buildOrdersByPower[powerId] = {};
  room.submittedByPower[powerId] = null;
  evaluateVictoryAndDraws(room, map);
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function resolveBuildsForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can apply staged build orders.' };
  }
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }

  runAdjudicationForRoom(room);
  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function invokeAdjudicatorHook(session: SessionInfo) {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false as const, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false as const, error: 'Only the Game Master can adjudicate the active turn.' };
  }
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false as const, error: 'This operation has already concluded.' };
  }

  const result = runAdjudicationForRoom(room);
  return {
    ok: true as const,
    result: {
      resolutionLog: result.resolutionLog,
      view: buildTheatreViewState(room, session),
    },
  };
}

export function gmTakeoverPowerForSession(
  session: SessionInfo,
  powerId: string
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can execute a Civil Disorder / NMR takeover.' };
  }
  if (!POWERS.some((p) => p.id === powerId)) {
    return { ok: false, error: 'Unknown power ID.' };
  }

  room.civilDisorderByPower[powerId] = false;
  room.nmrCountByPower[powerId] = 0;
  room.consecutiveNmrByPower[powerId] = 0;
  room.submittedByPower[powerId] = null;
  if (room.paused && !POWERS.some((p) => (room.nmrCountByPower[p.id] ?? 0) >= 3)) {
    room.paused = false;
    room.pauseReason = null;
    schedulePhaseDeadline(room);
  }
  persistRoomsToDisk();

  return { ok: true, view: buildTheatreViewState(room, session) };
}

function pickRandomIndex(length: number): number {
  return crypto.randomInt(0, length);
}

/**
 * GM Demo Randomizer: assigns legal random orders for all active non-Civil-Disorder powers
 * in the current phase (Orders, Retreat, or Build), locks all of them, and triggers adjudication.
 */
export function gmDemoRandomizeAndLockForSession(
  session: SessionInfo
): { ok: true; view: TheatreViewState; resolutionLog: string[] } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can run the demo randomizer.' };
  }
  if (room.winnerPowerId || room.drawConcluded) {
    return { ok: false, error: 'This operation has already concluded.' };
  }

  const map = getRoomMap(room);
  const nowIso = new Date().toISOString();

  if (room.phase === 'Orders') {
    for (const power of POWERS) {
      if (room.civilDisorderByPower[power.id]) continue;
      const units = room.units.filter((u) => u.powerId === power.id);
      if (units.length === 0) continue;

      const visibleIds = computeVisibleProvinceIds(power.id, room.units, map, room.ownership);
      const visibleUnits = room.units.filter((u) => visibleIds.has(u.provinceId));
      room.ordersByPower[power.id] = {};

      for (const u of units) {
        const opts = generateValidOrdersForUnit(u, visibleUnits, map);
        if (opts.length === 0) continue;

        const moves = opts.filter((o) => o.category === 'move');
        const supportsAndConvoys = opts.filter(
          (o) => o.category === 'support' || o.category === 'convoy'
        );
        const pingsAndBores = opts.filter(
          (o) => o.category === 'ping' || o.category === 'bore'
        );
        const holds = opts.filter((o) => o.category === 'hold');

        const roll = crypto.randomInt(0, 100);
        let pool = opts;
        if (roll < 50 && moves.length > 0) {
          pool = moves;
        } else if (roll < 72 && supportsAndConvoys.length > 0) {
          pool = supportsAndConvoys;
        } else if (roll < 86 && pingsAndBores.length > 0) {
          pool = pingsAndBores;
        } else if (holds.length > 0) {
          pool = holds;
        }
        const chosen = pool[pickRandomIndex(pool.length)];
        room.ordersByPower[power.id][u.id] = chosen.order;
      }

      room.submittedByPower[power.id] = nowIso;
    }
  } else if (room.phase === 'Retreat') {
    const occupied = new Set(room.units.map((u) => u.provinceId));
    const contested = new Set(room.contestedProvinceIds);

    for (const power of POWERS) {
      if (room.civilDisorderByPower[power.id]) continue;
      const dislodged = room.dislodgedUnits.filter((d) => d.unit.powerId === power.id);
      if (dislodged.length === 0) continue;

      room.retreatOrdersByPower[power.id] = {};
      for (const d of dislodged) {
        const opts = generateValidRetreatOptionsForUnit(d, occupied, contested, map);
        const retreats = opts.filter((o) => o.category === 'retreat');
        const roll = crypto.randomInt(0, 100);
        const pool = roll < 80 && retreats.length > 0 ? retreats : opts;
        const chosen = pool[pickRandomIndex(pool.length)];
        room.retreatOrdersByPower[power.id][d.unit.id] = chosen.order;
      }

      room.submittedByPower[power.id] = nowIso;
    }
  } else {
    for (const power of POWERS) {
      if (room.civilDisorderByPower[power.id]) continue;
      const { adjustmentDelta, options } = generateValidBuildOptions(
        power.id,
        room.units,
        room.ownership,
        map
      );
      if (adjustmentDelta === 0) continue;

      room.buildOrdersByPower[power.id] = {};
      const usedProvs = new Set<string>();
      const usedUnits = new Set<string>();

      for (let slot = 0; slot < Math.abs(adjustmentDelta); slot++) {
        if (adjustmentDelta > 0) {
          const buildOpts = options.filter(
            (o) =>
              o.category === 'build' &&
              o.order.provinceId &&
              !usedProvs.has(o.order.provinceId)
          );
          const waiveOpt = options.find((o) => o.category === 'waive');
          if (buildOpts.length > 0) {
            const chosen = buildOpts[pickRandomIndex(buildOpts.length)];
            usedProvs.add(chosen.order.provinceId!);
            room.buildOrdersByPower[power.id][`slot-${slot}`] = chosen.order;
          } else if (waiveOpt) {
            room.buildOrdersByPower[power.id][`slot-${slot}`] = waiveOpt.order;
          }
        } else {
          const disbandOpts = options.filter(
            (o) =>
              o.category === 'disband' &&
              o.order.unitId &&
              !usedUnits.has(o.order.unitId)
          );
          if (disbandOpts.length > 0) {
            const chosen = disbandOpts[pickRandomIndex(disbandOpts.length)];
            usedUnits.add(chosen.order.unitId!);
            room.buildOrdersByPower[power.id][`slot-${slot}`] = chosen.order;
          }
        }
      }

      room.submittedByPower[power.id] = nowIso;
    }
  }

  const adjResult = runAdjudicationForRoom(room, { checkNmrs: false });
  return {
    ok: true,
    view: buildTheatreViewState(room, session),
    resolutionLog: adjResult.resolutionLog,
  };
}

export function getRoomActiveSessions(roomCode: string): SessionInfo[] {
  const result: SessionInfo[] = [];
  for (const s of sessions.values()) {
    if (s.roomCode === roomCode) {
      result.push(s);
    }
  }
  return result;
}

function projectProvincesForViewer(
  map: EuropaMap,
  units: UnitState[],
  ownership: Record<string, string | null>,
  isGm: boolean,
  viewerPowerId: string | null,
  pingRevealedIds: string[] = []
): {
  provinces: TheatreProvinceView[];
  visibleUnits: UnitState[];
  pingOnlyRevealedIds: string[];
} {
  const baseVisibleIds =
    isGm || !viewerPowerId
      ? new Set(map.provinces.map((p) => p.id))
      : computeVisibleProvinceIds(viewerPowerId, units, map, ownership);

  const pingOnlyRevealedIds =
    isGm || !viewerPowerId
      ? []
      : Array.from(new Set(pingRevealedIds.filter((id) => !baseVisibleIds.has(id))));

  const effectiveVisibleIds = new Set([...baseVisibleIds, ...pingOnlyRevealedIds]);

  const visibleUnits = isGm
    ? units.map((u) => ({ ...u }))
    : units.filter((u) => effectiveVisibleIds.has(u.provinceId)).map((u) => ({ ...u }));

  const unitsByProvince = new Map<string, UnitState[]>();
  for (const u of visibleUnits) {
    const list = unitsByProvince.get(u.provinceId) ?? [];
    list.push(u);
    unitsByProvince.set(u.provinceId, list);
  }

  const provinces: TheatreProvinceView[] = map.provinces.map((prov) => {
    const isVisible = effectiveVisibleIds.has(prov.id);
    const ownerPowerId = isVisible ? (ownership[prov.id] ?? null) : null;
    return {
      province: prov,
      ownerPowerId,
      visible: isVisible,
      fogged: !isVisible,
      units: unitsByProvince.get(prov.id) ?? [],
    };
  });

  return { provinces, visibleUnits, pingOnlyRevealedIds };
}

/**
 * Computes province IDs where a unit controlled by `viewerPowerId` (or any unit for GM)
 * was spotted by ANOTHER power's successful Ping, triggering the "being pinged" (!) alert.
 * The player who issued the Ping does not receive `!` alerts on units they revealed.
 */
function computePingAlertedProvinceIds(
  units: UnitState[],
  dislodgedUnits: DislodgedUnitState[],
  pingRevealedByPower: Record<string, string[]>,
  isGm: boolean,
  viewerPowerId: string | null
): string[] {
  const entries = Object.entries(pingRevealedByPower);
  if (entries.length === 0) return [];

  const alerted = new Set<string>();
  const candidates: Array<{ powerId: string; provinceId: string }> = [
    ...units.map((u) => ({ powerId: u.powerId, provinceId: u.provinceId })),
    ...dislodgedUnits.map((d) => ({
      powerId: d.unit.powerId,
      provinceId: d.dislodgedFromProvinceId,
    })),
  ];

  for (const target of candidates) {
    if (!isGm && target.powerId !== viewerPowerId) continue;
    for (const [pingerPowerId, revealedIds] of entries) {
      if (pingerPowerId === target.powerId) continue;
      if (revealedIds.includes(target.provinceId)) {
        alerted.add(target.provinceId);
        break;
      }
    }
  }

  return Array.from(alerted);
}

function buildFilteredTimelineForViewer(
  room: StoredRoom,
  isGm: boolean,
  viewerPowerId: string | null
): TimelineSnapshotView[] {
  const defaultTunnels = getEuropaDemoMap().tunnels;

  return room.timeline.map((snap) => {
    const preMap = buildRoomMap(snap.preTunnels ?? defaultTunnels);
    const postMap = buildRoomMap(snap.postTunnels ?? snap.preTunnels ?? defaultTunnels);
    const postProvById = new Map(postMap.provinces.map((p) => [p.id, p]));

    // Pre-adjudication board strictly excludes Ping reveals
    const pre = projectProvincesForViewer(
      preMap,
      snap.preUnits,
      snap.preOwnership,
      isGm,
      viewerPowerId,
      []
    );
    const snapPingIds =
      !isGm && viewerPowerId ? snap.pingRevealedByPower?.[viewerPowerId] ?? [] : [];
    const post = projectProvincesForViewer(
      postMap,
      snap.postUnits,
      snap.postOwnership,
      isGm,
      viewerPowerId,
      snapPingIds
    );

    // STRICT FOW RULE: Enemy orders are visible IF AND ONLY IF they originate on the Surface layer
    const visibleOrdersRaw = snap.resolvedOrders.filter(
      (rec) =>
        isGm ||
        rec.powerId === viewerPowerId ||
        postProvById.get(rec.originProvinceId)?.layer === 'surface'
    );
    const visibleOrders = visibleOrdersRaw.map((rec) => {
      if (
        rec.order.type !== 'move' ||
        !rec.order.viaConvoy ||
        rec.convoyPathProvinceIds === undefined ||
        isGm
      ) {
        return rec;
      }
      const visibleCarrierProvIds = new Set(
        visibleOrdersRaw
          .filter(
            (c) =>
              c.order.type === 'convoy' &&
              c.order.auxiliaryProvinceId === rec.originProvinceId &&
              c.order.targetProvinceId === rec.order.targetProvinceId
          )
          .map((c) => c.originProvinceId)
      );
      return {
        ...rec,
        convoyPathProvinceIds: rec.convoyPathProvinceIds.filter((provId) =>
          visibleCarrierProvIds.has(provId)
        ),
      };
    });
    const visibleRetreats = snap.resolvedRetreats.filter(
      (rec) =>
        isGm ||
        rec.powerId === viewerPowerId ||
        postProvById.get(rec.originProvinceId)?.layer === 'surface'
    );
    const visibleBuilds = snap.resolvedBuilds.filter(
      (rec) =>
        isGm ||
        rec.powerId === viewerPowerId ||
        (rec.order.provinceId ? postProvById.get(rec.order.provinceId)?.layer === 'surface' : false)
    );

    let filteredLog: string[];
    if (isGm) {
      filteredLog = snap.resolutionLog;
    } else {
      const lines: string[] = [snap.resolutionLog[0] ?? `${snap.turnLabel} Resolved:`];
      for (const r of visibleOrders) {
        lines.push(
          `[${r.powerId.toUpperCase()}] ${r.order.label} — ${r.status.toUpperCase()}${
            r.note ? ` (${r.note})` : ''
          }`
        );
      }
      for (const r of visibleRetreats) {
        lines.push(
          `[${r.powerId.toUpperCase()}] ${r.order.label} — ${r.status.toUpperCase()}${
            r.note ? ` (${r.note})` : ''
          }`
        );
      }
      for (const b of visibleBuilds) {
        lines.push(
          `[${b.powerId.toUpperCase()}] ${b.order.label} — ${b.status.toUpperCase()}`
        );
      }
      for (const rawLine of snap.resolutionLog) {
        if (
          rawLine.includes('NMR') ||
          rawLine.includes('paused') ||
          rawLine.includes('SOLO VICTORY') ||
          rawLine.includes('DRAW CONCLUDED') ||
          rawLine.includes('CIVIL DISORDER') ||
          rawLine.includes('dislodged — entering Retreat') ||
          rawLine.includes('vertical tunnel')
        ) {
          lines.push(rawLine);
        } else if (rawLine.includes(' captured by ')) {
          const code = rawLine.split(' ')[0];
          const p = postMap.provinces.find((pr) => pr.code === code);
          if (p && (p.layer === 'surface' || post.visibleUnits.some((u) => u.provinceId === p.id))) {
            lines.push(rawLine);
          }
        }
      }
      filteredLog = lines;
    }

    return {
      id: snap.id,
      turnIndex: snap.turnIndex,
      year: snap.year,
      season: snap.season,
      phase: snap.phase,
      turnLabel: snap.turnLabel,
      resolvedAt: snap.resolvedAt,
      preProvinces: pre.provinces,
      preUnits: pre.visibleUnits,
      preTunnels: snap.preTunnels ?? defaultTunnels,
      postProvinces: post.provinces,
      postUnits: post.visibleUnits,
      postTunnels: snap.postTunnels ?? snap.preTunnels ?? defaultTunnels,
      pingRevealedProvinceIds: computePingAlertedProvinceIds(
        snap.postUnits,
        [],
        snap.pingRevealedByPower ?? {},
        isGm,
        viewerPowerId
      ),
      visibleOrders,
      visibleRetreats,
      visibleBuilds,
      resolutionLog: filteredLog,
    };
  });
}

export function buildTheatreViewState(room: StoredRoom, session: SessionInfo): TheatreViewState {
  const map = getRoomMap(room);
  const isGm = session.role === 'gm';
  const activePingIds =
    !isGm && session.powerId ? room.activePingRevealedByPower[session.powerId] ?? [] : [];

  const { provinces, visibleUnits } = projectProvincesForViewer(
    map,
    room.units,
    room.ownership,
    isGm,
    session.powerId,
    activePingIds
  );

  const visibleIds = new Set(provinces.filter((p) => p.visible).map((p) => p.province.id));

  const visibleDislodged = isGm
    ? room.dislodgedUnits.map((d) => ({ ...d, unit: { ...d.unit } }))
    : room.dislodgedUnits
        .filter((d) => d.unit.powerId === session.powerId || visibleIds.has(d.dislodgedFromProvinceId))
        .map((d) => ({ ...d, unit: { ...d.unit } }));

  const friendlyOrders: Record<string, Order> =
    !isGm && session.powerId ? { ...(room.ordersByPower[session.powerId] ?? {}) } : {};
  const friendlyRetreatOrders: Record<string, RetreatOrder> =
    !isGm && session.powerId ? { ...(room.retreatOrdersByPower[session.powerId] ?? {}) } : {};
  const friendlyBuildOrders: Record<string, BuildOrder> =
    !isGm && session.powerId ? { ...(room.buildOrdersByPower[session.powerId] ?? {}) } : {};

  const validOrdersByUnit: Record<string, ValidOrderOption[]> = {};
  const validRetreatOrdersByUnit: Record<string, ValidRetreatOption[]> = {};
  if (!isGm && session.powerId) {
    for (const u of visibleUnits) {
      if (u.powerId === session.powerId) {
        validOrdersByUnit[u.id] = generateValidOrdersForUnit(u, visibleUnits, map);
      }
    }

    const occupiedSet = new Set(room.units.map((u) => u.provinceId));
    const contestedSet = new Set(room.contestedProvinceIds);
    for (const d of room.dislodgedUnits) {
      if (d.unit.powerId === session.powerId) {
        validRetreatOrdersByUnit[d.unit.id] = generateValidRetreatOptionsForUnit(
          d,
          occupiedSet,
          contestedSet,
          map
        );
      }
    }
  }

  let adjustmentDelta = 0;
  let validBuildOptions: ValidBuildOption[] = [];
  if (!isGm && session.powerId) {
    const buildCalc = generateValidBuildOptions(
      session.powerId,
      room.units,
      room.ownership,
      map
    );
    adjustmentDelta = buildCalc.adjustmentDelta;
    validBuildOptions = buildCalc.options;
  }

  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  const powerSummaries: PowerSubmissionSummary[] = POWERS.map((power) => {
    const unitCount = room.units.filter((u) => u.powerId === power.id).length;
    const supplyCount = Object.entries(room.ownership).filter(
      ([provId, owner]) => owner === power.id && provById.get(provId)?.isSupplyCenter
    ).length;
    const stagedCount = Object.keys(room.ordersByPower[power.id] ?? {}).length;
    const retreatsStaged = Object.keys(room.retreatOrdersByPower[power.id] ?? {}).length;
    const buildsStaged = Object.keys(room.buildOrdersByPower[power.id] ?? {}).length;
    const submittedAt = room.submittedByPower[power.id] ?? null;
    return {
      powerId: power.id,
      powerName: power.name,
      powerCode: power.code,
      color: power.color,
      unitCount,
      supplyCount,
      adjustmentDelta: supplyCount - unitCount,
      ordersStaged: stagedCount,
      retreatsStaged,
      buildsStaged,
      submitted: Boolean(submittedAt),
      submittedAt,
      nmrCount: room.nmrCountByPower[power.id] ?? 0,
      consecutiveNmrCount: room.consecutiveNmrByPower[power.id] ?? 0,
      inCivilDisorder: Boolean(room.civilDisorderByPower[power.id]),
      isEliminated: unitCount === 0 && supplyCount === 0,
      drawVoted: Boolean(room.drawVotesByPower[power.id]),
    };
  });

  const survivingPowerIds = powerSummaries
    .filter((p) => !p.isEliminated)
    .map((p) => p.powerId);
  const drawVotedPowerIds = survivingPowerIds.filter((id) => Boolean(room.drawVotesByPower[id]));

  const viewerPower = session.powerId ? POWERS.find((p) => p.id === session.powerId) ?? null : null;
  const timeline = buildFilteredTimelineForViewer(room, isGm, session.powerId);

  return {
    roomCode: room.roomCode,
    roomName: room.roomName,
    year: room.year,
    season: room.season,
    turnLabel: room.turnLabel,
    phase: room.phase,
    role: session.role,
    viewerPowerId: session.powerId,
    viewerPower,
    powers: POWERS,
    map,
    provinces,
    units: visibleUnits,
    dislodgedUnits: visibleDislodged,
    contestedProvinceIds: isGm ? [...room.contestedProvinceIds] : [],
    pingRevealedProvinceIds: computePingAlertedProvinceIds(
      room.units,
      room.dislodgedUnits,
      room.activePingRevealedByPower,
      isGm,
      session.powerId
    ),
    adjustmentDelta,
    friendlyOrders,
    friendlyRetreatOrders,
    friendlyBuildOrders,
    friendlySubmitted: Boolean(session.powerId && room.submittedByPower[session.powerId]),
    friendlyNmrCount: session.powerId ? room.nmrCountByPower[session.powerId] ?? 0 : 0,
    friendlyConsecutiveNmrCount: session.powerId
      ? room.consecutiveNmrByPower[session.powerId] ?? 0
      : 0,
    friendlyInCivilDisorder: Boolean(
      session.powerId && room.civilDisorderByPower[session.powerId]
    ),
    friendlyDrawVoted: Boolean(session.powerId && room.drawVotesByPower[session.powerId]),
    ordersDeadlineHours: room.ordersDeadlineHours,
    retreatBuildDeadlineHours: room.retreatBuildDeadlineHours,
    phaseDeadlineAt: room.phaseDeadlineAt,
    inGracePeriod: room.inGracePeriod,
    paused: room.paused,
    pauseReason: room.pauseReason,
    winnerPowerId: room.winnerPowerId,
    drawConcluded: room.drawConcluded,
    drawVotedPowerIds,
    survivingPowerIds,
    validOrdersByUnit,
    validRetreatOrdersByUnit,
    validBuildOptions,
    allOrdersByPower: isGm ? room.ordersByPower : undefined,
    allRetreatOrdersByPower: isGm ? room.retreatOrdersByPower : undefined,
    allBuildOrdersByPower: isGm ? room.buildOrdersByPower : undefined,
    powerSummaries,
    timeline,
    adjudicatorStatus: {
      implemented: true,
      note: 'DATC Kruijswijk adjudicator active — auto-resolves when all active powers lock or deadline elapses.',
    },
  };
}
