# Revised Implementation Plan - Optimize Panning Performance in Historical Turns

## User Requirements Addressed
- Fix the lag experienced specifically when panning or dragging across the map during historical turns (previous turns).

---

## Root Cause Analysis
1. **Expensive Order Trajectory Recalculations on Pan**: In `LocalProjectionMap.tsx`, `orderVisuals` performs heavy geometric sampling (`sampleGreatCircleSegments`, cubic Bezier sampling, great circle arc calculations) for all historical orders and retreats.
2. **Unstable Prop References**: Parent re-renders pass new array references for `historicalOrders` and `historicalRetreats`, causing `useMemo` in `LocalProjectionMap.tsx` to invalidate and re-run heavy path generation on *every single mouse move/pan event*.

---

## Proposed Changes

### 1. Stabilize & Memoize Historical Order Computations (`src/components/LocalProjectionMap.tsx`)
- Stable-hash or memoize `historicalOrders` and `historicalRetreats` arrays so `orderVisuals` is only computed when the active snapshot truly changes, not during pan/drag updates.
- Decouple pan/drag state updates from order trajectory recalculation.

### 2. Optimize 3D Render Loop during Historical Panning (`src/components/EuropaGlobe.tsx`)
- Ensure camera pan/rotate damping in `EuropaGlobe.tsx` does not trigger redundant order tree rebuilding during historical snapshot viewing.

---

## Verification Plan
- Compile applet with `compile_applet` and `lint_applet`.
- Verify buttery-smooth panning performance when viewing historical turns.
