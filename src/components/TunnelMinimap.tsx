import { Crosshair, GitCommitVertical } from 'lucide-react';
import type { LayerId, PowerDef, TheatreProvinceView, TheatreViewState } from '../shared/types.ts';
import type { ProvinceClickModifiers } from './EuropaGlobe.tsx';

interface TunnelMinimapProps {
  viewState: TheatreViewState;
  selectedProvinceId: string | null;
  anchorProvinceId?: string | null;
  supportSourceProvinceId: string | null;
  highlightedTargetIds: Set<string>;
  embedded?: boolean;
  onSelectProvince: (provinceId: string, modifiers: ProvinceClickModifiers) => void;
  onHoverProvince: (province: TheatreProvinceView | null) => void;
  onFocusProvince: (provinceId: string) => void;
}

const TIERS: Array<{ id: LayerId; short: string; label: string; accent: string }> = [
  { id: 'surface', short: 'SURF', label: 'Surface', accent: 'text-sky-300' },
  { id: 'caves', short: 'CAVE', label: 'Ice Caves', accent: 'text-amber-300' },
  { id: 'ocean', short: 'OCEAN', label: 'Ocean', accent: 'text-cyan-300' },
];

export function TunnelMinimap({
  viewState,
  selectedProvinceId,
  anchorProvinceId = null,
  supportSourceProvinceId,
  highlightedTargetIds,
  embedded = false,
  onSelectProvince,
  onHoverProvince,
  onFocusProvince,
}: TunnelMinimapProps) {
  const effectiveProvinceId = selectedProvinceId ?? (embedded ? anchorProvinceId : null);
  if (!effectiveProvinceId) return null;

  const provById = new Map(viewState.provinces.map((pv) => [pv.province.id, pv]));
  const powerById = new Map<string, PowerDef>(viewState.powers.map((p) => [p.id, p]));
  const selectedPv = provById.get(effectiveProvinceId);
  if (!selectedPv) return null;

  // Collect vertical tunnel column starting from effectiveProvinceId
  const columnIds: string[] = [effectiveProvinceId];
  const visited = new Set<string>([effectiveProvinceId]);
  const queue: string[] = [effectiveProvinceId];

  while (queue.length > 0 && columnIds.length < 10) {
    const currId = queue.shift()!;
    const curr = provById.get(currId);
    if (!curr) continue;
    for (const tid of curr.province.tunnelsTo) {
      if (!visited.has(tid) && provById.has(tid)) {
        visited.add(tid);
        columnIds.push(tid);
        queue.push(tid);
      }
    }
  }

  const nodesByLayer: Record<LayerId, TheatreProvinceView[]> = {
    surface: [],
    caves: [],
    ocean: [],
  };

  for (const id of columnIds) {
    const pv = provById.get(id);
    if (pv) nodesByLayer[pv.province.layer].push(pv);
  }

  const hasTunnelUpper = viewState.map.tunnels.some(
    (t) =>
      visited.has(t.fromProvinceId) &&
      visited.has(t.toProvinceId) &&
      ((t.fromLayer === 'surface' && t.toLayer === 'caves') ||
        (t.fromLayer === 'caves' && t.toLayer === 'surface'))
  );

  const hasTunnelLower = viewState.map.tunnels.some(
    (t) =>
      visited.has(t.fromProvinceId) &&
      visited.has(t.toProvinceId) &&
      ((t.fromLayer === 'caves' && t.toLayer === 'ocean') ||
        (t.fromLayer === 'ocean' && t.toLayer === 'caves'))
  );

  const hasDirectSurfaceOcean = viewState.map.tunnels.some(
    (t) =>
      visited.has(t.fromProvinceId) &&
      visited.has(t.toProvinceId) &&
      ((t.fromLayer === 'surface' && t.toLayer === 'ocean') ||
        (t.fromLayer === 'ocean' && t.toLayer === 'surface'))
  );

  return (
    <section
      aria-label="Vertical Tunnel Schematic"
      className={
        embedded
          ? 'flex flex-col pt-2 border-t border-slate-800/80 select-none'
          : 'fixed left-4 bottom-4 z-20 hidden lg:flex flex-col w-72 bg-[#0D141E] border border-slate-800/90 rounded-lg p-2.5 shadow-2xl select-none'
      }
    >
      <div className="flex items-center justify-between mb-1.5 pb-1 border-b border-slate-800/80">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
          <GitCommitVertical className="w-3.5 h-3.5 text-amber-400" />
          Tunnel Column
        </span>
        <span className="font-mono text-[10px] text-slate-400 tabular-nums">
          {columnIds.length === 1 ? 'Isolated' : `${columnIds.length} Linked`}
        </span>
      </div>

      <div className="flex flex-col">
        {TIERS.map((tier, idx) => {
          const nodes = nodesByLayer[tier.id];
          const showConnectorBelow =
            (idx === 0 && (hasTunnelUpper || hasDirectSurfaceOcean)) ||
            (idx === 1 && (hasTunnelLower || hasDirectSurfaceOcean));

          return (
            <div key={tier.id} className="flex flex-col">
              <div className="flex items-stretch gap-1.5">
                <div className="w-11 shrink-0 flex items-center">
                  <span className={`font-mono text-[10px] font-semibold ${tier.accent}`}>
                    {tier.short}
                  </span>
                </div>

                <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                  {nodes.length === 0 ? (
                    <div className="h-6 rounded border border-dashed border-slate-800/70 bg-[#070B10]/60 flex items-center px-2 text-[10px] text-slate-600">
                      —
                    </div>
                  ) : (
                    nodes.map((pv) => {
                      const isSelected = pv.province.id === selectedProvinceId;
                      const isSupSource = pv.province.id === supportSourceProvinceId;
                      const isTarget = highlightedTargetIds.has(pv.province.id);
                      const unit = !pv.fogged ? pv.units[0] : undefined;
                      const power = unit ? powerById.get(unit.powerId) : undefined;

                      const cardBorder = isSelected
                        ? 'border-white bg-sky-500/15'
                        : isSupSource
                        ? 'border-emerald-400 bg-emerald-500/15'
                        : isTarget
                        ? 'border-amber-400/80 bg-amber-500/10 hover:bg-amber-500/20'
                        : 'border-slate-700/80 bg-[#070B10] hover:border-sky-400/60';

                      return (
                        <div
                          key={pv.province.id}
                          onMouseEnter={() => onHoverProvince(pv)}
                          onMouseLeave={() => onHoverProvince(null)}
                          onContextMenu={(e) => e.preventDefault()}
                          onMouseUp={(e) => {
                            if (e.button === 2) {
                              e.preventDefault();
                              onSelectProvince(pv.province.id, {
                                button: 2,
                                shiftKey: e.shiftKey,
                                ctrlKey: e.ctrlKey || e.metaKey,
                              });
                            }
                          }}
                          onClick={(e) =>
                            onSelectProvince(pv.province.id, {
                              button: 0,
                              shiftKey: e.shiftKey,
                              ctrlKey: e.ctrlKey || e.metaKey,
                            })
                          }
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectProvince(pv.province.id, {
                                button: 0,
                                shiftKey: e.shiftKey,
                                ctrlKey: e.ctrlKey || e.metaKey,
                              });
                            }
                          }}
                          className={`group h-6 flex items-center justify-between gap-1.5 px-2 rounded border cursor-pointer transition-colors ${cardBorder}`}
                        >
                          <div className="min-w-0 flex items-center gap-1.5">
                            <span className="font-mono text-[11px] font-semibold text-slate-100 shrink-0">
                              {pv.province.code}
                            </span>
                            {pv.fogged ? (
                              <span className="font-mono text-[10px] text-slate-500 shrink-0">
                                FOG
                              </span>
                            ) : unit && power ? (
                              <span
                                className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold shrink-0"
                                style={{ color: power.color }}
                              >
                                <span
                                  className="w-1.5 h-1.5 rounded-xs"
                                  style={{ backgroundColor: power.color }}
                                />
                                {power.code}·{unit.type[0].toUpperCase()}
                              </span>
                            ) : null}
                            <span className="text-[10px] text-slate-400 truncate">
                              {pv.province.name}
                            </span>
                          </div>

                          <button
                            type="button"
                            title="Pan camera smoothly to province"
                            onClick={(e) => {
                              e.stopPropagation();
                              onFocusProvince(pv.province.id);
                            }}
                            className="p-0.5 text-slate-500 hover:text-sky-300 rounded opacity-75 group-hover:opacity-100 shrink-0"
                          >
                            <Crosshair className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {idx < TIERS.length - 1 && (
                <div className="flex items-center h-1.5 pl-12">
                  {showConnectorBelow ? (
                    <div
                      className={`ml-5 w-0.5 h-full ${
                        idx === 0 ? 'bg-amber-400/80' : 'bg-cyan-400/80'
                      }`}
                    />
                  ) : (
                    <div className="ml-5 w-0.5 h-full bg-slate-800/40" />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
