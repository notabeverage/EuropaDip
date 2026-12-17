# Equal Earth 2D Projection & Polar-Synced Viewing Frame

Add an interactive **Equal Earth whole-globe 2D projection** mode alongside the existing local Azimuthal view—starting at a pannable **1.5× default zoom** with scroll-wheel zoom out to the full globe—while fixing polar gimbal snapping and synchronizing exact viewing orientation between the 2D Azimuthal chart and the 3D sphere.

### User Review & Critical Decisions

> [!IMPORTANT]
> All core UX decisions below were confirmed during clarification and govern this design.

- **Confirmed Decision 1 (Projection Switcher Placement)**: A segmented `Local` / `Equal Earth` toggle lives directly in the 2D panel header (inside the Left Tactical Sidebar) and in a compact floating overlay bar whenever the 2D map is swapped onto the main screen.
- **Confirmed Decision 2 (Equal Earth Panning & 3D Synchronization)**: Dragging in Equal Earth mode pans the zoomed flat map directly; `Ctrl+Left-Click` (or `Cmd+Left-Click`) on any province smoothly pans both the Equal Earth viewport and the 3D globe camera to that province without changing unit selection.
- **Confirmed Decision 3 (Default Equal Earth Zoom)**: Equal Earth opens at a default **1.5× zoom** so provinces, units, and labels are immediately legible and pannable, with scroll-wheel zoom continuously scaling between **1.0×** (entire uncropped globe) and **5.0×** (close tactical inspection).

---

### 1. Overview & Core Concept

- **What It Does**: Equips Europa Sub-Crustal Command with two switchable 2D cartographic modes sharing identical layer filtering, translucent multi-depth stacking, Fog of War shading, tunnel shafts, and click-to-order interactivity:
  1. **Equal Earth (Whole-Globe)**: An equal-area pseudocylindrical world map of Europa rendered inside a crisp curved planetary graticule, complete with antimeridian seam splitting so provinces and order trajectories never stretch across the map.
  2. **Local Azimuthal (3D-Synced)**: A tangent-plane spherical projection locked to the 3D camera's exact right/up screen orientation and smoothed across polar latitudes (`±88.7°`) without axis flipping.
- **Target Audience / Persona**: Diplomacy tacticians who want either a synchronized local hemisphere chart beside the 3D globe or a classic flat whole-world board view for multi-front strategic planning.
- **Key Value**: Eliminates polar snapping in the 2D inset/swapped view and provides a distortion-balanced, full-globe strategic canvas that supports every Diplomacy order gesture.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Switching Projections**: Click `Local` or `Equal Earth` in the Left Tactical Sidebar header (or in the top-center floating projection bar when 2D is swapped to the main screen). Switching preserves active layer isolation, depth focus, unit selection, and staged orders.
  2. **Exploring Equal Earth**: Starts at **1.5×** zoom centered near the prime meridian (`0°`). Drag with Left Mouse to pan across longitudes and latitudes (clamped cleanly to map bounds). Scroll the mouse wheel to zoom smoothly from **1.0×** (full Equal Earth oval visible) up to **5.0×**.
  3. **Syncing Across Maps (`Ctrl+Left-Click`)**: Holding `Ctrl` (or `Cmd`) and Left-Clicking a province in Equal Earth, Local Azimuthal, or the 3D globe smoothly glides both the 3D camera and Equal Earth pan offset to center on that sector without altering active unit selection or in-progress Support/Convoy targeting.
  4. **Polar Orbiting in Local Azimuthal Mode**: Orbiting the 3D globe over the North or South Ice Caps—or dragging the 2D Azimuthal map near the poles—rotates the 2D chart smoothly in exact lockstep with the 3D camera's viewing angle, with zero sudden 90°/180° flips.
- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Deep-ocean naval cartography matching the existing dark slate and icy cyan tactical interface.
  - *Color Palette & Mood*: Deep orbital backdrop (`#04070B`), slate structural panels (`#0D141E`) with `1px` borders (`#1E293B`), subtle 30° lat/lon graticule lines (`#334155`), and sky-blue (`#38BDF8`) active mode indicators following the 60-30-10 budget.
  - *Typography & Hierarchy*: `Plus Jakarta Sans` UI controls paired with `JetBrains Mono` (`tabular-nums`) for sector codes, angular FOV, and zoom readouts (`1.5×`).
  - *Component Styling & Layout*: Single-line segmented toggle buttons (`whitespace-nowrap shrink-0`), zero static metadata pills, and an unobtrusive fullscreen 2D projection control bar positioned safely below the Timeline Bar so it never overlaps the header or map perimeter.
- **Interactive Feedback & Motion**: Smooth `280ms` cubic-eased camera SLERP and pan animations on `Ctrl+Click` or Reset View; crisp `cursor-grab` / `cursor-grabbing` feedback while dragging; hover telemetry updates stay synchronized across 2D, 3D, and the Tunnel Column.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Full Screen-Frame Sync vs. Recomputing Up Vectors from Position Alone**
  - *Chosen Approach*: Synchronize the full orthonormal viewing basis (`dir`, `east`, `north`) directly from the 3D globe's camera matrix while clamping polar latitude identically (`[0.022 rad, π - 0.022 rad]`) in both 2D and 3D drag handlers, and remove the discontinuous `worldUp` flip at `|y| = 0.995`.
  - *Why*: Previously, jumping `worldUp` from `(0, 1, 0)` to `(0, 0, ±1)` near `5.7°` from the poles caused violent 2D map rotation spikes. Sharing the exact `(0, 1, 0)`-referenced camera basis with matched polar clamping keeps the 2D viewing angle 100% faithful to the 3D globe right up to the poles.
  - *Alternatives Considered*: Free quaternion trackball rotation on the 2D map was rejected because OrbitControls constrains the 3D camera around the planetary spin axis; matching OrbitControls' polar bounds guarantees exact alignment.
- **Decision 2: Antimeridian Polygon & Arc Splitting in Equal Earth**
  - *Chosen Approach*: Unwrap each spherical Voronoi cell around its first vertex, clip cells crossing `±180°` longitude into clean left-limb and right-limb polygons along dense boundary samples, and break order/guide arcs across `±180°` into separate SVG sub-paths.
  - *Why*: Without seam splitting, provinces straddling the back meridian would stretch polygons horizontally across the entire globe oval.
  - *Alternatives Considered*: Rotating the Equal Earth central meridian dynamically on drag was passed over in favor of direct 2D flat panning (as confirmed in Phase 1), keeping geographic bearings (`N/S/E/W`) consistent while eliminating moving seams.

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌───────────────────────────────────────────────────────────────────────────┐
│                          App Shell State Coordinator                       │
│  primaryView ('3d' | '2d') · map2DProjection ('azimuthal' | 'equal-earth')│
│  cameraFrame { dir, east, north } · equalEarthPan { x, y } · zoom (1.5x)  │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ Synced Frame / Ctrl+Click Pan             │ Projection + Layer State
                ▼                                           ▼
┌───────────────────────────────┐         ┌─────────────────────────────────┐
│     3D WebGL Globe Viewport   │         │     Unified 2D SVG Map Engine   │
│  • OrbitControls + ResizeObs. │         │  • Projection Selector:         │
│  • Emits camera matrix basis  │◄───────►│    - Azimuthal (tangent basis)  │
│    { dir, east, north }       │  Sync   │    - Equal Earth (antimeridian- │
│  • Applies SLERP/drag target  │         │      clipped cells & arcs)      │
│  • Docks into Left Sidebar    │         │  • Shared order, tunnel, & fog  │
└───────────────────────────────┘         │    layers + click-to-order hits │
                                          └─────────────────────────────────┘
```

- **Shared Camera & Viewport State**:
  - `cameraFrame`: Holds `{ dir, east, north }` unit vectors so the 2D Azimuthal projection uses the exact screen-right (`east`) and screen-up (`north`) axes seen in the 3D viewport.
  - `projection2D`: `'azimuthal' | 'equal-earth'` toggle persisted across sidebar and fullscreen swaps.
  - `equalEarthZoom` (default `1.5`, range `1.0–5.0`) and `equalEarthPan` (`{ x, y }` normalized canvas offset, automatically clamped by current zoom so the globe never pans out of frame).
- **Interactive Handler Mapping**:
  - **Azimuthal Drag**: Computes small-step tangent rotation from pointer delta relative to current `{ dir, east, north }`, clamps polar angle away from exact singularity (`[0.022, π - 0.022]`), and broadcasts updated `{ dir, east, north }` to the 3D globe without feedback loops.
  - **Equal Earth Drag & Wheel**: Pointer drag updates `equalEarthPan` proportional to `1 / equalEarthZoom` (clamped to visible bounds); wheel adjusts `equalEarthZoom` smoothly between `1.0×` and `5.0×`.
  - **Ctrl+Left-Click**: Intercepted before order staging in all map views; triggers smooth `280ms` SLERP of `cameraFrame` to the clicked province's centroid **and** smoothly interpolates `equalEarthPan` toward that province's projected Equal Earth coordinates without mutating `selectedUnitId` or `selectedProvinceId`.
  - **Reset View**: Resets 3D camera distance and direction, restores Azimuthal `fovDeg` (`60°` inset / `105°` main), and in Equal Earth mode returns zoom to `1.5×` and pan to `(0, 0)`.
