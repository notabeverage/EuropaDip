import { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Layers,
  Radio,
  X,
} from 'lucide-react';
import type { TimelineSnapshotView } from '../shared/types.ts';

export type TimelineDisplayMode = 'orders' | 'result';

interface TimelineBarProps {
  timeline: TimelineSnapshotView[];
  liveTurnLabel: string;
  livePhase: string;
  selectedSnapshotId: string | null;
  timelineMode: TimelineDisplayMode;
  onSelectSnapshot: (snapshotId: string | null) => void;
  onChangeMode: (mode: TimelineDisplayMode) => void;
}

export function TimelineBar({
  timeline,
  liveTurnLabel,
  livePhase,
  selectedSnapshotId,
  timelineMode,
  onSelectSnapshot,
  onChangeMode,
}: TimelineBarProps) {
  const [showLog, setShowLog] = useState(false);

  if (timeline.length === 0) return null;

  const selectedIndex = selectedSnapshotId
    ? timeline.findIndex((s) => s.id === selectedSnapshotId)
    : -1;
  const activeSnapshot = selectedIndex >= 0 ? timeline[selectedIndex] : null;
  const latestSnapshot = timeline[timeline.length - 1];
  const logSnapshot = activeSnapshot ?? latestSnapshot;

  const handlePrev = () => {
    if (selectedIndex === -1) {
      onSelectSnapshot(timeline[timeline.length - 1].id);
    } else if (selectedIndex > 0) {
      onSelectSnapshot(timeline[selectedIndex - 1].id);
    }
  };

  const handleNext = () => {
    if (selectedIndex === -1) return;
    if (selectedIndex < timeline.length - 1) {
      onSelectSnapshot(timeline[selectedIndex + 1].id);
    } else {
      onSelectSnapshot(null);
    }
  };

  const canGoPrev = selectedIndex === -1 ? timeline.length > 0 : selectedIndex > 0;
  const canGoNext = selectedIndex !== -1;

  return (
    <div className="fixed top-16 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center max-w-[calc(100vw-2rem)]">
      <div className="bg-[#0D141E] border border-slate-700/80 rounded-lg px-2.5 py-1.5 shadow-2xl flex items-center gap-2 overflow-x-auto max-w-full">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400 pl-1 whitespace-nowrap shrink-0">
          <Clock className="w-3.5 h-3.5 text-sky-400" />
          <span className="hidden sm:inline">Timeline</span>
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={!canGoPrev}
            onClick={handlePrev}
            title="Previous Turn Snapshot"
            className="p-1 text-slate-300 hover:text-white disabled:opacity-35 bg-[#070B10] border border-slate-800 rounded transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          <select
            aria-label="Turn Timeline Selector"
            value={selectedSnapshotId ?? '__live__'}
            onChange={(e) => {
              const val = e.target.value;
              onSelectSnapshot(val === '__live__' ? null : val);
            }}
            className="px-2 py-1 bg-[#070B10] border border-slate-800 rounded text-[11px] font-mono text-slate-100 focus:outline-none focus:border-sky-500 max-w-[230px]"
          >
            {timeline.map((snap) => (
              <option key={snap.id} value={snap.id}>
                #{snap.turnIndex} · {snap.turnLabel} ({snap.phase})
              </option>
            ))}
            <option value="__live__">
              LIVE · {liveTurnLabel} ({livePhase})
            </option>
          </select>

          <button
            type="button"
            disabled={!canGoNext}
            onClick={handleNext}
            title="Next Turn Snapshot"
            className="p-1 text-slate-300 hover:text-white disabled:opacity-35 bg-[#070B10] border border-slate-800 rounded transition-colors"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {activeSnapshot && (
          <>
            <div className="h-5 w-px bg-slate-800 shrink-0" />
            <div className="flex items-center gap-1 p-0.5 bg-[#070B10] border border-slate-800 rounded shrink-0">
              <button
                type="button"
                onClick={() => onChangeMode('orders')}
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  timelineMode === 'orders'
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="View pre-resolution positions with visible orders"
              >
                <Eye className="w-3 h-3" />
                Orders
              </button>
              <button
                type="button"
                onClick={() => onChangeMode('result')}
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  timelineMode === 'result'
                    ? 'bg-emerald-400 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="View post-resolution map without move arrows (includes post-move Ping reveals)"
              >
                <Layers className="w-3 h-3" />
                Clean Result
              </button>
            </div>
          </>
        )}

        <div className="h-5 w-px bg-slate-800 shrink-0" />

        <button
          type="button"
          onClick={() => setShowLog((s) => !s)}
          className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
            showLog
              ? 'bg-[#15202E] text-sky-300 border-sky-500/50'
              : 'bg-[#070B10] text-slate-300 border-slate-800 hover:border-slate-700'
          }`}
        >
          <FileText className="w-3 h-3" />
          Turn Log
        </button>

        {activeSnapshot && (
          <button
            type="button"
            onClick={() => onSelectSnapshot(null)}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Radio className="w-3 h-3" />
            Live
          </button>
        )}
      </div>

      {/* FoW-Filtered Resolution Log Popover */}
      {showLog && logSnapshot && (
        <div className="mt-2 w-[min(560px,92vw)] max-h-72 bg-[#0D141E] border border-slate-700/90 rounded-lg shadow-2xl flex flex-col overflow-hidden">
          <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-slate-100">
              #{logSnapshot.turnIndex} · {logSnapshot.turnLabel} ({logSnapshot.phase}) Resolution Log
            </span>
            <button
              type="button"
              onClick={() => setShowLog(false)}
              className="p-1 text-slate-400 hover:text-slate-200 rounded"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 overflow-y-auto tactical-scroll font-mono text-[11px] text-slate-300 space-y-1">
            {logSnapshot.resolutionLog.map((line, idx) => (
              <div
                key={idx}
                className={
                  line.includes('DISLODGED') || line.includes('CIVIL DISORDER') || line.includes('NMR')
                    ? 'text-amber-300'
                    : line.includes('bounced') || line.includes('cut') || line.includes('FAILED')
                    ? 'text-red-300'
                    : idx === 0
                    ? 'text-sky-300 font-semibold'
                    : 'text-slate-300'
                }
              >
                {line}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
