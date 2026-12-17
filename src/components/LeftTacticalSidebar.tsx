import type { RefObject } from 'react';
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Compass,
  Globe2,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
} from 'lucide-react';
import { clamp } from '../shared/mapProjections.ts';
import type {
  CameraBasis,
  LayerId,
  Map2DProjectionMode,
  Order,
  PowerDef,
  ResolvedOrderRecord,
  ResolvedRetreatRecord,
  TheatreProvinceView,
  TheatreViewState,
} from '../shared/types.ts';
import type { LayerViewMode, ProvinceClickModifiers } from './EuropaGlobe.tsx';
import { LocalProjectionMap } from './LocalProjectionMap.tsx';
import { TunnelMinimap } from './TunnelMinimap.tsx';

export type LeftSidebarMode = 'hidden' | 'compact' | 'wide';
export type PrimaryViewMode = '3d' | '2d';

interface LeftTacticalSidebarProps {
  mode: LeftSidebarMode;
  onChangeMode: (mode: LeftSidebarMode) => void;
  primaryView: PrimaryViewMode;
  onSwapPrimaryView: () => void;
  projection2D: Map2DProjectionMode;
  onChangeProjection2D: (mode: Map2DProjectionMode) => void;
  globeInsetSlotRef: RefObject<HTMLDivElement | null>;
  viewState: TheatreViewState;
  cameraBasis: CameraBasis;
  onDragBasis: (nextBasis: CameraBasis) => void;
  equalEarthZoom: number;
  equalEarthPan: { x: number; y: number };
  onChangeEqualEarthZoom: (nextZoom: number) => void;
  onChangeEqualEarthPan: (nextPan: { x: number; y: number }) => void;
  layerMode: LayerViewMode;
  hoverDepthLayer: LayerId;
  showTunnels: boolean;
  hiddenProvinceIds: Set<string>;
  selectedProvinceId: string | null;
  fallbackTunnelProvinceId: string | null;
  selectedUnitId: string | null;
  supportSourceProvinceId: string | null;
  convoyArmyProvinceId?: string | null;
  hoveredProvince: TheatreProvinceView | null;
  externalHoveredProvinceId: string | null;
  highlightedTargetIds: Set<string>;
  previewOrder: Order | null;
  hideLiveOrders?: boolean;
  showPingAlerts?: boolean;
  pingRevealedProvinceIds?: string[];
  hoveredOrderLines?: string[];
  historicalOrders?: ResolvedOrderRecord[];
  historicalRetreats?: ResolvedRetreatRecord[];
  hasTimelineBar: boolean;
  dockCollapsed: boolean;
  onSelectProvince: (provinceId: string | null, modifiers: ProvinceClickModifiers) => void;
  onHoverProvince: (province: TheatreProvinceView | null) => void;
  onFocusProvince: (provinceId: string) => void;
}

const LAYER_LABELS: Record<LayerViewMode, string> = {
  all: 'All Layers',
  surface: 'Surface',
  caves: 'Ice Caves',
  ocean: 'Ocean',
};

const DEPTH_LABELS: Record<LayerId, string> = {
  surface: 'Surface',
  caves: 'Caves',
  ocean: 'Ocean',
};

export function LeftTacticalSidebar({
  mode,
  onChangeMode,
  primaryView,
  onSwapPrimaryView,
  projection2D,
  onChangeProjection2D,
  globeInsetSlotRef,
  viewState,
  cameraBasis,
  onDragBasis,
  equalEarthZoom,
  equalEarthPan,
  onChangeEqualEarthZoom,
  onChangeEqualEarthPan,
  layerMode,
  hoverDepthLayer,
  showTunnels,
  hiddenProvinceIds,
  selectedProvinceId,
  fallbackTunnelProvinceId,
  selectedUnitId,
  supportSourceProvinceId,
  convoyArmyProvinceId,
  hoveredProvince,
  externalHoveredProvinceId,
  highlightedTargetIds,
  previewOrder,
  hideLiveOrders = false,
  showPingAlerts = true,
  pingRevealedProvinceIds,
  hoveredOrderLines = [],
  historicalOrders,
  historicalRetreats,
  hasTimelineBar,
  dockCollapsed,
  onSelectProvince,
  onHoverProvince,
  onFocusProvince,
}: LeftTacticalSidebarProps) {
  const topClass = hasTimelineBar ? 'top-28' : 'top-20';
  const bottomClass = dockCollapsed ? 'bottom-4' : 'bottom-20';

  if (mode === 'hidden') {
    return (
      <div className={`fixed left-4 ${topClass} z-20 flex items-center gap-1.5`}>
        <button
          type="button"
          onClick={() => onChangeMode('compact')}
          className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#0D141E] border border-slate-700/80 rounded-lg text-xs font-medium text-slate-200 hover:border-sky-500/60 shadow-2xl whitespace-nowrap"
        >
          <ChevronRight className="w-3.5 h-3.5 text-sky-400" />
          {primaryView === '3d' ? (
            <Compass className="w-3.5 h-3.5 text-sky-400" />
          ) : (
            <Globe2 className="w-3.5 h-3.5 text-sky-400" />
          )}
          <span>{primaryView === '3d' ? 'Show 2D Map' : 'Show 3D Globe'}</span>
        </button>
      </div>
    );
  }

  const provById = new Map(viewState.provinces.map((pv) => [pv.province.id, pv]));
  const powerById = new Map<string, PowerDef>(viewState.powers.map((p) => [p.id, p]));
  const inspectPv =
    hoveredProvince ??
    (selectedProvinceId ? provById.get(selectedProvinceId) : undefined) ??
    (fallbackTunnelProvinceId ? provById.get(fallbackTunnelProvinceId) : undefined) ??
    viewState.provinces[0];

  const widthClass = mode === 'wide' ? 'w-[436px] max-w-[44vw]' : 'w-[340px] max-w-[36vw]';
  const effectiveHoveredId = externalHoveredProvinceId ?? hoveredProvince?.province.id ?? null;

  return (
    <aside
      aria-label="Local Tactical Map Sidebar"
      className={`fixed left-4 ${topClass} ${bottomClass} ${widthClass} z-20 hidden md:flex flex-col bg-[#0D141E] border border-slate-800/90 rounded-lg shadow-2xl overflow-hidden`}
    >
      {/* Header Bar */}
      <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0 bg-[#0A1018]">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100 whitespace-nowrap">
            {primaryView === '3d' ? (
              <Compass className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            ) : (
              <Globe2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            )}
            <span>
              {primaryView === '3d'
                ? projection2D === 'equal-earth'
                  ? '2D Equal Earth'
                  : '2D Local Chart (60°)'
                : '3D Globe Inset'}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 truncate">
            {LAYER_LABELS[layerMode]}
            {layerMode === 'all' ? ` · Focus: ${DEPTH_LABELS[hoverDepthLayer]}` : ''}
            {showTunnels ? ' · Tunnels' : ''}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title={
              primaryView === '3d'
                ? 'Swap 2D map to main screen'
                : 'Swap 3D globe back to main screen'
            }
            onClick={onSwapPrimaryView}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-sky-300 hover:text-white bg-[#070B10] border border-slate-800 hover:border-sky-500/60 rounded transition-colors whitespace-nowrap"
          >
            <ArrowLeftRight className="w-3 h-3" />
            <span>Swap</span>
          </button>
          <button
            type="button"
            title={mode === 'wide' ? 'Standard sidebar width' : 'Widen sidebar'}
            onClick={() => onChangeMode(mode === 'wide' ? 'compact' : 'wide')}
            className="p-1 text-slate-400 hover:text-slate-100 bg-[#070B10] border border-slate-800 rounded transition-colors"
          >
            {mode === 'wide' ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            title="Hide Sidebar"
            onClick={() => onChangeMode('hidden')}
            className="inline-flex items-center gap-0.5 px-2 py-1 text-[11px] font-medium text-slate-300 hover:text-white bg-[#070B10] border border-slate-800 hover:border-slate-700 rounded transition-colors whitespace-nowrap"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Hide</span>
          </button>
        </div>
      </div>

      {/* 2D Projection Mode Switcher Bar (shown in sidebar header when 2D map is docked in sidebar) */}
      {primaryView === '3d' && (
        <div className="px-2.5 py-1.5 border-b border-slate-800/70 bg-[#080D14] flex items-center justify-between gap-2 shrink-0">
          <div className="inline-flex items-center gap-0.5 p-0.5 bg-[#05080D] border border-slate-800 rounded">
            <button
              type="button"
              onClick={() => onChangeProjection2D('azimuthal')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                projection2D === 'azimuthal'
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Local (60°)
            </button>
            <button
              type="button"
              onClick={() => onChangeProjection2D('equal-earth')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                projection2D === 'equal-earth'
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Equal Earth
            </button>
          </div>

          {projection2D === 'equal-earth' ? (
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                title="Zoom out Equal Earth"
                onClick={() =>
                  onChangeEqualEarthZoom(clamp(Number((equalEarthZoom - 0.25).toFixed(2)), 1.0, 5.0))
                }
                className="p-0.5 text-slate-400 hover:text-slate-100 bg-[#05080D] border border-slate-800 rounded"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="font-mono text-[11px] text-slate-300 tabular-nums w-9 text-center">
                {equalEarthZoom.toFixed(1)}×
              </span>
              <button
                type="button"
                title="Zoom in Equal Earth"
                onClick={() =>
                  onChangeEqualEarthZoom(clamp(Number((equalEarthZoom + 0.25).toFixed(2)), 1.0, 5.0))
                }
                className="p-0.5 text-slate-400 hover:text-slate-100 bg-[#05080D] border border-slate-800 rounded"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <span className="text-[10px] font-mono text-slate-500 whitespace-nowrap shrink-0">
              3D Angle Synced
            </span>
          )}
        </div>
      )}

      {/* Fixed Top Map Frame (never scrolls or changes width on hover) */}
      <div className="p-2.5 pb-1.5 shrink-0">
        {primaryView === '3d' ? (
          <LocalProjectionMap
            viewState={viewState}
            projectionMode={projection2D}
            cameraBasis={cameraBasis}
            fovDeg={60}
            equalEarthZoom={equalEarthZoom}
            equalEarthPan={equalEarthPan}
            variant="inset"
            layerMode={layerMode}
            hoverDepthLayer={hoverDepthLayer}
            showTunnels={showTunnels}
            hiddenProvinceIds={hiddenProvinceIds}
            selectedProvinceId={selectedProvinceId}
            selectedUnitId={selectedUnitId}
            supportSourceProvinceId={supportSourceProvinceId}
            convoyArmyProvinceId={convoyArmyProvinceId}
            hoveredProvinceId={effectiveHoveredId}
            highlightedTargetIds={highlightedTargetIds}
            previewOrder={previewOrder}
            hideLiveOrders={hideLiveOrders}
            showPingAlerts={showPingAlerts}
            pingRevealedProvinceIds={pingRevealedProvinceIds}
            historicalOrders={historicalOrders}
            historicalRetreats={historicalRetreats}
            onDragBasis={onDragBasis}
            onChangeEqualEarthZoom={onChangeEqualEarthZoom}
            onChangeEqualEarthPan={onChangeEqualEarthPan}
            onSelectProvince={onSelectProvince}
            onHoverProvince={onHoverProvince}
          />
        ) : (
          <div
            ref={globeInsetSlotRef}
            className="w-full aspect-square rounded-lg border border-slate-800/90 bg-[#04070B]"
            aria-label="3D Globe Inset Slot"
          />
        )}
      </div>

      {/* Stable Scrollable Telemetry + Condensed Vertical Tunnel Column */}
      <div className="flex-1 min-h-0 overflow-y-auto tactical-scroll px-2.5 pb-2.5 space-y-2">
        {inspectPv && (
          <div className="bg-[#070B10] border border-slate-800/90 rounded-lg p-2 text-[11px] space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono text-xs font-semibold text-sky-300 shrink-0">
                  {inspectPv.province.code}
                </span>
                <span className="text-slate-100 font-semibold truncate">
                  {inspectPv.province.name}
                </span>
              </div>
              <span className="text-slate-400 capitalize whitespace-nowrap shrink-0">
                {inspectPv.province.layer} · {inspectPv.province.terrain.replace('-', ' ')}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 text-slate-400">
              <span className="truncate">
                {inspectPv.province.isSupplyCenter ? 'Supply Center' : 'Standard Sector'}
                {inspectPv.province.tunnelsTo.length > 0
                  ? ` · ${inspectPv.province.tunnelsTo.length} Tunnel(s)`
                  : ''}
                {' · '}
                <span className={inspectPv.fogged ? 'text-slate-500' : 'text-emerald-300/90'}>
                  {inspectPv.fogged ? 'Fog' : 'Clear'}
                </span>
              </span>
              {!inspectPv.fogged && inspectPv.units.length > 0 && (
                <span className="font-mono text-slate-200 shrink-0">
                  {inspectPv.units
                    .map(
                      (u) =>
                        `${powerById.get(u.powerId)?.code ?? u.powerId} ${u.type[0].toUpperCase()}`
                    )
                    .join(', ')}
                </span>
              )}
            </div>

            {hoveredOrderLines.length > 0 && (
              <div className="pt-1 border-t border-slate-800/70 space-y-0.5 font-mono text-[11px] text-amber-300">
                {hoveredOrderLines.map((line, i) => (
                  <div key={i} className="truncate" title={line}>
                    Order: {line}
                  </div>
                ))}
              </div>
            )}

            {/* Reserved constant-height preview row to eliminate hover layout jitter */}
            <div className="h-4 flex items-center font-mono truncate">
              {previewOrder && !hideLiveOrders ? (
                <span className="text-sky-300 truncate">Preview: {previewOrder.label}</span>
              ) : (
                <span className="text-slate-600 truncate">
                  {projection2D === 'equal-earth' && primaryView === '3d'
                    ? 'Drag pan · Wheel zoom · Ctrl+Click syncs'
                    : 'Drag rotate · Ctrl+Click pan camera'}
                </span>
              )}
            </div>
          </div>
        )}

        <TunnelMinimap
          viewState={viewState}
          selectedProvinceId={selectedProvinceId}
          anchorProvinceId={fallbackTunnelProvinceId}
          supportSourceProvinceId={supportSourceProvinceId}
          highlightedTargetIds={highlightedTargetIds}
          embedded
          onSelectProvince={onSelectProvince}
          onHoverProvince={onHoverProvince}
          onFocusProvince={onFocusProvince}
        />
      </div>
    </aside>
  );
}
