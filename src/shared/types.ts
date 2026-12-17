export type LayerId = 'surface' | 'caves' | 'ocean';

export type UnitType = 'army' | 'cruiser' | 'submarine';

export type TerrainType =
  | 'ice-land'
  | 'dry-cavern'
  | 'flooded-cavern'
  | 'abyssal-ocean';

export type OrderType = 'hold' | 'move' | 'support' | 'convoy' | 'ping' | 'bore';

export type GamePhase = 'Orders' | 'Retreat' | 'Build';

export type Season = 'Spring' | 'Fall' | 'Winter';

export type BuildActionType = 'build' | 'disband' | 'waive';

export type RetreatActionType = 'retreat' | 'disband';

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface CameraBasis {
  dir: Vec3Tuple;
  east: Vec3Tuple;
  north: Vec3Tuple;
}

export type Map2DProjectionMode = 'azimuthal' | 'equal-earth';

export interface ProvinceDef {
  id: string;
  code: string;
  name: string;
  layer: LayerId;
  terrain: TerrainType;
  isCoastal: boolean;
  isSupplyCenter: boolean;
  centroid: Vec3Tuple;
  polygon: Vec3Tuple[];
  neighbors: string[];
  tunnelsTo: string[];
}

export interface TunnelLink {
  id: string;
  fromProvinceId: string;
  toProvinceId: string;
  fromLayer: LayerId;
  toLayer: LayerId;
  anchorDirection: Vec3Tuple;
  label: string;
}

export interface LayerShellBounds {
  inner: number;
  outer: number;
}

export interface EuropaMap {
  id: string;
  name: string;
  layerRadii: Record<LayerId, number>;
  layerShells: Record<LayerId, LayerShellBounds>;
  provinces: ProvinceDef[];
  tunnels: TunnelLink[];
}

export interface PowerDef {
  id: string;
  code: string;
  name: string;
  color: string;
  accentColor: string;
  homeLayer: LayerId;
}

export interface UnitState {
  id: string;
  powerId: string;
  type: UnitType;
  provinceId: string;
}

export interface DislodgedUnitState {
  unit: UnitState;
  dislodgedFromProvinceId: string;
  attackerOriginProvinceId: string | null;
}

export interface Order {
  unitId: string;
  type: OrderType;
  targetProvinceId?: string;
  auxiliaryProvinceId?: string;
  viaConvoy?: boolean;
  label: string;
}

export interface ValidOrderOption {
  key: string;
  order: Order;
  category: OrderType;
  description: string;
}

export interface RetreatOrder {
  unitId: string;
  action: RetreatActionType;
  targetProvinceId?: string;
  label: string;
}

export interface ValidRetreatOption {
  key: string;
  order: RetreatOrder;
  category: RetreatActionType;
  description: string;
}

export interface BuildOrder {
  action: BuildActionType;
  unitType?: UnitType;
  provinceId?: string;
  unitId?: string;
  label: string;
}

export interface ValidBuildOption {
  key: string;
  order: BuildOrder;
  category: BuildActionType;
  description: string;
}

export type OrderResolutionStatus = 'succeeded' | 'bounced' | 'cut' | 'dislodged' | 'failed';

export interface ResolvedOrderRecord {
  powerId: string;
  originProvinceId: string;
  order: Order;
  status: OrderResolutionStatus;
  note?: string;
  convoyPathProvinceIds?: string[];
}

export interface ResolvedRetreatRecord {
  powerId: string;
  originProvinceId: string;
  order: RetreatOrder;
  status: 'succeeded' | 'bounced' | 'disbanded';
  note?: string;
}

export interface ResolvedBuildRecord {
  powerId: string;
  order: BuildOrder;
  status: 'succeeded' | 'waived' | 'disbanded' | 'auto-disbanded';
  note?: string;
}

export interface TimelineSnapshotView {
  id: string;
  turnIndex: number;
  year: number;
  season: Season;
  phase: GamePhase;
  turnLabel: string;
  resolvedAt: string;
  preProvinces: TheatreProvinceView[];
  preUnits: UnitState[];
  preTunnels?: TunnelLink[];
  postProvinces: TheatreProvinceView[];
  postUnits: UnitState[];
  postTunnels?: TunnelLink[];
  /** Province IDs where units controlled by the viewer (or any unit for GM) were spotted by another power's successful Ping. */
  pingRevealedProvinceIds?: string[];
  visibleOrders: ResolvedOrderRecord[];
  visibleRetreats: ResolvedRetreatRecord[];
  visibleBuilds: ResolvedBuildRecord[];
  resolutionLog: string[];
}

export interface PowerSubmissionSummary {
  powerId: string;
  powerName: string;
  powerCode: string;
  color: string;
  unitCount: number;
  supplyCount: number;
  adjustmentDelta: number;
  ordersStaged: number;
  retreatsStaged: number;
  buildsStaged: number;
  submitted: boolean;
  submittedAt: string | null;
  nmrCount: number;
  consecutiveNmrCount: number;
  inCivilDisorder: boolean;
  isEliminated: boolean;
  drawVoted: boolean;
}

export interface TheatreProvinceView {
  province: ProvinceDef;
  ownerPowerId: string | null;
  visible: boolean;
  fogged: boolean;
  units: UnitState[];
}

export interface TheatreViewState {
  roomCode: string;
  roomName: string;
  year: number;
  season: Season;
  turnLabel: string;
  phase: GamePhase;
  role: 'power' | 'gm';
  viewerPowerId: string | null;
  viewerPower: PowerDef | null;
  powers: PowerDef[];
  map: EuropaMap;
  provinces: TheatreProvinceView[];
  units: UnitState[];
  dislodgedUnits: DislodgedUnitState[];
  contestedProvinceIds: string[];
  /** Province IDs where units controlled by the viewer (or any unit for GM) were spotted by another power's successful Ping. */
  pingRevealedProvinceIds: string[];
  adjustmentDelta: number;
  friendlyOrders: Record<string, Order>;
  friendlyRetreatOrders: Record<string, RetreatOrder>;
  friendlyBuildOrders: Record<string, BuildOrder>;
  friendlySubmitted: boolean;
  friendlyNmrCount: number;
  friendlyConsecutiveNmrCount: number;
  friendlyInCivilDisorder: boolean;
  friendlyDrawVoted: boolean;
  ordersDeadlineHours: number;
  retreatBuildDeadlineHours: number;
  phaseDeadlineAt: string | null;
  inGracePeriod: boolean;
  paused: boolean;
  pauseReason: string | null;
  winnerPowerId: string | null;
  drawConcluded: boolean;
  drawVotedPowerIds: string[];
  survivingPowerIds: string[];
  validOrdersByUnit: Record<string, ValidOrderOption[]>;
  validRetreatOrdersByUnit: Record<string, ValidRetreatOption[]>;
  validBuildOptions: ValidBuildOption[];
  allOrdersByPower?: Record<string, Record<string, Order>>;
  allRetreatOrdersByPower?: Record<string, Record<string, RetreatOrder>>;
  allBuildOrdersByPower?: Record<string, Record<string, BuildOrder>>;
  powerSummaries: PowerSubmissionSummary[];
  timeline: TimelineSnapshotView[];
  adjudicatorStatus: {
    implemented: boolean;
    note: string;
  };
}

export interface RoomCredentialsPayload {
  roomCode: string;
  roomName: string;
  gameMasterPasscode: string;
  powerPasscodes: Array<{
    powerId: string;
    code: string;
    name: string;
    color: string;
    passcode: string;
  }>;
}
