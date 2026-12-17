# Europa Sub-Crustal Command — Official Rules Reference

This document specifies all gameplay, map, Fog of War, order types, timing, victory, and adjudication rules implemented in **Europa Sub-Crustal Command**.

---

## 1. Overview & Powers

**Europa Sub-Crustal Command** is a 7-player, three-tiered spherical Diplomacy variant set across concentric shells of Jupiter's moon Europa, starting in **Orbit 2184 · Spring**.

### Playable Powers (7)
| Code | Power Name | Color |
| :--- | :--- | :--- |
| `JOV` | Jovian Directorate | `#00E5FF` |
| `THR` | Thrace Ice Syndicate | `#FFD400` |
| `CON` | Conamara Vanguard | `#FF2A40` |
| `GAL` | Galileo Pact | `#00E676` |
| `PEL` | Pelagic Cartel | `#9D4EDD` |
| `TYC` | Tycho Borealis | `#2E6BFF` |
| `SUB` | Sub-Crustal Commune | `#FF3DC8` |

### Initial Deployment & Build Anywhere
- Each power starts with **4 units** stationed on **4 owned Supply Centers**:
  1. **1 Surface Cruiser** (`cruiser` on an owned Surface `ice-land` SC)
  2. **1 Surface Army** (`army` on an owned Surface `ice-land` SC)
  3. **1 Ice Cave Army** (`army` on an owned `dry-cavern` SC)
  4. **1 Subsurface Submarine** (`submarine` on an owned `flooded-cavern` SC)
- **Build Anywhere:** There are **no Home Supply Centers**. A power may build units in **any unoccupied Supply Center it currently owns**, regardless of original starting ownership.

### Victory & Draw Conditions
- **Solo Victory (Automatic):** Checked at the end of every Fall ownership update (and GM supply adjustments). The first power to reach **31 or more Supply Centers** (`>50%` of 60 total SCs) immediately wins and concludes the operation.
- **Unanimous Draw Vote:** Surviving powers (`> 0` Supply Centers or active units) may toggle a **Draw Vote** (`Vote Unanimous Draw`). There are **no concessions**. When **every surviving power** actively has a Draw Vote cast, the game immediately concludes in a joint draw. Any surviving unit gain/elimination/vote withdrawal recalculates survivor eligibility cleanly.

---

## 2. Three-Tiered Spherical Board & Terrain Geography

The board consists of **136 Voronoi provinces**, **60 Supply Centers**, and an initial **26 vertical tunnels** across three concentric shells:

| Layer | Shell Radii | Provinces | Supply Centers | Terrains |
| :--- | :--- | :--- | :--- | :--- |
| **Surface** (`surface`) | `3.854 – 4.35` | 56 | 21 | 56 `ice-land` |
| **Ice Caves** (`caves`) | `3.254 – 3.85` | 60 | 39 | 48 `dry-cavern`, 12 `flooded-cavern` *(all 12 are SCs)* |
| **Subsurface Ocean** (`ocean`) | `2.10 – 3.25` | 20 | 0 | 20 `abyssal-ocean` *(hydrothermal vents removed)* |
| **Total** | — | **136** | **60** | — |

### Borders & Dynamic Vertical Tunnels
- **Same-Layer Borders (`neighbors`):** Two provinces within the same shell are adjacent if their Voronoi polygons share an edge.
- **Vertical Tunnels (`tunnelsTo`):**
  - Initial board begins with **14 Surface ↔ Ice Caves** tunnels (`ice-land ↔ dry-cavern`) and **12 Ice Caves ↔ Subsurface Ocean** tunnels (`flooded-cavern ↔ abyssal-ocean`), each positioned radially at the geometric center of the overlap between its two connected provinces.
  - **Cruisers** may dynamically **Bore** new Surface ↔ Ice Caves tunnels or **Fill** existing Surface ↔ Ice Caves tunnels using the **`bore` (`B`)** order.
  - Both same-layer `neighbors` and cross-layer `tunnelsTo` count as **direct adjacency (1 hop)** for movement, support, retreats, sensor visibility, and convoy adjacency.

---

## 3. Unit Types, Occupancy & Special Capabilities

Each province holds **at most one unit** after adjudication.

| Unit Type | Legal Layers & Terrains | Can Cross Tunnels | Special Orders / Roles |
| :--- | :--- | :--- | :--- |
| **Army** (`army`) | **Surface** (`ice-land`), **Ice Caves** (`dry-cavern`, `flooded-cavern`) | Surface ↔ Ice Caves | Can be convoyed by Cruisers and Submarines |
| **Cruiser** (`cruiser`) | **Surface** (`ice-land`) only | Support Armies only | Convoy Armies; Support Armies into tunnel-connected Caves; **Bore / Fill Tunnel (`B`)** to any geometrically intersecting Ice Cave directly beneath |
| **Submarine** (`submarine`) | **Subsurface Ocean** (`abyssal-ocean`), **Ice Caves** (`flooded-cavern`) | `flooded-cavern` ↔ `abyssal-ocean` | Convoy Armies; **Sonar Ping (`P`)** while stationed in an `abyssal-ocean` province |

---

## 4. Fog of War, Visible Order Tooltips & Sonar Ping (`P`)

Roles are separated into **Power Players** (per-power passcode) and **Game Master (GM)** (omniscient).

### Standard Visibility
- **Surface Layer:** Always 100% visible to all players.
- **Ice Caves Layer:** Visible if currently **occupied** by a friendly unit, **owned as a Supply Center**, or **directly adjacent (1 hop)** to a friendly Cave/Surface unit or **owned Supply Center** (including via vertical tunnels from an owned Surface SC into an Ice Cave, but excluding downward visibility into Ocean provinces).
- **Subsurface Ocean Layer:** **Zero passive visibility** — units in the Ocean see only their own occupied province unless they execute a Sonar Ping.
- **Hover Tooltip & Sidebar Readout:** Whenever you hover a province containing a unit whose orders are visible to you (friendly live staged orders, visible historical orders in Timeline `Orders` mode, or all units for GM), those orders are explicitly written out in the sector tooltip.

### Sonar Ping (`ping`, Hotkey `P`)
- **Eligibility:** Submarines stationed in a **Subsurface Ocean** province (`abyssal-ocean` — **NOT** `flooded-cavern`) may issue a **`Ping`** order.
- **Resolution & Cutting:** Pings hold with base strength `1` (supportable via Support Hold) and **fail / are cut** by any valid foreign attack or dislodgement, identically to Support cutting.
- **Post-Adjudication Reveal Scope:** A successful Ping reveals **all provinces within 1 province of the pinging unit** (normal fog-of-war radius: the ping origin, adjacent Ocean neighbors, and directly tunneled Flooded Caverns) **plus all Ice Caves that geometrically overlap ONLY the province the pinging unit is situated in** (not Ice Caves above neighbor Ocean provinces).
- **Strict Post-Move Rule:** Ping reveals **only post-adjudication move results** (occupying units and SC owners resulting after movement/retreat adjudication). It **never** reveals the pre-adjudication board state or enemy hidden prior-turn orders.
- **Being-Pinged Alert (`!`):** Powers controlling any unit spotted inside another power's successful Ping sweep (and the GM) see a **red `!` alert** above the pinged unit, which can be toggled with the **Ping Alerts** dock button. The power issuing the Ping does **not** see `!` alerts on units it revealed. Timeline `Result` view preserves Ping `!` alerts, while Timeline `Orders` view never leaks them onto the pre-move board.

---

## 5. Orders Phase & Order Legality

During each `Orders` phase, units may issue one of seven order behaviors (any missing/unordered unit defaults to **Hold**):

1. **Hold (`HOLD`):** Defends in place (`strength 1`).
2. **Direct Move (`→`):** Moves 1 hop (`neighbors` or `tunnelsTo`) into an occupiable province.
3. **Convoyed Move (`⇒`, Armies only):** Moves to an occupiable province across a visible bridge of Cruisers/Submarines.
4. **Support (`S` Hold / Move):** Adds `+1` strength to an adjacent friend or ally; cut by valid foreign attack from outside the supported target or dislodgement. Surface Cruisers may also support Armies into (or holding in) tunnel-connected Ice Caves even though Cruisers cannot move there.
5. **Convoy (`C`, Cruisers & Submarines):** Transports a visible Army along a **non-repeating simple path** through the carrier.
6. **Ping (`PING`, Hotkey `P`, Ocean Submarines only):** Defends (`strength 1` + Hold supports), fails if validly attacked/dislodged, reveals all provinces within 1 province of the pinging unit plus Ice Caves directly above the pinging province post-adjudication (alerting spotted units' owners with `!`).
7. **Bore / Fill Tunnel (`BORE Cxx` / `FILL Cxx`, Hotkey `B`, Surface Cruisers only):** Targets any **geometrically intersecting Ice Cave** beneath the Cruiser's Surface province. Defends (`strength 1` + Hold supports), fails if validly attacked/dislodged. Executed **after** movement resolution: creates a new Surface ↔ Cave `TunnelLink` if none exists, or seals an existing link between those two provinces if one already exists. *(Mid-turn adjacency does not change until movement has finished).*

---

## 6. Movement, Retreats & Build Anywhere Adjudication

- **Movement Solver:** DATC Kruijswijk dependency solver with **Szykman Convoy Paradox** rule.
- **Supply Capture (Fall Only):** After Fall Orders & Retreats, occupied SCs transfer ownership and the server checks for **31+ SC Solo Victory**.
- **Retreat Phase:** Dislodged units may retreat 1 hop to an empty, uncontested, occupiable neighbor/tunnel destination (not attacker origin unless dislodged via convoy) or disband.
- **Winter Build Anywhere (`Build`):**
  - Positive delta (`ownedSCs > units`): Build an **Army** (`ice-land`/`dry-cavern`/`flooded-cavern`), **Cruiser** (`ice-land`), or **Submarine** (`flooded-cavern`) on **any unoccupied Supply Center currently owned** by the power, or Waive.
  - Negative delta: Disband excess units (auto-disband prioritizes greatest hop distance from owned SCs → Submarine → Cruiser → Army → alphabetical code).

---

## 7. Separate Timers, Partial Orders, Repeating 24h Grace & 3-NMR Auto-Pause

- **Configurable Separate Phase Timers:** At room creation, hosts set **Orders Timer** and **Retreats / Builds Timer** independently (both default to **3 days / 72 hours**).
- **Auto-Adjudication:**
  - Locking all required powers adjudicates immediately.
  - When the deadline expires, the server **automatically adjudicates** **unless** one or more required powers committed an **NMR**.
- **NMR Definition (0 Orders Only):**
  - A power incurs an NMR **only if it entered NO orders (`0`)** for that phase.
  - If a power submitted **at least 1 order** (or locked orders), remaining unordered units default to Hold (or Disband / Waive) and **no NMR is issued**.
- **Repeating 24h Grace & 3 Accumulated NMRs Auto-Pause:**
  - When a deadline expires with at least one NMR:
    - Each NMRing power increments its accumulated **`nmrCount`** (NMRs **do not** need to be consecutive; they accumulate across the game).
    - If **no** power hits `3` NMRs, the room enters a **24-hour Grace Period** (does not adjudicate yet; repeats another 24h grace on subsequent expiry if another power still has `0` orders < `3` NMRs).
    - Once any power hits **`nmrCount >= 3`**, that power enters Civil Disorder and the game **automatically pauses** until the **Game Master** resolves it (Takeover clears NMRs/Civil Disorder, Resume resets timers).
