import { useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Dices,
  EyeOff,
  Handshake,
  Maximize2,
  Minimize2,
  Pause,
  Pickaxe,
  Play,
  Radio,
  Radar,
  Send,
  Shield,
  SkipForward,
  Trash2,
  UserCheck,
} from 'lucide-react';
import type {
  BuildOrder,
  GamePhase,
  Order,
  RetreatOrder,
  TheatreViewState,
  UnitState,
} from '../shared/types.ts';

export type DrawerMode = 'hidden' | 'docked' | 'fullscreen';

interface OrderDrawerProps {
  viewState: TheatreViewState;
  selectedUnitId: string | null;
  drawerMode?: DrawerMode;
  onChangeDrawerMode?: (mode: DrawerMode) => void;
  hasTimelineBar?: boolean;
  isViewingHistory?: boolean;
  selectedSnapshotLabel?: string;
  onReturnToLive?: () => void;
  onSelectUnit: (unit: UnitState) => void;
  onSelectNextUnordered: () => void;
  onStageOrder: (order: Order) => Promise<void>;
  onClearOrder: (unitId: string) => Promise<void>;
  onClearAllOrders: () => Promise<void>;
  onStageRetreatOrder: (order: RetreatOrder) => Promise<void>;
  onClearRetreatOrder: (unitId: string) => Promise<void>;
  onClearAllRetreatOrders: () => Promise<void>;
  onStageBuildOrder: (slotKey: string, order: BuildOrder) => Promise<void>;
  onClearBuildOrder: (slotKey: string) => Promise<void>;
  onClearAllBuildOrders: () => Promise<void>;
  onSetPhase: (phase: GamePhase) => Promise<void>;
  onAdjustTestSupply: (powerId: string, delta: 1 | -1) => Promise<void>;
  onResolveBuilds: () => Promise<void>;
  onSubmitOrders: () => Promise<void>;
  onTestAdjudicator: () => Promise<string[]>;
  onGmDemoRandomize: () => Promise<string[]>;
  onGmTakeoverPower: (powerId: string) => Promise<void>;
  onGmTogglePause: () => Promise<void>;
  onToggleDrawVote: () => Promise<void>;
  onTriggerBoreMode?: () => void;
  onFocusProvince: (provinceId: string) => void;
}

export function OrderDrawer({
  viewState,
  selectedUnitId,
  drawerMode: controlledDrawerMode,
  onChangeDrawerMode,
  hasTimelineBar = false,
  isViewingHistory = false,
  selectedSnapshotLabel,
  onReturnToLive,
  onSelectUnit,
  onSelectNextUnordered,
  onStageOrder,
  onClearOrder,
  onClearAllOrders,
  onStageRetreatOrder,
  onClearRetreatOrder,
  onClearAllRetreatOrders,
  onStageBuildOrder,
  onClearBuildOrder,
  onClearAllBuildOrders,
  onSetPhase,
  onAdjustTestSupply,
  onResolveBuilds,
  onSubmitOrders,
  onTestAdjudicator,
  onGmDemoRandomize,
  onGmTakeoverPower,
  onGmTogglePause,
  onToggleDrawVote,
  onTriggerBoreMode,
  onFocusProvince,
}: OrderDrawerProps) {
  const [internalDrawerMode, setInternalDrawerMode] = useState<DrawerMode>('docked');
  const drawerMode = controlledDrawerMode ?? internalDrawerMode;
  const setDrawerMode = onChangeDrawerMode ?? setInternalDrawerMode;
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [adjLog, setAdjLog] = useState<string[] | null>(null);
  const [unitFilter, setUnitFilter] = useState('');

  const provinceById = new Map(viewState.provinces.map((pv) => [pv.province.id, pv.province]));
  const powerById = new Map(viewState.powers.map((p) => [p.id, p]));

  const isBuildPhase = viewState.phase === 'Build';
  const isRetreatPhase = viewState.phase === 'Retreat';

  const friendlyUnits =
    viewState.role === 'power' && viewState.viewerPowerId
      ? viewState.units.filter((u) => u.powerId === viewState.viewerPowerId)
      : [];

  const friendlyDislodged =
    viewState.role === 'power' && viewState.viewerPowerId
      ? viewState.dislodgedUnits.filter((d) => d.unit.powerId === viewState.viewerPowerId)
      : [];

  const stagedOrderCount = Object.keys(viewState.friendlyOrders).length;
  const unorderedCount = friendlyUnits.filter((u) => !viewState.friendlyOrders[u.id]).length;

  const stagedRetreatCount = Object.keys(viewState.friendlyRetreatOrders).length;
  const unorderedRetreatCount = friendlyDislodged.filter(
    (d) => !viewState.friendlyRetreatOrders[d.unit.id]
  ).length;

  const requiredBuildCount = Math.abs(viewState.adjustmentDelta);
  const stagedBuildCount = Object.keys(viewState.friendlyBuildOrders).length;

  const normalizedFilter = unitFilter.trim().toLowerCase();
  const filteredFriendlyUnits = normalizedFilter
    ? friendlyUnits.filter((u) => {
        const prov = provinceById.get(u.provinceId);
        return (
          u.type.toLowerCase().includes(normalizedFilter) ||
          (prov?.code.toLowerCase().includes(normalizedFilter) ?? false) ||
          (prov?.name.toLowerCase().includes(normalizedFilter) ?? false) ||
          (prov?.layer.toLowerCase().includes(normalizedFilter) ?? false)
        );
      })
    : friendlyUnits;

  const filteredAllUnits = normalizedFilter
    ? viewState.units.filter((u) => {
        const prov = provinceById.get(u.provinceId);
        const pow = powerById.get(u.powerId);
        return (
          u.type.toLowerCase().includes(normalizedFilter) ||
          (pow?.code.toLowerCase().includes(normalizedFilter) ?? false) ||
          (prov?.code.toLowerCase().includes(normalizedFilter) ?? false) ||
          (prov?.name.toLowerCase().includes(normalizedFilter) ?? false)
        );
      })
    : viewState.units;

  async function handleDropdownSelect(unit: UnitState, selectedKey: string) {
    if (!selectedKey) {
      setBusyKey(unit.id);
      await onClearOrder(unit.id);
      setBusyKey(null);
      return;
    }
    const opts = viewState.validOrdersByUnit[unit.id] ?? [];
    const match = opts.find((o) => o.key === selectedKey);
    if (!match) return;
    setBusyKey(unit.id);
    await onStageOrder(match.order);
    setBusyKey(null);
  }

  async function handleRetreatDropdownSelect(unitId: string, selectedKey: string) {
    if (!selectedKey) {
      setBusyKey(unitId);
      await onClearRetreatOrder(unitId);
      setBusyKey(null);
      return;
    }
    const opts = viewState.validRetreatOrdersByUnit[unitId] ?? [];
    const match = opts.find((o) => o.key === selectedKey);
    if (!match) return;
    setBusyKey(unitId);
    await onStageRetreatOrder(match.order);
    setBusyKey(null);
  }

  async function handleBuildDropdownSelect(slotKey: string, selectedKey: string) {
    if (!selectedKey) {
      setBusyKey(slotKey);
      await onClearBuildOrder(slotKey);
      setBusyKey(null);
      return;
    }
    const match = viewState.validBuildOptions.find((o) => o.key === selectedKey);
    if (!match) return;
    setBusyKey(slotKey);
    await onStageBuildOrder(slotKey, match.order);
    setBusyKey(null);
  }

  function findSelectedOptionKey(unitId: string): string {
    const current = viewState.friendlyOrders[unitId];
    if (!current) return '';
    const opts = viewState.validOrdersByUnit[unitId] ?? [];
    const match = opts.find(
      (o) =>
        o.order.type === current.type &&
        o.order.targetProvinceId === current.targetProvinceId &&
        o.order.auxiliaryProvinceId === current.auxiliaryProvinceId &&
        Boolean(o.order.viaConvoy) === Boolean(current.viaConvoy)
    );
    return match?.key ?? '';
  }

  function findSelectedRetreatOptionKey(unitId: string): string {
    const current = viewState.friendlyRetreatOrders[unitId];
    if (!current) return '';
    const opts = viewState.validRetreatOrdersByUnit[unitId] ?? [];
    const match = opts.find(
      (o) =>
        o.order.action === current.action &&
        o.order.targetProvinceId === current.targetProvinceId
    );
    return match?.key ?? '';
  }

  function findSelectedBuildOptionKey(slotKey: string): string {
    const current = viewState.friendlyBuildOrders[slotKey];
    if (!current) return '';
    const match = viewState.validBuildOptions.find(
      (o) =>
        o.order.action === current.action &&
        o.order.unitType === current.unitType &&
        o.order.provinceId === current.provinceId &&
        o.order.unitId === current.unitId
    );
    return match?.key ?? '';
  }

  async function handleSubmit() {
    setSubmitting(true);
    await onSubmitOrders();
    setSubmitting(false);
  }

  async function handleAdjudicatorCheck() {
    setSubmitting(true);
    const log = await onTestAdjudicator();
    setAdjLog(log);
    setSubmitting(false);
  }

  async function handleDemoRandomize() {
    setSubmitting(true);
    const log = await onGmDemoRandomize();
    setAdjLog(log);
    setSubmitting(false);
  }

  async function handlePhaseSwitch(phase: GamePhase) {
    setSubmitting(true);
    await onSetPhase(phase);
    setSubmitting(false);
  }

  async function handleResolveBuilds() {
    setSubmitting(true);
    await onResolveBuilds();
    setSubmitting(false);
  }

  async function handleClearAllOrdersClick() {
    setClearingAll(true);
    await onClearAllOrders();
    setClearingAll(false);
  }

  async function handleClearAllRetreatsClick() {
    setClearingAll(true);
    await onClearAllRetreatOrders();
    setClearingAll(false);
  }

  async function handleClearAllBuildsClick() {
    setClearingAll(true);
    await onClearAllBuildOrders();
    setClearingAll(false);
  }

  const topPosClass = hasTimelineBar ? 'top-28' : 'top-20';

  if (drawerMode === 'hidden') {
    return (
      <div className={`fixed right-4 ${topPosClass} z-20 flex items-center gap-1.5`}>
        <button
          type="button"
          onClick={() => setDrawerMode('docked')}
          className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#0D141E] border border-slate-700/80 rounded-md text-xs font-medium text-slate-200 hover:border-sky-500/60 shadow-lg whitespace-nowrap"
        >
          <ChevronLeft className="w-4 h-4 text-sky-400" />
          <span>
            {viewState.role === 'gm'
              ? `GM Oversight · ${viewState.phase}`
              : isBuildPhase
              ? `Build (${stagedBuildCount}/${requiredBuildCount})`
              : isRetreatPhase
              ? `Retreat (${stagedRetreatCount}/${friendlyDislodged.length})`
              : `Orders (${stagedOrderCount}/${friendlyUnits.length})`}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setDrawerMode('fullscreen')}
          title="Open Fullscreen Unit Menu"
          className="p-2 bg-[#0D141E] border border-slate-700/80 rounded-md text-slate-300 hover:text-sky-300 hover:border-sky-500/60 shadow-lg"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      </div>
    );
  }

  const isFullscreen = drawerMode === 'fullscreen';

  const containerClass = isFullscreen
    ? 'fixed inset-4 top-28 z-35 bg-[#0D141E] border border-slate-700/90 rounded-lg flex flex-col shadow-2xl'
    : `fixed right-4 ${topPosClass} bottom-24 w-88 z-20 bg-[#0D141E] border border-slate-800/90 rounded-lg flex flex-col shadow-2xl`;

  const powerSupplyCount =
    viewState.viewerPowerId
      ? viewState.powerSummaries.find((p) => p.powerId === viewState.viewerPowerId)?.supplyCount ?? 0
      : 0;

  const isGameEnded = Boolean(viewState.winnerPowerId || viewState.drawConcluded);
  const isPowerBlocked =
    isViewingHistory || viewState.friendlyInCivilDisorder || viewState.paused || isGameEnded;
  const winnerPower = viewState.winnerPowerId ? powerById.get(viewState.winnerPowerId) : undefined;
  const isSurvivingViewer =
    viewState.role === 'power' &&
    Boolean(viewState.viewerPowerId && viewState.survivingPowerIds.includes(viewState.viewerPowerId));

  return (
    <aside className={containerClass}>
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          {viewState.role === 'gm' ? (
            <>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Game Master Oversight</span>
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                {viewState.turnLabel} · {viewState.phase} · {viewState.units.length} Units
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                {viewState.viewerPower && (
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: viewState.viewerPower.color }}
                  />
                )}
                <span className="truncate">{viewState.viewerPower?.name}</span>
                {viewState.friendlyNmrCount > 0 && !viewState.friendlyInCivilDisorder && (
                  <span className="font-mono text-[10px] text-amber-300">
                    NMR {viewState.friendlyNmrCount}/3
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                {isBuildPhase
                  ? `Build Phase · ${stagedBuildCount}/${requiredBuildCount} Staged`
                  : isRetreatPhase
                  ? `Retreat Phase · ${stagedRetreatCount}/${friendlyDislodged.length} Dislodged`
                  : `${friendlyUnits.length} Units · ${stagedOrderCount} Orders Staged`}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setDrawerMode(isFullscreen ? 'docked' : 'fullscreen')}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-300 hover:text-sky-300 bg-[#070B10] border border-slate-800 rounded transition-colors whitespace-nowrap"
            title={isFullscreen ? 'Dock Panel' : 'Fullscreen Unit Menu'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Dock</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Full</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setDrawerMode('hidden')}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200 bg-[#070B10] border border-slate-800 rounded transition-colors whitespace-nowrap"
            title="Hide Unit Menu"
          >
            {isFullscreen ? <EyeOff className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">Hide</span>
          </button>
        </div>
      </div>

      {/* Historical Read-Only Banner */}
      {isViewingHistory && (
        <div className="px-3.5 py-2 bg-amber-500/10 border-b border-amber-500/30 flex items-center justify-between gap-2 text-[11px] text-amber-200 shrink-0">
          <span className="truncate">
            Inspecting {selectedSnapshotLabel ?? 'Timeline Snapshot'} (Read-Only)
          </span>
          {onReturnToLive && (
            <button
              type="button"
              onClick={onReturnToLive}
              className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold rounded whitespace-nowrap shrink-0"
            >
              <Radio className="w-3 h-3" />
              Live
            </button>
          )}
        </div>
      )}

      {/* Game Concluded Banner */}
      {isGameEnded && (
        <div className="px-3.5 py-2.5 bg-emerald-500/15 border-b border-emerald-500/40 flex items-start gap-2 text-[11px] text-emerald-200 shrink-0">
          <Award className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-emerald-300">
              {winnerPower
                ? `Solo Victory: ${winnerPower.name} (${winnerPower.code})`
                : 'Unanimous Draw Concluded'}
            </div>
            <div>
              {winnerPower
                ? 'Reached 31+ Supply Centers. Operation concluded.'
                : 'All surviving powers voted for a draw. Operation concluded.'}
            </div>
          </div>
        </div>
      )}

      {/* Paused Banner */}
      {viewState.paused && !isGameEnded && (
        <div className="px-3.5 py-2.5 bg-amber-500/15 border-b border-amber-500/40 flex items-start gap-2 text-[11px] text-amber-200 shrink-0">
          <Pause className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-amber-300">Game Paused</div>
            <div>{viewState.pauseReason ?? 'Turn timers frozen by Game Master or 3-NMR threshold.'}</div>
          </div>
        </div>
      )}

      {/* Civil Disorder Warning Banner for Power View */}
      {viewState.role === 'power' && viewState.friendlyInCivilDisorder && (
        <div className="px-3.5 py-2.5 bg-red-500/10 border-b border-red-500/30 flex items-start gap-2 text-[11px] text-red-200 shrink-0">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-red-300">Civil Disorder Active</div>
            <div>
              3 accumulated NMRs locked command. Units auto-hold and excess units auto-disband until the Game Master triggers Takeover.
            </div>
          </div>
        </div>
      )}

      {/* Filter bar when many units exist */}
      {((viewState.role === 'gm' && viewState.units.length > 6) ||
        (viewState.role === 'power' && !isBuildPhase && !isRetreatPhase && friendlyUnits.length > 5)) && (
        <div className="px-3.5 pt-2.5 pb-1 shrink-0">
          <input
            type="text"
            value={unitFilter}
            onChange={(e) => setUnitFilter(e.target.value)}
            placeholder="Filter units by code, name, or layer..."
            className="w-full px-2.5 py-1.5 bg-[#070B10] border border-slate-800 rounded text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>
      )}

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto tactical-scroll p-3.5 space-y-3">
        {viewState.role === 'gm' ? (
          <>
            {/* GM Demo & Phase Controls */}
            <div className="p-3 bg-[#070B10] border border-slate-800/80 rounded-md space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-300">Active Phase</span>
                <div className="flex items-center gap-1 p-0.5 bg-[#0D141E] border border-slate-800 rounded">
                  {(['Orders', 'Retreat', 'Build'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      disabled={submitting || isViewingHistory}
                      onClick={() => void handlePhaseSwitch(p)}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                        viewState.phase === p
                          ? 'bg-amber-400 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={submitting || isViewingHistory || isGameEnded}
                  onClick={handleDemoRandomize}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs rounded-md transition-colors whitespace-nowrap"
                  title="Sets and locks valid random orders for all active powers in the current phase and resolves the turn"
                >
                  <Dices className="w-3.5 h-3.5" />
                  Randomize &amp; Lock
                </button>
                <button
                  type="button"
                  disabled={submitting || isViewingHistory || isGameEnded}
                  onClick={() => void onGmTogglePause()}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 font-semibold text-xs rounded-md border transition-colors whitespace-nowrap disabled:opacity-50 ${
                    viewState.paused
                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 border-emerald-400'
                      : 'bg-[#0D141E] hover:bg-[#15202E] text-amber-300 border-amber-500/40'
                  }`}
                >
                  {viewState.paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {viewState.paused ? 'Resume' : 'Pause'}
                </button>
              </div>

              <div className="text-[11px] text-slate-400 leading-relaxed">
                31+ SCs wins immediately · Draw votes {viewState.drawVotedPowerIds.length}/{viewState.survivingPowerIds.length} · Timers: {Math.round(viewState.ordersDeadlineHours / 24 * 10) / 10}d Orders / {Math.round(viewState.retreatBuildDeadlineHours / 24 * 10) / 10}d Retreats-Builds.
              </div>
            </div>

            <div className="text-xs font-medium text-slate-300">Power Readiness, NMR &amp; Supply</div>
            <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2' : 'space-y-1.5'}>
              {viewState.powerSummaries.map((ps) => {
                const deltaText =
                  ps.adjustmentDelta > 0
                    ? `+${ps.adjustmentDelta}B`
                    : ps.adjustmentDelta < 0
                    ? `${ps.adjustmentDelta}D`
                    : '0';
                const dislodgedForPow = viewState.dislodgedUnits.filter(
                  (d) => d.unit.powerId === ps.powerId
                ).length;

                return (
                  <div
                    key={ps.powerId}
                    className={`px-2.5 py-2 bg-[#070B10] border rounded space-y-1.5 text-xs ${
                      ps.inCivilDisorder ? 'border-red-500/50' : 'border-slate-800/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-sm shrink-0"
                          style={{ backgroundColor: ps.color }}
                        />
                        <span className="font-mono text-slate-200">{ps.powerCode}</span>
                        <span className="text-slate-400 truncate tabular-nums">
                          {ps.unitCount}U · {ps.supplyCount}SC · {deltaText}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isViewingHistory}
                          onClick={() => void onAdjustTestSupply(ps.powerId, 1)}
                          className="px-1.5 py-0.5 text-[10px] font-mono bg-[#111924] hover:bg-sky-500/20 text-sky-300 border border-slate-700 rounded disabled:opacity-40"
                          title={`Grant 1 supply center to ${ps.powerCode}`}
                        >
                          +1
                        </button>
                        <button
                          type="button"
                          disabled={isViewingHistory}
                          onClick={() => void onAdjustTestSupply(ps.powerId, -1)}
                          className="px-1.5 py-0.5 text-[10px] font-mono bg-[#111924] hover:bg-red-500/20 text-red-300 border border-slate-700 rounded disabled:opacity-40"
                          title={`Remove 1 supply center from ${ps.powerCode}`}
                        >
                          -1
                        </button>
                        <div className="font-mono text-[11px] tabular-nums w-12 text-right">
                          {ps.inCivilDisorder ? (
                            <span className="text-red-400 font-semibold">CD</span>
                          ) : ps.submitted ? (
                            <span className="text-emerald-400">Lock</span>
                          ) : isBuildPhase ? (
                            <span className="text-slate-400">
                              {ps.buildsStaged}/{Math.abs(ps.adjustmentDelta)}
                            </span>
                          ) : isRetreatPhase ? (
                            <span className="text-slate-400">
                              {ps.retreatsStaged}/{dislodgedForPow}
                            </span>
                          ) : (
                            <span className="text-slate-400">
                              {ps.ordersStaged}/{ps.unitCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {(ps.nmrCount > 0 || ps.inCivilDisorder || ps.drawVoted) && (
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/70 text-[11px]">
                        <div className="flex items-center gap-2">
                          {ps.nmrCount > 0 && (
                            <span className="font-mono text-amber-300 tabular-nums">
                              NMR {ps.nmrCount}/3
                            </span>
                          )}
                          {ps.drawVoted && (
                            <span className="font-mono text-emerald-300">Draw Vote</span>
                          )}
                        </div>
                        {ps.inCivilDisorder && (
                          <button
                            type="button"
                            disabled={isViewingHistory}
                            onClick={() => void onGmTakeoverPower(ps.powerId)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded transition-colors whitespace-nowrap"
                            title={`Assign new player takeover for ${ps.powerName} and clear Civil Disorder`}
                          >
                            <UserCheck className="w-3 h-3" />
                            Takeover
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {viewState.dislodgedUnits.length > 0 && (
              <div className="pt-2 border-t border-slate-800/80">
                <div className="text-xs font-medium text-amber-300 mb-2">
                  Dislodged Units ({viewState.dislodgedUnits.length})
                </div>
                <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2' : 'space-y-1.5'}>
                  {viewState.dislodgedUnits.map((d) => {
                    const prov = provinceById.get(d.dislodgedFromProvinceId);
                    const pow = powerById.get(d.unit.powerId);
                    const rOrd = viewState.allRetreatOrdersByPower?.[d.unit.powerId]?.[d.unit.id];
                    return (
                      <div
                        key={d.unit.id}
                        className="px-2.5 py-2 bg-[#070B10] border border-amber-500/40 rounded text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-slate-200">
                            {pow?.code} · {d.unit.type.toUpperCase()}
                          </span>
                          <span className="font-mono text-amber-300">{prov?.code}</span>
                        </div>
                        {rOrd && (
                          <div className="mt-1 font-mono text-[11px] text-sky-300">{rOrd.label}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {isBuildPhase && viewState.allBuildOrdersByPower && (
              <div className="pt-2 border-t border-slate-800/80">
                <div className="text-xs font-medium text-slate-300 mb-2">Staged Build / Disband Orders</div>
                <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2' : 'space-y-1.5'}>
                  {viewState.powers.map((pow) => {
                    const sheet = viewState.allBuildOrdersByPower?.[pow.id] ?? {};
                    const entries = Object.entries(sheet);
                    if (entries.length === 0) return null;
                    return (
                      <div
                        key={pow.id}
                        className="px-2.5 py-2 bg-[#070B10] border border-slate-800/80 rounded text-xs space-y-1"
                      >
                        <div className="font-mono text-slate-200">{pow.code} · {pow.name}</div>
                        {entries.map(([slot, ord]) => (
                          <div key={slot} className="font-mono text-[11px] text-sky-300">
                            {ord.label}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-slate-800/80">
              <div className="text-xs font-medium text-slate-300 mb-2">
                All Deployed Units ({filteredAllUnits.length})
              </div>
              <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2' : 'space-y-1.5'}>
                {filteredAllUnits.map((u) => {
                  const prov = provinceById.get(u.provinceId);
                  const pow = powerById.get(u.powerId);
                  const stagedOrder = viewState.allOrdersByPower?.[u.powerId]?.[u.id];
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        onSelectUnit(u);
                        onFocusProvince(u.provinceId);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded border transition-colors ${
                        selectedUnitId === u.id
                          ? 'bg-[#15202E] border-sky-500/70'
                          : 'bg-[#070B10] border-slate-800/80 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-200">
                          {pow?.code} · {u.type.toUpperCase()}
                        </span>
                        <span className="font-mono text-sky-300">{prov?.code}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {prov?.name} · {prov?.layer}
                      </div>
                      {stagedOrder && (
                        <div className="mt-1 font-mono text-[11px] text-amber-300">
                          {stagedOrder.label}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : isRetreatPhase ? (
          /* POWER RETREAT PHASE UI */
          <>
            <div className="p-3 bg-[#070B10] border border-slate-800/80 rounded-md space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-amber-300">
                <span>Retreat Phase</span>
                <span className="font-mono tabular-nums">
                  {stagedRetreatCount}/{friendlyDislodged.length} Ordered
                </span>
              </div>
              <div className="text-[11px] text-slate-400 leading-relaxed">
                Dislodged units must retreat to an empty, uncontested adjacent sector (not the attacker&apos;s origin) or disband. Unordered dislodged units disband on lock.
              </div>
            </div>

            {friendlyDislodged.length > 0 && (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={onSelectNextUnordered}
                  disabled={unorderedRetreatCount === 0}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium bg-[#070B10] hover:bg-[#15202E] disabled:opacity-45 text-sky-300 border border-slate-800 hover:border-sky-500/50 rounded transition-colors whitespace-nowrap"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span>
                    {unorderedRetreatCount > 0 ? `Next Dislodged (${unorderedRetreatCount})` : 'All Ordered'}
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">[Tab]</span>
                </button>

                {stagedRetreatCount > 0 && (
                  <button
                    type="button"
                    disabled={clearingAll || isPowerBlocked}
                    onClick={() => void handleClearAllRetreatsClick()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-red-300 hover:text-red-200 bg-[#070B10] border border-red-500/30 hover:border-red-500/60 rounded transition-colors whitespace-nowrap disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear All ({stagedRetreatCount})
                  </button>
                )}
              </div>
            )}

            {friendlyDislodged.length === 0 ? (
              <div className="p-3 bg-[#070B10] border border-slate-800/80 rounded-md text-xs text-slate-300">
                No friendly units were dislodged. Standing by while powers with dislodged units submit retreats.
              </div>
            ) : (
              <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3' : 'space-y-3'}>
                {friendlyDislodged.map((d) => {
                  const prov = provinceById.get(d.dislodgedFromProvinceId);
                  const opts = viewState.validRetreatOrdersByUnit[d.unit.id] ?? [];
                  const currentRetreat = viewState.friendlyRetreatOrders[d.unit.id];
                  const selectedKey = findSelectedRetreatOptionKey(d.unit.id);
                  const isSelected = selectedUnitId === d.unit.id;

                  return (
                    <div
                      key={d.unit.id}
                      className={`p-3 rounded-md border transition-colors ${
                        isSelected
                          ? 'bg-[#121D2B] border-amber-400/80'
                          : 'bg-[#070B10] border-amber-500/40 hover:border-amber-400/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <button
                          type="button"
                          onClick={() => onSelectUnit({ ...d.unit, provinceId: d.dislodgedFromProvinceId })}
                          className="text-left min-w-0 flex-1"
                        >
                          <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                            <span className="uppercase">{d.unit.type}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-amber-300">{prov?.code}</span>
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            Dislodged from {prov?.name} ({prov?.layer})
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectUnit({ ...d.unit, provinceId: d.dislodgedFromProvinceId });
                              onFocusProvince(d.dislodgedFromProvinceId);
                            }}
                            className="p-1.5 text-slate-400 hover:text-sky-300 border border-slate-800 rounded"
                            title="Focus Camera on Dislodged Unit"
                          >
                            <Crosshair className="w-3.5 h-3.5" />
                          </button>
                          {currentRetreat && (
                            <button
                              type="button"
                              disabled={isPowerBlocked}
                              onClick={() => void onClearRetreatOrder(d.unit.id)}
                              className="p-1.5 text-slate-400 hover:text-red-300 border border-slate-800 rounded disabled:opacity-40"
                              title="Clear Retreat Selection"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <select
                        value={selectedKey}
                        disabled={busyKey === d.unit.id || isPowerBlocked}
                        onChange={(e) => void handleRetreatDropdownSelect(d.unit.id, e.target.value)}
                        onFocus={() => onSelectUnit({ ...d.unit, provinceId: d.dislodgedFromProvinceId })}
                        className="w-full px-2.5 py-2 bg-[#0D141E] border border-slate-700/80 rounded text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-400 disabled:opacity-50"
                      >
                        <option value="">-- Select Retreat / Disband --</option>
                        {(['retreat', 'disband'] as const).map((cat) => {
                          const groupOpts = opts.filter((o) => o.category === cat);
                          if (groupOpts.length === 0) return null;
                          return (
                            <optgroup key={cat} label={cat.toUpperCase()}>
                              {groupOpts.map((opt) => (
                                <option key={opt.key} value={opt.key}>
                                  {opt.order.label} — {opt.description}
                                </option>
                              ))}
                            </optgroup>
                          );
                        })}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : isBuildPhase ? (
          /* POWER BUILD PHASE UI */
          <>
            <div className="p-3 bg-[#070B10] border border-slate-800/80 rounded-md space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-100">
                <span>Build Phase Adjustments</span>
                <span className="font-mono tabular-nums text-sky-300">
                  {viewState.adjustmentDelta > 0
                    ? `+${viewState.adjustmentDelta} Build`
                    : viewState.adjustmentDelta < 0
                    ? `${viewState.adjustmentDelta} Disband`
                    : '0 Due'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {powerSupplyCount} Supply Centers · {friendlyUnits.length} Units
                </span>
                {stagedBuildCount > 0 && (
                  <button
                    type="button"
                    disabled={clearingAll || isPowerBlocked}
                    onClick={() => void handleClearAllBuildsClick()}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-300 hover:text-red-200 bg-[#0D141E] border border-red-500/30 hover:border-red-500/60 rounded transition-colors whitespace-nowrap disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear All ({stagedBuildCount})
                  </button>
                )}
              </div>
            </div>

            {viewState.adjustmentDelta === 0 ? (
              <div className="p-3 bg-[#070B10] border border-slate-800/80 rounded-md space-y-2">
                <div className="text-xs text-slate-300">
                  Supply centers match active units. No builds or disbands are required this turn.
                </div>
                <select
                  disabled
                  value=""
                  className="w-full px-2.5 py-2 bg-[#0D141E] border border-slate-800 rounded text-xs font-mono text-slate-500"
                >
                  <option value="">-- No Adjustments Available --</option>
                </select>
              </div>
            ) : (
              <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3' : 'space-y-3'}>
                {Array.from({ length: requiredBuildCount }).map((_, idx) => {
                  const slotKey = `slot-${idx}`;
                  const currentBuild = viewState.friendlyBuildOrders[slotKey];
                  const selectedKey = findSelectedBuildOptionKey(slotKey);
                  const isBuilds = viewState.adjustmentDelta > 0;

                  const takenBuildProvIds = new Set<string>();
                  const takenDisbandUnitIds = new Set<string>();
                  for (const [k, ord] of Object.entries(viewState.friendlyBuildOrders)) {
                    if (k === slotKey) continue;
                    if (ord.action === 'build' && ord.provinceId) takenBuildProvIds.add(ord.provinceId);
                    if (ord.action === 'disband' && ord.unitId) takenDisbandUnitIds.add(ord.unitId);
                  }

                  const categories = isBuilds
                    ? (['build', 'waive'] as const)
                    : (['disband'] as const);

                  return (
                    <div
                      key={slotKey}
                      className="p-3 rounded-md border bg-[#070B10] border-slate-800/80 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-slate-100">
                            {isBuilds ? `Build Allocation #${idx + 1}` : `Disband Requirement #${idx + 1}`}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {currentBuild ? currentBuild.label : 'Awaiting dropdown selection'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {currentBuild?.provinceId && (
                            <button
                              type="button"
                              onClick={() => onFocusProvince(currentBuild.provinceId!)}
                              className="p-1.5 text-slate-400 hover:text-sky-300 border border-slate-800 rounded"
                              title="Focus Camera on Sector"
                            >
                              <Crosshair className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {currentBuild && (
                            <button
                              type="button"
                              disabled={isPowerBlocked}
                              onClick={() => void onClearBuildOrder(slotKey)}
                              className="p-1.5 text-slate-400 hover:text-red-300 border border-slate-800 rounded disabled:opacity-40"
                              title="Clear Selection"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <select
                        value={selectedKey}
                        disabled={busyKey === slotKey || isPowerBlocked}
                        onChange={(e) => void handleBuildDropdownSelect(slotKey, e.target.value)}
                        className="w-full px-2.5 py-2 bg-[#0D141E] border border-slate-700/80 rounded text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500 disabled:opacity-50"
                      >
                        <option value="">
                          {isBuilds ? '-- Select Unit & Supply Center --' : '-- Select Unit to Disband --'}
                        </option>
                        {categories.map((cat) => {
                          const groupOpts = viewState.validBuildOptions.filter((o) => o.category === cat);
                          if (groupOpts.length === 0) return null;
                          return (
                            <optgroup key={cat} label={cat.toUpperCase()}>
                              {groupOpts.map((opt) => {
                                const disabledOpt =
                                  (opt.order.action === 'build' &&
                                    opt.order.provinceId &&
                                    takenBuildProvIds.has(opt.order.provinceId)) ||
                                  (opt.order.action === 'disband' &&
                                    opt.order.unitId &&
                                    takenDisbandUnitIds.has(opt.order.unitId));
                                return (
                                  <option key={opt.key} value={opt.key} disabled={Boolean(disabledOpt)}>
                                    {opt.order.label} — {opt.description}
                                    {disabledOpt ? ' (Assigned)' : ''}
                                  </option>
                                );
                              })}
                            </optgroup>
                          );
                        })}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          /* POWER ORDERS PHASE UI */
          <>
            <div className="p-2.5 bg-[#070B10] border border-slate-800/80 rounded text-[11px] text-slate-400 leading-relaxed">
              Partial orders default remaining units to Hold with no NMR. Issuing 0 orders at deadline triggers an NMR (24h grace; 3 accumulated NMRs pauses).
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onSelectNextUnordered}
                disabled={unorderedCount === 0}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium bg-[#070B10] hover:bg-[#15202E] disabled:opacity-45 disabled:hover:bg-[#070B10] text-sky-300 border border-slate-800 hover:border-sky-500/50 rounded transition-colors whitespace-nowrap"
                title="Jump to next unit without an order (Tab)"
              >
                <SkipForward className="w-3.5 h-3.5" />
                <span>
                  {unorderedCount > 0 ? `Next Unordered (${unorderedCount})` : 'All Ordered'}
                </span>
                <span className="font-mono text-[10px] text-slate-400">[Tab]</span>
              </button>

              {stagedOrderCount > 0 && (
                <button
                  type="button"
                  disabled={clearingAll || isPowerBlocked}
                  onClick={() => void handleClearAllOrdersClick()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-red-300 hover:text-red-200 bg-[#070B10] hover:bg-[#1A1216] border border-red-500/30 hover:border-red-500/60 rounded transition-colors whitespace-nowrap disabled:opacity-50"
                  title="Clear all staged orders for this turn"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear All ({stagedOrderCount})
                </button>
              )}
            </div>

            <div className={isFullscreen ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3' : 'space-y-3'}>
              {filteredFriendlyUnits.map((unit) => {
                const prov = provinceById.get(unit.provinceId);
                const validOpts = viewState.validOrdersByUnit[unit.id] ?? [];
                const currentOrder = viewState.friendlyOrders[unit.id];
                const isSelected = selectedUnitId === unit.id;
                const selectedKey = findSelectedOptionKey(unit.id);

                return (
                  <div
                    key={unit.id}
                    className={`p-3 rounded-md border transition-colors ${
                      isSelected
                        ? 'bg-[#121D2B] border-sky-500/70'
                        : 'bg-[#070B10] border-slate-800/80 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <button
                        type="button"
                        onClick={() => onSelectUnit(unit)}
                        className="text-left min-w-0 flex-1"
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <span className="uppercase">{unit.type}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-sky-300">{prov?.code}</span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {prov?.name} ({prov?.layer})
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectUnit(unit);
                            onFocusProvince(unit.provinceId);
                          }}
                          className="p-1.5 text-slate-400 hover:text-sky-300 border border-slate-800 rounded"
                          title="Focus Camera on Unit"
                        >
                          <Crosshair className="w-3.5 h-3.5" />
                        </button>
                        {currentOrder && (
                          <button
                            type="button"
                            disabled={isPowerBlocked}
                            onClick={() => void onClearOrder(unit.id)}
                            className="p-1.5 text-slate-400 hover:text-red-300 border border-slate-800 rounded disabled:opacity-40"
                            title="Clear Order"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <label className="block text-[11px] text-slate-400 mb-1">
                      Valid Orders ({validOpts.length})
                    </label>
                    <select
                      value={selectedKey}
                      disabled={busyKey === unit.id || isPowerBlocked}
                      onChange={(e) => void handleDropdownSelect(unit, e.target.value)}
                      onFocus={() => onSelectUnit(unit)}
                      className="w-full px-2.5 py-2 bg-[#0D141E] border border-slate-700/80 rounded text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500 disabled:opacity-50"
                    >
                      <option value="">-- Select Order --</option>
                      {(['hold', 'move', 'support', 'convoy', 'ping', 'bore'] as const).map((cat) => {
                        const groupOpts = validOpts.filter((o) => o.category === cat);
                        if (groupOpts.length === 0) return null;
                        return (
                          <optgroup key={cat} label={cat.toUpperCase()}>
                            {groupOpts.map((opt) => (
                              <option key={opt.key} value={opt.key}>
                                {opt.order.label} — {opt.description}
                              </option>
                            ))}
                          </optgroup>
                        );
                      })}
                    </select>

                    {(() => {
                      const pingOpt = validOpts.find((o) => o.category === 'ping');
                      const boreOpts = validOpts.filter((o) => o.category === 'bore');
                      if (!pingOpt && boreOpts.length === 0) return null;
                      return (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {pingOpt && (
                            <button
                              type="button"
                              disabled={busyKey === unit.id || isPowerBlocked}
                              onClick={() => void handleDropdownSelect(unit, pingOpt.key)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/40 rounded transition-colors disabled:opacity-40"
                            >
                              <Radar className="w-3 h-3" />
                              Ping [P]
                            </button>
                          )}
                          {boreOpts.length > 0 && onTriggerBoreMode && (
                            <button
                              type="button"
                              disabled={busyKey === unit.id || isPowerBlocked}
                              onClick={() => {
                                onSelectUnit(unit);
                                onTriggerBoreMode();
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 rounded transition-colors disabled:opacity-40"
                            >
                              <Pickaxe className="w-3 h-3" />
                              Bore / Fill [B]
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Footer Action */}
      <div className="p-3.5 border-t border-slate-800/80 shrink-0 space-y-2">
        {viewState.role === 'gm' ? (
          <>
            <div className="flex items-center gap-2">
              {isBuildPhase && (
                <button
                  type="button"
                  disabled={submitting || isViewingHistory}
                  onClick={handleResolveBuilds}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs rounded-md transition-colors whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Adjudicate Builds
                </button>
              )}
              <button
                type="button"
                disabled={submitting || isViewingHistory}
                onClick={handleAdjudicatorCheck}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs rounded-md transition-colors whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                Force Adjudicate Now
              </button>
            </div>
            {adjLog ? (
              <div className="p-2 bg-[#070B10] border border-slate-800 rounded text-[11px] font-mono text-slate-300 space-y-1 max-h-32 overflow-y-auto tactical-scroll">
                {adjLog.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-slate-400 text-center">
                {viewState.adjudicatorStatus.note}
              </div>
            )}
          </>
        ) : (
          <div className="space-y-2">
            <button
              type="button"
              disabled={
                submitting ||
                isPowerBlocked ||
                (isRetreatPhase && friendlyDislodged.length === 0) ||
                (isBuildPhase && viewState.adjustmentDelta === 0)
              }
              onClick={handleSubmit}
              className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 font-semibold text-xs rounded-md transition-colors whitespace-nowrap disabled:opacity-50 ${
                viewState.friendlySubmitted
                  ? 'bg-emerald-600/25 text-emerald-300 border border-emerald-500/50 hover:bg-emerald-600/35'
                  : 'bg-sky-500 hover:bg-sky-400 text-slate-950'
              }`}
            >
              {viewState.friendlySubmitted ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  {isBuildPhase
                    ? `Builds Locked (${stagedBuildCount}/${requiredBuildCount})`
                    : isRetreatPhase
                    ? `Retreats Locked (${stagedRetreatCount}/${friendlyDislodged.length})`
                    : `Orders Locked (${stagedOrderCount}/${friendlyUnits.length})`}
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  {isBuildPhase
                    ? `Lock Build Orders (${stagedBuildCount}/${requiredBuildCount})`
                    : isRetreatPhase
                    ? `Lock Retreats (${stagedRetreatCount}/${friendlyDislodged.length})`
                    : `Lock & Submit Turn (${stagedOrderCount}/${friendlyUnits.length})`}
                </>
              )}
            </button>
            {isSurvivingViewer && !isGameEnded && (
              <button
                type="button"
                disabled={isViewingHistory}
                onClick={() => void onToggleDrawVote()}
                className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap disabled:opacity-45 ${
                  viewState.friendlyDrawVoted
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 hover:bg-emerald-500/30'
                    : 'bg-[#070B10] text-slate-300 border-slate-700/80 hover:border-emerald-500/50 hover:text-emerald-200'
                }`}
              >
                <Handshake className="w-3.5 h-3.5" />
                {viewState.friendlyDrawVoted ? 'Draw Vote Cast' : 'Vote Unanimous Draw'} (
                {viewState.drawVotedPowerIds.length}/{viewState.survivingPowerIds.length})
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
