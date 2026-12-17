import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  GitBranch,
  Handshake,
  HelpCircle,
  Layers,
  LogOut,
  Minus,
  Pause,
  Plus,
  RotateCcw,
  Shield,
} from 'lucide-react';
import {
  EuropaGlobe,
  type LayerViewMode,
  type ProvinceClickModifiers,
} from './components/EuropaGlobe.tsx';
import {
  LeftTacticalSidebar,
  type LeftSidebarMode,
  type PrimaryViewMode,
} from './components/LeftTacticalSidebar.tsx';
import { LocalProjectionMap } from './components/LocalProjectionMap.tsx';
import { LobbyScreen } from './components/LobbyScreen.tsx';
import { MapAuthoringModal } from './components/MapAuthoringModal.tsx';
import { OrderDrawer, type DrawerMode } from './components/OrderDrawer.tsx';
import { TimelineBar, type TimelineDisplayMode } from './components/TimelineBar.tsx';
import { buildRoomMap } from './shared/europaMap.ts';
import {
  buildConsistentCameraBasis,
  clamp,
  clampPolarDir,
  DEFAULT_CAMERA_DIR,
  normalizeVec3,
  projectVec3EqualEarthNorm,
  slerpVec3,
} from './shared/mapProjections.ts';
import type {
  BuildOrder,
  CameraBasis,
  GamePhase,
  LayerId,
  Map2DProjectionMode,
  Order,
  RetreatOrder,
  RoomCredentialsPayload,
  TheatreProvinceView,
  TheatreViewState,
  UnitState,
  ValidOrderOption,
  Vec3Tuple,
} from './shared/types.ts';

const DEPTH_ORDER: LayerId[] = ['surface', 'caves', 'ocean'];

const DEPTH_LABELS: Record<LayerId, string> = {
  surface: 'Surface',
  caves: 'Caves',
  ocean: 'Ocean',
};

const DEFAULT_CAMERA_BASIS = buildConsistentCameraBasis(DEFAULT_CAMERA_DIR);
const EMPTY_HIDDEN_PROVINCES = new Set<string>();

function formatDeadlineCountdown(
  deadlineIso: string | null,
  inGrace: boolean,
  paused: boolean,
  winnerPowerId: string | null,
  drawConcluded: boolean,
  nowMs: number
): string | null {
  if (winnerPowerId) return 'Victory';
  if (drawConcluded) return 'Draw';
  if (paused) return 'Paused';
  if (!deadlineIso) return null;
  const remainingMs = Math.max(0, new Date(deadlineIso).getTime() - nowMs);
  const totalSec = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const prefix = inGrace ? 'Grace ' : '';
  if (days > 0) return `${prefix}${days}d ${hours}h`;
  if (hours > 0) return `${prefix}${hours}h ${mins}m`;
  return `${prefix}${mins}m ${secs}s`;
}

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [viewState, setViewState] = useState<TheatreViewState | null>(null);
  const [createdCredentials, setCreatedCredentials] = useState<RoomCredentialsPayload | null>(null);
  const [activePasscode, setActivePasscode] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [layerMode, setLayerMode] = useState<LayerViewMode>('all');
  const [hoverDepthLayer, setHoverDepthLayer] = useState<LayerId>('surface');
  const [showTunnels, setShowTunnels] = useState(true);
  const [showPingAlerts, setShowPingAlerts] = useState(true);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [leftSidebarMode, setLeftSidebarMode] = useState<LeftSidebarMode>('compact');
  const [orderDrawerMode, setOrderDrawerMode] = useState<DrawerMode>('docked');
  const [windowSize, setWindowSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [primaryView, setPrimaryView] = useState<PrimaryViewMode>('3d');
  const [projection2D, setProjection2D] = useState<Map2DProjectionMode>('azimuthal');
  const [main2DFovDeg, setMain2DFovDeg] = useState(105);
  const [equalEarthZoom, setEqualEarthZoom] = useState(1.5);
  const [equalEarthPan, setEqualEarthPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const equalEarthPanRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const [selectedProvinceId, setSelectedProvinceId] = useState<string | null>(null);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [supportSourceProvinceId, setSupportSourceProvinceId] = useState<string | null>(null);
  const [convoyArmyProvinceId, setConvoyArmyProvinceId] = useState<string | null>(null);
  const [convoyPickArmyActive, setConvoyPickArmyActive] = useState(false);
  const [forceConvoyMove, setForceConvoyMove] = useState(false);
  const [borePickTargetActive, setBorePickTargetActive] = useState(false);
  const [hoveredProvince, setHoveredProvince] = useState<TheatreProvinceView | null>(null);
  const [minimapHoveredProvinceId, setMinimapHoveredProvinceId] = useState<string | null>(null);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [ambiguousOptions, setAmbiguousOptions] = useState<ValidOrderOption[] | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showMapGuide, setShowMapGuide] = useState(false);
  const [showPasscodeQuickSwitch, setShowPasscodeQuickSwitch] = useState(false);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [timelineMode, setTimelineMode] = useState<TimelineDisplayMode>('orders');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [cameraResetTrigger, setCameraResetTrigger] = useState(0);
  const [cameraBasis, setCameraBasis] = useState<CameraBasis>(DEFAULT_CAMERA_BASIS);
  const cameraBasisRef = useRef<CameraBasis>(DEFAULT_CAMERA_BASIS);
  const [externalGlobeCamDir, setExternalGlobeCamDir] = useState<{
    dir: Vec3Tuple;
    seq: number;
    instant?: boolean;
  } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const globeInsetSlotRef = useRef<HTMLDivElement | null>(null);
  const [globeInsetRect, setGlobeInsetRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const copyText = useCallback(
    async (key: string, text: string, toastText: string) => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        setCopiedKey(key);
        showToast(toastText);
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 2000);
      } catch {
        showToast('Could not copy to clipboard.');
      }
    },
    [showToast]
  );

  // Connect WebSocket for live Fog-of-War-filtered updates
  useEffect(() => {
    if (!token) {
      wsRef.current?.close();
      wsRef.current = null;
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'auth', token }));
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data) as { type?: string; payload?: TheatreViewState };
        if (msg.type === 'state:update' && msg.payload) {
          setViewState(msg.payload);
        }
      } catch {
        // Ignore non-JSON frames
      }
    });

    return () => {
      ws.close();
    };
  }, [token]);

  const syncViewToProvinceLayer = useCallback(
    (provinceId: string) => {
      if (!viewState) return;
      const pv = viewState.provinces.find((p) => p.province.id === provinceId);
      if (!pv) return;
      const targetLayer = pv.province.layer;
      if (layerMode === 'all') {
        setHoverDepthLayer(targetLayer);
      } else if (layerMode !== targetLayer) {
        setLayerMode(targetLayer);
        setHoverDepthLayer(targetLayer);
      }
    },
    [viewState, layerMode]
  );

  const cancelPanAnimation = useCallback(() => {
    if (panRafRef.current !== null) {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
  }, []);

  useEffect(() => () => cancelPanAnimation(), [cancelPanAnimation]);

  useEffect(() => {
    const onResize = () => {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!token || !viewState) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [token, viewState]);

  const panCameraToDirection = useCallback(
    (rawTarget: Vec3Tuple, syncEqualEarth = true) => {
      cancelPanAnimation();
      const targetDir = clampPolarDir(normalizeVec3(rawTarget));
      const startDir = cameraBasisRef.current.dir;
      const startEePan = equalEarthPanRef.current;
      const targetEePan = syncEqualEarth
        ? projectVec3EqualEarthNorm(rawTarget)
        : startEePan;

      const dot =
        startDir.x * targetDir.x + startDir.y * targetDir.y + startDir.z * targetDir.z;
      const panDist = Math.hypot(targetEePan.x - startEePan.x, targetEePan.y - startEePan.y);

      if (dot > 0.9999 && panDist < 1e-4) {
        const nextBasis = buildConsistentCameraBasis(targetDir, cameraBasisRef.current.east);
        cameraBasisRef.current = nextBasis;
        setCameraBasis(nextBasis);
        setExternalGlobeCamDir((prev) => ({
          dir: targetDir,
          seq: (prev?.seq ?? 0) + 1,
          instant: true,
        }));
        return;
      }

      const startTime = performance.now();
      const durationMs = 280;

      const step = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / durationMs);
        const eased = 1 - Math.pow(1 - rawT, 3);
        const nextDir = rawT >= 1 ? targetDir : clampPolarDir(slerpVec3(startDir, targetDir, eased));
        const nextBasis = buildConsistentCameraBasis(nextDir, cameraBasisRef.current.east);
        cameraBasisRef.current = nextBasis;
        setCameraBasis(nextBasis);
        setExternalGlobeCamDir((prev) => ({
          dir: nextDir,
          seq: (prev?.seq ?? 0) + 1,
          instant: true,
        }));

        if (syncEqualEarth) {
          const nextPan =
            rawT >= 1
              ? targetEePan
              : {
                  x: startEePan.x + (targetEePan.x - startEePan.x) * eased,
                  y: startEePan.y + (targetEePan.y - startEePan.y) * eased,
                };
          equalEarthPanRef.current = nextPan;
          setEqualEarthPan(nextPan);
        }

        if (rawT < 1) {
          panRafRef.current = requestAnimationFrame(step);
        } else {
          panRafRef.current = null;
        }
      };

      panRafRef.current = requestAnimationFrame(step);
    },
    [cancelPanAnimation]
  );

  const handleDragBasis = useCallback(
    (nextBasis: CameraBasis) => {
      cancelPanAnimation();
      cameraBasisRef.current = nextBasis;
      setCameraBasis(nextBasis);
      setExternalGlobeCamDir((prev) => ({
        dir: nextBasis.dir,
        seq: (prev?.seq ?? 0) + 1,
        instant: true,
      }));
    },
    [cancelPanAnimation]
  );

  const handleGlobeCameraBasisChange = useCallback(
    (nextBasis: CameraBasis) => {
      cancelPanAnimation();
      cameraBasisRef.current = nextBasis;
      setCameraBasis(nextBasis);
    },
    [cancelPanAnimation]
  );

  const handleChangeEqualEarthPan = useCallback(
    (nextPan: { x: number; y: number }) => {
      cancelPanAnimation();
      equalEarthPanRef.current = nextPan;
      setEqualEarthPan(nextPan);
    },
    [cancelPanAnimation]
  );

  const handleResetView = useCallback(() => {
    setCameraResetTrigger((c) => c + 1);
    if (primaryView === '2d') {
      setMain2DFovDeg(105);
      panCameraToDirection(DEFAULT_CAMERA_DIR, false);
    }
    if (projection2D === 'equal-earth') {
      setEqualEarthZoom(1.5);
      equalEarthPanRef.current = { x: 0, y: 0 };
      setEqualEarthPan({ x: 0, y: 0 });
    }
  }, [primaryView, projection2D, panCameraToDirection]);

  useEffect(() => {
    if (!token || !viewState || primaryView !== '2d' || leftSidebarMode === 'hidden') {
      setGlobeInsetRect(null);
      return;
    }
    const slot = globeInsetSlotRef.current;
    if (!slot) return;

    const measure = () => {
      const r = slot.getBoundingClientRect();
      if (r.width >= 40 && r.height >= 40) {
        setGlobeInsetRect({
          top: Math.round(r.top),
          left: Math.round(r.left),
          width: Math.round(r.width),
          height: Math.round(r.height),
        });
      }
    };

    measure();
    const rafId = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    window.addEventListener('resize', measure);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [token, viewState, primaryView, leftSidebarMode, dockCollapsed]);

  const handleFocusProvince = useCallback(
    (provinceId: string) => {
      syncViewToProvinceLayer(provinceId);
      const pv = viewState?.provinces.find((p) => p.province.id === provinceId);
      if (pv) {
        panCameraToDirection(pv.province.centroid);
      }
    },
    [syncViewToProvinceLayer, viewState, panCameraToDirection]
  );

  const handleSwapPrimaryView = useCallback(() => {
    setPrimaryView((prev) => (prev === '3d' ? '2d' : '3d'));
  }, []);

  const selectNextUnorderedUnit = useCallback(() => {
    if (!viewState || viewState.role !== 'power') return;

    if (viewState.phase === 'Build') {
      const reqCount = Math.abs(viewState.adjustmentDelta);
      if (reqCount === 0) {
        showToast('No build or disband adjustments required this turn.');
        return;
      }
      for (let i = 0; i < reqCount; i++) {
        const slotKey = `slot-${i}`;
        if (!viewState.friendlyBuildOrders[slotKey]) {
          if (viewState.adjustmentDelta < 0) {
            const takenUnitIds = new Set(
              Object.values(viewState.friendlyBuildOrders)
                .map((o) => o.unitId)
                .filter(Boolean)
            );
            const candidate = viewState.units.find(
              (u) => u.powerId === viewState.viewerPowerId && !takenUnitIds.has(u.id)
            );
            if (candidate) {
              setSelectedUnitId(candidate.id);
              setSelectedProvinceId(candidate.provinceId);
              handleFocusProvince(candidate.provinceId);
            }
          } else {
            const takenProvs = new Set(
              Object.values(viewState.friendlyBuildOrders)
                .map((o) => o.provinceId)
                .filter(Boolean)
            );
            const buildOpt = viewState.validBuildOptions.find(
              (o) =>
                o.order.action === 'build' &&
                o.order.provinceId &&
                !takenProvs.has(o.order.provinceId)
            );
            if (buildOpt?.order.provinceId) {
              setSelectedProvinceId(buildOpt.order.provinceId);
              handleFocusProvince(buildOpt.order.provinceId);
            }
          }
          showToast(`Build slot #${i + 1} awaits selection in the Order Drawer.`);
          return;
        }
      }
      showToast('All build adjustments have been staged.');
      return;
    }

    if (viewState.phase === 'Retreat') {
      const friendlyDislodged = viewState.dislodgedUnits.filter(
        (d) => d.unit.powerId === viewState.viewerPowerId
      );
      if (friendlyDislodged.length === 0) {
        showToast('No friendly dislodged units require retreat orders.');
        return;
      }
      const unordered = friendlyDislodged.filter(
        (d) => !viewState.friendlyRetreatOrders[d.unit.id]
      );
      if (unordered.length === 0) {
        showToast('All dislodged units have retreat orders.');
        return;
      }
      let nextDislodged = unordered[0];
      if (selectedUnitId) {
        const curIdx = friendlyDislodged.findIndex((d) => d.unit.id === selectedUnitId);
        if (curIdx >= 0) {
          for (let offset = 1; offset <= friendlyDislodged.length; offset++) {
            const cand = friendlyDislodged[(curIdx + offset) % friendlyDislodged.length];
            if (!viewState.friendlyRetreatOrders[cand.unit.id]) {
              nextDislodged = cand;
              break;
            }
          }
        }
      }
      setSelectedUnitId(nextDislodged.unit.id);
      setSelectedProvinceId(nextDislodged.dislodgedFromProvinceId);
      handleFocusProvince(nextDislodged.dislodgedFromProvinceId);
      const pv = viewState.provinces.find(
        (p) => p.province.id === nextDislodged.dislodgedFromProvinceId
      );
      showToast(
        `Selected dislodged ${nextDislodged.unit.type.toUpperCase()} · ${
          pv?.province.code ?? nextDislodged.dislodgedFromProvinceId
        } (${unordered.length} remaining)`
      );
      return;
    }

    if (viewState.phase !== 'Orders') return;

    const friendlyUnits = viewState.units.filter((u) => u.powerId === viewState.viewerPowerId);
    if (friendlyUnits.length === 0) return;

    const unorderedUnits = friendlyUnits.filter((u) => !viewState.friendlyOrders[u.id]);
    if (unorderedUnits.length === 0) {
      showToast('All units have staged orders.');
      return;
    }

    let nextUnit = unorderedUnits[0];
    if (selectedUnitId) {
      const curIdx = friendlyUnits.findIndex((u) => u.id === selectedUnitId);
      if (curIdx >= 0) {
        for (let offset = 1; offset <= friendlyUnits.length; offset++) {
          const candidate = friendlyUnits[(curIdx + offset) % friendlyUnits.length];
          if (!viewState.friendlyOrders[candidate.id]) {
            nextUnit = candidate;
            break;
          }
        }
      }
    }

    setSelectedUnitId(nextUnit.id);
    setSelectedProvinceId(nextUnit.provinceId);
    setSupportSourceProvinceId(null);
    setConvoyArmyProvinceId(null);
    setConvoyPickArmyActive(false);
    setForceConvoyMove(false);
    setBorePickTargetActive(false);
    setAmbiguousOptions(null);
    handleFocusProvince(nextUnit.provinceId);

    const pv = viewState.provinces.find((p) => p.province.id === nextUnit.provinceId);
    showToast(
      `Selected ${nextUnit.type.toUpperCase()} · ${pv?.province.code ?? nextUnit.provinceId} (${unorderedUnits.length} unordered)`
    );
  }, [viewState, selectedUnitId, handleFocusProvince, showToast]);

  // Global tactical keyboard shortcuts (A/D depth loop, 1-4 layers, Tab cycling, C convoy, Esc cancel, ? legend)
  useEffect(() => {
    if (!token || !viewState) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setShiftHeld(true);
      }

      const tag = (document.activeElement?.tagName ?? '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '1') {
        e.preventDefault();
        setLayerMode('all');
        showToast('Layer View: All Layers');
      } else if (e.key === '2') {
        e.preventDefault();
        setLayerMode('surface');
        setHoverDepthLayer('surface');
        showToast('Layer View: Surface');
      } else if (e.key === '3') {
        e.preventDefault();
        setLayerMode('caves');
        setHoverDepthLayer('caves');
        showToast('Layer View: Ice Caves');
      } else if (e.key === '4') {
        e.preventDefault();
        setLayerMode('ocean');
        setHoverDepthLayer('ocean');
        showToast('Layer View: Ocean');
      } else if (e.key === 'Tab') {
        if (viewState.role !== 'power') return;
        e.preventDefault();
        selectNextUnorderedUnit();
      } else if (e.key === 'd' || e.key === 'D') {
        if (layerMode !== 'all') return;
        e.preventDefault();
        setHoverDepthLayer((prev) => {
          const idx = DEPTH_ORDER.indexOf(prev);
          const next = DEPTH_ORDER[(idx + 1) % DEPTH_ORDER.length];
          showToast(`Hover depth: ${DEPTH_LABELS[next]}`);
          return next;
        });
      } else if (e.key === 'a' || e.key === 'A') {
        if (layerMode !== 'all') return;
        e.preventDefault();
        setHoverDepthLayer((prev) => {
          const idx = DEPTH_ORDER.indexOf(prev);
          const next = DEPTH_ORDER[(idx - 1 + DEPTH_ORDER.length) % DEPTH_ORDER.length];
          showToast(`Hover depth: ${DEPTH_LABELS[next]}`);
          return next;
        });
      } else if (e.key === 'c' || e.key === 'C') {
        if (viewState.role !== 'power' || viewState.phase !== 'Orders' || !selectedUnitId) return;
        const unit = viewState.units.find((u) => u.id === selectedUnitId);
        if (!unit) return;
        e.preventDefault();
        const opts = viewState.validOrdersByUnit[selectedUnitId] ?? [];

        if (unit.type === 'army') {
          const hasConvoyMoves = opts.some((o) => o.category === 'move' && o.order.viaConvoy);
          if (!hasConvoyMoves) {
            showToast('No friendly or visible convoy routes available for this army.');
            return;
          }
          setSupportSourceProvinceId(null);
          setConvoyArmyProvinceId(null);
          setConvoyPickArmyActive(false);
          setForceConvoyMove((prev) => {
            const next = !prev;
            showToast(
              next
                ? 'Convoy Move mode active — left-click destination to move via convoy'
                : 'Convoy Move mode off.'
            );
            return next;
          });
        } else {
          // Cruiser or Submarine carrier convoy shortcut
          const convoyOpts = opts.filter((o) => o.category === 'convoy');
          if (convoyOpts.length === 0) {
            showToast('No convoyable armies connected to this carrier.');
            return;
          }
          setSupportSourceProvinceId(null);
          setForceConvoyMove(false);

          if (convoyArmyProvinceId || convoyPickArmyActive) {
            setConvoyArmyProvinceId(null);
            setConvoyPickArmyActive(false);
            showToast('Convoy targeting cancelled.');
            return;
          }

          // If cursor hovers a convoyable army, lock onto it directly; otherwise pick army first
          const hoveredMatch =
            hoveredProvince &&
            convoyOpts.some((o) => o.order.auxiliaryProvinceId === hoveredProvince.province.id);
          if (hoveredMatch && hoveredProvince) {
            setConvoyArmyProvinceId(hoveredProvince.province.id);
            setConvoyPickArmyActive(false);
            showToast(
              `Convoying ${hoveredProvince.province.code} — left-click destination`
            );
          } else {
            setConvoyPickArmyActive(true);
            showToast('Convoy Mode — left-click army to convoy, then left-click destination');
          }
        }
      } else if (e.key === 'p' || e.key === 'P') {
        if (
          viewState.role !== 'power' ||
          viewState.phase !== 'Orders' ||
          !selectedUnitId ||
          viewState.paused ||
          viewState.winnerPowerId ||
          viewState.drawConcluded
        ) {
          return;
        }
        const opts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
        const pingOpt = opts.find((o) => o.category === 'ping');
        e.preventDefault();
        if (!pingOpt) {
          showToast('Only Submarines in Ocean provinces (not flooded caverns) can Ping.');
          return;
        }
        void stageOrder(pingOpt.order);
        showToast(`Staged ${pingOpt.order.label} (reveals 1-hop radius & Caves directly above unit)`);
      } else if (e.key === 'b' || e.key === 'B') {
        if (
          viewState.role !== 'power' ||
          viewState.phase !== 'Orders' ||
          !selectedUnitId ||
          viewState.paused ||
          viewState.winnerPowerId ||
          viewState.drawConcluded
        ) {
          return;
        }
        const opts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
        const boreOpts = opts.filter((o) => o.category === 'bore');
        e.preventDefault();
        if (boreOpts.length === 0) {
          showToast('Only Cruisers above overlapping Ice Caves can Bore or Fill tunnels.');
          return;
        }
        setSupportSourceProvinceId(null);
        setConvoyArmyProvinceId(null);
        setConvoyPickArmyActive(false);
        setForceConvoyMove(false);
        setBorePickTargetActive((prev) => {
          const next = !prev;
          showToast(
            next
              ? 'Bore / Fill Mode active — choose an intersecting Ice Cave below'
              : 'Bore / Fill Mode cancelled.'
          );
          return next;
        });
      } else if (e.key === 'Escape') {
        if (ambiguousOptions) {
          setAmbiguousOptions(null);
        } else if (borePickTargetActive) {
          setBorePickTargetActive(false);
          showToast('Bore / Fill targeting cancelled.');
        } else if (supportSourceProvinceId) {
          setSupportSourceProvinceId(null);
          showToast('Support targeting cancelled.');
        } else if (convoyArmyProvinceId || convoyPickArmyActive || forceConvoyMove) {
          setConvoyArmyProvinceId(null);
          setConvoyPickArmyActive(false);
          setForceConvoyMove(false);
          showToast('Convoy targeting cancelled.');
        } else if (selectedProvinceId || selectedUnitId) {
          setSelectedProvinceId(null);
          setSelectedUnitId(null);
        }
      } else if (e.key === '?') {
        setShowShortcuts((s) => !s);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(false);
    };

    const onBlur = () => setShiftHeld(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    token,
    viewState,
    layerMode,
    ambiguousOptions,
    borePickTargetActive,
    supportSourceProvinceId,
    convoyArmyProvinceId,
    convoyPickArmyActive,
    forceConvoyMove,
    hoveredProvince,
    selectedProvinceId,
    selectedUnitId,
    selectNextUnorderedUnit,
    showToast,
  ]);

  const handleAuthenticated = useCallback(
    (newToken: string, initialView: TheatreViewState, passcode?: string) => {
      cancelPanAnimation();
      setToken(newToken);
      setViewState(initialView);
      if (passcode !== undefined) {
        setActivePasscode(passcode);
      }
      setSelectedProvinceId(null);
      setSelectedUnitId(null);
      setSupportSourceProvinceId(null);
      setConvoyArmyProvinceId(null);
      setConvoyPickArmyActive(false);
      setForceConvoyMove(false);
      setBorePickTargetActive(false);
      setAmbiguousOptions(null);
      setShowPasscodeQuickSwitch(false);
      setSelectedSnapshotId(null);
      setTimelineMode('orders');
      setPrimaryView('3d');
      setProjection2D('azimuthal');
      setMain2DFovDeg(105);
      setEqualEarthZoom(1.5);
      equalEarthPanRef.current = { x: 0, y: 0 };
      setEqualEarthPan({ x: 0, y: 0 });
      cameraBasisRef.current = DEFAULT_CAMERA_BASIS;
      setCameraBasis(DEFAULT_CAMERA_BASIS);
      setExternalGlobeCamDir(null);
    },
    [cancelPanAnimation]
  );

  const handleLeaveRoom = useCallback(() => {
    cancelPanAnimation();
    setToken(null);
    setViewState(null);
    setActivePasscode(null);
    setSelectedProvinceId(null);
    setSelectedUnitId(null);
    setSupportSourceProvinceId(null);
    setConvoyArmyProvinceId(null);
    setConvoyPickArmyActive(false);
    setForceConvoyMove(false);
    setBorePickTargetActive(false);
    setAmbiguousOptions(null);
    setSelectedSnapshotId(null);
    setPrimaryView('3d');
    setProjection2D('azimuthal');
    setMain2DFovDeg(105);
    setEqualEarthZoom(1.5);
    equalEarthPanRef.current = { x: 0, y: 0 };
    setEqualEarthPan({ x: 0, y: 0 });
    cameraBasisRef.current = DEFAULT_CAMERA_BASIS;
    setCameraBasis(DEFAULT_CAMERA_BASIS);
    setExternalGlobeCamDir(null);
  }, [cancelPanAnimation]);

  const handleQuickSwitchPasscode = useCallback(
    async (roomCode: string, passcode: string) => {
      try {
        const res = await fetch('/api/rooms/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode, passcode }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Could not switch view.');
          return;
        }
        handleAuthenticated(data.token, data.view, passcode);
      } catch {
        showToast('Network error while switching power.');
      }
    },
    [handleAuthenticated, showToast]
  );

  const stageOrder = useCallback(
    async (order: Order) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/orders`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ order }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Order rejected.');
          return;
        }
        setViewState(data);
        setSelectedProvinceId(null);
        setSelectedUnitId(null);
        setSupportSourceProvinceId(null);
        setConvoyArmyProvinceId(null);
        setConvoyPickArmyActive(false);
        setForceConvoyMove(false);
        setBorePickTargetActive(false);
        setAmbiguousOptions(null);
      } catch {
        showToast('Network error while staging order.');
      }
    },
    [token, viewState, showToast]
  );

  const clearOrder = useCallback(
    async (unitId: string) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/orders/${unitId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Failed to clear order.');
          return;
        }
        setViewState(data);
      } catch {
        showToast('Network error while clearing order.');
      }
    },
    [token, viewState, showToast]
  );

  const clearAllOrders = useCallback(async () => {
    if (!token || !viewState) return;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/orders`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Failed to clear all orders.');
        return;
      }
      setViewState(data);
      showToast('Cleared all staged orders.');
    } catch {
      showToast('Network error while clearing orders.');
    }
  }, [token, viewState, showToast]);

  const stageRetreatOrder = useCallback(
    async (retreatOrder: RetreatOrder) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/retreats`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ retreatOrder }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Retreat order rejected.');
          return;
        }
        setViewState(data);
        setSelectedProvinceId(null);
        setSelectedUnitId(null);
      } catch {
        showToast('Network error while staging retreat order.');
      }
    },
    [token, viewState, showToast]
  );

  const clearRetreatOrder = useCallback(
    async (unitId: string) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/retreats/${unitId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Failed to clear retreat order.');
          return;
        }
        setViewState(data);
      } catch {
        showToast('Network error while clearing retreat order.');
      }
    },
    [token, viewState, showToast]
  );

  const clearAllRetreatOrders = useCallback(async () => {
    if (!token || !viewState) return;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/retreats`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Failed to clear retreat orders.');
        return;
      }
      setViewState(data);
      showToast('Cleared all staged retreat orders.');
    } catch {
      showToast('Network error while clearing retreat orders.');
    }
  }, [token, viewState, showToast]);

  const stageBuildOrder = useCallback(
    async (slotKey: string, buildOrder: BuildOrder) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/builds`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ slotKey, buildOrder }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Build order rejected.');
          return;
        }
        setViewState(data);
        showToast(`Staged ${buildOrder.label}`);
      } catch {
        showToast('Network error while staging build order.');
      }
    },
    [token, viewState, showToast]
  );

  const clearBuildOrder = useCallback(
    async (slotKey: string) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/builds/${slotKey}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Failed to clear build order.');
          return;
        }
        setViewState(data);
      } catch {
        showToast('Network error while clearing build order.');
      }
    },
    [token, viewState, showToast]
  );

  const clearAllBuildOrders = useCallback(async () => {
    if (!token || !viewState) return;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/builds`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Failed to clear all build orders.');
        return;
      }
      setViewState(data);
      showToast('Cleared all staged build orders.');
    } catch {
      showToast('Network error while clearing build orders.');
    }
  }, [token, viewState, showToast]);

  const setRoomPhase = useCallback(
    async (phase: GamePhase) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/phase`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ phase }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Failed to switch phase.');
          return;
        }
        setViewState(data);
        setSelectedProvinceId(null);
        setSelectedUnitId(null);
        setSupportSourceProvinceId(null);
        setConvoyArmyProvinceId(null);
        setConvoyPickArmyActive(false);
        setForceConvoyMove(false);
        showToast(`Room switched to ${phase} Phase.`);
      } catch {
        showToast('Network error while switching phase.');
      }
    },
    [token, viewState, showToast]
  );

  const adjustTestSupply = useCallback(
    async (powerId: string, delta: 1 | -1) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/test-adjustment`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ powerId, delta }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Failed to adjust supply count.');
          return;
        }
        setViewState(data);
      } catch {
        showToast('Network error while adjusting supply.');
      }
    },
    [token, viewState, showToast]
  );

  const resolveBuilds = useCallback(async () => {
    if (!token || !viewState) return;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/resolve-builds`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Failed to apply builds.');
        return;
      }
      setViewState(data);
      showToast('Staged builds applied — returned to Orders Phase.');
    } catch {
      showToast('Network error while resolving builds.');
    }
  }, [token, viewState, showToast]);

  const submitOrders = useCallback(async () => {
    if (!token || !viewState) return;
    const prevTimelineLen = viewState.timeline.length;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as TheatreViewState & { error?: string };
      if (!res.ok) {
        showToast(data.error || 'Submission failed.');
        return;
      }
      setViewState(data);
      if (data.timeline.length > prevTimelineLen) {
        showToast(`Turn resolved — advancing to ${data.turnLabel} (${data.phase}). Inspect history on Timeline.`);
      } else {
        showToast('Turn orders locked and submitted.');
      }
    } catch {
      showToast('Network error while submitting orders.');
    }
  }, [token, viewState, showToast]);

  const testAdjudicator = useCallback(async (): Promise<string[]> => {
    if (!token || !viewState) return ['Not authenticated.'];
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/adjudicate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) return [data.error || 'Adjudicator error.'];
      if (data.view) setViewState(data.view);
      showToast('Turn adjudicated.');
      return data.resolutionLog ?? ['Turn adjudicated.'];
    } catch {
      return ['Network error invoking adjudicator.'];
    }
  }, [token, viewState, showToast]);

  const gmDemoRandomize = useCallback(async (): Promise<string[]> => {
    if (!token || !viewState) return ['Not authenticated.'];
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/gm/demo-random`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Demo randomize failed.');
        return [data.error || 'Demo randomize failed.'];
      }
      if (data.view) setViewState(data.view);
      showToast(`Demo randomized & resolved ${viewState.phase} phase.`);
      return data.resolutionLog ?? ['Demo orders locked and adjudicated.'];
    } catch {
      return ['Network error running demo randomizer.'];
    }
  }, [token, viewState, showToast]);

  const gmTakeoverPower = useCallback(
    async (powerId: string) => {
      if (!token || !viewState) return;
      try {
        const res = await fetch(`/api/rooms/${viewState.roomCode}/gm/takeover`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ powerId }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Takeover failed.');
          return;
        }
        setViewState(data);
        showToast(`Player takeover active for ${powerId.toUpperCase()} (Civil Disorder cleared).`);
      } catch {
        showToast('Network error during GM takeover.');
      }
    },
    [token, viewState, showToast]
  );

  const gmTogglePause = useCallback(async () => {
    if (!token || !viewState) return;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/gm/pause`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ paused: !viewState.paused }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Failed to update pause state.');
        return;
      }
      setViewState(data);
      showToast(data.paused ? 'Game timers paused.' : 'Game resumed — turn deadline reset.');
    } catch {
      showToast('Network error toggling pause state.');
    }
  }, [token, viewState, showToast]);

  const toggleDrawVote = useCallback(async () => {
    if (!token || !viewState) return;
    try {
      const res = await fetch(`/api/rooms/${viewState.roomCode}/draw-vote`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as TheatreViewState & { error?: string };
      if (!res.ok) {
        showToast(data.error || 'Failed to toggle draw vote.');
        return;
      }
      setViewState(data);
      if (data.drawConcluded) {
        showToast('Unanimous Draw reached — operation concluded.');
      } else {
        showToast(data.friendlyDrawVoted ? 'Unanimous Draw vote cast.' : 'Draw vote withdrawn.');
      }
    } catch {
      showToast('Network error toggling draw vote.');
    }
  }, [token, viewState, showToast]);

  const triggerBoreMode = useCallback(() => {
    if (!viewState || viewState.role !== 'power' || viewState.phase !== 'Orders' || !selectedUnitId) {
      return;
    }
    const opts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
    if (!opts.some((o) => o.category === 'bore')) {
      showToast('Selected unit has no intersecting Ice Caves to Bore or Fill.');
      return;
    }
    setSupportSourceProvinceId(null);
    setConvoyArmyProvinceId(null);
    setConvoyPickArmyActive(false);
    setForceConvoyMove(false);
    setBorePickTargetActive((prev) => !prev);
  }, [viewState, selectedUnitId, showToast]);

  // Highlight valid targets: Orders mode OR Retreat mode
  const highlightedTargetIds = useMemo(() => {
    const ids = new Set<string>();
    if (!viewState || !selectedUnitId || viewState.role !== 'power' || selectedSnapshotId) {
      return ids;
    }

    if (viewState.phase === 'Retreat') {
      const opts = viewState.validRetreatOrdersByUnit[selectedUnitId] ?? [];
      for (const opt of opts) {
        if (opt.category === 'retreat' && opt.order.targetProvinceId) {
          ids.add(opt.order.targetProvinceId);
        }
      }
      return ids;
    }

    if (viewState.phase !== 'Orders') {
      return ids;
    }
    const opts = viewState.validOrdersByUnit[selectedUnitId] ?? [];

    if (supportSourceProvinceId) {
      for (const opt of opts) {
        if (
          opt.category === 'support' &&
          opt.order.auxiliaryProvinceId === supportSourceProvinceId &&
          opt.order.targetProvinceId
        ) {
          ids.add(opt.order.targetProvinceId);
        }
      }
      return ids;
    }

    if (convoyArmyProvinceId) {
      for (const opt of opts) {
        if (
          opt.category === 'convoy' &&
          opt.order.auxiliaryProvinceId === convoyArmyProvinceId &&
          opt.order.targetProvinceId
        ) {
          ids.add(opt.order.targetProvinceId);
        }
      }
      return ids;
    }

    if (convoyPickArmyActive) {
      for (const opt of opts) {
        if (opt.category === 'convoy' && opt.order.auxiliaryProvinceId) {
          ids.add(opt.order.auxiliaryProvinceId);
        }
      }
      return ids;
    }

    if (borePickTargetActive) {
      for (const opt of opts) {
        if (opt.category === 'bore' && opt.order.targetProvinceId) {
          ids.add(opt.order.targetProvinceId);
        }
      }
      return ids;
    }

    if (forceConvoyMove || shiftHeld) {
      for (const opt of opts) {
        if (opt.category === 'move' && opt.order.viaConvoy && opt.order.targetProvinceId) {
          ids.add(opt.order.targetProvinceId);
        }
      }
      return ids;
    }

    for (const opt of opts) {
      if (opt.category === 'move' && opt.order.targetProvinceId) {
        ids.add(opt.order.targetProvinceId);
      }
    }
    return ids;
  }, [
    viewState,
    selectedUnitId,
    selectedSnapshotId,
    supportSourceProvinceId,
    convoyArmyProvinceId,
    convoyPickArmyActive,
    borePickTargetActive,
    forceConvoyMove,
    shiftHeld,
  ]);

  // Ghost preview order while hovering a valid target, support destination, convoy destination, or bore target
  const previewOrder = useMemo<Order | null>(() => {
    if (
      !viewState ||
      viewState.role !== 'power' ||
      viewState.phase !== 'Orders' ||
      !selectedUnitId ||
      !hoveredProvince
    ) {
      return null;
    }
    const opts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
    const hoverId = hoveredProvince.province.id;

    if (supportSourceProvinceId) {
      const supMatch = opts.find(
        (o) =>
          o.category === 'support' &&
          o.order.auxiliaryProvinceId === supportSourceProvinceId &&
          o.order.targetProvinceId === hoverId
      );
      return supMatch?.order ?? null;
    }

    if (convoyArmyProvinceId) {
      const convMatch = opts.find(
        (o) =>
          o.category === 'convoy' &&
          o.order.auxiliaryProvinceId === convoyArmyProvinceId &&
          o.order.targetProvinceId === hoverId
      );
      return convMatch?.order ?? null;
    }

    if (borePickTargetActive) {
      const boreMatch = opts.find(
        (o) => o.category === 'bore' && o.order.targetProvinceId === hoverId
      );
      return boreMatch?.order ?? null;
    }

    const selectedUnit = viewState.units.find((u) => u.id === selectedUnitId);
    if (selectedUnit && selectedUnit.provinceId === hoverId) {
      const holdOpt = opts.find((o) => o.category === 'hold');
      return holdOpt?.order ?? null;
    }

    const directMove = opts.find(
      (o) => o.category === 'move' && o.order.targetProvinceId === hoverId && !o.order.viaConvoy
    );
    const convoyMove = opts.find(
      (o) => o.category === 'move' && o.order.targetProvinceId === hoverId && o.order.viaConvoy
    );
    if ((shiftHeld || forceConvoyMove) && convoyMove) return convoyMove.order;
    return directMove?.order ?? convoyMove?.order ?? null;
  }, [
    viewState,
    selectedUnitId,
    hoveredProvince,
    supportSourceProvinceId,
    convoyArmyProvinceId,
    borePickTargetActive,
    forceConvoyMove,
    shiftHeld,
  ]);

  // Mouse-driven ordering:
  // - Left-click selects province; second left-click on same unit stages Hold
  // - Left-click destination auto-detects Move / Convoy (Shift+Left-click or C forces Convoy)
  // - Right-click stages Support source; final Left-click stages Support Move / Support Hold
  // - Shift+Right-click (or C on carrier) picks Army to Convoy; final Left-click stages Convoy
  const handleSelectProvince = useCallback(
    (provinceId: string | null, modifiers: ProvinceClickModifiers = { button: 0, shiftKey: false }) => {
      if (provinceId && modifiers.button === 0 && modifiers.ctrlKey) {
        const targetPv = viewState?.provinces.find((p) => p.province.id === provinceId);
        if (targetPv) {
          panCameraToDirection(targetPv.province.centroid);
        }
        return;
      }

      if (!provinceId) {
        setSelectedProvinceId(null);
        setSelectedUnitId(null);
        setSupportSourceProvinceId(null);
        setConvoyArmyProvinceId(null);
        setConvoyPickArmyActive(false);
        setForceConvoyMove(false);
        setAmbiguousOptions(null);
        return;
      }
      if (!viewState) return;
      const pv = viewState.provinces.find((p) => p.province.id === provinceId);
      if (!pv) return;

      // RIGHT-CLICK: Support OR (with Shift) Carrier Convoy targeting when a friendly unit is selected
      if (modifiers.button === 2) {
        if (viewState.role !== 'power' || viewState.phase !== 'Orders' || !selectedUnitId) return;
        const allOpts = viewState.validOrdersByUnit[selectedUnitId] ?? [];

        if (modifiers.shiftKey) {
          const canConvoyHere = allOpts.some(
            (o) => o.category === 'convoy' && o.order.auxiliaryProvinceId === provinceId
          );
          if (canConvoyHere) {
            setSupportSourceProvinceId(null);
            setForceConvoyMove(false);
            setConvoyPickArmyActive(false);
            setConvoyArmyProvinceId(provinceId);
            setAmbiguousOptions(null);
            showToast(`Convoying ${pv.province.code} — left-click destination`);
          } else {
            showToast(`${pv.province.code} has no convoyable army connected to this carrier.`);
          }
          return;
        }

        const canSupportHere = allOpts.some(
          (o) => o.category === 'support' && o.order.auxiliaryProvinceId === provinceId
        );
        if (canSupportHere) {
          setConvoyArmyProvinceId(null);
          setConvoyPickArmyActive(false);
          setForceConvoyMove(false);
          setSupportSourceProvinceId(provinceId);
          setAmbiguousOptions(null);
          showToast(
            `Supporting ${pv.province.code} — left-click destination (or ${pv.province.code} to Support Hold)`
          );
        } else {
          showToast(`${pv.province.code} has no supportable unit within reach.`);
        }
        return;
      }

      // LEFT-CLICK: Complete support targeting if active
      if (
        viewState.role === 'power' &&
        viewState.phase === 'Orders' &&
        selectedUnitId &&
        supportSourceProvinceId
      ) {
        const allOpts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
        const supOpt = allOpts.find(
          (o) =>
            o.category === 'support' &&
            o.order.auxiliaryProvinceId === supportSourceProvinceId &&
            o.order.targetProvinceId === provinceId
        );
        setSupportSourceProvinceId(null);
        if (supOpt) {
          void stageOrder(supOpt.order);
          showToast(`Staged ${supOpt.order.label}`);
        } else {
          showToast('Cancelled support targeting.');
        }
        return;
      }

      // LEFT-CLICK: Pick convoyed Army when carrier Convoy mode (C) is awaiting army selection
      if (
        viewState.role === 'power' &&
        viewState.phase === 'Orders' &&
        selectedUnitId &&
        convoyPickArmyActive
      ) {
        const allOpts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
        const canConvoyHere = allOpts.some(
          (o) => o.category === 'convoy' && o.order.auxiliaryProvinceId === provinceId
        );
        setConvoyPickArmyActive(false);
        if (canConvoyHere) {
          setConvoyArmyProvinceId(provinceId);
          showToast(`Convoying ${pv.province.code} — left-click destination`);
        } else {
          showToast('Cancelled convoy targeting.');
        }
        return;
      }

      // LEFT-CLICK: Complete carrier Convoy destination when convoyArmyProvinceId is active
      if (
        viewState.role === 'power' &&
        viewState.phase === 'Orders' &&
        selectedUnitId &&
        convoyArmyProvinceId
      ) {
        const allOpts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
        const convOpt = allOpts.find(
          (o) =>
            o.category === 'convoy' &&
            o.order.auxiliaryProvinceId === convoyArmyProvinceId &&
            o.order.targetProvinceId === provinceId
        );
        setConvoyArmyProvinceId(null);
        if (convOpt) {
          void stageOrder(convOpt.order);
          showToast(`Staged ${convOpt.order.label}`);
        } else {
          showToast('Cancelled convoy targeting.');
        }
        return;
      }

      // LEFT-CLICK: Complete Bore / Fill targeting if active
      if (
        viewState.role === 'power' &&
        viewState.phase === 'Orders' &&
        selectedUnitId &&
        borePickTargetActive
      ) {
        const allOpts = viewState.validOrdersByUnit[selectedUnitId] ?? [];
        const boreOpt = allOpts.find(
          (o) => o.category === 'bore' && o.order.targetProvinceId === provinceId
        );
        setBorePickTargetActive(false);
        if (boreOpt) {
          void stageOrder(boreOpt.order);
          showToast(`Staged ${boreOpt.order.label}`);
        } else {
          showToast('Cancelled Bore / Fill targeting.');
        }
        return;
      }

      // LEFT-CLICK: Direct order staging for already-selected friendly unit during Orders phase
      if (viewState.role === 'power' && viewState.phase === 'Orders' && selectedUnitId) {
        const selectedUnit = viewState.units.find((u) => u.id === selectedUnitId);
        const allOpts = viewState.validOrdersByUnit[selectedUnitId] ?? [];

        // Second click on same space stages Hold
        if (selectedUnit && selectedUnit.provinceId === provinceId) {
          const holdOpt = allOpts.find((o) => o.category === 'hold');
          if (holdOpt) {
            void stageOrder(holdOpt.order);
            showToast(`Staged ${holdOpt.order.label}`);
          }
          setAmbiguousOptions(null);
          return;
        }

        const directMove = allOpts.find(
          (o) =>
            o.category === 'move' && o.order.targetProvinceId === provinceId && !o.order.viaConvoy
        );
        const convoyMove = allOpts.find(
          (o) =>
            o.category === 'move' && o.order.targetProvinceId === provinceId && o.order.viaConvoy
        );

        if ((modifiers.shiftKey || forceConvoyMove) && convoyMove) {
          void stageOrder(convoyMove.order);
          showToast(`Staged ${convoyMove.order.label}`);
          return;
        }

        if (directMove) {
          void stageOrder(directMove.order);
          showToast(`Staged ${directMove.order.label}`);
          return;
        }

        if (convoyMove) {
          void stageOrder(convoyMove.order);
          showToast(`Staged ${convoyMove.order.label}`);
          return;
        }
      }

      // Historical view: inspect provinces only, block order staging
      if (selectedSnapshotId) {
        setSelectedProvinceId(provinceId);
        setSelectedUnitId(pv.units[0]?.id ?? null);
        return;
      }

      // RETREAT PHASE: Click dislodged unit or click retreat destination / disband
      if (viewState.role === 'power' && viewState.phase === 'Retreat') {
        if (selectedUnitId) {
          const dislodged = viewState.dislodgedUnits.find(
            (d) => d.unit.id === selectedUnitId && d.unit.powerId === viewState.viewerPowerId
          );
          const opts = viewState.validRetreatOrdersByUnit[selectedUnitId] ?? [];
          if (dislodged && dislodged.dislodgedFromProvinceId === provinceId) {
            const disbandOpt = opts.find((o) => o.category === 'disband');
            if (disbandOpt) {
              void stageRetreatOrder(disbandOpt.order);
              showToast(`Staged ${disbandOpt.order.label}`);
            }
            return;
          }
          const retreatOpt = opts.find(
            (o) => o.category === 'retreat' && o.order.targetProvinceId === provinceId
          );
          if (retreatOpt) {
            void stageRetreatOrder(retreatOpt.order);
            showToast(`Staged ${retreatOpt.order.label}`);
            return;
          }
        }

        const friendlyDislodgedHere = viewState.dislodgedUnits.find(
          (d) =>
            d.dislodgedFromProvinceId === provinceId &&
            d.unit.powerId === viewState.viewerPowerId
        );
        setSelectedProvinceId(provinceId);
        setSelectedUnitId(friendlyDislodgedHere ? friendlyDislodgedHere.unit.id : null);
        return;
      }

      // Otherwise select province & any friendly unit inside it
      setAmbiguousOptions(null);
      setSupportSourceProvinceId(null);
      setConvoyArmyProvinceId(null);
      setConvoyPickArmyActive(false);
      setForceConvoyMove(false);
      setBorePickTargetActive(false);
      setSelectedProvinceId(provinceId);
      const friendlyUnitHere =
        viewState.role === 'power'
          ? pv.units.find((u) => u.powerId === viewState.viewerPowerId)
          : pv.units[0];
      if (friendlyUnitHere) {
        setSelectedUnitId(friendlyUnitHere.id);
      } else {
        setSelectedUnitId(null);
      }
    },
    [
      viewState,
      selectedSnapshotId,
      selectedUnitId,
      supportSourceProvinceId,
      convoyPickArmyActive,
      convoyArmyProvinceId,
      borePickTargetActive,
      forceConvoyMove,
      stageOrder,
      stageRetreatOrder,
      panCameraToDirection,
      showToast,
    ]
  );

  const handleSelectUnitFromDrawer = useCallback(
    (unit: UnitState) => {
      setSelectedUnitId(unit.id);
      setSelectedProvinceId(unit.provinceId);
      setSupportSourceProvinceId(null);
      setConvoyArmyProvinceId(null);
      setConvoyPickArmyActive(false);
      setForceConvoyMove(false);
      setBorePickTargetActive(false);
      setAmbiguousOptions(null);
      syncViewToProvinceLayer(unit.provinceId);
    },
    [syncViewToProvinceLayer]
  );

  const fallbackTunnelProvinceId = useMemo(() => {
    if (!viewState) return null;
    const firstFriendlyUnit = viewState.viewerPowerId
      ? viewState.units.find((u) => u.powerId === viewState.viewerPowerId)
      : viewState.units[0];
    if (firstFriendlyUnit) return firstFriendlyUnit.provinceId;
    const firstOwned = viewState.viewerPowerId
      ? viewState.provinces.find(
          (p) => p.ownerPowerId === viewState.viewerPowerId && p.province.isSupplyCenter
        )
      : undefined;
    if (firstOwned) return firstOwned.province.id;
    return (
      viewState.provinces.find((p) => p.province.layer === 'surface')?.province.id ??
      viewState.provinces[0]?.province.id ??
      null
    );
  }, [viewState]);

  // Keep these memoized. Panning re-renders App on every pointer move, and EuropaGlobe rebuilds
  // its units, borders and label textures whenever viewState changes identity.
  const activeSnapshot = useMemo(
    () =>
      selectedSnapshotId
        ? viewState?.timeline.find((s) => s.id === selectedSnapshotId) ?? null
        : null,
    [viewState, selectedSnapshotId]
  );
  const displayedViewState = useMemo<TheatreViewState | null>(() => {
    if (!viewState || !activeSnapshot) return viewState;
    const snapTunnels =
      timelineMode === 'orders' ? activeSnapshot.preTunnels : activeSnapshot.postTunnels;
    return {
      ...viewState,
      year: activeSnapshot.year,
      season: activeSnapshot.season,
      phase: activeSnapshot.phase,
      turnLabel: activeSnapshot.turnLabel,
      map: snapTunnels ? buildRoomMap(snapTunnels) : viewState.map,
      provinces:
        timelineMode === 'orders' ? activeSnapshot.preProvinces : activeSnapshot.postProvinces,
      units: timelineMode === 'orders' ? activeSnapshot.preUnits : activeSnapshot.postUnits,
      dislodgedUnits: [],
      pingRevealedProvinceIds:
        timelineMode === 'result' ? activeSnapshot.pingRevealedProvinceIds ?? [] : [],
    };
  }, [viewState, activeSnapshot, timelineMode]);

  const activePingRevealedIds = displayedViewState?.pingRevealedProvinceIds ?? [];

  const getVisibleOrderStringsForProvince = useCallback(
    (pv: TheatreProvinceView | null): string[] => {
      if (!pv || !displayedViewState || pv.fogged) return [];
      const provId = pv.province.id;
      const lines: string[] = [];

      if (activeSnapshot) {
        if (timelineMode === 'orders') {
          const unitIdsHere = new Set(pv.units.map((u) => u.id));
          for (const rec of activeSnapshot.visibleOrders) {
            if (unitIdsHere.has(rec.order.unitId)) {
              const statusSuffix =
                rec.status && rec.status !== 'succeeded' ? ` [${rec.status.toUpperCase()}]` : '';
              lines.push(`${rec.order.label}${statusSuffix}`);
            }
          }
          for (const rRec of activeSnapshot.visibleRetreats) {
            if (rRec.originProvinceId === provId) {
              const statusSuffix =
                rRec.status !== 'succeeded' ? ` [${rRec.status.toUpperCase()}]` : '';
              lines.push(`${rRec.order.label}${statusSuffix}`);
            }
          }
        }
        return lines;
      }

      const unitIdsHere = new Set(pv.units.map((u) => u.id));
      const dislodgedIdsHere = new Set(
        displayedViewState.dislodgedUnits
          .filter((d) => d.dislodgedFromProvinceId === provId)
          .map((d) => d.unit.id)
      );

      if (displayedViewState.role === 'gm') {
        for (const sheet of Object.values(displayedViewState.allOrdersByPower ?? {})) {
          for (const ord of Object.values(sheet)) {
            if (unitIdsHere.has(ord.unitId)) lines.push(ord.label);
          }
        }
        for (const sheet of Object.values(displayedViewState.allRetreatOrdersByPower ?? {})) {
          for (const rOrd of Object.values(sheet)) {
            if (dislodgedIdsHere.has(rOrd.unitId)) lines.push(rOrd.label);
          }
        }
        for (const sheet of Object.values(displayedViewState.allBuildOrdersByPower ?? {})) {
          for (const bOrd of Object.values(sheet)) {
            if (bOrd.provinceId === provId || (bOrd.unitId && unitIdsHere.has(bOrd.unitId))) {
              lines.push(bOrd.label);
            }
          }
        }
      } else {
        for (const ord of Object.values(displayedViewState.friendlyOrders)) {
          if (unitIdsHere.has(ord.unitId)) lines.push(ord.label);
        }
        for (const rOrd of Object.values(displayedViewState.friendlyRetreatOrders)) {
          if (dislodgedIdsHere.has(rOrd.unitId)) lines.push(rOrd.label);
        }
        for (const bOrd of Object.values(displayedViewState.friendlyBuildOrders)) {
          if (bOrd.provinceId === provId || (bOrd.unitId && unitIdsHere.has(bOrd.unitId))) {
            lines.push(bOrd.label);
          }
        }
      }
      return lines;
    },
    [displayedViewState, activeSnapshot, timelineMode]
  );

  if (!token || !viewState || !displayedViewState) {
    return (
      <>
        <LobbyScreen
          createdCredentials={createdCredentials}
          onCredentialsCreated={setCreatedCredentials}
          onAuthenticated={handleAuthenticated}
          onOpenMapGuide={() => setShowMapGuide(true)}
        />
        {showMapGuide && <MapAuthoringModal onClose={() => setShowMapGuide(false)} />}
      </>
    );
  }

  const powerById = new Map(viewState.powers.map((p) => [p.id, p]));
  const hasTimelineBar = viewState.timeline.length > 0;
  const countdownText = formatDeadlineCountdown(
    viewState.phaseDeadlineAt,
    viewState.inGracePeriod,
    viewState.paused,
    viewState.winnerPowerId,
    viewState.drawConcluded,
    nowMs
  );
  const isGameEnded = Boolean(viewState.winnerPowerId || viewState.drawConcluded);
  const winnerPower = viewState.winnerPowerId ? powerById.get(viewState.winnerPowerId) : undefined;
  const isSurvivingViewer =
    viewState.role === 'power' &&
    Boolean(viewState.viewerPowerId && viewState.survivingPowerIds.includes(viewState.viewerPowerId));

  const boreOptionsForSelected: ValidOrderOption[] =
    viewState.role === 'power' &&
    viewState.phase === 'Orders' &&
    selectedUnitId &&
    !activeSnapshot &&
    borePickTargetActive
      ? (viewState.validOrdersByUnit[selectedUnitId] ?? []).filter((o) => o.category === 'bore')
      : [];

  const selectedInspectPv = selectedProvinceId
    ? displayedViewState.provinces.find((p) => p.province.id === selectedProvinceId) ?? null
    : null;
  const fallbackInspectPv = fallbackTunnelProvinceId
    ? displayedViewState.provinces.find((p) => p.province.id === fallbackTunnelProvinceId) ?? null
    : null;
  const sidebarInspectPv =
    hoveredProvince ||
    selectedInspectPv ||
    fallbackInspectPv ||
    displayedViewState.provinces[0] ||
    null;

  const hoveredOrderLines = getVisibleOrderStringsForProvince(hoveredProvince);
  const sidebarOrderLines = getVisibleOrderStringsForProvince(sidebarInspectPv);

  const supportSourcePv = supportSourceProvinceId
    ? displayedViewState.provinces.find((p) => p.province.id === supportSourceProvinceId)
    : undefined;
  const convoyArmyPv = convoyArmyProvinceId
    ? displayedViewState.provinces.find((p) => p.province.id === convoyArmyProvinceId)
    : undefined;

  const isDesktopLayout = windowSize.width >= 768;
  const leftSafeInset = isDesktopLayout
    ? leftSidebarMode === 'wide'
      ? Math.round(Math.min(436, windowSize.width * 0.44)) + 28
      : leftSidebarMode === 'compact'
      ? Math.round(Math.min(340, windowSize.width * 0.36)) + 28
      : 16
    : 12;
  const rightSafeInset = isDesktopLayout && orderDrawerMode === 'docked' ? 352 + 28 : 16;
  const top2DPx = hasTimelineBar ? 158 : 114;
  const bottom2DPx = dockCollapsed ? 58 : 88;
  const overlayCenterLeftPx = isDesktopLayout
    ? Math.round((leftSafeInset + (windowSize.width - rightSafeInset)) * 0.5)
    : Math.round(windowSize.width * 0.5);

  const globeContainerClass =
    primaryView === '3d'
      ? 'fixed inset-0 z-0'
      : leftSidebarMode !== 'hidden' && globeInsetRect
      ? 'fixed z-[21] rounded-lg overflow-hidden hidden md:block'
      : 'fixed -left-[9999px] top-0 w-64 h-64 opacity-0 pointer-events-none -z-10';

  const globeContainerStyle =
    primaryView === '2d' && leftSidebarMode !== 'hidden' && globeInsetRect
      ? {
          top: `${globeInsetRect.top}px`,
          left: `${globeInsetRect.left}px`,
          width: `${globeInsetRect.width}px`,
          height: `${globeInsetRect.height}px`,
        }
      : undefined;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#070B10] text-slate-200">
      {/* Main 2D Projection (vertically contained like the globe; Equal Earth can pan wider clear of menus) */}
      {primaryView === '2d' && (
        <>
          <div
            className="fixed z-0"
            style={
              projection2D === 'azimuthal'
                ? {
                    top: `${top2DPx}px`,
                    bottom: `${bottom2DPx}px`,
                    left: `${leftSafeInset}px`,
                    right: `${rightSafeInset}px`,
                  }
                : {
                    top: `${top2DPx}px`,
                    bottom: `${bottom2DPx}px`,
                    left: 0,
                    right: 0,
                  }
            }
          >
            <LocalProjectionMap
              viewState={displayedViewState}
              projectionMode={projection2D}
              cameraBasis={cameraBasis}
              fovDeg={main2DFovDeg}
              equalEarthZoom={equalEarthZoom}
              equalEarthPan={equalEarthPan}
              safeInsets={{ left: leftSafeInset, right: rightSafeInset }}
              variant="fullscreen"
              layerMode={layerMode}
              hoverDepthLayer={hoverDepthLayer}
              showTunnels={showTunnels}
              hiddenProvinceIds={EMPTY_HIDDEN_PROVINCES}
              selectedProvinceId={selectedProvinceId}
              selectedUnitId={selectedUnitId}
              supportSourceProvinceId={activeSnapshot ? null : supportSourceProvinceId}
              convoyArmyProvinceId={activeSnapshot ? null : convoyArmyProvinceId}
              hoveredProvinceId={minimapHoveredProvinceId ?? hoveredProvince?.province.id ?? null}
              highlightedTargetIds={highlightedTargetIds}
              previewOrder={activeSnapshot ? null : previewOrder}
              hideLiveOrders={Boolean(activeSnapshot && timelineMode === 'result')}
              showPingAlerts={showPingAlerts}
              pingRevealedProvinceIds={activePingRevealedIds}
              historicalOrders={
                activeSnapshot && timelineMode === 'orders' ? activeSnapshot.visibleOrders : undefined
              }
              historicalRetreats={
                activeSnapshot && timelineMode === 'orders'
                  ? activeSnapshot.visibleRetreats
                  : undefined
              }
              onDragBasis={handleDragBasis}
              onChangeFovDeg={setMain2DFovDeg}
              onChangeEqualEarthZoom={setEqualEarthZoom}
              onChangeEqualEarthPan={handleChangeEqualEarthPan}
              onSelectProvince={handleSelectProvince}
              onHoverProvince={(pv) => {
                setMinimapHoveredProvinceId(null);
                setHoveredProvince(pv);
              }}
            />
          </div>

          {/* Fullscreen 2D Projection Overlay Controls */}
          <div
            style={{ left: `${overlayCenterLeftPx}px` }}
            className={`fixed ${
              hasTimelineBar ? 'top-28' : 'top-[68px]'
            } -translate-x-1/2 z-20 bg-[#0D141E]/95 border border-slate-800/90 rounded-lg px-2.5 py-1.5 shadow-xl flex items-center gap-2.5`}
          >
            <div className="inline-flex items-center gap-0.5 p-0.5 bg-[#05080D] border border-slate-800 rounded">
              <button
                type="button"
                onClick={() => setProjection2D('azimuthal')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  projection2D === 'azimuthal'
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Local (Synced)
              </button>
              <button
                type="button"
                onClick={() => setProjection2D('equal-earth')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  projection2D === 'equal-earth'
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Equal Earth
              </button>
            </div>

            <div className="h-4 w-px bg-slate-800" />

            {projection2D === 'equal-earth' ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  title="Zoom out"
                  onClick={() =>
                    setEqualEarthZoom((z) => clamp(Number((z - 0.25).toFixed(2)), 1.0, 5.0))
                  }
                  className="p-1 text-slate-300 hover:text-white bg-[#05080D] border border-slate-800 rounded"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-xs text-slate-200 tabular-nums w-10 text-center">
                  {equalEarthZoom.toFixed(1)}×
                </span>
                <button
                  type="button"
                  title="Zoom in"
                  onClick={() =>
                    setEqualEarthZoom((z) => clamp(Number((z + 0.25).toFixed(2)), 1.0, 5.0))
                  }
                  className="p-1 text-slate-300 hover:text-white bg-[#05080D] border border-slate-800 rounded"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEqualEarthZoom(1.0);
                    handleChangeEqualEarthPan({ x: 0, y: 0 });
                  }}
                  className="px-2 py-1 text-[11px] font-mono text-slate-300 hover:text-sky-300 bg-[#05080D] border border-slate-800 rounded whitespace-nowrap"
                >
                  Full Globe
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  title="Narrow FOV"
                  onClick={() => setMain2DFovDeg((f) => clamp(f - 10, 45, 130))}
                  className="p-1 text-slate-300 hover:text-white bg-[#05080D] border border-slate-800 rounded"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-xs text-slate-200 tabular-nums w-10 text-center">
                  {Math.round(main2DFovDeg)}°
                </span>
                <button
                  type="button"
                  title="Widen FOV"
                  onClick={() => setMain2DFovDeg((f) => clamp(f + 10, 45, 130))}
                  className="p-1 text-slate-300 hover:text-white bg-[#05080D] border border-slate-800 rounded"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* Persistent 3D Tactical Sphere Viewport (main canvas OR docked inside sidebar inset) */}
      <div className={globeContainerClass} style={globeContainerStyle}>
        <EuropaGlobe
          inset={primaryView === '2d'}
          viewState={displayedViewState}
          layerMode={layerMode}
          hoverDepthLayer={hoverDepthLayer}
          showTunnels={showTunnels}
          hiddenProvinceIds={EMPTY_HIDDEN_PROVINCES}
          selectedProvinceId={selectedProvinceId}
          selectedUnitId={selectedUnitId}
          supportSourceProvinceId={activeSnapshot ? null : supportSourceProvinceId}
          convoyArmyProvinceId={activeSnapshot ? null : convoyArmyProvinceId}
          externalHoveredProvinceId={minimapHoveredProvinceId}
          highlightedTargetIds={highlightedTargetIds}
          previewOrder={activeSnapshot ? null : previewOrder}
          hideLiveOrders={Boolean(activeSnapshot && timelineMode === 'result')}
          showPingAlerts={showPingAlerts}
          pingRevealedProvinceIds={activePingRevealedIds}
          historicalOrders={
            activeSnapshot && timelineMode === 'orders' ? activeSnapshot.visibleOrders : undefined
          }
          historicalRetreats={
            activeSnapshot && timelineMode === 'orders' ? activeSnapshot.visibleRetreats : undefined
          }
          cameraResetTrigger={cameraResetTrigger}
          focusProvinceTrigger={null}
          externalCameraDir={externalGlobeCamDir}
          onCameraBasisChange={handleGlobeCameraBasisChange}
          onSelectProvince={handleSelectProvince}
          onHoverProvince={(pv) => {
            setMinimapHoveredProvinceId(null);
            setHoveredProvince(pv);
          }}
        />
      </div>

      {/* 3-Zone Minimal Top Tactical Bar */}
      <header className="fixed top-0 left-0 right-0 h-14 px-5 z-30 bg-[#070B10]/95 border-b border-slate-800/80 flex items-center justify-between gap-8">
        <div className="font-display text-base font-bold tracking-wide text-slate-100 whitespace-nowrap shrink-0">
          Europa Command
        </div>

        <nav className="hidden md:flex items-center gap-5 text-xs text-slate-400">
          <div className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
            <span className="font-mono text-slate-200">
              Room {viewState.roomCode}
            </span>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  'header-invite',
                  activePasscode
                    ? `Room: ${viewState.roomCode} | Passcode: ${activePasscode}`
                    : viewState.roomCode,
                  activePasscode ? 'Copied room & passcode' : 'Copied room code'
                )
              }
              title={activePasscode ? 'Copy Room Code & Passcode' : 'Copy Room Code'}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-mono text-slate-300 hover:text-sky-300 bg-[#111924] hover:bg-[#192534] border border-slate-700/80 rounded transition-colors"
            >
              {copiedKey === 'header-invite' ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span className="text-emerald-300">Copied</span>
                </>
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          </div>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap shrink-0 tabular-nums">
            {viewState.turnLabel} · {viewState.phase}
          </span>
          {countdownText && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={`inline-flex items-center gap-1 font-mono text-[11px] whitespace-nowrap shrink-0 tabular-nums ${
                  isGameEnded
                    ? 'text-emerald-300 font-semibold'
                    : viewState.paused
                    ? 'text-amber-300 font-semibold'
                    : viewState.inGracePeriod
                    ? 'text-amber-300'
                    : 'text-sky-300'
                }`}
              >
                {isGameEnded ? (
                  <Award className="w-3.5 h-3.5" />
                ) : viewState.paused ? (
                  <Pause className="w-3.5 h-3.5" />
                ) : (
                  <Clock className="w-3.5 h-3.5" />
                )}
                {countdownText}
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          {viewState.role === 'gm' ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-300 whitespace-nowrap shrink-0">
              <Shield className="w-3.5 h-3.5" />
              Game Master (Full Vision)
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 font-medium text-slate-100 whitespace-nowrap shrink-0">
              <span
                className="w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: viewState.viewerPower?.color }}
              />
              {viewState.viewerPower?.name}
            </span>
          )}
          {isSurvivingViewer && !isGameEnded && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => void toggleDrawVote()}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewState.friendlyDrawVoted
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 hover:bg-emerald-500/30'
                    : 'bg-[#111924] text-slate-300 border-slate-700/80 hover:border-emerald-500/50 hover:text-emerald-200'
                }`}
                title="Toggle unanimous draw vote among surviving powers"
              >
                <Handshake className="w-3 h-3" />
                Draw {viewState.drawVotedPowerIds.length}/{viewState.survivingPowerIds.length}
              </button>
            </>
          )}
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => setShowMapGuide(true)}
            className="inline-flex items-center gap-1.5 text-slate-300 hover:text-sky-300 transition-colors whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5" />
            Map Guide
          </button>
          {createdCredentials && createdCredentials.roomCode === viewState.roomCode && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setShowPasscodeQuickSwitch((s) => !s)}
                className="text-amber-300 hover:text-amber-200 transition-colors whitespace-nowrap shrink-0"
              >
                Switch Power
              </button>
            </>
          )}
        </nav>

        <button
          type="button"
          onClick={handleLeaveRoom}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#111924] hover:bg-[#192534] text-slate-200 border border-slate-700/80 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <LogOut className="w-3.5 h-3.5" />
          Leave Room
        </button>
      </header>

      {/* Solo Victory or Unanimous Draw Concluding Banner */}
      {isGameEnded && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-2 bg-[#0D141E] border border-emerald-500/60 rounded-lg shadow-2xl flex items-center gap-2.5 text-xs text-emerald-200">
          <Award className="w-4 h-4 text-emerald-300 shrink-0" />
          <span className="font-semibold text-emerald-300">
            {winnerPower
              ? `Solo Victory: ${winnerPower.name} (${winnerPower.code}) reached 31+ Supply Centers!`
              : 'Unanimous Draw Concluded — All surviving powers agreed to a draw.'}
          </span>
        </div>
      )}

      {/* Compact Timeline Bar below Top Header */}
      <TimelineBar
        timeline={viewState.timeline}
        liveTurnLabel={viewState.turnLabel}
        livePhase={viewState.phase}
        selectedSnapshotId={selectedSnapshotId}
        timelineMode={timelineMode}
        onSelectSnapshot={(id) => {
          setSelectedSnapshotId(id);
          setSelectedUnitId(null);
          setSupportSourceProvinceId(null);
          setConvoyArmyProvinceId(null);
        }}
        onChangeMode={setTimelineMode}
      />

      {/* Quick Power / GM Switcher Popover */}
      {showPasscodeQuickSwitch && createdCredentials && (
        <div className="fixed top-28 left-1/2 -translate-x-1/2 z-40 w-[min(520px,92vw)] bg-[#0D141E] border border-slate-700/80 rounded-lg p-4 shadow-2xl">
          <div className="text-xs font-semibold text-slate-200 mb-2">
            Session Passcode Quick-Switch (Verifies Server Fog of War)
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div className="col-span-2 flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  handleQuickSwitchPasscode(
                    createdCredentials.roomCode,
                    createdCredentials.gameMasterPasscode
                  )
                }
                className="flex-1 px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 border border-amber-500/40 rounded hover:bg-amber-500/20 text-left"
              >
                Game Master · Full 3-Layer Vision
              </button>
              <button
                type="button"
                onClick={() =>
                  void copyText(
                    'gm-pass',
                    `Room: ${createdCredentials.roomCode} | GM Passcode: ${createdCredentials.gameMasterPasscode}`,
                    'Copied GM passcode'
                  )
                }
                title="Copy GM Passcode"
                className="px-2 py-1.5 text-xs text-amber-300 bg-[#070B10] border border-slate-800 hover:border-amber-500/50 rounded shrink-0"
              >
                {copiedKey === 'gm-pass' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            {createdCredentials.powerPasscodes.map((p) => (
              <div key={p.powerId} className="flex items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={() => handleQuickSwitchPasscode(createdCredentials.roomCode, p.passcode)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-xs text-slate-200 bg-[#070B10] border border-slate-800 rounded hover:border-sky-500/60 flex items-center gap-2 text-left truncate"
                >
                  <span className="w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: p.color }} />
                  <span className="font-mono text-slate-300">{p.code}</span>
                  <span className="text-slate-400 truncate">{p.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      `pass-${p.powerId}`,
                      `Room: ${createdCredentials.roomCode} | ${p.name} Passcode: ${p.passcode}`,
                      `Copied ${p.code} passcode`
                    )
                  }
                  title={`Copy ${p.name} Passcode (${p.passcode})`}
                  className="px-2 py-1.5 text-xs text-slate-400 hover:text-sky-300 bg-[#070B10] border border-slate-800 hover:border-sky-500/50 rounded shrink-0"
                >
                  {copiedKey === `pass-${p.powerId}` ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Top-Left Sector Telemetry Readout on Hover (shown floating only when left sidebar is hidden or on narrow screens) */}
      {hoveredProvince && (
        <div
          className={`fixed left-4 ${
            hasTimelineBar ? 'top-40' : 'top-32'
          } ${leftSidebarMode !== 'hidden' ? 'md:hidden' : ''} z-20 w-72 bg-[#0D141E] border border-slate-800/90 rounded-lg p-3.5 shadow-xl pointer-events-none`}
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-mono text-xs font-semibold text-sky-300">
              {hoveredProvince.province.code}
            </span>
            <span className="text-[11px] text-slate-400 capitalize">
              {hoveredProvince.province.layer} · {hoveredProvince.province.terrain.replace('-', ' ')}
            </span>
          </div>
          <div className="text-sm font-semibold text-slate-100 mb-1.5">
            {hoveredProvince.province.name}
          </div>
          <div className="text-[11px] text-slate-400 space-y-0.5">
            <div>
              {hoveredProvince.province.isSupplyCenter ? 'Supply Center' : 'Standard Sector'}
              {hoveredProvince.province.isCoastal ? ' · Coastal' : ''}
              {hoveredProvince.province.tunnelsTo.length > 0
                ? ` · ${hoveredProvince.province.tunnelsTo.length} Tunnel(s)`
                : ''}
            </div>
            <div>
              {hoveredProvince.fogged
                ? 'Sensor Status: Fog of War (Units Hidden)'
                : 'Sensor Status: Clear Telemetry'}
            </div>
            {!hoveredProvince.fogged && hoveredProvince.units.length > 0 && (
              <div className="pt-1 text-slate-200 font-mono">
                {hoveredProvince.units
                  .map((u) => `${powerById.get(u.powerId)?.code ?? u.powerId} ${u.type.toUpperCase()}`)
                  .join(', ')}
              </div>
            )}
            {hoveredOrderLines.length > 0 && (
              <div className="pt-1 border-t border-slate-800/70 space-y-0.5 font-mono text-[11px] text-amber-300">
                {hoveredOrderLines.map((line, i) => (
                  <div key={i}>Order: {line}</div>
                ))}
              </div>
            )}
            <div className="h-4 pt-0.5 font-mono truncate">
              {previewOrder && !activeSnapshot ? (
                <span className="text-sky-300">Preview: {previewOrder.label}</span>
              ) : (
                <span className="text-slate-600">Drag rotate · Ctrl+Click pan</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Left Tactical Sidebar (Synced 2D/3D Inset + Telemetry + Condensed Tunnel Column) */}
      <LeftTacticalSidebar
        mode={leftSidebarMode}
        onChangeMode={setLeftSidebarMode}
        primaryView={primaryView}
        onSwapPrimaryView={handleSwapPrimaryView}
        projection2D={projection2D}
        onChangeProjection2D={setProjection2D}
        globeInsetSlotRef={globeInsetSlotRef}
        viewState={displayedViewState}
        cameraBasis={cameraBasis}
        onDragBasis={handleDragBasis}
        equalEarthZoom={equalEarthZoom}
        equalEarthPan={equalEarthPan}
        onChangeEqualEarthZoom={setEqualEarthZoom}
        onChangeEqualEarthPan={handleChangeEqualEarthPan}
        layerMode={layerMode}
        hoverDepthLayer={hoverDepthLayer}
        showTunnels={showTunnels}
        hiddenProvinceIds={EMPTY_HIDDEN_PROVINCES}
        selectedProvinceId={selectedProvinceId}
        fallbackTunnelProvinceId={fallbackTunnelProvinceId}
        selectedUnitId={selectedUnitId}
        supportSourceProvinceId={activeSnapshot ? null : supportSourceProvinceId}
        convoyArmyProvinceId={activeSnapshot ? null : convoyArmyProvinceId}
        hoveredProvince={hoveredProvince}
        externalHoveredProvinceId={minimapHoveredProvinceId}
        highlightedTargetIds={highlightedTargetIds}
        previewOrder={activeSnapshot ? null : previewOrder}
        hideLiveOrders={Boolean(activeSnapshot && timelineMode === 'result')}
        showPingAlerts={showPingAlerts}
        pingRevealedProvinceIds={activePingRevealedIds}
        hoveredOrderLines={sidebarOrderLines}
        historicalOrders={
          activeSnapshot && timelineMode === 'orders' ? activeSnapshot.visibleOrders : undefined
        }
        historicalRetreats={
          activeSnapshot && timelineMode === 'orders' ? activeSnapshot.visibleRetreats : undefined
        }
        hasTimelineBar={hasTimelineBar}
        dockCollapsed={dockCollapsed}
        onSelectProvince={handleSelectProvince}
        onHoverProvince={(pv) => {
          setMinimapHoveredProvinceId(pv?.province.id ?? null);
          setHoveredProvince(pv);
        }}
        onFocusProvince={handleFocusProvince}
      />

      {/* Support / Convoy Targeting Mode Prompt */}
      {supportSourcePv && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-30 bg-[#0D141E] border border-emerald-500/60 rounded-lg px-4 py-2 shadow-2xl flex items-center gap-3 text-xs">
          <span className="font-semibold text-emerald-300">
            Support Mode · {supportSourcePv.province.code}
          </span>
          <span className="text-slate-300">
            Left-click destination (or {supportSourcePv.province.code} for Hold)
          </span>
          <button
            type="button"
            onClick={() => setSupportSourceProvinceId(null)}
            className="text-slate-400 hover:text-slate-200 font-mono"
          >
            [Esc]
          </button>
        </div>
      )}

      {(convoyArmyPv || convoyPickArmyActive || forceConvoyMove) && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-30 bg-[#0D141E] border border-purple-500/60 rounded-lg px-4 py-2 shadow-2xl flex items-center gap-3 text-xs">
          <span className="font-semibold text-purple-300">
            {convoyArmyPv
              ? `Convoy Mode · ${convoyArmyPv.province.code}`
              : convoyPickArmyActive
              ? 'Convoy Mode · Select Army'
              : 'Convoy Move Mode'}
          </span>
          <span className="text-slate-300">
            {convoyArmyPv
              ? 'Left-click destination province'
              : convoyPickArmyActive
              ? 'Left-click an army to convoy, then left-click destination'
              : 'Left-click destination to move via convoy'}
          </span>
          <button
            type="button"
            onClick={() => {
              setConvoyArmyProvinceId(null);
              setConvoyPickArmyActive(false);
              setForceConvoyMove(false);
            }}
            className="text-slate-400 hover:text-slate-200 font-mono"
          >
            [Esc]
          </button>
        </div>
      )}

      {/* Bore / Fill Tunnel Target Prompt */}
      {boreOptionsForSelected.length > 0 && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-30 bg-[#0D141E] border border-amber-500/60 rounded-lg px-4 py-2 shadow-2xl flex flex-wrap items-center gap-2 text-xs max-w-[92vw]">
          <span className="font-semibold text-amber-300">Bore / Fill Cave:</span>
          {boreOptionsForSelected.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => void stageOrder(opt.order)}
              className="px-2.5 py-1 text-xs font-mono bg-[#15202E] hover:bg-amber-400 hover:text-slate-950 text-amber-200 border border-amber-500/40 rounded transition-colors whitespace-nowrap"
            >
              {opt.order.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setBorePickTargetActive(false)}
            className="text-slate-400 hover:text-slate-200 font-mono ml-1"
          >
            [Esc]
          </button>
        </div>
      )}

      {/* Disambiguation Bar */}
      {ambiguousOptions && ambiguousOptions.length > 1 && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-30 bg-[#0D141E] border border-amber-500/50 rounded-lg px-4 py-2.5 shadow-2xl flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-amber-300 mr-1">Choose Order:</span>
          {ambiguousOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => void stageOrder(opt.order)}
              className="px-2.5 py-1 text-xs font-mono bg-[#15202E] hover:bg-sky-500 hover:text-slate-950 text-slate-100 border border-slate-700 rounded transition-colors whitespace-nowrap"
            >
              {opt.order.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setAmbiguousOptions(null)}
            className="px-2 py-1 text-xs text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Feedback Toast */}
      {toastMessage && (
        <div
          className={`fixed ${
            hasTimelineBar ? 'top-28' : 'top-18'
          } left-1/2 -translate-x-1/2 z-40 px-4 py-2 bg-[#111924] border border-sky-500/50 rounded-md text-xs font-medium text-slate-100 shadow-lg`}
        >
          {toastMessage}
        </div>
      )}

      {/* Right-Edge Collapsible / Fullscreen Order, Retreat, Build & GM Drawer */}
      <OrderDrawer
        viewState={viewState}
        selectedUnitId={selectedUnitId}
        drawerMode={orderDrawerMode}
        onChangeDrawerMode={setOrderDrawerMode}
        hasTimelineBar={hasTimelineBar}
        isViewingHistory={Boolean(activeSnapshot)}
        selectedSnapshotLabel={
          activeSnapshot ? `#${activeSnapshot.turnIndex} ${activeSnapshot.turnLabel}` : undefined
        }
        onReturnToLive={() => setSelectedSnapshotId(null)}
        onSelectUnit={handleSelectUnitFromDrawer}
        onSelectNextUnordered={selectNextUnorderedUnit}
        onStageOrder={stageOrder}
        onClearOrder={clearOrder}
        onClearAllOrders={clearAllOrders}
        onStageRetreatOrder={stageRetreatOrder}
        onClearRetreatOrder={clearRetreatOrder}
        onClearAllRetreatOrders={clearAllRetreatOrders}
        onStageBuildOrder={stageBuildOrder}
        onClearBuildOrder={clearBuildOrder}
        onClearAllBuildOrders={clearAllBuildOrders}
        onSetPhase={setRoomPhase}
        onAdjustTestSupply={adjustTestSupply}
        onResolveBuilds={resolveBuilds}
        onSubmitOrders={submitOrders}
        onTestAdjudicator={testAdjudicator}
        onGmDemoRandomize={gmDemoRandomize}
        onGmTakeoverPower={gmTakeoverPower}
        onGmTogglePause={gmTogglePause}
        onToggleDrawVote={toggleDrawVote}
        onTriggerBoreMode={triggerBoreMode}
        onFocusProvince={handleFocusProvince}
      />

      {/* Toggleable Shortcut Strip */}
      {showShortcuts && !dockCollapsed && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-30 bg-[#0D141E] border border-slate-700/80 rounded-lg px-4 py-2 shadow-2xl flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] text-slate-300 max-w-[92vw]">
          <span>
            <strong className="font-mono text-sky-300">Drag</strong> Rotate Map
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-sky-300">Ctrl+L-Click</strong> Pan Camera
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-sky-300">L-Click</strong> Select / Move
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-sky-300">2x L-Click</strong> Hold
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-emerald-300">R-Click → L-Click</strong> Support
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-purple-300">C / Shift+Click</strong> Convoy
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-cyan-300">P</strong> Ping (Ocean Sub)
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-amber-300">B</strong> Bore / Fill (Cruiser)
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-sky-300">Tab</strong> Next Unordered
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-amber-300">1–4</strong> Layer
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-amber-300">D / A</strong> Depth Loop
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-mono text-slate-200">Esc</strong> Cancel
          </span>
        </div>
      )}

      {/* Condensed Single-Row Bottom Tactical Dock */}
      {dockCollapsed ? (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30">
          <button
            type="button"
            onClick={() => setDockCollapsed(false)}
            className="px-3 py-1.5 bg-[#0D141E] border border-slate-700/80 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:border-sky-500/60 shadow-2xl inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ChevronUp className="w-3.5 h-3.5 text-sky-400" />
            Show Tactical Dock
          </button>
        </div>
      ) : (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 bg-[#0D141E] border border-slate-700/80 rounded-lg px-2 py-1.5 shadow-2xl flex flex-nowrap items-center gap-1.5 overflow-x-auto max-w-[96vw]">
          <button
            type="button"
            onClick={() => setDockCollapsed(true)}
            title="Hide Tactical Dock"
            aria-label="Hide Tactical Dock"
            className="inline-flex items-center justify-center p-1.5 bg-[#070B10] hover:bg-[#15202E] text-slate-400 hover:text-slate-200 border border-slate-800 rounded-md transition-colors shrink-0"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>

          <div className="h-5 w-px bg-slate-800 shrink-0" />

          {/* 3-Layer + All-Layers Isolation Toggle */}
          <div className="flex items-center gap-0.5 p-0.5 bg-[#070B10] border border-slate-800 rounded-md shrink-0">
            <Layers className="w-3.5 h-3.5 text-slate-500 mx-1 shrink-0" />
            {(
              [
                ['all', 'All Layers'],
                ['surface', 'Surface'],
                ['caves', 'Ice Caves'],
                ['ocean', 'Ocean'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setLayerMode(id);
                  if (id !== 'all') setHoverDepthLayer(id);
                }}
                className={`px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  layerMode === id
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white hover:bg-[#15202E]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Hover Depth Selector (All Layers Mode, bound to A/D) */}
          {layerMode === 'all' && (
            <div className="flex items-center gap-0.5 p-0.5 bg-[#070B10] border border-slate-800 rounded-md shrink-0">
              <span className="text-[11px] font-mono text-slate-400 px-1 whitespace-nowrap">
                Depth [A/D]
              </span>
              {DEPTH_ORDER.map((lid) => (
                <button
                  key={lid}
                  type="button"
                  onClick={() => setHoverDepthLayer(lid)}
                  className={`px-1.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    hoverDepthLayer === lid
                      ? 'bg-amber-400 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#15202E]'
                  }`}
                >
                  {DEPTH_LABELS[lid]}
                </button>
              ))}
            </div>
          )}

          <div className="h-5 w-px bg-slate-800 shrink-0" />

          {/* Tunnels Toggle */}
          <button
            type="button"
            onClick={() => setShowTunnels((t) => !t)}
            className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showTunnels
                ? 'bg-[#15202E] text-amber-300 border-amber-500/40'
                : 'bg-[#070B10] text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            Tunnels
          </button>

          {/* Ping Alert (!) Toggle */}
          <button
            type="button"
            onClick={() => setShowPingAlerts((p) => !p)}
            title="Show or hide red ! alerts on your units spotted by enemy sonar Pings"
            className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showPingAlerts
                ? 'bg-red-500/15 text-red-300 border-red-500/45'
                : 'bg-[#070B10] text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
          >
            <AlertCircle className="w-3.5 h-3.5" />
            Ping Alerts
          </button>

          {/* Reset Camera */}
          <button
            type="button"
            onClick={handleResetView}
            title="Reset View"
            aria-label="Reset View"
            className="inline-flex items-center justify-center p-1.5 bg-[#070B10] hover:bg-[#15202E] text-slate-300 hover:text-white border border-slate-800 rounded-md transition-colors shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          {/* Shortcut Legend Toggle */}
          <button
            type="button"
            title="Toggle keyboard & mouse shortcuts (?)"
            aria-label="Toggle keyboard & mouse shortcuts"
            onClick={() => setShowShortcuts((s) => !s)}
            className={`inline-flex items-center justify-center p-1.5 rounded-md border transition-colors shrink-0 ${
              showShortcuts
                ? 'bg-[#15202E] text-sky-300 border-sky-500/50'
                : 'bg-[#070B10] text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Custom Map Authoring Guide Modal */}
      {showMapGuide && (
        <MapAuthoringModal
          currentMap={viewState.map}
          onClose={() => setShowMapGuide(false)}
        />
      )}
    </div>
  );
}
