import {
  computeOverlapAnchorDirection,
  doSphericalCellsOverlap,
} from './europaMap.ts';
import {
  canUnitConvoy,
  canUnitOccupyProvince,
  canUnitSupportInto,
} from './rules.ts';
import type {
  BuildOrder,
  DislodgedUnitState,
  EuropaMap,
  Order,
  ProvinceDef,
  ResolvedBuildRecord,
  ResolvedOrderRecord,
  ResolvedRetreatRecord,
  RetreatOrder,
  TunnelLink,
  UnitState,
  UnitType,
} from './types.ts';

export interface OrdersAdjudicationInput {
  map: EuropaMap;
  turnLabel: string;
  units: UnitState[];
  ordersByPower: Record<string, Record<string, Order>>;
}

export interface OrdersAdjudicationResult {
  units: UnitState[];
  dislodgedUnits: DislodgedUnitState[];
  contestedProvinceIds: string[];
  resolvedOrders: ResolvedOrderRecord[];
  resolutionLog: string[];
  nextTunnels: TunnelLink[];
  successfulPingOriginIdsByPower: Record<string, string[]>;
}

export interface RetreatsAdjudicationInput {
  map: EuropaMap;
  turnLabel: string;
  units: UnitState[];
  dislodgedUnits: DislodgedUnitState[];
  contestedProvinceIds: string[];
  retreatOrdersByPower: Record<string, Record<string, RetreatOrder>>;
}

export interface RetreatsAdjudicationResult {
  units: UnitState[];
  resolvedRetreats: ResolvedRetreatRecord[];
  resolutionLog: string[];
}

export interface BuildsAdjudicationInput {
  map: EuropaMap;
  turnLabel: string;
  units: UnitState[];
  ownership: Record<string, string | null>;
  buildOrdersByPower: Record<string, Record<string, BuildOrder>>;
  civilDisorderByPower: Record<string, boolean>;
  powerIds: string[];
  nextUnitId: (powerId: string, idx: number) => string;
}

export interface BuildsAdjudicationResult {
  units: UnitState[];
  resolvedBuilds: ResolvedBuildRecord[];
  resolutionLog: string[];
}

type NormOrder =
  | { kind: 'hold'; unit: UnitState; rawOrder: Order; valid: boolean }
  | {
      kind: 'move';
      unit: UnitState;
      targetId: string;
      viaConvoy: boolean;
      rawOrder: Order;
      valid: boolean;
    }
  | {
      kind: 'support';
      unit: UnitState;
      auxOriginId: string;
      targetId: string;
      rawOrder: Order;
      valid: boolean;
    }
  | {
      kind: 'convoy';
      unit: UnitState;
      armyOriginId: string;
      targetId: string;
      rawOrder: Order;
      valid: boolean;
    }
  | {
      kind: 'ping';
      unit: UnitState;
      rawOrder: Order;
      valid: boolean;
    }
  | {
      kind: 'bore';
      unit: UnitState;
      targetId: string;
      rawOrder: Order;
      valid: boolean;
    };

type ResolveState = 'UNRESOLVED' | 'GUESSING' | 'RESOLVED';

function isDirectAdjacent(provA: ProvinceDef, provBId: string): boolean {
  return provA.neighbors.includes(provBId) || provA.tunnelsTo.includes(provBId);
}

/**
 * DATC-Compliant Movement Phase Adjudicator (Kruijswijk Dependency-Graph + Szykman Convoy Paradox Rule).
 * Handles Hold, Move, Support Hold/Move, Convoyed Move, Convoy chains across Europa's 3 layers & tunnels,
 * circular movement, head-to-head battles, beleaguered garrisons, support cutting, self-dislodgement prohibition,
 * and convoy paradox resolution.
 */
export function adjudicateOrdersPhase(input: OrdersAdjudicationInput): OrdersAdjudicationResult {
  const { map, turnLabel, units, ordersByPower } = input;
  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const unitAtProv = new Map<string, UnitState>();
  for (const u of units) {
    unitAtProv.set(u.provinceId, u);
  }

  // 1. Normalize & validate orders
  const normByUnitId = new Map<string, NormOrder>();
  for (const u of units) {
    const prov = provById.get(u.provinceId);
    const provCode = prov?.code ?? u.provinceId;
    const raw = ordersByPower[u.powerId]?.[u.id];

    if (!raw || !prov) {
      normByUnitId.set(u.id, {
        kind: 'hold',
        unit: u,
        rawOrder: {
          unitId: u.id,
          type: 'hold',
          targetProvinceId: u.provinceId,
          label: `${provCode} HOLD`,
        },
        valid: true,
      });
      continue;
    }

    if (raw.type === 'hold') {
      normByUnitId.set(u.id, {
        kind: 'hold',
        unit: u,
        rawOrder: raw,
        valid: true,
      });
    } else if (raw.type === 'move') {
      const targetId = raw.targetProvinceId ?? '';
      const dest = provById.get(targetId);
      const viaConvoy = Boolean(raw.viaConvoy);
      const legalTarget =
        Boolean(dest) &&
        targetId !== u.provinceId &&
        canUnitOccupyProvince(u.type, dest!) &&
        (viaConvoy ? u.type === 'army' : isDirectAdjacent(prov, targetId));

      if (legalTarget) {
        normByUnitId.set(u.id, {
          kind: 'move',
          unit: u,
          targetId,
          viaConvoy,
          rawOrder: raw,
          valid: true,
        });
      } else {
        normByUnitId.set(u.id, {
          kind: 'hold',
          unit: u,
          rawOrder: raw,
          valid: false,
        });
      }
    } else if (raw.type === 'support') {
      const auxId = raw.auxiliaryProvinceId ?? '';
      const targetId = raw.targetProvinceId ?? '';
      const dest = provById.get(targetId);
      const auxProv = provById.get(auxId);
      const supportedUnit = unitAtProv.get(auxId);
      const supportedCanReachTarget =
        Boolean(supportedUnit) &&
        Boolean(auxProv) &&
        Boolean(dest) &&
        (auxId === targetId ||
          (canUnitOccupyProvince(supportedUnit!.type, dest!) &&
            (isDirectAdjacent(auxProv!, targetId) || supportedUnit!.type === 'army')));
      const legalSupport =
        supportedCanReachTarget &&
        supportedUnit!.id !== u.id &&
        targetId !== u.provinceId &&
        canUnitSupportInto(u.type, prov, supportedUnit!.type, dest!);

      if (legalSupport) {
        normByUnitId.set(u.id, {
          kind: 'support',
          unit: u,
          auxOriginId: auxId,
          targetId,
          rawOrder: raw,
          valid: true,
        });
      } else {
        normByUnitId.set(u.id, {
          kind: 'hold',
          unit: u,
          rawOrder: raw,
          valid: false,
        });
      }
    } else if (raw.type === 'convoy') {
      const armyOriginId = raw.auxiliaryProvinceId ?? '';
      const targetId = raw.targetProvinceId ?? '';
      const armyUnit = unitAtProv.get(armyOriginId);
      const dest = provById.get(targetId);
      const legalConvoy =
        canUnitConvoy(u.type, prov) &&
        Boolean(armyUnit) &&
        armyUnit!.type === 'army' &&
        Boolean(dest) &&
        canUnitOccupyProvince('army', dest!) &&
        targetId !== armyOriginId &&
        targetId !== u.provinceId;

      if (legalConvoy) {
        normByUnitId.set(u.id, {
          kind: 'convoy',
          unit: u,
          armyOriginId,
          targetId,
          rawOrder: raw,
          valid: true,
        });
      } else {
        normByUnitId.set(u.id, {
          kind: 'hold',
          unit: u,
          rawOrder: raw,
          valid: false,
        });
      }
    } else if (raw.type === 'ping') {
      const legalPing = u.type === 'submarine' && prov.layer === 'ocean';
      if (legalPing) {
        normByUnitId.set(u.id, {
          kind: 'ping',
          unit: u,
          rawOrder: raw,
          valid: true,
        });
      } else {
        normByUnitId.set(u.id, {
          kind: 'hold',
          unit: u,
          rawOrder: raw,
          valid: false,
        });
      }
    } else if (raw.type === 'bore') {
      const targetId = raw.targetProvinceId ?? '';
      const dest = provById.get(targetId);
      const legalBore =
        u.type === 'cruiser' &&
        prov.layer === 'surface' &&
        Boolean(dest) &&
        dest!.layer === 'caves' &&
        doSphericalCellsOverlap(prov, dest!);
      if (legalBore) {
        normByUnitId.set(u.id, {
          kind: 'bore',
          unit: u,
          targetId,
          rawOrder: raw,
          valid: true,
        });
      } else {
        normByUnitId.set(u.id, {
          kind: 'hold',
          unit: u,
          rawOrder: raw,
          valid: false,
        });
      }
    }
  }

  // Index moves & supports by destination for fast lookup
  const movesByTarget = new Map<string, Array<Extract<NormOrder, { kind: 'move' }>>>();
  const supportsByTarget = new Map<string, Array<Extract<NormOrder, { kind: 'support' }>>>();
  const convoysByRoute = new Map<string, Array<Extract<NormOrder, { kind: 'convoy' }>>>();

  for (const ord of normByUnitId.values()) {
    if (ord.kind === 'move') {
      const list = movesByTarget.get(ord.targetId) ?? [];
      list.push(ord);
      movesByTarget.set(ord.targetId, list);
    } else if (ord.kind === 'support') {
      const list = supportsByTarget.get(ord.targetId) ?? [];
      list.push(ord);
      supportsByTarget.set(ord.targetId, list);
    } else if (ord.kind === 'convoy') {
      const routeKey = `${ord.armyOriginId}->${ord.targetId}`;
      const list = convoysByRoute.get(routeKey) ?? [];
      list.push(ord);
      convoysByRoute.set(routeKey, list);
    }
  }

  // Kruijswijk state machine
  const stateMap = new Map<string, ResolveState>();
  const resolutionMap = new Map<string, boolean>();
  const forcedFailIds = new Set<string>(); // Used by Szykman rule for paradoxical convoys
  const depList: string[] = [];
  const touchedInCycle: string[] = [];
  const activeDepth = new Map<string, number>();
  let recursionDepth = 0;

  for (const u of units) {
    stateMap.set(u.id, 'UNRESOLVED');
    resolutionMap.set(u.id, false);
  }

  function findShortestActiveConvoyPath(
    armyOriginId: string,
    targetId: string
  ): string[] | undefined {
    const routeKey = `${armyOriginId}->${targetId}`;
    const carriers = convoysByRoute.get(routeKey) ?? [];
    if (carriers.length === 0) return undefined;

    const origin = provById.get(armyOriginId);
    if (!origin) return undefined;

    const activeCarrierByProv = new Map<string, Extract<NormOrder, { kind: 'convoy' }>>();
    for (const c of carriers) {
      if (forcedFailIds.has(c.unit.id)) continue;
      if (resolve(c.unit.id)) {
        activeCarrierByProv.set(c.unit.provinceId, c);
      }
    }
    if (activeCarrierByProv.size === 0) return undefined;

    const parent = new Map<string, string | null>();
    const queue: string[] = [];
    for (const adj of [...origin.neighbors, ...origin.tunnelsTo]) {
      if (activeCarrierByProv.has(adj) && !parent.has(adj)) {
        parent.set(adj, null);
        queue.push(adj);
      }
    }

    while (queue.length > 0) {
      const currProvId = queue.shift()!;
      const currProv = provById.get(currProvId);
      if (!currProv) continue;
      if (isDirectAdjacent(currProv, targetId)) {
        const chain: string[] = [];
        let trace: string | null = currProvId;
        while (trace) {
          chain.push(trace);
          trace = parent.get(trace) ?? null;
        }
        chain.reverse();
        return chain;
      }
      for (const nextId of [...currProv.neighbors, ...currProv.tunnelsTo]) {
        if (activeCarrierByProv.has(nextId) && !parent.has(nextId)) {
          parent.set(nextId, currProvId);
          queue.push(nextId);
        }
      }
    }

    return undefined;
  }

  function hasConvoyPath(armyOriginId: string, targetId: string): boolean {
    return Boolean(findShortestActiveConvoyPath(armyOriginId, targetId));
  }

  function hasMovePath(moveOrd: Extract<NormOrder, { kind: 'move' }>): boolean {
    if (forcedFailIds.has(moveOrd.unit.id)) return false;
    if (!moveOrd.viaConvoy) return true;
    return hasConvoyPath(moveOrd.unit.provinceId, moveOrd.targetId);
  }

  function isUnitDislodged(unitId: string): boolean {
    const ord = normByUnitId.get(unitId);
    if (!ord) return false;
    if (ord.kind === 'move' && resolve(unitId)) {
      return false; // Moved away successfully
    }
    const incoming = movesByTarget.get(ord.unit.provinceId) ?? [];
    for (const atk of incoming) {
      if (resolve(atk.unit.id)) {
        return true;
      }
    }
    return false;
  }

  function countHoldStrength(provId: string): number {
    const occupant = unitAtProv.get(provId);
    if (!occupant) return 0;
    const occOrd = normByUnitId.get(occupant.id);
    if (!occOrd) return 1;

    if (occOrd.kind === 'move') {
      // If mover leaves, hold strength is 0; if mover fails, hold strength is 1 (cannot receive hold support)
      return resolve(occupant.id) ? 0 : 1;
    }

    let strength = 1;
    const sups = supportsByTarget.get(provId) ?? [];
    for (const s of sups) {
      if (s.auxOriginId === provId && resolve(s.unit.id)) {
        strength++;
      }
    }
    return strength;
  }

  function countMoveStrength(
    moveOrd: Extract<NormOrder, { kind: 'move' }>,
    forPrevent: boolean
  ): number {
    if (!hasMovePath(moveOrd)) return 0;

    const targetUnit = unitAtProv.get(moveOrd.targetId);
    let targetStays = false;
    if (targetUnit) {
      const targetOrd = normByUnitId.get(targetUnit.id);
      targetStays = !(targetOrd?.kind === 'move' && resolve(targetUnit.id));
    }

    // DATC No Self-Dislodgement: cannot attack own stationary unit (but still exerts prevent strength)
    if (!forPrevent && targetUnit && targetStays && targetUnit.powerId === moveOrd.unit.powerId) {
      return 0;
    }

    let strength = 1;
    const sups = supportsByTarget.get(moveOrd.targetId) ?? [];
    for (const s of sups) {
      if (s.auxOriginId !== moveOrd.unit.provinceId) continue;
      // DATC: a power cannot support an enemy to dislodge its own stationary unit
      if (targetUnit && targetStays && s.unit.powerId === targetUnit.powerId) continue;
      if (resolve(s.unit.id)) {
        strength++;
      }
    }
    return strength;
  }

  function adjudicate(unitId: string): boolean {
    const ord = normByUnitId.get(unitId);
    if (!ord) return false;

    if (ord.kind === 'hold' || ord.kind === 'convoy') {
      // Hold / Convoy succeeds iff unit is NOT dislodged
      return !isUnitDislodged(unitId);
    }

    if (ord.kind === 'support') {
      // Support is cut if dislodged OR if a foreign unit (not coming from the supported target) attacks supporter with a valid path
      if (isUnitDislodged(unitId)) return false;

      const incoming = movesByTarget.get(ord.unit.provinceId) ?? [];
      for (const atk of incoming) {
        if (atk.unit.powerId === ord.unit.powerId) continue;
        if (atk.unit.provinceId === ord.targetId) continue;
        if (hasMovePath(atk)) return false;
      }
      return true;
    }

    if (ord.kind === 'ping' || ord.kind === 'bore') {
      // Ping and Bore hold position (strength 1 + hold support) and are cut by any valid foreign attack or dislodgement
      if (isUnitDislodged(unitId)) return false;

      const incoming = movesByTarget.get(ord.unit.provinceId) ?? [];
      for (const atk of incoming) {
        if (atk.unit.powerId === ord.unit.powerId) continue;
        if (hasMovePath(atk)) return false;
      }
      return true;
    }

    // MOVE
    if (!hasMovePath(ord)) return false;

    const atkStrength = countMoveStrength(ord, false);
    if (atkStrength <= 0) return false;

    // Check head-to-head battle (only applies if opposing unit moves directly without convoy)
    const targetOcc = unitAtProv.get(ord.targetId);
    const targetOccOrd = targetOcc ? normByUnitId.get(targetOcc.id) : undefined;
    const isHeadToHead =
      !ord.viaConvoy &&
      targetOccOrd?.kind === 'move' &&
      targetOccOrd.targetId === ord.unit.provinceId &&
      !targetOccOrd.viaConvoy;

    if (isHeadToHead && targetOccOrd) {
      // Defend strength of opposing head-to-head unit
      let defendStrength = 1;
      const counterSups = supportsByTarget.get(ord.unit.provinceId) ?? [];
      for (const s of counterSups) {
        if (s.auxOriginId === ord.targetId && resolve(s.unit.id)) {
          defendStrength++;
        }
      }
      if (atkStrength <= defendStrength) return false;
    } else {
      const holdStr = countHoldStrength(ord.targetId);
      if (atkStrength <= holdStr) return false;
    }

    // Must beat prevent strength of every other attacker into targetId
    const competing = movesByTarget.get(ord.targetId) ?? [];
    for (const other of competing) {
      if (other.unit.id === ord.unit.id) continue;
      const prevStr = countMoveStrength(other, true);
      if (atkStrength <= prevStr) return false;
    }

    return true;
  }

  function resolve(unitId: string): boolean {
    const st = stateMap.get(unitId);
    if (st === 'RESOLVED') {
      return resolutionMap.get(unitId) ?? false;
    }
    if (st === 'GUESSING') {
      if (!depList.includes(unitId)) depList.push(unitId);
      return resolutionMap.get(unitId) ?? false;
    }

    const oldDepCount = depList.length;
    const oldTouchedCount = touchedInCycle.length;
    const myDepth = recursionDepth++;
    activeDepth.set(unitId, myDepth);
    stateMap.set(unitId, 'GUESSING');
    resolutionMap.set(unitId, false);
    touchedInCycle.push(unitId);

    const firstResult = adjudicate(unitId);

    if (depList.length === oldDepCount) {
      activeDepth.delete(unitId);
      recursionDepth--;
      if (stateMap.get(unitId) !== 'RESOLVED') {
        stateMap.set(unitId, 'RESOLVED');
        resolutionMap.set(unitId, firstResult);
      }
      return resolutionMap.get(unitId) ?? firstResult;
    }

    const cycleSlice = depList.slice(oldDepCount);
    const dependsOnHigherAncestor = cycleSlice.some((depId) => {
      const d = activeDepth.get(depId);
      return d !== undefined && d < myDepth;
    });

    if (!cycleSlice.includes(unitId) || dependsOnHigherAncestor) {
      // Ancestor higher on the call stack owns the outer cycle
      activeDepth.delete(unitId);
      recursionDepth--;
      if (!dependsOnHigherAncestor && !depList.includes(unitId)) {
        depList.push(unitId);
      }
      resolutionMap.set(unitId, firstResult);
      return firstResult;
    }

    // Current node is the highest cycle root for this SCC: evaluate both false and true guesses
    depList.length = oldDepCount;
    const affectedFromRoot = touchedInCycle
      .slice(oldTouchedCount)
      .filter((id) => stateMap.get(id) !== 'RESOLVED');

    const resetAffected = () => {
      const trialTouched = touchedInCycle.slice(oldTouchedCount);
      for (const id of affectedFromRoot) {
        stateMap.set(id, 'UNRESOLVED');
      }
      for (const id of trialTouched) {
        if (stateMap.get(id) !== 'RESOLVED') {
          stateMap.set(id, 'UNRESOLVED');
        }
      }
      touchedInCycle.length = oldTouchedCount;
      depList.length = oldDepCount;
    };

    // Test FALSE guess
    resetAffected();
    stateMap.set(unitId, 'GUESSING');
    resolutionMap.set(unitId, false);
    touchedInCycle.push(unitId);
    const resFalse = adjudicate(unitId);

    // Test TRUE guess
    resetAffected();
    stateMap.set(unitId, 'GUESSING');
    resolutionMap.set(unitId, true);
    touchedInCycle.push(unitId);
    const resTrue = adjudicate(unitId);

    const falseConsistent = resFalse === false;
    const trueConsistent = resTrue === true;

    let chosen: boolean;
    const hasConvoyInCycle = affectedFromRoot.some((id) => {
      const o = normByUnitId.get(id);
      return o && (o.kind === 'convoy' || (o.kind === 'move' && o.viaConvoy));
    });
    const hasSupportOrCarrierInCycle = affectedFromRoot.some((id) => {
      const o = normByUnitId.get(id);
      return o && (o.kind === 'convoy' || o.kind === 'support');
    });

    if (falseConsistent && !trueConsistent) {
      chosen = false;
    } else if (trueConsistent && !falseConsistent) {
      chosen = true;
    } else if (falseConsistent && trueConsistent && !(hasConvoyInCycle && hasSupportOrCarrierInCycle)) {
      // Multiple consistent states in a pure move rotation (e.g. A->B->C->A): circular movement succeeds
      chosen = true;
    } else {
      // Paradox or Convoy-Support Ambiguity (DATC Szykman Rule): disrupt convoyed moves / convoy orders in this cycle
      let brokeParadox = false;
      for (const id of affectedFromRoot) {
        const o = normByUnitId.get(id);
        if (o && (o.kind === 'convoy' || (o.kind === 'move' && o.viaConvoy))) {
          if (!forcedFailIds.has(id)) {
            forcedFailIds.add(id);
            brokeParadox = true;
          }
        }
      }
      if (brokeParadox) {
        resetAffected();
        activeDepth.delete(unitId);
        recursionDepth--;
        return resolve(unitId);
      }
      chosen = false;
    }

    // Commit chosen resolution for root and clear unresolved sub-nodes so they evaluate cleanly against root
    resetAffected();
    activeDepth.delete(unitId);
    recursionDepth--;
    stateMap.set(unitId, 'RESOLVED');
    resolutionMap.set(unitId, chosen);
    return chosen;
  }

  for (const u of units) {
    resolve(u.id);
  }

  // 2. Determine final positions, dislodgements, contested provinces & detailed logs
  const resolutionLog: string[] = [`Adjudicated ${turnLabel} Orders:`];
  const nextUnits: UnitState[] = [];
  const dislodgedUnits: DislodgedUnitState[] = [];
  const contestedSet = new Set<string>();
  const resolvedOrders: ResolvedOrderRecord[] = [];

  // Map winning move into each province
  const winningMoverIntoProv = new Map<string, Extract<NormOrder, { kind: 'move' }>>();
  for (const ord of normByUnitId.values()) {
    if (ord.kind === 'move' && resolutionMap.get(ord.unit.id)) {
      winningMoverIntoProv.set(ord.targetId, ord);
    }
  }

  // Check contested provinces (where >= 1 valid move failed/bounced against empty or contested space)
  for (const [targetId, movers] of movesByTarget.entries()) {
    if (winningMoverIntoProv.has(targetId)) continue;
    const validMovers = movers.filter((m) => hasMovePath(m));
    const occ = unitAtProv.get(targetId);
    const occMovedOut = occ ? (normByUnitId.get(occ.id)?.kind === 'move' && Boolean(resolutionMap.get(occ.id))) : false;
    // Standoff in a vacated or empty province renders it contested (forbidden for retreat)
    if ((!occ || occMovedOut) && validMovers.length >= 2) {
      contestedSet.add(targetId);
    }
  }

  const nextTunnels: TunnelLink[] = map.tunnels.map((t) => ({
    ...t,
    anchorDirection: { ...t.anchorDirection },
  }));
  const successfulPingOriginIdsByPower: Record<string, string[]> = {};

  for (const u of units) {
    const ord = normByUnitId.get(u.id)!;
    const origProv = provById.get(u.provinceId);
    const origCode = origProv?.code ?? u.provinceId;
    const succeeded = Boolean(resolutionMap.get(u.id));

    if (ord.kind === 'move') {
      const destCode = provById.get(ord.targetId)?.code ?? ord.targetId;
      const convoyPathProvinceIds =
        ord.viaConvoy && !forcedFailIds.has(u.id)
          ? findShortestActiveConvoyPath(u.provinceId, ord.targetId)
          : undefined;
      if (succeeded) {
        nextUnits.push({ ...u, provinceId: ord.targetId });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'succeeded',
          ...(convoyPathProvinceIds ? { convoyPathProvinceIds } : {}),
        });
        resolutionLog.push(`MOVE ${origCode} → ${destCode} succeeded.`);
      } else {
        const incomingWinner = winningMoverIntoProv.get(u.provinceId);
        if (incomingWinner) {
          dislodgedUnits.push({
            unit: { ...u },
            dislodgedFromProvinceId: u.provinceId,
            attackerOriginProvinceId: incomingWinner.viaConvoy
              ? null
              : incomingWinner.unit.provinceId,
          });
          resolvedOrders.push({
            powerId: u.powerId,
            originProvinceId: u.provinceId,
            order: ord.rawOrder,
            status: 'dislodged',
            note: `Bounced and dislodged from ${origCode}`,
            ...(convoyPathProvinceIds ? { convoyPathProvinceIds } : {}),
          });
          resolutionLog.push(`MOVE ${origCode} → ${destCode} bounced; unit DISLODGED.`);
        } else {
          nextUnits.push({ ...u });
          resolvedOrders.push({
            powerId: u.powerId,
            originProvinceId: u.provinceId,
            order: ord.rawOrder,
            status: forcedFailIds.has(u.id) || !hasMovePath(ord) ? 'failed' : 'bounced',
            note: forcedFailIds.has(u.id)
              ? 'Convoy paradox disrupted'
              : !hasMovePath(ord)
              ? 'Convoy route disrupted'
              : 'Bounced',
            ...(convoyPathProvinceIds ? { convoyPathProvinceIds } : {}),
          });
          resolutionLog.push(`MOVE ${origCode} → ${destCode} bounced.`);
        }
      }
    } else if (ord.kind === 'support') {
      const incomingWinner = winningMoverIntoProv.get(u.provinceId);
      if (incomingWinner) {
        dislodgedUnits.push({
          unit: { ...u },
          dislodgedFromProvinceId: u.provinceId,
          attackerOriginProvinceId: incomingWinner.viaConvoy
            ? null
            : incomingWinner.unit.provinceId,
        });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'dislodged',
          note: 'Support cut and unit dislodged',
        });
        resolutionLog.push(`SUPPORT (${ord.rawOrder.label}) cut & unit DISLODGED.`);
      } else if (!succeeded) {
        nextUnits.push({ ...u });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'cut',
          note: 'Support cut by attack',
        });
        resolutionLog.push(`SUPPORT (${ord.rawOrder.label}) cut.`);
      } else {
        nextUnits.push({ ...u });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'succeeded',
        });
      }
    } else if (ord.kind === 'convoy') {
      const incomingWinner = winningMoverIntoProv.get(u.provinceId);
      if (incomingWinner) {
        dislodgedUnits.push({
          unit: { ...u },
          dislodgedFromProvinceId: u.provinceId,
          attackerOriginProvinceId: incomingWinner.viaConvoy
            ? null
            : incomingWinner.unit.provinceId,
        });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'dislodged',
          note: 'Convoy disrupted (carrier dislodged)',
        });
        resolutionLog.push(`CONVOY (${ord.rawOrder.label}) disrupted — carrier DISLODGED.`);
      } else {
        nextUnits.push({ ...u });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: forcedFailIds.has(u.id) ? 'failed' : 'succeeded',
        });
      }
    } else if (ord.kind === 'ping') {
      const incomingWinner = winningMoverIntoProv.get(u.provinceId);
      if (incomingWinner) {
        dislodgedUnits.push({
          unit: { ...u },
          dislodgedFromProvinceId: u.provinceId,
          attackerOriginProvinceId: incomingWinner.viaConvoy
            ? null
            : incomingWinner.unit.provinceId,
        });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'dislodged',
          note: 'Sonar ping cut and Submarine dislodged',
        });
        resolutionLog.push(`PING ${origCode} cut & Submarine DISLODGED.`);
      } else if (!succeeded) {
        nextUnits.push({ ...u });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'cut',
          note: 'Sonar ping cut by attack',
        });
        resolutionLog.push(`PING ${origCode} cut by attack.`);
      } else {
        nextUnits.push({ ...u });
        if (!successfulPingOriginIdsByPower[u.powerId]) {
          successfulPingOriginIdsByPower[u.powerId] = [];
        }
        successfulPingOriginIdsByPower[u.powerId].push(u.provinceId);
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'succeeded',
          note: `Sonar sweep active across 1-province radius & Ice Caves above ${origCode}`,
        });
        resolutionLog.push(`PING ${origCode} succeeded (1-province radius & Caves above ${origCode} swept).`);
      }
    } else if (ord.kind === 'bore') {
      const destProv = provById.get(ord.targetId);
      const destCode = destProv?.code ?? ord.targetId;
      const incomingWinner = winningMoverIntoProv.get(u.provinceId);
      if (incomingWinner) {
        dislodgedUnits.push({
          unit: { ...u },
          dislodgedFromProvinceId: u.provinceId,
          attackerOriginProvinceId: incomingWinner.viaConvoy
            ? null
            : incomingWinner.unit.provinceId,
        });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'dislodged',
          note: 'Bore operation cut and Cruiser dislodged',
        });
        resolutionLog.push(`BORE ${origCode} ↔ ${destCode} cut & Cruiser DISLODGED.`);
      } else if (!succeeded) {
        nextUnits.push({ ...u });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: 'cut',
          note: 'Bore operation cut by attack',
        });
        resolutionLog.push(`BORE ${origCode} ↔ ${destCode} cut by attack.`);
      } else {
        nextUnits.push({ ...u });
        const existingIdx = nextTunnels.findIndex(
          (t) =>
            (t.fromProvinceId === u.provinceId && t.toProvinceId === ord.targetId) ||
            (t.fromProvinceId === ord.targetId && t.toProvinceId === u.provinceId)
        );
        if (existingIdx >= 0) {
          nextTunnels.splice(existingIdx, 1);
          resolvedOrders.push({
            powerId: u.powerId,
            originProvinceId: u.provinceId,
            order: ord.rawOrder,
            status: 'succeeded',
            note: `Filled tunnel ${origCode} ↕ ${destCode}`,
          });
          resolutionLog.push(`FILL ${origCode} ↕ ${destCode} succeeded — vertical tunnel sealed.`);
        } else if (origProv && destProv) {
          const anchorDirection = computeOverlapAnchorDirection(origProv, destProv);
          nextTunnels.push({
            id: `tun-bore-${origProv.code.toLowerCase()}-${destProv.code.toLowerCase()}-${Date.now()}`,
            fromProvinceId: origProv.id,
            toProvinceId: destProv.id,
            fromLayer: 'surface',
            toLayer: 'caves',
            anchorDirection,
            label: `${origCode} ↕ ${destCode}`,
          });
          resolvedOrders.push({
            powerId: u.powerId,
            originProvinceId: u.provinceId,
            order: ord.rawOrder,
            status: 'succeeded',
            note: `Bored new tunnel ${origCode} ↕ ${destCode}`,
          });
          resolutionLog.push(`BORE ${origCode} ↕ ${destCode} succeeded — vertical tunnel opened.`);
        }
      }
    } else {
      // HOLD (or invalid downgraded to hold)
      const incomingWinner = winningMoverIntoProv.get(u.provinceId);
      if (incomingWinner) {
        dislodgedUnits.push({
          unit: { ...u },
          dislodgedFromProvinceId: u.provinceId,
          attackerOriginProvinceId: incomingWinner.viaConvoy
            ? null
            : incomingWinner.unit.provinceId,
        });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: ord.valid ? 'dislodged' : 'failed',
          note: ord.valid ? 'Dislodged while holding' : 'Invalid order defaulted to Hold; dislodged',
        });
        resolutionLog.push(`HOLD ${origCode} DISLODGED.`);
      } else {
        nextUnits.push({ ...u });
        resolvedOrders.push({
          powerId: u.powerId,
          originProvinceId: u.provinceId,
          order: ord.rawOrder,
          status: ord.valid ? 'succeeded' : 'failed',
        });
      }
    }
  }

  void unitById;

  return {
    units: nextUnits,
    dislodgedUnits,
    contestedProvinceIds: Array.from(contestedSet),
    resolvedOrders,
    resolutionLog,
    nextTunnels,
    successfulPingOriginIdsByPower,
  };
}

/**
 * DATC Retreat Phase Adjudicator:
 * - Missing retreat orders or Civil Disorder default to Disband.
 * - If 2+ dislodged units retreat to the same destination province, ALL bounce and are disbanded.
 */
export function adjudicateRetreatsPhase(input: RetreatsAdjudicationInput): RetreatsAdjudicationResult {
  const { map, turnLabel, units, dislodgedUnits, contestedProvinceIds, retreatOrdersByPower } = input;
  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  const occupiedIds = new Set(units.map((u) => u.provinceId));
  const contestedSet = new Set(contestedProvinceIds);

  const validTargetsByDest = new Map<string, DislodgedUnitState[]>();
  const resolvedByUnitId = new Map<string, RetreatOrder>();

  for (const d of dislodgedUnits) {
    const raw = retreatOrdersByPower[d.unit.powerId]?.[d.unit.id];
    const originProv = provById.get(d.dislodgedFromProvinceId);
    const originCode = originProv?.code ?? d.dislodgedFromProvinceId;

    if (raw && raw.action === 'retreat' && raw.targetProvinceId) {
      const dest = provById.get(raw.targetProvinceId);
      const isLegal =
        Boolean(originProv) &&
        Boolean(dest) &&
        isDirectAdjacent(originProv!, raw.targetProvinceId) &&
        canUnitOccupyProvince(d.unit.type, dest!) &&
        raw.targetProvinceId !== d.attackerOriginProvinceId &&
        !occupiedIds.has(raw.targetProvinceId) &&
        !contestedSet.has(raw.targetProvinceId);

      if (isLegal) {
        resolvedByUnitId.set(d.unit.id, raw);
        const list = validTargetsByDest.get(raw.targetProvinceId) ?? [];
        list.push(d);
        validTargetsByDest.set(raw.targetProvinceId, list);
        continue;
      }
    }

    resolvedByUnitId.set(d.unit.id, {
      unitId: d.unit.id,
      action: 'disband',
      label: raw?.label ?? `DISBAND ${originCode}`,
    });
  }

  const nextUnits = units.map((u) => ({ ...u }));
  const resolvedRetreats: ResolvedRetreatRecord[] = [];
  const resolutionLog: string[] = [`Adjudicated ${turnLabel} Retreats:`];

  for (const d of dislodgedUnits) {
    const ord = resolvedByUnitId.get(d.unit.id)!;
    const origCode = provById.get(d.dislodgedFromProvinceId)?.code ?? d.dislodgedFromProvinceId;

    if (ord.action === 'retreat' && ord.targetProvinceId) {
      const claimants = validTargetsByDest.get(ord.targetProvinceId) ?? [];
      const destCode = provById.get(ord.targetProvinceId)?.code ?? ord.targetProvinceId;
      if (claimants.length === 1) {
        nextUnits.push({ ...d.unit, provinceId: ord.targetProvinceId });
        resolvedRetreats.push({
          powerId: d.unit.powerId,
          originProvinceId: d.dislodgedFromProvinceId,
          order: ord,
          status: 'succeeded',
        });
        resolutionLog.push(`RETREAT ${origCode} → ${destCode} succeeded.`);
      } else {
        resolvedRetreats.push({
          powerId: d.unit.powerId,
          originProvinceId: d.dislodgedFromProvinceId,
          order: ord,
          status: 'bounced',
          note: 'Multiple units retreated to same sector — disbanded',
        });
        resolutionLog.push(`RETREAT ${origCode} → ${destCode} clashed; unit disbanded.`);
      }
    } else {
      resolvedRetreats.push({
        powerId: d.unit.powerId,
        originProvinceId: d.dislodgedFromProvinceId,
        order: ord,
        status: 'disbanded',
      });
      resolutionLog.push(`DISBAND ${origCode} executed.`);
    }
  }

  return { units: nextUnits, resolvedRetreats, resolutionLog };
}

/**
 * Updates Supply Center ownership after Fall (standard Diplomacy rule: SCs change hands only after Fall).
 */
export function updateSupplyOwnershipAfterFall(
  map: EuropaMap,
  units: UnitState[],
  ownership: Record<string, string | null>
): { nextOwnership: Record<string, string | null>; capturesLog: string[] } {
  const nextOwnership = { ...ownership };
  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  const capturesLog: string[] = [];

  for (const u of units) {
    const prov = provById.get(u.provinceId);
    if (prov?.isSupplyCenter && nextOwnership[prov.id] !== u.powerId) {
      nextOwnership[prov.id] = u.powerId;
      capturesLog.push(`${prov.code} captured by ${u.powerId.toUpperCase()}.`);
    }
  }

  return { nextOwnership, capturesLog };
}

/**
 * Computes BFS hop distance from each province to the nearest owned Supply Center of `powerId`
 * for DATC Civil Disorder / involuntary disband distance ordering under Build Anywhere rules.
 */
function computeDistanceToOwnedScs(
  powerId: string,
  ownership: Record<string, string | null>,
  map: EuropaMap
): Map<string, number> {
  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  const dist = new Map<string, number>();
  const queue: string[] = [];

  for (const [provId, owner] of Object.entries(ownership)) {
    const prov = provById.get(provId);
    if (owner === powerId && prov?.isSupplyCenter && !dist.has(provId)) {
      dist.set(provId, 0);
      queue.push(provId);
    }
  }

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const d = dist.get(curr) ?? 0;
    const prov = provById.get(curr);
    if (!prov) continue;
    for (const adj of [...prov.neighbors, ...prov.tunnelsTo]) {
      if (!dist.has(adj)) {
        dist.set(adj, d + 1);
        queue.push(adj);
      }
    }
  }

  return dist;
}

const DISBAND_TYPE_PRIORITY: Record<UnitType, number> = {
  submarine: 0,
  cruiser: 1,
  army: 2,
};

/**
 * DATC Winter / Build Phase Adjudicator (Build Anywhere):
 * - Positive delta: builds valid units on any unoccupied owned SC; missing slots are waived.
 * - Negative delta: executes staged disbands, then auto-disbands remaining excess units by
 *   DATC Civil Disorder distance rule (farthest from owned SCs, then Sub/Cruiser before Army, then alphabetical code).
 */
export function adjudicateBuildPhase(input: BuildsAdjudicationInput): BuildsAdjudicationResult {
  const {
    map,
    turnLabel,
    units,
    ownership,
    buildOrdersByPower,
    powerIds,
    nextUnitId,
  } = input;

  const provById = new Map(map.provinces.map((p) => [p.id, p]));
  let nextUnits = units.map((u) => ({ ...u }));
  const resolvedBuilds: ResolvedBuildRecord[] = [];
  const resolutionLog: string[] = [`Adjudicated ${turnLabel} Winter Adjustments:`];

  for (const powerId of powerIds) {
    const powerUnits = nextUnits.filter((u) => u.powerId === powerId);
    const supplyCount = Object.entries(ownership).filter(
      ([provId, owner]) => owner === powerId && provById.get(provId)?.isSupplyCenter
    ).length;
    const delta = supplyCount - powerUnits.length;
    if (delta === 0) continue;

    const staged = buildOrdersByPower[powerId] ?? {};

    if (delta > 0) {
      let builtCount = 0;
      for (let i = 0; i < delta; i++) {
        const ord = staged[`slot-${i}`];
        if (ord && ord.action === 'build' && ord.unitType && ord.provinceId) {
          const prov = provById.get(ord.provinceId);
          const occupied = nextUnits.some((u) => u.provinceId === ord.provinceId);
          if (
            prov &&
            prov.isSupplyCenter &&
            ownership[prov.id] === powerId &&
            !occupied &&
            canUnitOccupyProvince(ord.unitType, prov)
          ) {
            nextUnits.push({
              id: nextUnitId(powerId, builtCount),
              powerId,
              type: ord.unitType,
              provinceId: prov.id,
            });
            builtCount++;
            resolvedBuilds.push({
              powerId,
              order: ord,
              status: 'succeeded',
            });
            resolutionLog.push(`${powerId.toUpperCase()} built ${ord.unitType.toUpperCase()} in ${prov.code}.`);
            continue;
          }
        }
        resolvedBuilds.push({
          powerId,
          order: ord ?? { action: 'waive', label: 'WAIVE BUILD' },
          status: 'waived',
        });
      }
    } else {
      let needDisbands = Math.abs(delta);
      const disbandedIds = new Set<string>();

      for (let i = 0; i < needDisbands; i++) {
        const ord = staged[`slot-${i}`];
        if (ord && ord.action === 'disband' && ord.unitId) {
          const target = nextUnits.find(
            (u) => u.id === ord.unitId && u.powerId === powerId && !disbandedIds.has(u.id)
          );
          if (target) {
            disbandedIds.add(target.id);
            resolvedBuilds.push({
              powerId,
              order: ord,
              status: 'disbanded',
            });
            const code = provById.get(target.provinceId)?.code ?? target.provinceId;
            resolutionLog.push(`${powerId.toUpperCase()} disbanded ${target.type.toUpperCase()} in ${code}.`);
          }
        }
      }

      needDisbands -= disbandedIds.size;
      if (needDisbands > 0) {
        // DATC Civil Disorder / NMR auto-disband: farthest from owned SCs first
        const distMap = computeDistanceToOwnedScs(powerId, ownership, map);
        const remaining = nextUnits
          .filter((u) => u.powerId === powerId && !disbandedIds.has(u.id))
          .sort((a, b) => {
            const da = distMap.get(a.provinceId) ?? 999;
            const db = distMap.get(b.provinceId) ?? 999;
            if (db !== da) return db - da;
            const ta = DISBAND_TYPE_PRIORITY[a.type];
            const tb = DISBAND_TYPE_PRIORITY[b.type];
            if (ta !== tb) return ta - tb;
            const ca = provById.get(a.provinceId)?.code ?? a.provinceId;
            const cb = provById.get(b.provinceId)?.code ?? b.provinceId;
            return ca.localeCompare(cb);
          });

        for (let k = 0; k < needDisbands && k < remaining.length; k++) {
          const autoUnit = remaining[k];
          disbandedIds.add(autoUnit.id);
          const code = provById.get(autoUnit.provinceId)?.code ?? autoUnit.provinceId;
          const autoOrd: BuildOrder = {
            action: 'disband',
            unitId: autoUnit.id,
            provinceId: autoUnit.provinceId,
            label: `AUTO-DISBAND ${autoUnit.type.toUpperCase()} ${code}`,
          };
          resolvedBuilds.push({
            powerId,
            order: autoOrd,
            status: 'auto-disbanded',
            note: 'Civil disorder / NMR farthest-unit disbandment',
          });
          resolutionLog.push(
            `${powerId.toUpperCase()} auto-disbanded ${autoUnit.type.toUpperCase()} in ${code} (DATC distance rule).`
          );
        }
      }

      nextUnits = nextUnits.filter((u) => !disbandedIds.has(u.id));
    }
  }

  return { units: nextUnits, resolvedBuilds, resolutionLog };
}
