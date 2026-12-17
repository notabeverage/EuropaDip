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

/**
 * Finds the shortest chain of visible convoy-capable Cruisers/Submarines (from any power)
 * connecting `originProvinceId` to `targetProvinceId`. Prefers carriers in `preferredCarrierProvinceIds`.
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
  if (!origin || !target || !canUnitOccupyProvince('army', target)) return null;

  const carriersByProv = new Map<string, ProvinceDef>();
  for (const u of allVisibleUnits) {
    const p = byId.get(u.provinceId);
    if (p && canUnitConvoy(u.type, p)) {
      carriersByProv.set(p.id, p);
    }
  }

  if (carriersByProv.size === 0) return null;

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
    if (carriersByProv.has(adjId) && !parent.has(adjId)) {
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
      if (carriersByProv.has(nextId) && !parent.has(nextId)) {
        parent.set(nextId, currId);
        queue.push(nextId);
      }
    }
  }

  return null;
}

/**
 * Computes the visible province IDs for a given power under Europa Fog of War rules:
 * - Surface layer: 100% visible to everyone.
 * - Ice Caves & Subsurface Ocean: visible only if occupied by or adjacent (including via tunnel) to a friendly unit.
 */
export function computeVisibleProvinceIds(
  powerId: string,
  allUnits: UnitState[],
  map: EuropaMap
): Set<string> {
  const visible = new Set<string>();
  const byId = new Map(map.provinces.map((p) => [p.id, p]));

  for (const prov of map.provinces) {
    if (prov.layer === 'surface') {
      visible.add(prov.id);
    }
  }

  for (const unit of allUnits) {
    if (unit.powerId !== powerId) continue;
    visible.add(unit.provinceId);
    const prov = byId.get(unit.provinceId);
    if (!prov) continue;
    for (const adjId of [...prov.neighbors, ...prov.tunnelsTo]) {
      visible.add(adjId);
    }
  }

  return visible;
}

/**
 * Computes all legal orders (Hold, Move, Convoyed Move, Support, Convoy) for a friendly unit,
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

  // 4. SUPPORT (can support any visible unit holding or moving into a province this unit can directly reach)
  const supportReachableIds = new Set(directDestinations.map((d) => d.id));
  for (const other of visibleUnits) {
    if (other.id === unit.id) continue;
    const otherOrigin = byId.get(other.provinceId);
    if (!otherOrigin) continue;

    // Support Hold
    if (supportReachableIds.has(otherOrigin.id)) {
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
      if (seenDestIds.has(target.id)) continue;
      seenDestIds.add(target.id);
      if (supportReachableIds.has(target.id)) {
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
    const visibleArmies = visibleUnits.filter((u) => u.type === 'army');
    for (const army of visibleArmies) {
      const armyOrigin = byId.get(army.provinceId);
      if (!armyOrigin) continue;

      // Verify this specific carrier unit lies on a connected convoy chain from armyOrigin
      const convoyCarriers = new Map<string, UnitState>();
      for (const u of visibleUnits) {
        const p = byId.get(u.provinceId);
        if (p && canUnitConvoy(u.type, p)) {
          convoyCarriers.set(p.id, u);
        }
      }
      const visited = new Set<string>();
      const queue: string[] = [];
      for (const adjId of [...armyOrigin.neighbors, ...armyOrigin.tunnelsTo]) {
        if (convoyCarriers.has(adjId)) {
          visited.add(adjId);
          queue.push(adjId);
        }
      }
      while (queue.length > 0) {
        const curr = queue.shift()!;
        const currProv = byId.get(curr);
        if (!currProv) continue;
        for (const nextId of [...currProv.neighbors, ...currProv.tunnelsTo]) {
          if (convoyCarriers.has(nextId) && !visited.has(nextId)) {
            visited.add(nextId);
            queue.push(nextId);
          }
        }
      }

      if (!visited.has(origin.id)) continue;

      const reachableByArmy = getConvoyReachableProvinces(army, visibleUnits, map);
      for (const dest of reachableByArmy) {
        if (dest.id === armyOrigin.id) continue;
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

  return options;
}

/**
 * Generates all legal Build / Disband / Waive options for a power during the Build Phase.
 * - Positive delta (SCs > Units): build Army, Cruiser, or Submarine on unoccupied owned Home SCs, or Waive Build.
 * - Negative delta (Units > SCs): disband any friendly unit currently deployed.
 */
export function generateValidBuildOptions(
  powerId: string,
  allUnits: UnitState[],
  ownership: Record<string, string | null>,
  homeProvinceIds: string[],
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
    const homeSet = new Set(homeProvinceIds);
    const eligibleBuildProvs = map.provinces.filter(
      (p) =>
        homeSet.has(p.id) &&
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
