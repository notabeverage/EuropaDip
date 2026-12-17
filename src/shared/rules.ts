import {
  getIntersectingCavesForOcean,
  getIntersectingCavesForSurface,
} from './europaMap.ts';
import type {
  BuildOrder,
  DislodgedUnitState,
  EuropaMap,
  Order,
  ProvinceDef,
  RetreatOrder,
  UnitState,
  UnitType,
  ValidBuildOption,
  ValidOrderOption,
  ValidRetreatOption,
} from './types.ts';

export function canUnitOccupyProvince(unitType: UnitState['type'], province: ProvinceDef): boolean {
  if (unitType === 'army') {
    if (province.layer === 'surface') return province.terrain === 'ice-land';
    if (province.layer === 'caves') return province.terrain === 'dry-cavern' || province.terrain === 'flooded-cavern';
    return false;
  }

  if (unitType === 'cruiser') {
    // Cruisers are Surface-only land units
    return province.layer === 'surface' && province.terrain === 'ice-land';
  }

  if (unitType === 'submarine') {
    if (province.layer === 'ocean') return true;
    if (province.layer === 'caves') {
      return province.terrain === 'flooded-cavern';
    }
    return false;
  }

  return false;
}

export function canUnitConvoy(unitType: UnitState['type'], province: ProvinceDef): boolean {
  if (unitType === 'cruiser') {
    return province.layer === 'surface' && province.terrain === 'ice-land';
  }
  if (unitType === 'submarine') {
    return province.layer === 'ocean' || (province.layer === 'caves' && province.terrain === 'flooded-cavern');
  }
  return false;
}

/**
 * Whether a unit of `supporterType` in `supporterOrigin` can legally grant Support
 * to `supportedType` at/into `dest`. Normally requires direct adjacency plus ability to
 * occupy `dest`, except Surface Cruisers may also support Armies into tunnel-connected
 * Ice Caves even though Cruisers cannot move there.
 */
export function canUnitSupportInto(
  supporterType: UnitState['type'],
  supporterOrigin: ProvinceDef,
  supportedType: UnitState['type'],
  dest: ProvinceDef
): boolean {
  const isNeighbor = supporterOrigin.neighbors.includes(dest.id);
  const isTunnel = supporterOrigin.tunnelsTo.includes(dest.id);
  if (!isNeighbor && !isTunnel) return false;
  if (canUnitOccupyProvince(supporterType, dest)) return true;
  return supporterType === 'cruiser' && supportedType === 'army' && isTunnel;
}

/**
 * Computes direct step-adjacent province IDs (both same-layer neighbors and vertical tunnels)
 * that the unit is allowed to move into without convoy.
 */
export function getDirectReachableProvinces(
  unit: UnitState,
  map: EuropaMap
): ProvinceDef[] {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(unit.provinceId);
  if (!origin) return [];

  const candidateIds = new Set([...origin.neighbors, ...origin.tunnelsTo]);
  const reachable: ProvinceDef[] = [];

  for (const cid of candidateIds) {
    const dest = byId.get(cid);
    if (!dest) continue;
    if (canUnitOccupyProvince(unit.type, dest)) {
      reachable.push(dest);
    }
  }

  return reachable;
}

/**
 * Computes all Army convoy destinations reachable via chains of friendly or allied Cruisers/Submarines
 * currently occupying convoy-capable water/ocean/flooded-cavern provinces.
 */
export function getConvoyReachableProvinces(
  army: UnitState,
  allVisibleUnits: UnitState[],
  map: EuropaMap
): ProvinceDef[] {
  if (army.type !== 'army') return [];
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(army.provinceId);
  if (!origin) return [];

  // Map provinces occupied by convoy-capable Cruisers or Submarines
  const convoyCarriersByProv = new Map<string, UnitState>();
  for (const u of allVisibleUnits) {
    const p = byId.get(u.provinceId);
    if (p && canUnitConvoy(u.type, p)) {
      convoyCarriersByProv.set(p.id, u);
    }
  }

  // BFS across connected convoy carrier provinces adjacent/tunneled to origin
  const visitedCarriers = new Set<string>();
  const queue: string[] = [];

  for (const adjId of [...origin.neighbors, ...origin.tunnelsTo]) {
    if (convoyCarriersByProv.has(adjId)) {
      visitedCarriers.add(adjId);
      queue.push(adjId);
    }
  }

  const destinations = new Map<string, ProvinceDef>();
  while (queue.length > 0) {
    const currId = queue.shift()!;
    const currProv = byId.get(currId);
    if (!currProv) continue;

    for (const nextId of [...currProv.neighbors, ...currProv.tunnelsTo]) {
      const nextProv = byId.get(nextId);
      if (!nextProv) continue;

      if (convoyCarriersByProv.has(nextId) && !visitedCarriers.has(nextId)) {
        visitedCarriers.add(nextId);
        queue.push(nextId);
      }

      if (nextId !== origin.id && canUnitOccupyProvince('army', nextProv)) {
        destinations.set(nextId, nextProv);
      }
    }
  }

  return Array.from(destinations.values());
}

/**
 * Finds the shortest chain of friendly convoy-capable Cruisers/Submarines connecting `army.provinceId`
 * to `targetProvinceId`. Prefers carriers already staged with a matching convoy order when ties occur.
 * Returns null if no chain of friendly carriers connects origin to destination.
 */
export function findFriendlyConvoyPath(
  army: UnitState,
  targetProvinceId: string,
  allVisibleUnits: UnitState[],
  map: EuropaMap,
  preferredCarrierProvinceIds?: Set<string>
): ProvinceDef[] | null {
  if (army.type !== 'army') return null;
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(army.provinceId);
  const target = byId.get(targetProvinceId);
  if (!origin || !target || !canUnitOccupyProvince('army', target)) return null;

  const friendlyCarriersByProv = new Map<string, ProvinceDef>();
  for (const u of allVisibleUnits) {
    if (u.powerId !== army.powerId) continue;
    const p = byId.get(u.provinceId);
    if (p && canUnitConvoy(u.type, p)) {
      friendlyCarriersByProv.set(p.id, p);
    }
  }

  if (friendlyCarriersByProv.size === 0) return null;

  const sortPreferredFirst = (ids: string[]) => {
    if (!preferredCarrierProvinceIds || preferredCarrierProvinceIds.size === 0) return ids;
    return [...ids].sort((a, b) => {
      const aPref = preferredCarrierProvinceIds.has(a) ? 0 : 1;
      const bPref = preferredCarrierProvinceIds.has(b) ? 0 : 1;
      return aPref - bPref;
    });
  };

  const parent = new Map<string, string | null>();
  const queue: string[] = [];

  for (const adjId of sortPreferredFirst([...origin.neighbors, ...origin.tunnelsTo])) {
    if (friendlyCarriersByProv.has(adjId) && !parent.has(adjId)) {
      parent.set(adjId, null);
      queue.push(adjId);
    }
  }

  while (queue.length > 0) {
    const currId = queue.shift()!;
    const currProv = byId.get(currId);
    if (!currProv) continue;

    const adjList = [...currProv.neighbors, ...currProv.tunnelsTo];
    if (adjList.includes(targetProvinceId)) {
      const chain: ProvinceDef[] = [];
      let trace: string | null = currId;
      while (trace) {
        const prov = byId.get(trace);
        if (prov) chain.push(prov);
        trace = parent.get(trace) ?? null;
      }
      chain.reverse();
      return chain;
    }

    for (const nextId of sortPreferredFirst(adjList)) {
      if (friendlyCarriersByProv.has(nextId) && !parent.has(nextId)) {
        parent.set(nextId, currId);
        queue.push(nextId);
      }
    }
  }

  return null;
}

interface ConvoyFlowEdge {
  to: number;
  rev: number;
  cap: number;
  cost: number;
  isForward: boolean;
}

/**
 * Finds a simple (non-repeating) convoy carrier chain from `originProvinceId` to `targetProvinceId`
 * that passes through `requiredCarrierId` using only carriers in `availableCarrierIds` (never
 * reusing any carrier or routing back through origin/target). Solved via unit-vertex-capacity
 * min-cost max-flow = 2 (Menger's theorem).
 */
export function findSimpleConvoyPathThrough(
  originProvinceId: string,
  targetProvinceId: string,
  requiredCarrierId: string,
  availableCarrierIds: Set<string>,
  map: EuropaMap,
  costFn?: (carrierProvId: string) => number
): ProvinceDef[] | null {
  if (
    originProvinceId === targetProvinceId ||
    requiredCarrierId === originProvinceId ||
    requiredCarrierId === targetProvinceId ||
    !availableCarrierIds.has(requiredCarrierId)
  ) {
    return null;
  }

  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(originProvinceId);
  const target = byId.get(targetProvinceId);
  const reqProv = byId.get(requiredCarrierId);
  if (!origin || !target || !reqProv || !canUnitOccupyProvince('army', target)) {
    return null;
  }

  const intermediateIds: string[] = [];
  const carrierIdx = new Map<string, number>();
  for (const id of availableCarrierIds) {
    if (id !== originProvinceId && id !== targetProvinceId && id !== requiredCarrierId && byId.has(id)) {
      carrierIdx.set(id, intermediateIds.length);
      intermediateIds.push(id);
    }
  }

  const SRC = 0;
  const S_NODE = 1;
  const T_NODE = 2;
  const SINK = 3;
  const nodeCount = 4 + 2 * intermediateIds.length;
  const adj: ConvoyFlowEdge[][] = Array.from({ length: nodeCount }, () => []);

  const addEdge = (u: number, v: number, cap: number, cost: number) => {
    adj[u].push({ to: v, rev: adj[v].length, cap, cost, isForward: true });
    adj[v].push({ to: u, rev: adj[u].length - 1, cap: 0, cost: -cost, isForward: false });
  };

  addEdge(S_NODE, SINK, 1, 0);
  addEdge(T_NODE, SINK, 1, 0);

  const uniqueAdj = (p: ProvinceDef): string[] =>
    Array.from(new Set([...p.neighbors, ...p.tunnelsTo]));

  for (const nId of uniqueAdj(reqProv)) {
    if (nId === originProvinceId) {
      addEdge(SRC, S_NODE, 1, 1);
    } else if (nId === targetProvinceId) {
      addEdge(SRC, T_NODE, 1, 1);
    } else {
      const idx = carrierIdx.get(nId);
      if (idx !== undefined) {
        addEdge(SRC, 4 + 2 * idx, 1, 0);
      }
    }
  }

  for (let i = 0; i < intermediateIds.length; i++) {
    const provId = intermediateIds[i];
    const prov = byId.get(provId)!;
    const inN = 4 + 2 * i;
    const outN = inN + 1;
    const cCost = Math.max(1, costFn ? costFn(provId) : 1);
    addEdge(inN, outN, 1, cCost);

    for (const nId of uniqueAdj(prov)) {
      if (nId === originProvinceId) {
        addEdge(outN, S_NODE, 1, 1);
      } else if (nId === targetProvinceId) {
        addEdge(outN, T_NODE, 1, 1);
      } else if (nId !== provId) {
        const otherIdx = carrierIdx.get(nId);
        if (otherIdx !== undefined) {
          addEdge(outN, 4 + 2 * otherIdx, 1, 0);
        }
      }
    }
  }

  // Two shortest augmenting paths from SRC to SINK
  const dist = new Array<number>(nodeCount);
  const prevNode = new Array<number>(nodeCount);
  const prevEdge = new Array<number>(nodeCount);
  const inQueue = new Array<boolean>(nodeCount);

  for (let pass = 0; pass < 2; pass++) {
    dist.fill(Infinity);
    prevNode.fill(-1);
    prevEdge.fill(-1);
    inQueue.fill(false);

    dist[SRC] = 0;
    const queue: number[] = [SRC];
    inQueue[SRC] = true;

    for (let qHead = 0; qHead < queue.length; qHead++) {
      const u = queue[qHead];
      inQueue[u] = false;
      const edges = adj[u];
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei];
        if (e.cap > 0 && dist[u] + e.cost < dist[e.to]) {
          dist[e.to] = dist[u] + e.cost;
          prevNode[e.to] = u;
          prevEdge[e.to] = ei;
          if (!inQueue[e.to]) {
            queue.push(e.to);
            inQueue[e.to] = true;
          }
        }
      }
    }

    if (prevNode[SINK] === -1) {
      return null;
    }

    let v = SINK;
    while (v !== SRC) {
      const u = prevNode[v];
      const ei = prevEdge[v];
      const e = adj[u][ei];
      e.cap -= 1;
      adj[v][e.rev].cap += 1;
      v = u;
    }
  }

  // Decompose the two vertex-disjoint branches leaving SRC
  let pathFromS: ProvinceDef[] | null = null;
  let pathToT: ProvinceDef[] | null = null;

  for (const e0 of adj[SRC]) {
    if (!e0.isForward || e0.cap !== 0) continue;
    let curr = e0.to;
    const branch: ProvinceDef[] = [];
    const visited = new Set<number>([SRC]);
    let end: 'S' | 'T' | null = null;

    while (!end) {
      if (visited.has(curr)) break;
      visited.add(curr);
      if (curr === S_NODE) {
        end = 'S';
        break;
      }
      if (curr === T_NODE) {
        end = 'T';
        break;
      }
      const idx = Math.floor((curr - 4) / 2);
      const prov = byId.get(intermediateIds[idx]);
      if (prov) branch.push(prov);
      const outN = curr + 1;
      const nextEdge = adj[outN].find((edge) => edge.isForward && edge.cap === 0);
      if (!nextEdge) break;
      curr = nextEdge.to;
    }

    if (end === 'S') {
      pathFromS = branch.reverse();
    } else if (end === 'T') {
      pathToT = branch;
    }
  }

  if (!pathFromS || !pathToT) return null;
  return [...pathFromS, reqProv, ...pathToT];
}

function findLowestCostConvoyPath(
  originProvinceId: string,
  targetProvinceId: string,
  availableCarrierIds: Set<string>,
  map: EuropaMap,
  costFn?: (carrierProvId: string) => number
): ProvinceDef[] | null {
  if (originProvinceId === targetProvinceId || availableCarrierIds.size === 0) return null;
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(originProvinceId);
  const target = byId.get(targetProvinceId);
  if (!origin || !target || !canUnitOccupyProvince('army', target)) return null;

  const dist = new Map<string, number>();
  const parent = new Map<string, string | null>();
  const pending: string[] = [];

  for (const adjId of new Set([...origin.neighbors, ...origin.tunnelsTo])) {
    if (adjId === targetProvinceId || adjId === originProvinceId) continue;
    if (!availableCarrierIds.has(adjId) || !byId.has(adjId)) continue;
    const w = Math.max(1, costFn ? costFn(adjId) : 1);
    const prevD = dist.get(adjId);
    if (prevD === undefined || w < prevD) {
      dist.set(adjId, w);
      parent.set(adjId, null);
      if (prevD === undefined) pending.push(adjId);
    }
  }

  let bestEndId: string | null = null;
  let bestEndDist = Infinity;

  while (pending.length > 0) {
    let minIdx = 0;
    let minDist = dist.get(pending[0]) ?? Infinity;
    for (let i = 1; i < pending.length; i++) {
      const d = dist.get(pending[i]) ?? Infinity;
      if (d < minDist) {
        minDist = d;
        minIdx = i;
      }
    }
    const currId = pending.splice(minIdx, 1)[0];
    if (minDist >= bestEndDist) continue;

    const currProv = byId.get(currId);
    if (!currProv) continue;
    const adjList = Array.from(new Set([...currProv.neighbors, ...currProv.tunnelsTo]));
    if (adjList.includes(targetProvinceId)) {
      bestEndId = currId;
      bestEndDist = minDist;
      continue;
    }

    for (const nextId of adjList) {
      if (nextId === originProvinceId || nextId === targetProvinceId) continue;
      if (!availableCarrierIds.has(nextId) || !byId.has(nextId)) continue;
      const nextDist = minDist + Math.max(1, costFn ? costFn(nextId) : 1);
      const prevD = dist.get(nextId);
      if (prevD === undefined || nextDist < prevD) {
        dist.set(nextId, nextDist);
        parent.set(nextId, currId);
        if (prevD === undefined) pending.push(nextId);
      }
    }
  }

  if (!bestEndId) return null;
  const chain: ProvinceDef[] = [];
  let trace: string | null = bestEndId;
  while (trace) {
    const prov = byId.get(trace);
    if (prov) chain.push(prov);
    trace = parent.get(trace) ?? null;
  }
  chain.reverse();
  return chain;
}

/**
 * Finds the shortest chain of visible convoy-capable Cruisers/Submarines (from any power)
 * connecting `originProvinceId` to `targetProvinceId`. Prioritizes routes passing through
 * carriers in `preferredCarrierProvinceIds`.
 */
export function findAnyConvoyPath(
  originProvinceId: string,
  targetProvinceId: string,
  allVisibleUnits: UnitState[],
  map: EuropaMap,
  preferredCarrierProvinceIds?: Set<string>
): ProvinceDef[] | null {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(originProvinceId);
  const target = byId.get(targetProvinceId);
  if (!origin || !target || origin.id === target.id || !canUnitOccupyProvince('army', target)) {
    return null;
  }

  const carrierIds = new Set<string>();
  for (const u of allVisibleUnits) {
    const p = byId.get(u.provinceId);
    if (p && canUnitConvoy(u.type, p)) {
      carrierIds.add(p.id);
    }
  }
  if (carrierIds.size === 0) return null;

  const costFn = (id: string) => (preferredCarrierProvinceIds?.has(id) ? 1 : 20);
  if (preferredCarrierProvinceIds && preferredCarrierProvinceIds.size > 0) {
    let bestChain: ProvinceDef[] | null = null;
    let bestScore = Infinity;
    for (const prefId of preferredCarrierProvinceIds) {
      if (!carrierIds.has(prefId)) continue;
      const cand = findSimpleConvoyPathThrough(
        originProvinceId,
        targetProvinceId,
        prefId,
        carrierIds,
        map,
        costFn
      );
      if (cand) {
        const score =
          cand.reduce((acc, p) => acc + costFn(p.id), 0) + cand.length * 0.001;
        if (score < bestScore) {
          bestScore = score;
          bestChain = cand;
        }
      }
    }
    if (bestChain) return bestChain;
  }

  return findLowestCostConvoyPath(originProvinceId, targetProvinceId, carrierIds, map, costFn);
}

/**
 * Live-preview convoy helper for any convoy route (both army convoyed moves and convoying-unit
 * implied order previews):
 * 1. If a preferred carrier (staged/hovered convoy order) is supplied, tries to route through it
 *    using purely friendly carriers first, or across a visible mixed-power bridge if needed.
 * 2. Otherwise tries a purely friendly chain first, or a visible mixed-power bridge if needed.
 * 3. Always strips out other powers' convoying units from the returned waypoints so live preview
 *    only traces through `friendlyPowerId`'s own convoying units.
 */
export function findLivePreviewConvoyPathForRoute(
  originProvinceId: string,
  targetProvinceId: string,
  friendlyPowerId: string | undefined,
  allVisibleUnits: UnitState[],
  map: EuropaMap,
  preferredCarrierProvinceIds?: Set<string>
): ProvinceDef[] | null {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(originProvinceId);
  const target = byId.get(targetProvinceId);
  if (!origin || !target || origin.id === target.id || !canUnitOccupyProvince('army', target)) {
    return null;
  }

  const friendlyMap = new Map<string, boolean>();
  for (const u of allVisibleUnits) {
    const p = byId.get(u.provinceId);
    if (p && canUnitConvoy(u.type, p)) {
      const isF = Boolean(friendlyPowerId && u.powerId === friendlyPowerId);
      if (!friendlyMap.has(p.id) || isF) {
        friendlyMap.set(p.id, isF);
      }
    }
  }
  if (friendlyMap.size === 0) return null;

  const friendlyCarrierIds = new Set<string>();
  const allCarrierIds = new Set<string>();
  for (const [id, isF] of friendlyMap.entries()) {
    allCarrierIds.add(id);
    if (isF) friendlyCarrierIds.add(id);
  }

  const friendlyCostFn = (id: string) => (preferredCarrierProvinceIds?.has(id) ? 1 : 20);
  const mixedCostFn = (id: string) => {
    const isF = friendlyMap.get(id) ?? false;
    const isP = Boolean(preferredCarrierProvinceIds?.has(id));
    if (isF) return isP ? 1 : 50;
    return isP ? 1000 : 2000;
  };
  const score = (chain: ProvinceDef[], fn: (id: string) => number) =>
    chain.reduce((acc, p) => acc + fn(p.id), 0) + chain.length * 0.001;

  if (preferredCarrierProvinceIds && preferredCarrierProvinceIds.size > 0) {
    // Prefer friendly-only chain through a preferred friendly carrier
    if (friendlyCarrierIds.size > 0) {
      let bestFriendly: ProvinceDef[] | null = null;
      let bestScore = Infinity;
      for (const prefId of preferredCarrierProvinceIds) {
        if (!friendlyCarrierIds.has(prefId)) continue;
        const cand = findSimpleConvoyPathThrough(
          originProvinceId,
          targetProvinceId,
          prefId,
          friendlyCarrierIds,
          map,
          friendlyCostFn
        );
        if (cand) {
          const s = score(cand, friendlyCostFn);
          if (s < bestScore) {
            bestScore = s;
            bestFriendly = cand;
          }
        }
      }
      if (bestFriendly) return bestFriendly;
    }

    // If the preferred carrier must bridge with foreign units, find best mixed chain through it
    let bestMixed: ProvinceDef[] | null = null;
    let bestMixedScore = Infinity;
    for (const prefId of preferredCarrierProvinceIds) {
      if (!allCarrierIds.has(prefId)) continue;
      const cand = findSimpleConvoyPathThrough(
        originProvinceId,
        targetProvinceId,
        prefId,
        allCarrierIds,
        map,
        mixedCostFn
      );
      if (cand) {
        const s = score(cand, mixedCostFn);
        if (s < bestMixedScore) {
          bestMixedScore = s;
          bestMixed = cand;
        }
      }
    }
    if (bestMixed) {
      const friendlyOnly = bestMixed.filter((p) => friendlyMap.get(p.id));
      return friendlyOnly.length > 0 ? friendlyOnly : null;
    }
  }

  if (friendlyCarrierIds.size > 0) {
    const friendlyChain = findLowestCostConvoyPath(
      originProvinceId,
      targetProvinceId,
      friendlyCarrierIds,
      map,
      friendlyCostFn
    );
    if (friendlyChain && friendlyChain.length > 0) {
      return friendlyChain;
    }
  }

  const mixedChain = findLowestCostConvoyPath(
    originProvinceId,
    targetProvinceId,
    allCarrierIds,
    map,
    mixedCostFn
  );
  if (!mixedChain) return null;
  const friendlyOnly = mixedChain.filter((p) => friendlyMap.get(p.id));
  return friendlyOnly.length > 0 ? friendlyOnly : null;
}

/**
 * Live-preview convoy helper for an army unit: delegates to `findLivePreviewConvoyPathForRoute`
 * using the army's own power as the friendly power.
 */
export function findLivePreviewConvoyPath(
  army: UnitState,
  targetProvinceId: string,
  allVisibleUnits: UnitState[],
  map: EuropaMap,
  preferredCarrierProvinceIds?: Set<string>
): ProvinceDef[] | null {
  if (army.type !== 'army') return null;
  return findLivePreviewConvoyPathForRoute(
    army.provinceId,
    targetProvinceId,
    army.powerId,
    allVisibleUnits,
    map,
    preferredCarrierProvinceIds
  );
}

/**
 * Orders a viewer-visible subset of convoy carrier provinces between `originProvinceId`
 * and `targetProvinceId`. If the visible carriers alone form a connected chain, returns
 * the shortest BFS chain; otherwise returns the visible carriers ordered by progression
 * from origin to destination without consulting hidden/non-convoying units.
 */
export function orderVisibleConvoyWaypoints(
  originProvinceId: string,
  targetProvinceId: string,
  visibleCarrierProvinceIds: string[],
  map: EuropaMap
): ProvinceDef[] {
  if (visibleCarrierProvinceIds.length === 0) return [];
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(originProvinceId);
  const target = byId.get(targetProvinceId);
  if (!origin || !target) return [];

  const uniqueCarrierIds = Array.from(
    new Set(
      visibleCarrierProvinceIds.filter(
        (id) => id !== originProvinceId && id !== targetProvinceId && byId.has(id)
      )
    )
  );
  if (uniqueCarrierIds.length === 0) return [];

  const carrierSet = new Set(uniqueCarrierIds);
  const parent = new Map<string, string | null>();
  const queue: string[] = [];

  for (const adjId of [...origin.neighbors, ...origin.tunnelsTo]) {
    if (carrierSet.has(adjId) && !parent.has(adjId)) {
      parent.set(adjId, null);
      queue.push(adjId);
    }
  }

  while (queue.length > 0) {
    const currId = queue.shift()!;
    const currProv = byId.get(currId);
    if (!currProv) continue;
    const adjList = [...currProv.neighbors, ...currProv.tunnelsTo];
    if (adjList.includes(targetProvinceId)) {
      const chain: ProvinceDef[] = [];
      let trace: string | null = currId;
      while (trace) {
        const prov = byId.get(trace);
        if (prov) chain.push(prov);
        trace = parent.get(trace) ?? null;
      }
      chain.reverse();
      return chain;
    }
    for (const nextId of adjList) {
      if (carrierSet.has(nextId) && !parent.has(nextId)) {
        parent.set(nextId, currId);
        queue.push(nextId);
      }
    }
  }

  const angleBetween = (a: ProvinceDef, b: ProvinceDef): number => {
    const dot =
      a.centroid.x * b.centroid.x +
      a.centroid.y * b.centroid.y +
      a.centroid.z * b.centroid.z;
    return Math.acos(Math.max(-1, Math.min(1, dot)));
  };

  return uniqueCarrierIds
    .map((id) => byId.get(id)!)
    .sort((a, b) => {
      const dA = angleBetween(origin, a);
      const tA = angleBetween(a, target);
      const rA = dA / Math.max(1e-5, dA + tA);
      const dB = angleBetween(origin, b);
      const tB = angleBetween(b, target);
      const rB = dB / Math.max(1e-5, dB + tB);
      return rA - rB;
    });
}

/**
 * Computes the visible province IDs for a given power under Europa Fog of War rules:
 * - Surface layer: 100% visible to everyone.
 * - Ice Caves: visible if occupied by, owned as an SC by, or directly adjacent (1 hop, excluding Ocean layer) to a friendly unit or owned Supply Center.
 * - Subsurface Ocean: zero passive visibility radius (units in Ocean see only their own occupied province).
 */
export function computeVisibleProvinceIds(
  powerId: string,
  allUnits: UnitState[],
  map: EuropaMap,
  ownership: Record<string, string | null> = {}
): Set<string> {
  const visible = new Set<string>();
  const byId = new Map(map.provinces.map((p) => [p.id, p]));

  for (const prov of map.provinces) {
    if (prov.layer === 'surface') {
      visible.add(prov.id);
    }
    if (prov.isSupplyCenter && ownership[prov.id] === powerId) {
      visible.add(prov.id);
      if (prov.layer !== 'ocean') {
        for (const adjId of [...prov.neighbors, ...prov.tunnelsTo]) {
          const adjProv = byId.get(adjId);
          if (adjProv?.layer === 'ocean') continue;
          visible.add(adjId);
        }
      }
    }
  }

  for (const unit of allUnits) {
    if (unit.powerId !== powerId) continue;
    visible.add(unit.provinceId);
    const prov = byId.get(unit.provinceId);
    if (!prov) continue;
    // Oceans have zero passive visibility radius
    if (prov.layer === 'ocean') continue;
    for (const adjId of [...prov.neighbors, ...prov.tunnelsTo]) {
      const adjProv = byId.get(adjId);
      if (adjProv?.layer === 'ocean') continue;
      visible.add(adjId);
    }
  }

  return visible;
}

/**
 * Computes all province IDs revealed by successful Ocean Submarine Ping orders:
 * - All provinces within 1 province of the pinging unit (ping origin, neighbors, and vertical tunnels — normal FoW visibility)
 * - Every Ice Cave cell geometrically overlapping ONLY the ping origin province itself (not neighbor Ocean cells)
 */
export function computeOceanPingRevealedIds(
  pingOriginProvinceIds: string[],
  map: EuropaMap
): string[] {
  if (pingOriginProvinceIds.length === 0) return [];
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const revealed = new Set<string>();

  for (const originId of pingOriginProvinceIds) {
    const origin = byId.get(originId);
    if (!origin || origin.layer !== 'ocean') continue;

    revealed.add(origin.id);
    for (const adjId of [...origin.neighbors, ...origin.tunnelsTo]) {
      revealed.add(adjId);
    }
    for (const overlapCave of getIntersectingCavesForOcean(origin.id, map)) {
      revealed.add(overlapCave.id);
    }
  }

  return Array.from(revealed);
}

/**
 * Computes all legal orders (Hold, Move, Convoyed Move, Support, Convoy, Ping, Bore) for a friendly unit,
 * using only units visible to that player (respecting Fog of War).
 */
export function generateValidOrdersForUnit(
  unit: UnitState,
  visibleUnits: UnitState[],
  map: EuropaMap
): ValidOrderOption[] {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(unit.provinceId);
  if (!origin) return [];

  const options: ValidOrderOption[] = [];

  // 1. HOLD
  const holdOrder: Order = {
    unitId: unit.id,
    type: 'hold',
    targetProvinceId: origin.id,
    label: `${origin.code} HOLD`,
  };
  options.push({
    key: `hold:${origin.id}`,
    order: holdOrder,
    category: 'hold',
    description: `Hold position in ${origin.name} (${origin.code})`,
  });

  // 2. DIRECT MOVES
  const directDestinations = getDirectReachableProvinces(unit, map);
  for (const dest of directDestinations) {
    const viaTunnel = origin.tunnelsTo.includes(dest.id);
    const moveOrder: Order = {
      unitId: unit.id,
      type: 'move',
      targetProvinceId: dest.id,
      viaConvoy: false,
      label: `${origin.code} → ${dest.code}${viaTunnel ? ' (Tunnel)' : ''}`,
    };
    options.push({
      key: `move:${dest.id}:direct`,
      order: moveOrder,
      category: 'move',
      description: `Move to ${dest.name} (${dest.code})${viaTunnel ? ' via vertical tunnel' : ''}`,
    });
  }

  // 3. CONVOYED ARMY MOVES
  if (unit.type === 'army') {
    const convoyDestinations = getConvoyReachableProvinces(unit, visibleUnits, map);
    const directIds = new Set(directDestinations.map((d) => d.id));
    for (const dest of convoyDestinations) {
      // Offer explicit convoy option even if directly adjacent or distant
      const labelSuffix = directIds.has(dest.id) ? ' (Via Convoy)' : ' (Convoy)';
      const moveOrder: Order = {
        unitId: unit.id,
        type: 'move',
        targetProvinceId: dest.id,
        viaConvoy: true,
        label: `${origin.code} ⇒ ${dest.code}${labelSuffix}`,
      };
      options.push({
        key: `move:${dest.id}:convoy`,
        order: moveOrder,
        category: 'move',
        description: `Convoy to ${dest.name} (${dest.code})`,
      });
    }
  }

  // 4. SUPPORT (can support any visible unit holding or moving into a province this unit can legally support into)
  for (const other of visibleUnits) {
    if (other.id === unit.id) continue;
    const otherOrigin = byId.get(other.provinceId);
    if (!otherOrigin) continue;

    // Support Hold
    if (canUnitSupportInto(unit.type, origin, other.type, otherOrigin)) {
      const supHold: Order = {
        unitId: unit.id,
        type: 'support',
        auxiliaryProvinceId: otherOrigin.id,
        targetProvinceId: otherOrigin.id,
        label: `${origin.code} S ${otherOrigin.code} HOLD`,
      };
      options.push({
        key: `support:${otherOrigin.id}:${otherOrigin.id}`,
        order: supHold,
        category: 'support',
        description: `Support ${other.type.toUpperCase()} holding in ${otherOrigin.code}`,
      });
    }

    // Support Move into a shared reachable destination
    const otherDirect = getDirectReachableProvinces(other, map);
    const otherConvoy = other.type === 'army' ? getConvoyReachableProvinces(other, visibleUnits, map) : [];
    const seenDestIds = new Set<string>();
    for (const target of [...otherDirect, ...otherConvoy]) {
      if (target.id === origin.id || seenDestIds.has(target.id)) continue;
      seenDestIds.add(target.id);
      if (canUnitSupportInto(unit.type, origin, other.type, target)) {
        const supMove: Order = {
          unitId: unit.id,
          type: 'support',
          auxiliaryProvinceId: otherOrigin.id,
          targetProvinceId: target.id,
          label: `${origin.code} S ${otherOrigin.code} → ${target.code}`,
        };
        options.push({
          key: `support:${otherOrigin.id}:${target.id}`,
          order: supMove,
          category: 'support',
          description: `Support ${otherOrigin.code} moving to ${target.code}`,
        });
      }
    }
  }

  // 5. CONVOY (if this unit is a Cruiser or Submarine in a convoy-capable province)
  if (canUnitConvoy(unit.type, origin)) {
    const carrierIds = new Set<string>();
    for (const u of visibleUnits) {
      const p = byId.get(u.provinceId);
      if (p && canUnitConvoy(u.type, p)) {
        carrierIds.add(p.id);
      }
    }

    const visibleArmies = visibleUnits.filter((u) => u.type === 'army');
    for (const army of visibleArmies) {
      const armyOrigin = byId.get(army.provinceId);
      if (!armyOrigin) continue;

      const reachableByArmy = getConvoyReachableProvinces(army, visibleUnits, map);
      for (const dest of reachableByArmy) {
        if (dest.id === armyOrigin.id || dest.id === origin.id) continue;
        // Require a non-doubling-back simple convoy chain passing through this unit's province
        if (!findSimpleConvoyPathThrough(armyOrigin.id, dest.id, origin.id, carrierIds, map)) {
          continue;
        }
        const convoyOrder: Order = {
          unitId: unit.id,
          type: 'convoy',
          auxiliaryProvinceId: armyOrigin.id,
          targetProvinceId: dest.id,
          label: `${origin.code} C ${armyOrigin.code} → ${dest.code}`,
        };
        options.push({
          key: `convoy:${armyOrigin.id}:${dest.id}`,
          order: convoyOrder,
          category: 'convoy',
          description: `Convoy Army ${armyOrigin.code} to ${dest.code}`,
        });
      }
    }
  }

  // 6. PING (Ocean-only Submarines, excluding flooded caverns)
  if (unit.type === 'submarine' && origin.layer === 'ocean') {
    const pingOrder: Order = {
      unitId: unit.id,
      type: 'ping',
      targetProvinceId: origin.id,
      label: `${origin.code} PING`,
    };
    options.push({
      key: `ping:${origin.id}`,
      order: pingOrder,
      category: 'ping',
      description: `Ping sonar from ${origin.code} (reveals post-move results within 1 province & Ice Caves directly above ${origin.code})`,
    });
  }

  // 7. BORE / FILL TUNNEL (Surface-only Cruisers to any geometrically intersecting Cave below)
  if (unit.type === 'cruiser' && origin.layer === 'surface') {
    const intersectingCaves = getIntersectingCavesForSurface(origin.id, map);
    for (const cave of intersectingCaves) {
      const hasTunnel = origin.tunnelsTo.includes(cave.id);
      const actionVerb = hasTunnel ? 'FILL' : 'BORE';
      const boreOrder: Order = {
        unitId: unit.id,
        type: 'bore',
        targetProvinceId: cave.id,
        label: `${origin.code} ${actionVerb} ${cave.code}`,
      };
      options.push({
        key: `bore:${cave.id}`,
        order: boreOrder,
        category: 'bore',
        description: hasTunnel
          ? `Fill existing vertical tunnel between ${origin.code} and ${cave.name} (${cave.code})`
          : `Bore vertical tunnel from ${origin.code} down to ${cave.name} (${cave.code})`,
      });
    }
  }

  return options;
}

/**
 * Generates all legal Build / Disband / Waive options for a power during the Build Phase (Build Anywhere rules).
 * - Positive delta (SCs > Units): build Army, Cruiser, or Submarine on any unoccupied owned SC, or Waive Build.
 * - Negative delta (Units > SCs): disband any friendly unit currently deployed.
 */
export function generateValidBuildOptions(
  powerId: string,
  allUnits: UnitState[],
  ownership: Record<string, string | null>,
  map: EuropaMap
): {
  supplyCount: number;
  unitCount: number;
  adjustmentDelta: number;
  options: ValidBuildOption[];
} {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const occupiedProvIds = new Set(allUnits.map((u) => u.provinceId));
  const friendlyUnits = allUnits.filter((u) => u.powerId === powerId);

  let supplyCount = 0;
  for (const [provId, owner] of Object.entries(ownership)) {
    if (owner === powerId && byId.get(provId)?.isSupplyCenter) {
      supplyCount++;
    }
  }

  const unitCount = friendlyUnits.length;
  const adjustmentDelta = supplyCount - unitCount;
  const options: ValidBuildOption[] = [];

  if (adjustmentDelta > 0) {
    const unitTypes: UnitType[] = ['army', 'cruiser', 'submarine'];
    const eligibleBuildProvs = map.provinces.filter(
      (p) =>
        p.isSupplyCenter &&
        ownership[p.id] === powerId &&
        !occupiedProvIds.has(p.id)
    );

    for (const prov of eligibleBuildProvs) {
      for (const uType of unitTypes) {
        if (!canUnitOccupyProvince(uType, prov)) continue;
        const unitLabel = uType === 'army' ? 'Army' : uType === 'cruiser' ? 'Cruiser' : 'Submarine';
        const order: BuildOrder = {
          action: 'build',
          unitType: uType,
          provinceId: prov.id,
          label: `BUILD ${uType.toUpperCase()} ${prov.code}`,
        };
        options.push({
          key: `build:${uType}:${prov.id}`,
          order,
          category: 'build',
          description: `Build ${unitLabel} in ${prov.name} (${prov.code})`,
        });
      }
    }

    options.push({
      key: 'waive',
      order: {
        action: 'waive',
        label: 'WAIVE BUILD',
      },
      category: 'waive',
      description: 'Waive this build allocation',
    });
  } else if (adjustmentDelta < 0) {
    for (const u of friendlyUnits) {
      const prov = byId.get(u.provinceId);
      const code = prov?.code ?? u.provinceId;
      const name = prov?.name ?? u.provinceId;
      const unitLabel = u.type === 'army' ? 'Army' : u.type === 'cruiser' ? 'Cruiser' : 'Submarine';
      options.push({
        key: `disband:${u.id}`,
        order: {
          action: 'disband',
          unitId: u.id,
          provinceId: u.provinceId,
          label: `DISBAND ${u.type.toUpperCase()} ${code}`,
        },
        category: 'disband',
        description: `Disband ${unitLabel} in ${name} (${code})`,
      });
    }
  }

  return { supplyCount, unitCount, adjustmentDelta, options };
}

/**
 * Generates all legal Retreat / Disband options for a dislodged unit under DATC rules:
 * - May retreat to any directly adjacent (neighbor or vertical tunnel) province that:
 *   1. The unit can legally occupy
 *   2. Is not currently occupied after the movement phase
 *   3. Was not contested (bounce/standoff) during the movement phase
 *   4. Is not the attacker's origin province (unless dislodged via convoy, where attackerOriginProvinceId is null)
 * - May always choose to Disband.
 */
export function generateValidRetreatOptionsForUnit(
  dislodged: DislodgedUnitState,
  occupiedProvinceIds: Set<string>,
  contestedProvinceIds: Set<string>,
  map: EuropaMap
): ValidRetreatOption[] {
  const byId = new Map(map.provinces.map((p) => [p.id, p]));
  const origin = byId.get(dislodged.dislodgedFromProvinceId);
  const originCode = origin?.code ?? dislodged.dislodgedFromProvinceId;
  const options: ValidRetreatOption[] = [];

  if (origin) {
    const directDestinations = getDirectReachableProvinces(
      { ...dislodged.unit, provinceId: dislodged.dislodgedFromProvinceId },
      map
    );
    for (const dest of directDestinations) {
      if (dest.id === dislodged.attackerOriginProvinceId) continue;
      if (occupiedProvinceIds.has(dest.id)) continue;
      if (contestedProvinceIds.has(dest.id)) continue;

      const viaTunnel = origin.tunnelsTo.includes(dest.id);
      const retreatOrder: RetreatOrder = {
        unitId: dislodged.unit.id,
        action: 'retreat',
        targetProvinceId: dest.id,
        label: `${origin.code} R → ${dest.code}${viaTunnel ? ' (Tunnel)' : ''}`,
      };
      options.push({
        key: `retreat:${dest.id}`,
        order: retreatOrder,
        category: 'retreat',
        description: `Retreat to ${dest.name} (${dest.code})${viaTunnel ? ' via tunnel' : ''}`,
      });
    }
  }

  const disbandOrder: RetreatOrder = {
    unitId: dislodged.unit.id,
    action: 'disband',
    label: `DISBAND ${originCode}`,
  };
  options.push({
    key: `disband:${dislodged.unit.id}`,
    order: disbandOrder,
    category: 'disband',
    description: `Disband dislodged ${dislodged.unit.type.toUpperCase()} from ${originCode}`,
  });

  return options;
}
