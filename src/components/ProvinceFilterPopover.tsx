import { useMemo, useState } from 'react';
import { Eye, EyeOff, Search, X } from 'lucide-react';
import type { LayerId, TheatreProvinceView } from '../shared/types.ts';

interface ProvinceFilterPopoverProps {
  provinces: TheatreProvinceView[];
  hiddenProvinceIds: Set<string>;
  onToggleProvince: (provinceId: string) => void;
  onSetHiddenMany: (provinceIds: string[], hide: boolean) => void;
  onClose: () => void;
}

export function ProvinceFilterPopover({
  provinces,
  hiddenProvinceIds,
  onToggleProvince,
  onSetHiddenMany,
  onClose,
}: ProvinceFilterPopoverProps) {
  const [query, setQuery] = useState('');
  const [layerFilter, setLayerFilter] = useState<'all' | LayerId>('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return provinces.filter((pv) => {
      if (layerFilter !== 'all' && pv.province.layer !== layerFilter) return false;
      if (!q) return true;
      return (
        pv.province.name.toLowerCase().includes(q) ||
        pv.province.code.toLowerCase().includes(q)
      );
    });
  }, [provinces, query, layerFilter]);

  const foggedIds = useMemo(
    () => provinces.filter((p) => p.fogged).map((p) => p.province.id),
    [provinces]
  );

  return (
    <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-30 w-[min(560px,92vw)] bg-[#0D141E] border border-slate-700/80 rounded-lg shadow-2xl p-4">
      <div className="flex items-center justify-between gap-4 mb-3">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Province Visibility Filter
          </h3>
          <div className="text-[11px] text-slate-400 tabular-nums">
            {provinces.length - hiddenProvinceIds.size} of {provinces.length} provinces shown
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 text-slate-400 hover:text-slate-200 border border-slate-800 rounded"
          title="Close Filter"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Actions & Search */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by code or name..."
            className="w-full pl-8 pr-3 py-1.5 bg-[#070B10] border border-slate-700/80 rounded text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>

        <button
          type="button"
          onClick={() => onSetHiddenMany(provinces.map((p) => p.province.id), false)}
          className="px-2.5 py-1.5 text-xs bg-[#15202E] hover:bg-[#1C2B3D] text-slate-200 border border-slate-700/80 rounded whitespace-nowrap shrink-0"
        >
          Show All
        </button>
        {foggedIds.length > 0 && (
          <button
            type="button"
            onClick={() => onSetHiddenMany(foggedIds, true)}
            className="px-2.5 py-1.5 text-xs bg-[#15202E] hover:bg-[#1C2B3D] text-amber-300 border border-slate-700/80 rounded whitespace-nowrap shrink-0"
          >
            Hide Fogged
          </button>
        )}
      </div>

      {/* Layer tabs */}
      <div className="flex items-center gap-1 p-1 bg-[#070B10] border border-slate-800 rounded mb-3">
        {(['all', 'surface', 'caves', 'ocean'] as const).map((lid) => (
          <button
            key={lid}
            type="button"
            onClick={() => setLayerFilter(lid)}
            className={`flex-1 py-1 text-xs font-medium rounded capitalize transition-colors whitespace-nowrap ${
              layerFilter === lid
                ? 'bg-[#172231] text-sky-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {lid === 'all' ? 'All Layers' : lid}
          </button>
        ))}
      </div>

      {/* Province list */}
      <div className="max-h-56 overflow-y-auto tactical-scroll grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
        {filtered.map((pv) => {
          const isHidden = hiddenProvinceIds.has(pv.province.id);
          return (
            <button
              key={pv.province.id}
              type="button"
              onClick={() => onToggleProvince(pv.province.id)}
              className={`px-2.5 py-1.5 rounded border text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                isHidden
                  ? 'bg-[#070B10] border-slate-800/60 text-slate-500'
                  : 'bg-[#111924] border-slate-700/70 text-slate-200 hover:border-sky-500/60'
              }`}
            >
              <div className="min-w-0 truncate">
                <span className="font-mono text-sky-300 mr-1.5">{pv.province.code}</span>
                <span className="truncate">{pv.province.name}</span>
              </div>
              {isHidden ? (
                <EyeOff className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              ) : (
                <Eye className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
