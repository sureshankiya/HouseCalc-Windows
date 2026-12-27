# HouseCalc for Windows

Windows desktop edition of HouseCalc: a frozen copy of the calculator from
[sureshankiya/CAL](https://github.com/sureshankiya/CAL) (@ b39bc41, all branches combined) in a native window. Runs offline.
This repo is now the primary HouseCalc; CAL (browser version) is left unchanged.

**Install:** Actions → Windows build → latest run → Artifacts → `HouseCalc-Windows` → unzip →
`HouseCalc Setup 1.0.1.exe` (installer) or `HouseCalc 1.0.1.exe` (portable, no install).
The installer is not code-signed: on first run Windows SmartScreen asks — More info → Run anyway.


Full-house structural calculation package for wood-frame dwellings — Tedds-style
calculation sheets in the JoistCalc / StudCalc / TrussCalc report layout, to the
CBC / CRC, ASCE 7, NDS and companion standards. The scope, decisions and phases are
in [PLAN.md](PLAN.md).

HouseCalc is a design aid. Its output is valid only when reviewed, completed where
noted and stamped by the Engineer of Record.

## Phase 1

| Area | Included |
|---|---|
| Code cycles | 2025 CBC / CRC (2024 IBC / IRC, ASCE 7-22, NDS-2024) and 2022 CBC / CRC (2021 IBC / IRC, ASCE 7-16, NDS-2018); stamped on every sheet |
| Loads | Itemised dead-load assemblies (ASCE 7 Table C3.1-1a), IRC R301.5 / IBC 1607.1 live loads, roof live reduction (ASCE 7 §4.8.2), snow (pf, Cs, ps, minimum, rain-on-snow, unbalanced for W ≤ 20 ft) |
| Members | FJ floor joists, R rafters (ridge beam or ridge board with thrust, birdsmouth), CJ ceiling joists / rafter ties (tension, heel nailing), IJ TJI I-joists, B / H / RB beams, headers and ridge beams in sawn, built-up, glulam and SCL |
| Analysis | Stiffness-method beam solver, simple / continuous / cantilevered, ASCE 7 §4.3.3 pattern live load, every ASD combination with its own C_D |
| Load path | Reactions carried between members as point or line loads by load type; rafter thrust carried to the tie joists |
| Report | Cover with EOR block, contents and summary with package checks, criteria, loads, member sheets, schedules, general / specific notes, assumption log |
| Drawings | PDF viewer, sheet tags, manual review table (values confirmed before they are applied) |

## Phase 2

| Area | Included |
|---|---|
| Walls and posts | W stud bearing walls (StudCalc port, corrected): typical stud per load segment, stud packs under point loads, king studs at openings, C&C wind (ASCE 7 Fig. 30.3-1) with NDS Eq. 3.9-3, plate bearing with C_b, wind deflection with P-Δ; P posts: C_P about both axes, built-up K_f (NDS 15.3), eccentricity, end-grain and perpendicular bearing |
| Load takedown | Walls deliver base line loads and stud-pack point loads; posts deliver point loads; footings receive them by link; load-path summary sheet and package checks for uncarried reactions and untied uplift |
| Trusses / connectors | T truss reaction import (deferred submittal) with uplift and plate bearing; CN connectors (hangers, ties, caps, bases, straps) checked per ASD combination against the catalogue load-duration column and uplift; editable project hardware list with VERIFY status |
| Existing members | New / existing / existing-modified status on every member, field-verify assumptions and notes |
| Footings | F continuous and PF pad footings: service bearing, uplift, plain (ACI 318 Ch. 14) or reinforced flexure, one-way and two-way shear, IBC 1809.4 / 1809.7 / 1809.8 minimums, presumptive soil rule (IBC 1806.2) |
| Lateral | ASCE 7 ELF base shear and Fx, Ch. 28 Part 1 envelope wind (Load Cases A / B, §28.3.4 minimum), wall lines by tributary width; SW segmented shear walls (SDPWS-2021): unit shear, aspect factor, chord forces, end posts, hold-downs incl. stacked uplift, ACI 318-19 Ch. 17 hold-down anchors, sill bolts, seismic drift and wind deflection |
| Schedules | Framing, truss, beam / header, wall, post, shear wall, hold-down, connector and foundation schedules, hardware data used |

## Phase 3

| Area | Included |
|---|---|
| Steel | SB steel beams, headers and lintels (W, C, HSS; AISC 360-16 / 360-22, LRFD or ASD): flexure with LTB per unbraced segment and C_b (F2 / F3 / F7 / F8), shear (G2 / G4 / G5), deflection, web local yielding and crippling (J10), bearing on wood; fixed-end supports in the beam solver; SC HSS / pipe columns: E3 / E7 compression, H1 interaction with B1, eccentric beam bearing, wind on the column, wood beam bearing on the cap plate; BP base plates: DG1 small / large moment, J8 bearing, rod tension + shear + grout-pad bending (J3.7), column weld, ACI 318 Ch. 17 anchor group (tension breakout, pullout, blowout, steel and breakout shear Cases 1 and 2, pryout, interaction) |
| Diaphragms | RD / FD wood diaphragms (SDPWS Table 4.2A): F_px with the §12.10.1.1 limits, unit shear per span, aspect ratio, chords on the top plate with nailed or strapped splices, collector force profile along each wall line (Ω0 or the light-frame exception) |
| Lateral distribution | Wall-line plan positions with computed tributary widths; rigid-diaphragm distribution with inherent and accidental torsion, torsional-irregularity ratio; new models design each wall line for the larger of the flexible and rigid forces (saved projects keep their own setting) |
| Shear walls | FTAO walls (one opening, Diekmann rational method): pier and above / below unit shears, corner strap forces, pier aspect |
| Connections | ST shear transfer (clips or nails, required spacing), UP wind-uplift chain from the roof to the foundation, LG ledgers to wood rims, concrete or CMU (NDS 12.3 yield equations at the load angle) |
| Schedules | Steel beam / column, base plate, diaphragm, shear transfer / uplift and ledger schedules |

## Phase 4

| Area | Included |
|---|---|
| Concrete / CMU walls | CW-# stem and foundation walls: CMU per TMS 402 ASD (§8.3: P_a, cracked-section M_c at the applied P, F_v with M/(Vd), in-plane shear with F_vs and in-plane flexure, A_v / 3, prescriptive seismic reinforcement §7.4) and concrete per ACI 318-19 (P-M strength with φ from ε_t, member slenderness magnifier, one-way and in-plane shear, Table 11.6.1 minimums, 11.7 spacing); Timoshenko panel analysis (pinned / fixed / cantilever, parapet), wind, ASCE 7 §12.11.1 seismic, earth pressure, eccentric top load; load-path links from the walls above and to the footing |
| Foundations | HF-# shear-wall / hold-down footings (rigid-body overturning, eccentric bearing, sliding with IBC 1806.3 friction and passive, hold-down uplift length and longitudinal flexure); pads as thickened slabs under posts; slab-on-grade notes; TI-# tie-ins to existing concrete (drilled dowels / adhesive anchors, ACI 318 Ch. 17 bond, breakout, pryout, interaction; shear friction 22.9) |
| Trusses | T-# trusses designed in HouseCalc — TrussCalc geometry and joint solver ported (Fink, Howe, king, queen, king + queen, n-panel parallel chord Warren / Pratt); loads by type with balanced and unbalanced snow and wind uplift, ASCE 7 ASD combinations with C_D, member axial (C_P both axes), chord combined 3.9.1 / 3.9.2 with panel bending, heel bearing, tail bending, virtual-work deflection, nailed / bolted joints by NDS 12.3, metal plates from the manufacturer value |
| Drawings | AI-assisted extraction of a drawing page into the review table (server function, `ANTHROPIC_API_KEY` from the hosting environment, cost estimate before each run, results unconfirmed until the engineer confirms them) |
| Report | General notes generated from the designed members (codes, criteria, concrete, slab, masonry, wood, steel, connectors, post-installed anchors), special-inspection table (IBC Ch. 17), deferred submittals, field-verification list, consolidated hardware schedule; CMU / concrete wall, shear-wall footing, tie-in and truss schedules |
| Validation projects | **San Miguel** — 1109 San Miguel Avenue addition rebuilt from the permit drawings; **Truss check** — the 45 ft East Lincoln storage-building truss |

AI extraction needs an Anthropic API key set as `ANTHROPIC_API_KEY` in the environment that runs the server (never in the browser or the project file).

## Phase 5

| Area | Included |
|---|---|
| Validation | 14 portfolio permit sets transcribed (verification/portfolio/sets) and normalised to 94 cases; 1,110 printed Tedds values recomputed by the engine — 1,083 match, 27 documented differences, 0 unexplained (VALIDATION.md, `tests/validation.test.ts`, regenerate with `UPDATE_REGISTER=1 bunx vitest run tests/validation.test.ts`) |
| Fixes from validation | SDPWS 4.3.3.2.1 wind exception (WSP + gypsum wallboard additive), unblocked gypsum aspect 1.5:1, 1/2 in. gypsum sheathing and particleboard rows, opt-in 15/32 in. shear values (Table 4.3A footnote) |
| Locked versions | Engine 1.0.0 / data library 1.0 fingerprints (`src/engine/lock.json`) stamped on every sheet; project files record the build; `bun run lock` refuses a changed source under an unchanged version; modified builds print "UNLOCKED" |
| Retaining walls | RW-# cantilever walls, concrete or CMU stem: IBC 1807.2.3 sliding / overturning (1.5, 1.1 with 0.7E), bearing with partial contact, stem by the CW engine (one-way slab minimums for concrete stems, ACI 318-19 13.3.7.1), toe and heel flexure / shear per combination, minimum and longitudinal steel, dowel hook development |
| Decks | GP-# guard posts (200 lb, bending, shear, washer bearing, bolt tension, tension device); deck framing uses the joist / beam / post / ledger / pad modules with the 40 psf deck live load, wet service and incising; deck and retaining-wall notes; **Deck + RW** options project |
| Cold-formed steel | CS-# stud walls (optional): allowables from the manufacturer / SSMA table, demands, AISI S100-16 H1.2 with B₁ amplification, deflection |
| Sign-off | SIGNOFF.md — release checklist; items for the Engineer of Record are listed there |

## Rev. B — trusses from the Lovable apps

| Area | Included |
|---|---|
| Steel roof trusses | STR-# — Truss Report Master (STRUTURA) roof patterns (king, queen, Pratt, Howe, Warren, Fink, double Fink, fan, modified queen, scissors, north-light, bowstring, pitched parallel chord), 4–16 panels; sections and grades from the HouseCalc AISC library per group (top / bottom chord, end verticals, verticals, diagonals); direct-stiffness pin-jointed analysis; LRFD or ASD with wind down / uplift and unbalanced snow; AISC D2 yielding and rupture, E3 / E7 with in-plane and out-of-plane lengths, tail flexure, service deflection; sheet, schedule, notes, load path. Corrections to STRUTURA in PLAN.md §12.2 #9–#14 |
| Custom wood trusses | T-# "custom" configuration from Roof Truss Planner (TrussCalc): joint coordinates and member connections edited in the member panel, validated by TrussCalc's rules (2j − 3 members, bearings at (0, 0) and (span, 0), chords continuous, stable) before analysis |

## Review additions (engine 1.0.1-wip.18)

| Area | Included |
|---|---|
| Report fixes | Criteria-sheet ASD combinations follow the cycle's ASCE 7 edition (0.7S under 7-22); S_DS no longer garbled in relabelled combinations; pre-release (wip) builds print "pre-release build"; materials table by category (wood, concrete, steel, anchor rods, masonry, CFS); q_h / q_h K_d wording; ASCE 7-22 Table 26.11-1 exposure constants for K_z |
| Snow | Unbalanced gable surcharge for W > 20 ft (rafters, trusses); snow drift loads at roof steps (§7.7) and parapets / projections (§7.8) on joists, I-joists, beams, steel beams and walls; ASCE 7-22 W_2 input |
| Shear walls | Perforated shear walls (SDPWS-2021 4.3.3.5): C_o, v_max, chord / hold-down forces, uplift between hold-downs, nominal shear limit, deflection / C_o |
| Lateral | ASCE 7 Ch. 27 Part 1 directional MWFRS option; semi-rigid diaphragm distribution (Timoshenko beam on wall-line springs, diaphragm G_a per story) |
| Serviceability / fire | Optional floor vibration check on FJ / IJ (f ≥ 15 Hz, Dolan et al. 1999 — guidance); NDS Ch. 16 calculated fire resistance for exposed beams and posts |

## Feature additions (engine 1.0.1-wip.19)

| Area | Included |
|---|---|
| Built-up beams | Fastening between plies (nails or through-bolts) for top, one-side and two-side loading, NDS 12.3 yield values with C_D |
| Notches and holes | FJ / B: NDS 4.4.3 and IRC R502.8.1 limits, net-section bending and shear, end-notch shear (NDS Eq. 3.4-3) |
| Existing lumber | Full-length sistered joists (load shared by EI, both members checked, sister fastening); "no grade stamp" assumption flagged VERIFY |
| Portal frames / prefab panels | SSW-#: share of the wall line by capacity, in-plane shear, drift and anchorage against the values entered per product in the hardware list |
| Continuous rods | Rod tension (AISC 360 J3.6), bearing plate, displacement per story ≤ 0.20 in. (ICC-ES AC316), rod displacement in the shear wall drift |
| Seismic | ASCE 7 §12.14 simplified alternative (option); USGS S_DS / S_D1 lookup from the site address (confirm before apply) |
| CAD | Export DXF: schedules and general notes as an AutoCAD R12 DXF (text + table grid, NCS layers S-ANNO-SCHD / -NOTE / -TTLB) |

## Claude connector (MCP)

`mcp/server.ts` is an MCP server that gives Claude direct access to the HouseCalc engine — no
browser, no screenshots. Claude Code picks it up automatically from `.mcp.json` when opened in this
repository (approve the `housecalc` server once when asked; needs `bun install`).

| Tool | Does |
|---|---|
| `load_project` | open a `*.housecalc.json` file or a built-in project (new, example, sanMiguel, eastLincoln, deck, hillside) |
| `save_project` | write the project file (open it in the app to print the PDF / DOCX package) |
| `project_summary` | info, criteria, levels, marks, every member with callout, status, governing D/C |
| `get_member` | one member's input spec and full result: checks, reactions, flags, assumptions |
| `add_member` / `update_member` / `delete_member` | edit members; every edit is schema-validated before it is kept |
| `update_project` | info, criteria, assemblies, hardware, lateral, notes |
| `fill_from_markdown` / `export_markdown` | the same Markdown input sheet as Fill from .md / Export .md |
| `run_design` | design the whole package: package checks, load-path problems, member statuses |

Claude Desktop: add to `claude_desktop_config.json` (use the absolute path of this folder):

```json
{ "mcpServers": { "housecalc": { "command": "bun", "args": ["/path/to/CAL/mcp/server.ts"] } } }
```

Self-check: `bun run mcp:smoke`. `export_pdf` prints the full, typical or summary report (`format`) to PDF (US Letter, the app's
print layout) in a headless browser — Edge on Windows, else Playwright's Chromium — from the static
build, so run `bun run build:static` once first. The DOCX report still exports from the app.

## Use

```bash
bun install
bun run dev          # http://localhost:8080 (in a container without IPv6: bunx vite dev --host 127.0.0.1)
bun run build:static # browser-only single-page build (dist-artifact/housecalc.html); no AI extraction
bun run desktop      # desktop app (Electron window around the static build; offline)
bun run dist:desktop # Windows installer + portable .exe in dist-desktop/
```

The Windows installer is built by the **Windows build** GitHub Action on every push to `main` (or Actions → Windows build → Run workflow); download it from the run's Artifacts. The desktop app has no AI drawing extraction (same as the static build); everything else — calculations, sheets, PDF / Word / HTML export, project files — runs locally.

- **Example** loads a one-story example house; **Two-story** loads a two-story house on bearing walls, stacked shear walls and strip footings, drawn in the 3D model; **Hillside** loads a large house with every member type the 3D model holds (see below); **San Miguel** and **Truss check** load the Phase 4 validation projects; **Deck + RW** loads the Phase 5 options project; **New** / **Open… / Save** manage project files (`*.housecalc.json`).
- **Hillside sample** (196 members, made-up project): a wood-framed house of two stories over a concrete basement and a crawl space, a concrete and CMU garage with a terrace slab, a deck, a retaining wall and a steel workshop. Sawn, engineered, steel, cold-formed, concrete and masonry members, bearing, shear and non-bearing walls, headers, hip roof and dormer framing, trusses, diaphragms, pad and strip footings on soil springs, slabs on grade, hangers, clips, straps, hold-downs, base plates and anchors. Not in it: reactions from a truss supplier, prefabricated shear panels, bolted steel and wood connections entered by hand, and tie-ins to an existing building.
- **Concrete building sample** (made-up project): a one-story building of 40 × 24 ft with a 6 in. slab, beams and columns cast together and pad footings, small enough to check by hand and to run in STAAD.Pro beside HouseCalc.
- **Fill from .md…** fills the project — information, criteria, assemblies, levels, lateral, hardware and every member — from a Markdown input sheet (choose a `.md` file or paste it). **Export .md** writes the current project in the same format, which is also the template (`examples/example-house.housecalc.md`).
  - One `- path: value` line per field under `## Project`, and under `## Member MARK (kind)` for each member (e.g. `## Member B-1 (beam)`, then `- spans: [16]`). `| path | value |` table rows also work.
  - Members are matched by mark: existing marks are updated, new marks are added from the standard template for the kind, then the sheet's values applied. A list given in the sheet replaces the list.
  - **Check sheet** reports the values filled, members added / updated, template defaults used and keys that are not fields. Nothing is applied while a required field is missing or a value is invalid; the report names each one.
  - Apply to the current project, or start a new project from the sheet.
  - **Drawing PDFs without AI.** In Drawings & review table, **Read text → calc** reads the text layer of every
    page of an uploaded drawing PDF in the browser (nothing is sent anywhere): design criteria in the notes, beam /
    wall / footing schedules (beam sizes are matched to the mark on the neighbouring line, schedule rows win over
    plan labels), joist callouts, posts, HSS sizes, window / door sizes and the typical header schedule. It writes a
    drawing-data document, converts it and opens it in Fill from .md for review. What the text layer cannot give
    (outlined or scanned pages, a fraction lost from "HSS 6X6X1") is listed as an open item, not completed.
  - **Everything from the drawings goes into the calculation:** members and sizes, deflection limits, dead loads,
    the load path by mark (carport beam → carport posts → carport pads; beams "supported by posts" → posts → the pads
    at those posts; HSS posts → their pads), carport post height from the clear-height annotation, slab (thickness,
    reinforcement, vapor retarder, base, joints), concrete cover, soil-bearing source, and the drawing specifications
    (foundation, concrete / rebar, lap splices, slab, materials, sheathing, framing / fastening, installation,
    hold-down and connection notes) printed on the general notes sheet. Conflicts and open items go to the
    **import log** in the Project panel (shown in the app, not printed); each member lists its REQUIRED INPUT.
  - **Load path in a sheet:** `- Load from: B-1 B` (support by letter, number, left / right or name, `× 2`
    factor, `at 6 ft` for a point load on a beam or wall) links a member to another member's reaction by mark.
  - **Plain-language sheets.** Besides dotted paths, the reader takes engineering labels and units:
    `## Project` / `## Design criteria` with `- Wind speed: 95 mph`, `- Allowable soil bearing: 1,500 psf`,
    `- SDS / SD1: 1.10 / 0.62`, `| Roof live load | 20 | psf |` tables; one heading per member
    (`## B-1 (beam)`, `## Floor joist FJ-1`, `## PF-1`) with `- Size: (3) 1-3/4 x 11-7/8 LVL`, `- Span: 16'-6"`,
    `- Spacing: 16 in. o.c.`, `- Trib: 6 ft`, `- Dead load: 15 psf`, `- Live load: sleeping`,
    `- Point load: 1,200 lb L at 8 ft`, `- Deflection: L/360 live, L/240 total`, `- Pitch: 4:12`; or a schedule
    table with a **Mark** column (kind from a Kind column, the heading such as "Beam schedule", or the mark prefix).
    Feet-inches, fractions, ksf / ksi / kip are converted; every conversion is listed, unknown labels are listed with
    the nearest known label, and a bad value for a known field stops the apply. **Starter sheet** in the dialog loads
    a filled-in example; **Labels the sheet understands** lists them all.
  - A **drawing-data document** (a full-house calculation data extraction with criteria tables, beam / wall / footing schedules, a joist register and OCR text) is recognised and converted to an input sheet: project information, code cycle, criteria and one member per scheduled beam, bearing wall, footing, post and new joist / rafter. What the drawings do not give (spans, lengths, heights, trib widths, nailing, soil bearing) stays at the template value and is listed per member as REQUIRED INPUT — a check copy prints VERIFY until each is marked entered in the member editor (a final issue prints the values in use without the flag). Deflection limits, dead loads and the carport support dimension are read; headers are created for the scheduled openings from the drawings' typical header schedule (span = clear opening + bearing); the printed S_DS / S_D1 are checked against 2/3·F_a·S_s and 2/3·F_v·S_1. Conflicts and skipped items go to the project notes. Shear walls are listed in the notes for the Lateral setup.
- **Workbench**: a ribbon (Home, Model, Loads & criteria, Analysis & design, Report, Drawings), a navigator on the left (members by level with D/C and result, or one input panel at a time), the open view in the middle (3D model, calculation sheet, report, drawings), Properties of the selected member on the right, member results and validation in a dock at the bottom, and a status bar. Each dock opens and closes from the view tabs.
- **New project** (Home → New) takes a name, the bay spacings each way and the story heights, and opens the 3D model with those grids and levels ready to draw on. The model ribbon runs left to right in the order of the work: 1 Set up, 2 Draw, 3 Modify, 4 Check.
- **Start and recovery**: the program starts with an empty project and a start window (new, open, import, samples); it never reopens the last project by itself. Work that is in no file is kept while you model and offered in the *Recovery Manager* at the next start (recover, save to a file, delete; also in the File menu). Closing the window asks whether to save.
- **Run analysis** (F5, Analysis & design, Home): designs and checks every member, solves the 3D frame, checks equilibrium, the load path and the model, with its progress line by line, an Abort button and the errors, warnings and notes it found; a line selects its member. *Output file*: the input echo, joints, incidences, properties, combinations, applied loads against reactions, displacements, support reactions, member end forces and design results as plain text, to read, search and save. Long calculations (analysis, import, 3D frame, model check) run in a background process, so the window keeps answering.
- **STAAD.Pro, ETABS and SAP2000** (Home): *Export* writes the placed members with sections, releases, supports, loads and load combinations as a STAAD.Pro input file (`.std`), ETABS text file (`.e2k`) or SAP2000 text file (`.s2k`). *Import model…* reads a `.std` or `.e2k` / `.$et` file: beams, columns, sections and gravity loads become HouseCalc members, after a preview with a section for every property that has no HouseCalc match. Sloped and diagonal bars and horizontal loads are listed in the preview and left out.
- **3D model**: shaded physical, analytical and results views; view cube, parallel or perspective projection, zoom to selection, isolate / hide, plan and section cuts, contoured moment / shear / deflection diagrams with a scale, animated deflected shape, image export. **Edit model** holds the manual modelling tools, used as in STAAD.Pro or ETABS (nothing is read from drawings or built by itself):
  - *Draw* point by point (grid and end snaps, or typed points: `12, 16'-6"`; `@4, 0` from the last point), one after another with *Continuous*; *Quick draw* takes a grid line segment, an intersection or a bay per click, or every one inside a Shift-dragged window. The section, or another mark's section and loads, is chosen before drawing. *Plan* shows the work level alone from above.
  - *Elevation* (view toolbar) shows what is drawn on one grid line, in the physical, analytical and results views. Posts, beams, walls and footings can be drawn there: on the floor of the story clicked, or on every level inside the window.
  - *Grids, levels & frame generator*: each grid line and each level in a table, renamed, moved, added or removed on its own. What is drawn on a line or a level moves with it (or stays, as set), and a new story lifts the levels above.
  - *Opening* puts a door or window in a bearing wall with the jack and king studs of the general notes; *Edit → Stud packs under point loads* adds a (2) stud pack where the wall design needs one; *Edit → Put the ends on the grid* moves ends within 6 in. onto the grid lines.
  - *Floor opening* cuts a stair, skylight, chimney or attic opening in joists or rafters by two corners: the pieces beside it keep the mark, and tail members, flush headers and doubled trimmers are framed, linked and designed. No header or trimmer is made where a wall or beam already carries that edge. Not in trusses, in a hip roof, or across a ridge board.
  - *Join roofs* runs a wing into a larger roof (square or at an angle, up to its slope or its ridge): both keep their rafters, each to its own valleys. *Roof beams* draws and sizes the ridge, hip and valley beams of the selected roofs, or of all; the jack rafters load them, and the walls, by their length on plan. *Dormer* takes the two ends of the front wall on a slope: gable or one slope, wall height and pitch; the front wall, its header, doubled trimmers, ridge and valleys are framed, linked and designed. The roof and its beams follow a new pitch or a moved wall; deeper rafters keep the wall plate and raise the roof. Not included: overframed (California) valleys, openings in a joined roof, drift and sliding snow at valleys.
  - *Purlin* and *knee wall* under a roof slope by one click: drawn along the eave under both slopes of a gable, on posts, and taken into the rafter as a support (continuous rafter, reactions to the purlin or the wall).
  - *Stairs* draws a flight in two clicks, a corner at its head or foot and then the way it runs, from the work level to the level above: risers and treads follow the height, the stringers are cut or solid (sawn or engineered), and their load goes to the header or beam at the head. Risers, treads, width and flight height are held to IRC R311.7 (2021 numbering; R318.7 in 2024), 40 psf and a 300 lb concentrated load to Table R301.5; cut stringers are checked on the depth left under the notches (AWC DCA 6). On the framing and wall plans, in sections, details, schedules and the calculation sheet. The hanger at the head is entered; a flight with a landing is two flights and joists.
  - *Extend / trim* to a grid line, a member or the side of an area; *Offset*; *Copy and paste* between levels and projects (Ctrl+C, Ctrl+V); a right-click menu; named groups; members colored by size.
  - *Loads* (4 · Load): point loads, line loads over a member or between two points, and partitions drawn across joists, placed by clicking and drawn on the model.
  - *Angle* turns a framing area drawn by points (*Square to* a selected wall or beam sets it), and *Roof* chooses a gable, a hip or one slope. A beam takes a slope in Properties (rise in 12): vertical loads on the horizontal spans, bending and shear by cos θ, deflection by 1 / cos θ.
  - *Check model* lists members drawn twice or over each other, posts and footings out of line, members on one line that do not quite meet, bearings with nothing below and members without a design. A row selects its members.
  - *Move*, *Copy* (one, or an array at equal steps), *Rotate* (the members, or copies around a point; framing areas turn with their span), *Mirror*; *Move joint* takes every member end, post, footing and area corner at the point along; *Divide* cuts beams, bearing walls and strip footings with their loads; *Join* makes one continuous member of a row (3 spans at most). Ctrl-click, Shift-drag (window to the right, crossing to the left) and *Select by* pick several members.
  - *Assign* gives the selection a section, line, point or area loads, or matches it to one member.
  - *Tables → Geometry*: the coordinates of every member, typed in place, and a row to add members. *Tables → Forces along*: moment, shear and deflection of the selected member at tenth points and supports, with CSV export. *Tables → Materials*: a list of the pieces drawn, by size and stock length: board feet, engineered lumber, trusses, sheathing in 4x8 sheets, steel and bars by weight, concrete by volume, hold-downs and anchors, with CSV export for Excel. Net quantities of the new members placed on plan; no waste, laps, hooks, hangers, plates or nails. The ruler measures a plan distance.
  - Framing areas (joists, I-joists, ceiling joists) take their spans and overhangs from the walls and beams drawn below; a wall gets its stud pack where a beam or post lands on it, and loses it when the beam moves away.
  - The design follows the model: spans (on the supports drawn under a beam), lengths, heights and the load path are updated after each edit, and the message under the view says which. A design length entered different from the drawn one, or a load path linked by hand, is left alone. A typical location that outgrows its mark gets its own mark.
- **Plan underlay** (Model → Plan underlay): the architect's plan (a PDF page, an ASCII DXF or a picture) lies under a level, at scale, and the members are drawn over it by hand; nothing is read from it into the model. Scale from the list of drawing scales, the units of the DXF, or two points a known distance apart; **Move** puts a point of the plan on a grid. Drawing snaps to the centers of walls drawn as two faces 3 to 14 in. apart, and to line ends and crossings (not on scans and pictures). A level without a plan shows the one below. The file stays in the browser it was chosen in; the project keeps its name and place and asks for it on another computer. Not read: DWG and binary DXF (save as DXF or PDF), hatches, pictures and AEC objects in a DXF.
- **Frame generator and story copy** (3D model → Grids, levels & frame generator): columns, beams, joists and pads from bay spacings and story heights with the load path linked; a story copied to other levels with new marks or as typical members (with a lateral model entered by hand, shear walls stay with their wall line).
- **Lateral from the model** (Lateral tab → "Take plan size, stories, weights and wall lines from the 3D model"; on by itself when the first shear wall is drawn): stories, plan size, roof slope and height, seismic weights and wall lines come from the drawn walls, floors and roof, and follow every edit. Shear walls standing in one line (within 2 ft) make a wall line with its tributary width, length and openings; stacked walls and the line loads of the bearing wall a shear wall is in are found too. System, ρ, wind and seismic procedures, distribution, lump weights and names stay as entered. The diaphragm of each story is the rectangle around its own walls and roofs: a story smaller than the one below loads its own wall lines, and their forces come down on the lines under them, or on the lines at each side by the lever rule. Wind (and the semi-rigid distribution) uses the full plan width for every story. A **shear wall at an angle** works in the X and the Y line at its middle by its projected length (V = share × line force / cos θ), with seismic 100% + 30% and wind one direction or 75% of both (ASCE 7 nonparallel system); the rigid-diaphragm and building analyses take it as a spring at its angle.
- **3D frame results**: moment, shear, axial force, deflected shape and support reactions for the ASD envelope, one load case or one combination. The frame is braced sideways by the diaphragms and shear walls; no modal or P-Δ analysis.
- **Wind and seismic in the 3D frame** (3D model → Frame analysis → Wind and seismic, and the 3D frame sheet of the report): the force of each shear wall from the lateral analysis acts on the frame as its overturning V h / b, in the cases WX, WY, EX and EY and in the ASD combinations of ASCE 7 §2.4.1 and §2.4.5, both ways. Results: story shear and overturning against the reactions, hold-down uplift and drift of each wall with the dead load and the movement of what it stands on, largest and least footing reactions, and the beams, posts and pads under shear walls checked by their own design with the wall forces added (seismic with overstrength on beams and posts). *Check model* names those that fail. The cases go into the STAAD.Pro, ETABS and SAP2000 files. The share of each wall comes from the lateral analysis, not from the frame; a strip footing is checked by the hold-down footing member.
- **Roof wind** (rafter, wood truss and steel truss → *Roof wind*): uplift and downward pressure by zone from the project wind speed, exposure, roof height and slope (ASCE 7 Ch. 30 Part 1, Fig. 30.3-2 and 30.3-5, both editions: gable and hip roofs to 45°, single-slope roofs to 30°, overhangs included). Each member is loaded from the overhang to the ridge with the zones it crosses, and the net uplift goes to its ties, headers, walls, straps and footings. The downward pressure goes down the same path: every beam, header, wall, post and footing under the roof is designed for the uplift and for the downward wind, the larger demand of each check counts and the sheet names the direction. New rafters and trusses start at the gable-end (hip: hip-end) position, the largest pressures, because one mark covers the whole roof; pick *away from the gable ends* where the edge has its own mark. Steeper roofs and open porches or carports are not in these figures: type the pressure. Files saved with typed pressures keep them. The coefficients reproduce the pressures printed in 2021 and 2024 IRC Table R301.2.1(1), and for one slope the ASCE 7-16 wind guide example (`tests/roofWind.test.ts`).
- **Footings on soil springs** (3D model → Frame analysis → *Footings on soil springs*, off by default): each strip footing is a beam on the soil, with the pads cast with it and the footings it meets, instead of a rigid support. Where a footing is designed under a shear wall of the line (HF), its width, depth and bars count over its length. The modulus of subgrade reaction k_s is entered from the geotechnical report or taken from the allowable bearing pressure (Bowles Eq. 9-9). The soil does not pull: where a footing would lift, the combination is solved again without that soil. Results: soil pressure and settlement along each strip (ASD), bending and shear along it against its longitudinal bars (strength combinations), the diagrams in the results view and on the 3D frame sheet of the report. *Check model* names a strip that fails. The house wizard sizes the bars along its footings this way, turns the springs on and adds the 3D frame sheet to the package; a strip that needs more depth or width stays as it is. STAAD.Pro files carry the springs as KFY supports; ETABS and SAP2000 files as 1 ft struts of the same stiffness. Corner overlaps are counted for both strips, and torsion and stem walls are left out of the stiffness.
- **Concrete beams and columns cast together** (3D model → Frame analysis, off by default): no hinge where a concrete beam meets a concrete column. The frame then has the shear deformation of the concrete (5/6 of the section) and column bases pinned on the footings; the beams and columns are checked to ACI 318-19 with its moments under the strength combinations, live load on any set of spans: bending at the bottom and at the column face, shear at d from it, columns with axial load, moments about both axes and slenderness. *Check model* names what fails, and the 3D frame sheet of the report has the tables. The member sheets go with it: the beams have the rotational stiffness of the columns at their supports, the columns the joint moments of the beams. **Design reinforcement** picks the fewest bars and the widest stirrups and ties that pass, with the sections and bar sizes as they are. Frames braced against sidesway only: no lateral design of concrete moment frames. The STAAD.Pro file has the strength combinations and the concrete design commands (`CODE ACI 2014`, the newest edition of the batch design).
- **Compare with STAAD.Pro** (Frame analysis → *STAAD / SAP2000*): export the `.std`, run it, then import its `.anl`. Reactions, vertical displacements and member end forces are set side by side with the largest difference.
- **Building sections** (3D model → Edit model → Section line): draw the line on plan with two points; the first point is on the left of the drawing and the arrows show which way it looks. Each section is drawn from the 3D model, two to a sheet after the framing plans: what the line cuts in heavy lines, what is seen behind it in light lines, level elevations and heights, grid widths, roof pitch, slab, wall and footing tags, and notes with the size of each member and the detail it is drawn in. Every plan sheet gets the section markers. Framing is seen 2'-6" behind the cut; posts, their pads and the roof sheathing to the far side. Turn, move, rename and finish grade: Grids & stories. Grade is taken from the depth the strip footings are designed for where the model agrees with it, or entered; else none is drawn. Preview and DXF under Drawings.
- **Permit set** (Drawings tab): general notes, foundation, wall and framing plans, building sections, schedules and the details of the members in the project, on ARCH D sheets numbered S-0, S-1 …, with the drawing index. Page through the set, zoom, and export it as one PDF (vector, black) or DXF. The plans and sections drawn from the 3D model are part of the set unless the project brings its own plan sheets; the check box above the sheet turns them off. Schedules: beams, joists, headers, bearing walls (studs, sheathing, nailing, insulation, grade, loads, type; walls marked 2W in their own table), shear walls, hold-downs, posts, footings, concrete and masonry walls, slabs, and connections with the design force and the capacity.
- **Connections in the 3D model**: every joint of the load path has a connection (hangers, post caps and bases, ties and straps, shear tabs, base and bearing plates, dowels, sills, clips), drawn where it is, with its demand, hardware and D/C; the same connection has the same mark (C1, C2 …) in the model and in the connection schedule. *Create connections* designs the shear tabs and the base and bearing plates. A hold-down on a concrete wall or footing is checked for its anchor by ACI 318-19 Chapter 17, with anchor reinforcement where the breakout strength of the concrete is not enough.
- **Input fields** take feet-inches, fractions, kips and arithmetic (`12'-6"`, `3 1/2`, `2.5k`, `(13.2 + 17.9) / 2`). Loads can be taken from the joists or members that bear on a member. Properties and Validation list doubtful input: loads past the end of a member, members without load, reactions carried in part or twice.
- **Sizing**: *Find a size that passes* for one member, or Analysis & design → *Size failing* for every new member that fails; proposals only, applied on a click. *Optimize all members* looks for the lightest passing size of the members that pass too: joists, rafters, I-joists, beams, posts, stud walls, steel beams and columns, concrete beams, slabs and columns, footings, base and bearing plates and shear tabs. Masonry and concrete walls, shear walls and cold-formed members keep the size entered.
- **Full, typical or summary report** (Report tab): the full report prints every calculation sheet. The typical report prints one calculation per design (same section and material), for the member with the highest D/C, names the other members it stands for, and lists every member with its own D/C in the member summary. The summary prints the criteria, member summary, one result card per member and the schedules. PDF, Word, HTML and Print follow the choice. *Frame input listing* adds the nodes, elements, supports and loads of the 3D frame.
- **3D structural model in the report** (Report → Add to the report): the whole structure, each story with its wall and shear-wall marks, and the foundation with footing marks and sizes. Printed in both formats when the project has members placed on plan.
- **Title block** (Report → Title block & issue): project, section and sheet on every page; a firm name and logo, when entered, take the corner cell and are kept with the office defaults.
- **Issue status** (Project panel): **Final calculations** (default) prints the package as issued calculations — no design-aid disclaimer, no VERIFY / "to be verified" / "valid only when reviewed" wording, flags in black, no VERIFY package check or field-verification list; contractor field-verify notes for existing construction stay. **Check copy** prints the working copy with every unverified item in red and marked VERIFY. The app's member editor and hardware list still show what is unverified in either mode.
- **Export PDF** saves the report as a PDF (US Letter, real text in Liberation Sans — metric-compatible with Arial — vector borders, diagrams as images, title block on every page, table headers repeated when a table runs onto the next page, "Page n of N" footer, contents with page numbers, a bookmark for every sheet; a sheet that would spill a few lines onto another page is set tighter).
- **Export Word** saves the report as an editable .docx: one section per sheet, the title block as the page header, the footer with page numbers, the sheet body as a borderless description / expression table with the data tables nested.
- **Export HTML** saves the report as one standalone HTML file (open in a browser and print to PDF).
- **Print / Save PDF** opens the browser print dialog (US Letter); in the claude.ai Artifact view, where pages cannot print, it exports the PDF instead. Exporting and printing are blocked while any member has an error. In the Artifact view files are saved through the viewer's download confirmation.
- In a check copy, values in red are overrides or data marked VERIFY.

## Checks

```bash
bun run typecheck
bun run lint
bun run test                 # unit tests + engine vs. independent reference
bun run verify:reference     # regenerate verification/reference.json (Python, closed form)
bun run print-check          # with the dev server running: PDF of the example package, page / footer checks
bun run build
bun run lock                 # release only: lock the engine / data-library fingerprints (bump src/engine/version.ts first)
```

`verification/reference.py`, `reference_p2.py` … `reference_p5.py` are independent implementations (closed-form beam
formulas, three-moment equation, NDS, AISC 360 / DG1, ACI 318 Ch. 17, SDPWS and ASCE 7 provisions written from the
code text) — they do not use the TypeScript engine. `tests/reference*.test.ts` compare the engine with them.

## Layout

```
src/engine/core       code cycles, load types, ASCE 7 combinations, provenance, formatting
src/engine/data       NDS Supplement values, sections, glulam / SCL, TJI, data-library registry
src/engine/analysis   beam stiffness solver with pattern loading, Timoshenko wall panels, pin-jointed trusses
src/engine/design     NDS members and dowel fasteners, AISC 360 steel, DG1 base plates, ACI 318 concrete and anchors, TMS 402 masonry, sizing
src/engine/loads      dead, live, roof live, snow, deflection criteria
src/engine/members    member modules (FJ, R, CJ, IJ, B / H / RB, W, P, T, CN, F / PF, SW, SB, SC, BP, RD / FD, ST, UP, LG, CW, HF, TI)
src/engine/lateral    seismic and wind story forces, flexible and rigid wall-line distribution
src/engine/project    project schema, load-path design order, marks, storage, review table, notes, AI extraction plumbing
src/components        report primitives, diagrams, sheets, editors, drawing viewer
src/lib/aiExtract.ts  server function for AI drawing extraction
```

Reference design values are tagged with their source and edition; tables not yet
checked against the printed source print as VERIFY (data library `library.ts`).
