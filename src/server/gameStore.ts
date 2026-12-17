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
import { getEuropaDemoMap, POWERS } from '../shared/europaMap.ts';
import {
  canUnitOccupyProvince,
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
  UnitState,
  UnitType,
  ValidBuildOption,
  ValidOrderOption,
  ValidRetreatOption,
} from '../shared/types.ts';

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
  postUnits: UnitState[];
  postOwnership: Record<string, string | null>;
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
  ownership: Record<string, string | null>;
  homeProvincesByPower: Record<string, string[]>;
  ordersByPower: Record<string, Record<string, Order>>;
  retreatOrdersByPower: Record<string, Record<string, RetreatOrder>>;
  buildOrdersByPower: Record<string, Record<string, BuildOrder>>;
  submittedByPower: Record<string, string | null>;
  nmrCountByPower: Record<string, number>;
  consecutiveNmrByPower: Record<string, number>;
  civilDisorderByPower: Record<string, boolean>;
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
    ownership: raw.ownership ?? {},
    homeProvincesByPower: raw.homeProvincesByPower ?? {},
    ordersByPower,
    retreatOrdersByPower,
    buildOrdersByPower,
    submittedByPower,
    nmrCountByPower,
    consecutiveNmrByPower,
    civilDisorderByPower,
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

function generateInitialDeployment(): {
  units: UnitState[];
  ownership: Record<string, string | null>;
  homeProvincesByPower: Record<string, string[]>;
} {
  const map = getEuropaDemoMap();
  const occupiedProvinces = new Set<string>();
  const ownership: Record<string, string | null> = {};
  const units: UnitState[] = [];

  for (const prov of map.provinces) {
    ownership[prov.id] = null;
  }

  const pickProvince = (
    preferredUnitType: UnitType,
    preferredLayer: 'surface' | 'caves' | 'ocean',
    requireSupplyCenter: boolean
  ) => {
    const candidates = map.provinces.filter(
      (p) =>
        !occupiedProvinces.has(p.id) &&
        p.layer === preferredLayer &&
        canUnitOccupyProvince(preferredUnitType, p) &&
        (!requireSupplyCenter || p.isSupplyCenter)
    );
    if (candidates.length > 0) return candidates[0];
    const fallback = map.provinces.filter(
      (p) =>
        !occupiedProvinces.has(p.id) &&
        p.layer === preferredLayer &&
        canUnitOccupyProvince(preferredUnitType, p)
    );
    if (fallback.length > 0) return fallback[0];
    return map.provinces.find(
      (p) => !occupiedProvinces.has(p.id) && canUnitOccupyProvince(preferredUnitType, p)
    );
  };

  const pickedAnchors: Array<{ x: number; y: number; z: number }> = [];

  const pickSpreadSurfaceSC = () => {
    const candidates = map.provinces.filter(
      (p) =>
        !occupiedProvinces.has(p.id) &&
        p.layer === 'surface' &&
        p.isSupplyCenter &&
        canUnitOccupyProvince('army', p)
    );
    if (candidates.length === 0) return undefined;
    if (pickedAnchors.length === 0) return candidates[0];
    let best = candidates[0];
    let bestMinDist = -Infinity;
    for (const c of candidates) {
      let minDist = Infinity;
      for (const a of pickedAnchors) {
        const d = 1 - (c.centroid.x * a.x + c.centroid.y * a.y + c.centroid.z * a.z);
        if (d < minDist) minDist = d;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        best = c;
      }
    }
    return best;
  };

  POWERS.forEach((power) => {
    const firstArmyProv =
      pickSpreadSurfaceSC() ||
      pickProvince('army', 'surface', true) ||
      pickProvince('army', 'surface', false);
    if (!firstArmyProv) return;
    pickedAnchors.push(firstArmyProv.centroid);

    const assignedForPower: Array<{ type: UnitType; provId: string }> = [
      { type: 'army', provId: firstArmyProv.id },
    ];
    occupiedProvinces.add(firstArmyProv.id);

    const byId = new Map(map.provinces.map((p) => [p.id, p]));

    const surfaceScCandidates = map.provinces.filter(
      (p) =>
        !occupiedProvinces.has(p.id) &&
        p.layer === 'surface' &&
        p.isSupplyCenter &&
        canUnitOccupyProvince('cruiser', p)
    );
    surfaceScCandidates.sort((a, b) => {
      const da =
        a.centroid.x * firstArmyProv.centroid.x +
        a.centroid.y * firstArmyProv.centroid.y +
        a.centroid.z * firstArmyProv.centroid.z;
      const db =
        b.centroid.x * firstArmyProv.centroid.x +
        b.centroid.y * firstArmyProv.centroid.y +
        b.centroid.z * firstArmyProv.centroid.z;
      return db - da;
    });
    const cruiserProv =
      surfaceScCandidates[0] ||
      pickProvince('cruiser', 'surface', false);

    if (cruiserProv) {
      occupiedProvinces.add(cruiserProv.id);
      assignedForPower.push({ type: 'cruiser', provId: cruiserProv.id });
    }

    const neighborArmy = [...firstArmyProv.neighbors, ...(cruiserProv?.neighbors ?? [])]
      .map((id) => byId.get(id))
      .find((p) => p && !occupiedProvinces.has(p.id) && canUnitOccupyProvince('army', p));
    const secondArmyProv = neighborArmy || pickProvince('army', 'surface', false);
    if (secondArmyProv) {
      occupiedProvinces.add(secondArmyProv.id);
      assignedForPower.push({ type: 'army', provId: secondArmyProv.id });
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

    const currentScCount = assignedForPower.filter((s) => byId.get(s.provId)?.isSupplyCenter).length;
    const neededSc = Math.max(0, assignedForPower.length - currentScCount);
    if (neededSc > 0) {
      const caveScs = map.provinces
        .filter((p) => p.layer === 'caves' && p.isSupplyCenter && ownership[p.id] === null)
        .sort((a, b) => {
          const da =
            a.centroid.x * firstArmyProv.centroid.x +
            a.centroid.y * firstArmyProv.centroid.y +
            a.centroid.z * firstArmyProv.centroid.z;
          const db =
            b.centroid.x * firstArmyProv.centroid.x +
            b.centroid.y * firstArmyProv.centroid.y +
            b.centroid.z * firstArmyProv.centroid.z;
          return db - da;
        });
      for (let i = 0; i < neededSc && i < caveScs.length; i++) {
        ownership[caveScs[i].id] = power.id;
      }
    }
  });

  const homeProvincesByPower: Record<string, string[]> = {};
  for (const power of POWERS) {
    homeProvincesByPower[power.id] = Object.entries(ownership)
      .filter(([provId, owner]) => owner === power.id && map.provinces.find((p) => p.id === provId)?.isSupplyCenter)
      .map(([provId]) => provId);
  }

  return { units, ownership, homeProvincesByPower };
}

export function getHomeProvincesForPower(room: StoredRoom, powerId: string): string[] {
  if (room.homeProvincesByPower?.[powerId]?.length) {
    return room.homeProvincesByPower[powerId];
  }
  const map = getEuropaDemoMap();
  const scIds = new Set(map.provinces.filter((p) => p.isSupplyCenter).map((p) => p.id));
  return Object.entries(room.ownership)
    .filter(([provId, owner]) => owner === powerId && scIds.has(provId))
    .map(([provId]) => provId);
}

function getAdjustmentDeltaForPower(room: StoredRoom, powerId: string, map: EuropaMap): number {
  const unitCount = room.units.filter((u) => u.powerId === powerId).length;
  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  const supplyCount = Object.entries(room.ownership).filter(
    ([provId, owner]) => owner === powerId && provById.get(provId)?.isSupplyCenter
  ).length;
  return supplyCount - unitCount;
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

function isPowerOrderSheetComplete(room: StoredRoom, powerId: string, map: EuropaMap): boolean {
  if (room.phase === 'Orders') {
    const units = room.units.filter((u) => u.powerId === powerId);
    const staged = room.ordersByPower[powerId] ?? {};
    return units.every((u) => Boolean(staged[u.id]));
  }
  if (room.phase === 'Retreat') {
    const dislodged = room.dislodgedUnits.filter((d) => d.unit.powerId === powerId);
    const staged = room.retreatOrdersByPower[powerId] ?? {};
    return dislodged.every((d) => Boolean(staged[d.unit.id]));
  }
  const delta = getAdjustmentDeltaForPower(room, powerId, map);
  if (delta === 0) return true;
  const staged = room.buildOrdersByPower[powerId] ?? {};
  for (let i = 0; i < Math.abs(delta); i++) {
    if (!staged[`slot-${i}`]) return false;
  }
  return true;
}

function resetRoomPhaseDrafts(room: StoredRoom): void {
  for (const power of POWERS) {
    room.ordersByPower[power.id] = {};
    room.retreatOrdersByPower[power.id] = {};
    room.buildOrdersByPower[power.id] = {};
    room.submittedByPower[power.id] = null;
  }
}

function applyNmrCheckForCurrentPhase(room: StoredRoom, map: EuropaMap): string[] {
  const logs: string[] = [];
  for (const power of POWERS) {
    if (!doesPowerRequireSubmission(room, power.id, map)) continue;
    const submitted = Boolean(room.submittedByPower[power.id]);
    const complete = isPowerOrderSheetComplete(room, power.id, map);

    if (!submitted || !complete) {
      room.nmrCountByPower[power.id] = (room.nmrCountByPower[power.id] ?? 0) + 1;
      room.consecutiveNmrByPower[power.id] = (room.consecutiveNmrByPower[power.id] ?? 0) + 1;
      const streak = room.consecutiveNmrByPower[power.id];
      logs.push(`${power.code} recorded an NMR (streak ${streak}/3).`);
      if (streak >= 3) {
        room.civilDisorderByPower[power.id] = true;
        logs.push(
          `${power.code} entered CIVIL DISORDER after 3 consecutive NMRs (awaiting GM takeover).`
        );
      }
    } else {
      room.consecutiveNmrByPower[power.id] = 0;
    }
  }
  return logs;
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

  // After Fall (and any Fall Retreats): enter Winter Build iff at least 1 power needs adjustment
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
 * Executes DATC adjudication for the room's active phase, applies NMR & Civil Disorder rules,
 * records a turn timeline snapshot, clears staged orders, and advances to the next seasonal phase.
 */
export function runAdjudicationForRoom(room: StoredRoom): { resolutionLog: string[] } {
  const map = getEuropaDemoMap();
  const nmrLogs = applyNmrCheckForCurrentPhase(room, map);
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
        postUnits: room.units.map((u) => ({ ...u })),
        postOwnership: { ...room.ownership },
        resolvedOrders: res.resolvedOrders,
        resolvedRetreats: [],
        resolvedBuilds: [],
        resolutionLog: combinedLog,
      });

      resetRoomPhaseDrafts(room);
      room.phase = 'Retreat';
    } else {
      room.dislodgedUnits = [];
      room.contestedProvinceIds = [];
      const adv = advanceSeasonAfterMovementOrRetreat(room, map);
      combinedLog.push(...adv.capturesLog);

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
        postUnits: room.units.map((u) => ({ ...u })),
        postOwnership: { ...room.ownership },
        resolvedOrders: res.resolvedOrders,
        resolvedRetreats: [],
        resolvedBuilds: [],
        resolutionLog: combinedLog,
      });

      resetRoomPhaseDrafts(room);
      room.year = adv.nextYear;
      room.season = adv.nextSeason;
      room.phase = adv.nextPhase;
      room.turnLabel = formatTurnLabel(room.year, room.season);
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
      postUnits: room.units.map((u) => ({ ...u })),
      postOwnership: { ...room.ownership },
      resolvedOrders: [],
      resolvedRetreats: res.resolvedRetreats,
      resolvedBuilds: [],
      resolutionLog: combinedLog,
    });

    resetRoomPhaseDrafts(room);
    room.year = adv.nextYear;
    room.season = adv.nextSeason;
    room.phase = adv.nextPhase;
    room.turnLabel = formatTurnLabel(room.year, room.season);
    persistRoomsToDisk();
    return { resolutionLog: combinedLog };
  }

  // BUILD PHASE
  const homeByPower: Record<string, string[]> = {};
  const effectiveBuilds: Record<string, Record<string, BuildOrder>> = {};
  for (const power of POWERS) {
    homeByPower[power.id] = getHomeProvincesForPower(room, power.id);
    effectiveBuilds[power.id] = room.civilDisorderByPower[power.id]
      ? {}
      : { ...(room.buildOrdersByPower[power.id] ?? {}) };
  }

  const res = adjudicateBuildPhase({
    map,
    turnLabel: room.turnLabel,
    units: room.units,
    ownership: room.ownership,
    homeProvincesByPower: homeByPower,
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
    postUnits: room.units.map((u) => ({ ...u })),
    postOwnership: { ...room.ownership },
    resolvedOrders: [],
    resolvedRetreats: [],
    resolvedBuilds: res.resolvedBuilds,
    resolutionLog: combinedLog,
  });

  resetRoomPhaseDrafts(room);
  room.year += 1;
  room.season = 'Spring';
  room.phase = 'Orders';
  room.turnLabel = formatTurnLabel(room.year, room.season);
  persistRoomsToDisk();
  return { resolutionLog: combinedLog };
}

function checkAndAutoAdjudicate(room: StoredRoom): { adjudicated: boolean; resolutionLog?: string[] } {
  const map = getEuropaDemoMap();
  const requiredPowers = POWERS.filter((p) => doesPowerRequireSubmission(room, p.id, map));
  if (requiredPowers.length === 0) {
    return { adjudicated: false };
  }
  const allLocked = requiredPowers.every((p) => Boolean(room.submittedByPower[p.id]));
  if (!allLocked) {
    return { adjudicated: false };
  }
  const res = runAdjudicationForRoom(room);
  return { adjudicated: true, resolutionLog: res.resolutionLog };
}

export function createRoom(roomNameInput?: string): RoomCredentialsPayload {
  let roomCode = generateRandomCode(6);
  while (rooms.has(roomCode)) {
    roomCode = generateRandomCode(6);
  }

  const sanitizedName =
    typeof roomNameInput === 'string' && roomNameInput.trim().length > 0
      ? roomNameInput.trim().slice(0, 48)
      : `Operation Europa ${roomCode}`;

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

  const { units, ownership, homeProvincesByPower } = generateInitialDeployment();
  const ordersByPower: Record<string, Record<string, Order>> = {};
  const retreatOrdersByPower: Record<string, Record<string, RetreatOrder>> = {};
  const buildOrdersByPower: Record<string, Record<string, BuildOrder>> = {};
  const submittedByPower: Record<string, string | null> = {};
  const nmrCountByPower: Record<string, number> = {};
  const consecutiveNmrByPower: Record<string, number> = {};
  const civilDisorderByPower: Record<string, boolean> = {};

  for (const power of POWERS) {
    ordersByPower[power.id] = {};
    retreatOrdersByPower[power.id] = {};
    buildOrdersByPower[power.id] = {};
    submittedByPower[power.id] = null;
    nmrCountByPower[power.id] = 0;
    consecutiveNmrByPower[power.id] = 0;
    civilDisorderByPower[power.id] = false;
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
    ownership,
    homeProvincesByPower,
    ordersByPower,
    retreatOrdersByPower,
    buildOrdersByPower,
    submittedByPower,
    nmrCountByPower,
    consecutiveNmrByPower,
    civilDisorderByPower,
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

  const map = getEuropaDemoMap();
  const visibleIds = computeVisibleProvinceIds(session.powerId, room.units, map);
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

  const map = getEuropaDemoMap();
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
  const map = getEuropaDemoMap();
  const homeIds = getHomeProvincesForPower(room, session.powerId);
  const { adjustmentDelta, options } = generateValidBuildOptions(
    session.powerId,
    room.units,
    room.ownership,
    homeIds,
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

export function setRoomPhaseForSession(
  session: SessionInfo,
  phase: GamePhase
): { ok: true; view: TheatreViewState } | { ok: false; error: string } {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false, error: 'Only the Game Master can switch turn phases.' };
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

  const map = getEuropaDemoMap();
  const occupied = new Set(room.units.map((u) => u.provinceId));
  const homeList = getHomeProvincesForPower(room, powerId);
  room.homeProvincesByPower[powerId] = [...homeList];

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
    if (!room.homeProvincesByPower[powerId].includes(candidate.id)) {
      room.homeProvincesByPower[powerId].push(candidate.id);
    }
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

  runAdjudicationForRoom(room);
  return { ok: true, view: buildTheatreViewState(room, session) };
}

export function invokeAdjudicatorHook(session: SessionInfo) {
  const room = rooms.get(session.roomCode);
  if (!room) return { ok: false as const, error: 'Room not found.' };
  if (session.role !== 'gm') {
    return { ok: false as const, error: 'Only the Game Master can adjudicate the active turn.' };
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
    return { ok: false, error: 'Only the Game Master can execute a Civil Disorder takeover.' };
  }
  if (!POWERS.some((p) => p.id === powerId)) {
    return { ok: false, error: 'Unknown power ID.' };
  }

  room.civilDisorderByPower[powerId] = false;
  room.consecutiveNmrByPower[powerId] = 0;
  room.submittedByPower[powerId] = null;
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

  const map = getEuropaDemoMap();
  const nowIso = new Date().toISOString();

  if (room.phase === 'Orders') {
    for (const power of POWERS) {
      if (room.civilDisorderByPower[power.id]) continue;
      const units = room.units.filter((u) => u.powerId === power.id);
      if (units.length === 0) continue;

      const visibleIds = computeVisibleProvinceIds(power.id, room.units, map);
      const visibleUnits = room.units.filter((u) => visibleIds.has(u.provinceId));
      room.ordersByPower[power.id] = {};

      for (const u of units) {
        const opts = generateValidOrdersForUnit(u, visibleUnits, map);
        if (opts.length === 0) continue;

        const moves = opts.filter((o) => o.category === 'move');
        const supportsAndConvoys = opts.filter(
          (o) => o.category === 'support' || o.category === 'convoy'
        );
        const holds = opts.filter((o) => o.category === 'hold');

        const roll = crypto.randomInt(0, 100);
        let pool = opts;
        if (roll < 55 && moves.length > 0) {
          pool = moves;
        } else if (roll < 80 && supportsAndConvoys.length > 0) {
          pool = supportsAndConvoys;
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
      const homeIds = getHomeProvincesForPower(room, power.id);
      const { adjustmentDelta, options } = generateValidBuildOptions(
        power.id,
        room.units,
        room.ownership,
        homeIds,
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

  const adjResult = runAdjudicationForRoom(room);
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
  viewerPowerId: string | null
): { provinces: TheatreProvinceView[]; visibleUnits: UnitState[] } {
  const visibleIds =
    isGm || !viewerPowerId
      ? new Set(map.provinces.map((p) => p.id))
      : computeVisibleProvinceIds(viewerPowerId, units, map);

  const visibleUnits = isGm
    ? units.map((u) => ({ ...u }))
    : units.filter((u) => visibleIds.has(u.provinceId)).map((u) => ({ ...u }));

  const unitsByProvince = new Map<string, UnitState[]>();
  for (const u of visibleUnits) {
    const list = unitsByProvince.get(u.provinceId) ?? [];
    list.push(u);
    unitsByProvince.set(u.provinceId, list);
  }

  const provinces: TheatreProvinceView[] = map.provinces.map((prov) => {
    const isVisible = visibleIds.has(prov.id);
    const ownerPowerId = isVisible ? (ownership[prov.id] ?? null) : null;
    return {
      province: prov,
      ownerPowerId,
      visible: isVisible,
      fogged: !isVisible,
      units: unitsByProvince.get(prov.id) ?? [],
    };
  });

  return { provinces, visibleUnits };
}

function buildFilteredTimelineForViewer(
  room: StoredRoom,
  map: EuropaMap,
  isGm: boolean,
  viewerPowerId: string | null
): TimelineSnapshotView[] {
  const provById = new Map(map.provinces.map((p) => [p.id, p]));

  return room.timeline.map((snap) => {
    const pre = projectProvincesForViewer(
      map,
      snap.preUnits,
      snap.preOwnership,
      isGm,
      viewerPowerId
    );
    const post = projectProvincesForViewer(
      map,
      snap.postUnits,
      snap.postOwnership,
      isGm,
      viewerPowerId
    );

    // STRICT FOW RULE: Enemy orders are visible IF AND ONLY IF they originate on the Surface layer
    const visibleOrders = snap.resolvedOrders.filter(
      (rec) =>
        isGm ||
        rec.powerId === viewerPowerId ||
        provById.get(rec.originProvinceId)?.layer === 'surface'
    );
    const visibleRetreats = snap.resolvedRetreats.filter(
      (rec) =>
        isGm ||
        rec.powerId === viewerPowerId ||
        provById.get(rec.originProvinceId)?.layer === 'surface'
    );
    const visibleBuilds = snap.resolvedBuilds.filter(
      (rec) =>
        isGm ||
        rec.powerId === viewerPowerId ||
        (rec.order.provinceId ? provById.get(rec.order.provinceId)?.layer === 'surface' : false)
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
          rawLine.includes('CIVIL DISORDER') ||
          rawLine.includes('dislodged — entering Retreat')
        ) {
          lines.push(rawLine);
        } else if (rawLine.includes(' captured by ')) {
          const code = rawLine.split(' ')[0];
          const p = map.provinces.find((pr) => pr.code === code);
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
      postProvinces: post.provinces,
      postUnits: post.visibleUnits,
      visibleOrders,
      visibleRetreats,
      visibleBuilds,
      resolutionLog: filteredLog,
    };
  });
}

export function buildTheatreViewState(room: StoredRoom, session: SessionInfo): TheatreViewState {
  const map = getEuropaDemoMap();
  const isGm = session.role === 'gm';

  const { provinces, visibleUnits } = projectProvincesForViewer(
    map,
    room.units,
    room.ownership,
    isGm,
    session.powerId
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

  let homeProvinceIds: string[] = [];
  let adjustmentDelta = 0;
  let validBuildOptions: ValidBuildOption[] = [];
  if (!isGm && session.powerId) {
    homeProvinceIds = getHomeProvincesForPower(room, session.powerId);
    const buildCalc = generateValidBuildOptions(
      session.powerId,
      room.units,
      room.ownership,
      homeProvinceIds,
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
    };
  });

  const viewerPower = session.powerId ? POWERS.find((p) => p.id === session.powerId) ?? null : null;
  const timeline = buildFilteredTimelineForViewer(room, map, isGm, session.powerId);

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
    homeProvinceIds,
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
      note: 'DATC Kruijswijk adjudicator active — auto-resolves when all active powers lock.',
    },
  };
}
