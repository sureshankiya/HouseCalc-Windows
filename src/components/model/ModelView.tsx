/**
 * 3D model view, three modes in the manner of analysis / BIM software:
 *  - Physical (Revit-like): members as built — plates, studs, sheathing, joists, rim boards,
 *    subfloor, trusses with webs, roof sheathing, posts, girders, pads and reinforcement;
 *  - Analytical (STAAD-like): centrelines, numbered nodes, supports, moment releases and the
 *    applied loads by load type;
 *  - Results: utilisation colour map, bending moment, shear, deflected shape and reactions
 *    from the HouseCalc member analyses.
 * Orbit / pan / zoom, preset views, click a member to open it in the editor.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type * as T from "three";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { LOAD_COLOR, DC } from "@/components/report/diagramColors";
import { ModelTables } from "./ModelTables";
import { analyseFrame, type FrameResult } from "@/lib/frameModel";
import { FramePanel } from "./FramePanel";
import { LoadPathPanel } from "./LoadPathPanel";
import {
  alongElement,
  buildModel3D,
  type CheckState,
  type Mat,
  type ModelMember,
  type ModelWall,
  type Stick,
  type Vec,
} from "@/lib/model3d";

type View = "iso" | "plan" | "front" | "side";
type Mode = "physical" | "analytical" | "results";
type ResultKind = "util" | "M" | "V" | "defl" | "react";
type Layer = "walls" | "framing" | "foundation";

const STATE_COLOR: Record<CheckState | "none", number> = {
  PASS: 0x15803d,
  FAIL: 0xdc2626,
  ERR: 0xd97706,
  none: 0x6b7280,
};
const MAT: Record<Mat, { color: number; opacity: number; edges: boolean }> = {
  wood: { color: 0xd2ad72, opacity: 1, edges: true },
  engineered: { color: 0xb7864a, opacity: 1, edges: true },
  sheathing: { color: 0xc9a26a, opacity: 0.35, edges: true },
  gypsum: { color: 0xf1f1f1, opacity: 0.25, edges: false },
  concrete: { color: 0xa8a8a8, opacity: 0.45, edges: true },
  rebar: { color: 0x7f1d1d, opacity: 1, edges: false },
  steel: { color: 0x7c8a99, opacity: 1, edges: true },
  masonry: { color: 0xb8a58c, opacity: 1, edges: true },
};
const MAT_NAME: Record<Mat, string> = {
  wood: "Sawn lumber",
  engineered: "Engineered wood",
  sheathing: "Wood structural panel",
  gypsum: "Gypsum board",
  concrete: "Concrete",
  rebar: "Reinforcement",
  steel: "Structural steel",
  masonry: "Masonry",
};
type Group = "walls" | "floor" | "roof" | "beam" | "post" | "steel" | "foundation";
const TYPE_COLOR: Record<Group, number> = {
  walls: 0xe6cfa3,
  floor: 0xc99b5f,
  roof: 0xa66a35,
  beam: 0x7a4a1f,
  post: 0x5f3a17,
  steel: 0x4f6b85,
  foundation: 0xa3a3a3,
};
const GROUP_NAME: Record<Group, string> = {
  walls: "Walls",
  floor: "Floor / ceiling framing",
  roof: "Roof framing",
  beam: "Beams / headers",
  post: "Posts",
  steel: "Steel",
  foundation: "Foundation",
};
const groupOf = (m: ModelMember): Group =>
  m.kind === "wall" || m.kind === "shearWall" || m.kind === "masonryWall"
    ? "walls"
    : m.kind === "joist" || m.kind === "ijoist" || m.kind === "ceilingJoist"
      ? "floor"
      : m.kind === "rafter" || m.kind === "truss" || m.kind === "woodTruss"
        ? "roof"
        : m.kind === "beam"
          ? "beam"
          : m.kind === "post"
            ? "post"
            : m.kind === "steelBeam" || m.kind === "steelColumn"
              ? "steel"
              : "foundation";
const ACTIVE = 0x2563eb;
const ANALYTICAL = 0x1d4ed8;
const SUPPORT = 0x374151;
const SHEAR_T = 0.5; // ft, drawn thickness of a shear-wall segment on its wall line

const ROOF_FRAMING = new Set<string>(["rafter", "truss", "woodTruss"]);
const layerOf = (m: ModelMember): Layer =>
  groupOf(m) === "walls" ? "walls" : groupOf(m) === "foundation" ? "foundation" : "framing";

/** utilisation colour: green to 0.5, through yellow at 0.9, red at 1.0 and over (STAAD-like ramp) */
function utilColor(r: number | undefined): number {
  if (r === undefined) return STATE_COLOR.none;
  const stops: [number, [number, number, number]][] = [
    [0, [37, 99, 235]],
    [0.5, [22, 163, 74]],
    [0.9, [234, 179, 8]],
    [1.0, [220, 38, 38]],
  ];
  if (r >= 1) return 0xdc2626;
  let i = 0;
  while (i < stops.length - 2 && r > stops[i + 1][0]) i++;
  const [r0, c0] = stops[i];
  const [r1, c1] = stops[i + 1];
  const t = Math.max(0, Math.min(1, (r - r0) / (r1 - r0)));
  const c = c0.map((v, k) => Math.round(v + (c1[k] - v) * t));
  return (c[0] << 16) | (c[1] << 8) | c[2];
}
const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;
const kips = (lb: number) => (Math.abs(lb) >= 1000 ? `${fmt(lb / 1000, 2)} k` : `${fmt(lb, 0)} lb`);

export function ModelView({
  project,
  design,
  activeId,
  onSelect,
  onProject,
}: {
  project: Project;
  design: ProjectDesign;
  activeId?: string;
  onSelect: (id: string) => void;
  /** change the project from the load-path panel (links, model builder, connectors) */
  onProject?: (fn: (p: Project) => Project) => void;
}) {
  const [frameOn, setFrameOn] = useState(false);
  const frameRun = useMemo((): { frame?: FrameResult; error?: string } => {
    if (!frameOn) return {};
    try {
      return { frame: analyseFrame(project, design) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [frameOn, project, design]);
  const model = useMemo(() => {
    const m = buildModel3D(project, design);
    const els = frameRun.frame?.elements;
    // the 3D frame's diagrams in place of each member's own design
    if (m && els)
      m.members = m.members.map((x) => {
        const e = els.get(`${x.id}#${x.k}`);
        return e
          ? { ...x, analytical: { ...x.analytical, element: { ...e, loads: x.analytical.element?.loads ?? {} } } }
          : x;
      });
    return m;
  }, [project, design, frameRun]);
  const host = useRef<HTMLDivElement>(null);
  const setViewRef = useRef<(v: View) => void>(undefined);
  const camState = useRef<{ pos: T.Vector3; target: T.Vector3; zoom: number }>(undefined);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const [mode, setMode] = useState<Mode>("physical");
  const [result, setResult] = useState<ResultKind>("util");
  const [loadCase, setLoadCase] = useState<LoadType | "all" | "none">("all");
  const [roof, setRoof] = useState(true);
  const [labels, setLabels] = useState(true);
  const [nodeNos, setNodeNos] = useState(false);
  const [floors, setFloors] = useState(true);
  const [colorBy, setColorBy] = useState<"material" | "type" | "check">("material");
  const [bw, setBw] = useState(false);
  const [sheathing, setSheathing] = useState(true);
  const [grids, setGrids] = useState(true);
  const [tags, setTags] = useState<"mark" | "size">("mark");
  const [showTables, setShowTables] = useState(false);
  /** section cuts: keep below the plan cut elevation / behind the vertical section at plan Y (ft) */
  const [cutZ, setCutZ] = useState<number | undefined>();
  const [cutY, setCutY] = useState<number | undefined>();
  const cutRef = useRef<{ z?: number; y?: number }>({});
  const applyCutRef = useRef<() => void>(undefined);
  useEffect(() => {
    cutRef.current = { z: cutZ, y: cutY };
    applyCutRef.current?.();
  }, [cutZ, cutY]);
  const [layers, setLayers] = useState<Record<Layer, boolean>>({ walls: true, framing: true, foundation: true });
  /** "all", "only:<level id>" or "upto:<level id>" */
  const [level, setLevel] = useState("all");

  const presentTypes = useMemo(
    () => LOAD_TYPES.filter((t) => model?.members.some((m) => (m.analytical.element?.loads[t]?.length ?? 0) > 0)),
    [model],
  );

  useEffect(() => {
    const el = host.current;
    if (!model || !el) return;
    let cleanup = () => {};
    let disposed = false;
    void (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      const { CSS2DRenderer, CSS2DObject } = await import("three/examples/jsm/renderers/CSS2DRenderer.js");
      if (disposed) return;

      // plan (X, Y, Z up) → three (x, y up, z toward the viewer of the front elevation)
      const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
      const V = (p: Vec) => v3(p[0], p[1], p[2]);
      const UP = new THREE.Vector3(0, 1, 0);
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(mode === "physical" && !bw ? 0xf5f6f8 : 0xffffff);
      scene.add(new THREE.HemisphereLight(0xffffff, 0xb0b0b0, 1.1));
      const sun = new THREE.DirectionalLight(0xffffff, 1.2);
      sun.position.set(30, 60, 40);
      scene.add(sun);
      const fill = new THREE.DirectionalLight(0xffffff, 0.4);
      fill.position.set(-40, 20, -30);
      scene.add(fill);

      const { min, max } = model.bounds;
      const R = Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, 5);
      const sym = R * 0.02; // symbol size, ft

      const ink = new THREE.LineBasicMaterial({ color: 0x111111 });
      const edges = (g: T.BufferGeometry, parent: T.Object3D, mat: T.LineBasicMaterial = ink) =>
        parent.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 1), mat));
      /** labels, decluttered on every frame: the selected member's first, then values, then member marks */
      const labelObjs: { o: T.Object3D; el: HTMLElement; pri: number }[] = [];
      const label = (text: string, at: T.Vector3, cls = "", force = false) => {
        if (!labels && !force) return;
        const d = document.createElement("div");
        d.textContent = text;
        d.className = `whitespace-nowrap rounded-sm border border-neutral-400 bg-white/90 px-1 text-[10px] leading-tight text-black ${cls}`;
        const o = new CSS2DObject(d);
        o.position.copy(at);
        scene.add(o);
        labelObjs.push({ o, el: d, pri: cls.includes("border-blue-600") ? 0 : force ? 1 : 2 });
      };
      /** grid bubbles and level datums: always drawn, never decluttered */
      const tagAt = (text: string, at: T.Vector3, cls: string) => {
        const d = document.createElement("div");
        d.textContent = text;
        d.className = cls;
        const o = new CSS2DObject(d);
        o.position.copy(at);
        scene.add(o);
        labelObjs.push({ o, el: d, pri: -1 });
      };
      const pickable: T.Object3D[] = [];
      const levelNo = new Map(model.memberLevels.map((l, i) => [l.id, i]));
      const [lvMode, lvId] = level.split(":");
      const visible = (m: ModelMember) =>
        layers[layerOf(m)] &&
        (lvMode === "all" ||
          (lvMode === "only" ? m.levelId === lvId : (levelNo.get(m.levelId) ?? 0) <= (levelNo.get(lvId) ?? 0)));

      /** placement of a unit box as the piece: vertical pieces turned by yaw, others along their axis */
      const dummy = new THREE.Object3D();
      const matrixOf = (st: Stick) => {
        const a = V(st.a);
        const b = V(st.b);
        const len = Math.max(a.distanceTo(b), 0.01);
        const vertical = Math.abs(st.b[2] - st.a[2]) > Math.hypot(st.b[0] - st.a[0], st.b[1] - st.a[1]);
        dummy.position.copy(a).add(b).multiplyScalar(0.5);
        dummy.rotation.set(0, vertical ? (st.yaw ?? 0) : 0, 0);
        if (vertical) dummy.scale.set(st.w, len, st.d);
        else {
          dummy.lookAt(b);
          dummy.scale.set(st.w, st.d, len);
        }
        dummy.updateMatrix();
        return dummy.matrix;
      };
      const stick = (st: Stick, mat: T.Material) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
        mesh.applyMatrix4(matrixOf(st));
        return mesh;
      };

      // pieces merged into one mesh (and one edge set) per material: a few draw calls however large the model
      const unit = new THREE.BoxGeometry(1, 1, 1);
      const unitPos = unit.getAttribute("position").array;
      const unitNrm = unit.getAttribute("normal").array;
      const unitIdx = unit.getIndex()!.array;
      const unitEdges = new THREE.EdgesGeometry(unit).getAttribute("position").array;
      const batches = new Map<T.Material, { sticks: Stick[]; ids: string[]; edge?: T.LineBasicMaterial }>();
      const addStick = (st: Stick, mat: T.Material, id: string, edge?: T.LineBasicMaterial) => {
        const b = batches.get(mat) ?? { sticks: [], ids: [], edge };
        b.sticks.push(st);
        b.ids.push(id);
        batches.set(mat, b);
      };
      const flush = () => {
        const v = new THREE.Vector3();
        const nm = new THREE.Matrix3();
        for (const [mat, { sticks, ids, edge }] of batches) {
          const nv = unitPos.length / 3;
          const pos = new Float32Array(sticks.length * unitPos.length);
          const nrm = new Float32Array(sticks.length * unitNrm.length);
          const idx = new Uint32Array(sticks.length * unitIdx.length);
          const ed = edge ? new Float32Array(sticks.length * unitEdges.length) : undefined;
          sticks.forEach((st, k) => {
            const mx = matrixOf(st);
            nm.getNormalMatrix(mx);
            for (let i = 0; i < nv; i++) {
              v.fromArray(unitPos, i * 3)
                .applyMatrix4(mx)
                .toArray(pos, (k * nv + i) * 3);
              v.fromArray(unitNrm, i * 3)
                .applyMatrix3(nm)
                .normalize()
                .toArray(nrm, (k * nv + i) * 3);
            }
            for (let i = 0; i < unitIdx.length; i++) idx[k * unitIdx.length + i] = unitIdx[i] + k * nv;
            if (ed)
              for (let i = 0; i < unitEdges.length / 3; i++)
                v.fromArray(unitEdges, i * 3)
                  .applyMatrix4(mx)
                  .toArray(ed, k * unitEdges.length + i * 3);
          });
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
          g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
          g.setIndex(new THREE.BufferAttribute(idx, 1));
          const mesh = new THREE.Mesh(g, mat);
          mesh.userData.ids = ids; // box k = triangles 12k … 12k + 11
          pickable.push(mesh);
          scene.add(mesh);
          if (ed) {
            const lg = new THREE.BufferGeometry();
            lg.setAttribute("position", new THREE.BufferAttribute(ed, 3));
            scene.add(new THREE.LineSegments(lg, edge));
          }
        }
        unit.dispose();
      };

      // ----- lateral-model geometry (projects without placed members) -----
      const wallShape = (w: ModelWall) => {
        const s = new THREE.Shape();
        s.moveTo(0, 0).lineTo(w.length, 0).lineTo(w.length, w.height).lineTo(0, w.height).closePath();
        for (const o of w.openings) {
          const a = Math.max(0, o.x);
          const b = Math.min(w.length, o.x + o.w);
          const top = Math.min(w.height - 0.05, o.sill + o.h);
          if (b - a < 0.05 || top <= o.sill) continue;
          const bot = Math.max(o.sill, 0.001);
          const hole = new THREE.Path();
          hole.moveTo(a, bot).lineTo(b, bot).lineTo(b, top).lineTo(a, top).closePath();
          s.holes.push(hole);
        }
        return s;
      };
      const place = (o: T.Object3D, w: ModelWall) => {
        o.position.copy(v3(w.x0, w.y0, w.z0));
        if (w.dir === "Y") o.rotation.y = Math.PI / 2;
      };
      // the lateral model's simplified shell, when no member carries real geometry
      const shell = !model.members.length;
      // physical view: the lateral model framed (shear walls, the rest of the lines, roof framing, footing)
      const framed = mode === "physical" ? model.framing.filter((f) => layers[layerOf(f)]) : [];
      const roofFramed = framed.some((f) => ROOF_FRAMING.has(f.kind));
      if (floors && shell)
        for (const lv of model.levels) {
          const g = new THREE.PlaneGeometry(model.Lx, model.Ly);
          g.rotateX(-Math.PI / 2);
          g.translate(model.Lx / 2, lv.z, -model.Ly / 2);
          scene.add(
            new THREE.Mesh(
              g,
              new THREE.MeshBasicMaterial({
                color: 0xd4d4d8,
                transparent: true,
                opacity: 0.25,
                side: THREE.DoubleSide,
                depthWrite: false,
              }),
            ),
          );
          edges(g, scene, new THREE.LineBasicMaterial({ color: 0x737373 }));
          label(`${lv.name}  EL ${fmtFtIn(lv.z)}`, v3(model.Lx + 1, model.Ly, lv.z), "text-neutral-600");
        }
      const lineMat = new THREE.MeshLambertMaterial({
        color: 0xe5e7eb,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      for (const w of shell && !framed.length ? model.lines : []) {
        const g = new THREE.ShapeGeometry(wallShape(w));
        const grp = new THREE.Group();
        grp.add(new THREE.Mesh(g, lineMat));
        edges(g, grp, new THREE.LineBasicMaterial({ color: 0x525252 }));
        place(grp, w);
        scene.add(grp);
        label(w.id, w.dir === "X" ? v3(-2, w.y0, w.z0) : v3(w.x0, w.y0 + w.length + 2, w.z0), "font-semibold");
      }
      for (const w of model.shearWalls.filter((q) => !framed.some((f) => f.id === q.memberId))) {
        const g = new THREE.ExtrudeGeometry(wallShape(w), { depth: SHEAR_T, bevelEnabled: false });
        g.translate(0, 0, -SHEAR_T / 2);
        const active = w.memberId === activeId;
        const color = active ? ACTIVE : mode === "results" ? utilColor(w.ratio) : STATE_COLOR[w.state ?? "none"];
        const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color }));
        mesh.userData.memberId = w.memberId;
        pickable.push(mesh);
        const grp = new THREE.Group();
        grp.add(mesh);
        edges(g, grp);
        place(grp, w);
        scene.add(grp);
        const mid =
          w.dir === "X"
            ? v3(w.x0 + w.length / 2, w.y0, w.z0 + w.height)
            : v3(w.x0, w.y0 + w.length / 2, w.z0 + w.height);
        label(`${w.label}${w.ratio !== undefined ? `  ${fmt(w.ratio, 2)}` : ""}`, mid, active ? "border-blue-600" : "");
      }
      if (roof && shell && model.roof && mode === "physical" && !roofFramed) {
        const { ridge, eave, rise } = model.roof;
        const X = model.Lx;
        const Y = model.Ly;
        const top = eave + rise;
        const p =
          ridge === "X"
            ? [v3(0, 0, eave), v3(X, 0, eave), v3(X, Y / 2, top), v3(0, Y / 2, top), v3(0, Y, eave), v3(X, Y, eave)]
            : [v3(0, 0, eave), v3(0, Y, eave), v3(X / 2, Y, top), v3(X / 2, 0, top), v3(X, 0, eave), v3(X, Y, eave)];
        const tri = [0, 1, 2, 0, 2, 3, 4, 3, 2, 4, 2, 5, 0, 3, 4, 1, 5, 2];
        const g = new THREE.BufferGeometry().setFromPoints(tri.map((i) => p[i]));
        g.computeVertexNormals();
        scene.add(
          new THREE.Mesh(
            g,
            new THREE.MeshLambertMaterial({
              color: 0xa8a29e,
              transparent: true,
              opacity: 0.4,
              side: THREE.DoubleSide,
              depthWrite: false,
            }),
          ),
        );
        edges(g, scene, new THREE.LineBasicMaterial({ color: 0x404040 }));
        label(`Ridge  EL ${fmtFtIn(top)}`, p[ridge === "X" ? 2 : 3]);
      }

      // ----- placed members -----
      const members = [
        ...model.members.filter(visible),
        ...framed.filter((f) => roof || !(ROOF_FRAMING.has(f.kind) || f.kind === "ceilingJoist")),
      ];
      const labelOf = (m: ModelMember, extra = "") =>
        `${m.label}${tags === "size" && m.tag ? ` ${m.tag}` : ""}${
          m.analytical.element?.typical || m.kind === "truss" || m.kind === "woodTruss" ? " (typ.)" : ""
        }${extra}`;

      // structural grids and level datums (drawing aids)
      if (grids) {
        const gz = model.datums[0]?.z ?? 0;
        const gmat = new THREE.LineDashedMaterial({ color: 0x6b7280, dashSize: R * 0.05, gapSize: R * 0.02 });
        for (const g of model.grids) {
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([v3(...g.a, gz), v3(...g.b, gz)]), gmat);
          line.computeLineDistances();
          scene.add(line);
          for (const p of [g.a, g.b])
            tagAt(
              g.name,
              v3(...p, gz),
              "flex h-5 w-5 items-center justify-center rounded-full border border-black bg-white text-[10px] font-semibold text-black",
            );
        }
        const dmat = new THREE.LineDashedMaterial({ color: 0x9ca3af, dashSize: R * 0.03, gapSize: R * 0.015 });
        for (const d of model.datums) {
          const a = v3(min[0] - 4, min[1] - 4, d.z);
          const b = v3(max[0] + 4, min[1] - 4, d.z);
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), dmat);
          line.computeLineDistances();
          scene.add(line);
          tagAt(
            `▽ ${d.name}  EL ${fmtFtIn(d.z)}`,
            b,
            "whitespace-nowrap border-b border-black bg-white/80 px-1 text-[10px] leading-tight text-black",
          );
        }
      }

      if (mode === "physical") {
        const mats = new Map<string, T.Material>();
        const matFor = (color: number, opacity: number) => {
          const key = `${color}-${opacity}-${bw}`;
          if (!mats.has(key)) {
            const common = {
              color,
              transparent: opacity < 1,
              opacity,
              depthWrite: opacity >= 1,
              side: opacity < 1 ? THREE.DoubleSide : THREE.FrontSide,
              // faces pushed back so the edges draw crisply over them
              polygonOffset: true,
              polygonOffsetFactor: 1,
              polygonOffsetUnits: 1,
            };
            mats.set(
              key,
              bw
                ? new THREE.MeshBasicMaterial(common)
                : new THREE.MeshStandardMaterial({ ...common, roughness: 0.85, metalness: 0 }),
            );
          }
          return mats.get(key)!;
        };
        const edgeMat = bw
          ? new THREE.LineBasicMaterial({ color: 0x111111 })
          : new THREE.LineBasicMaterial({ color: 0x3f3f46, transparent: true, opacity: 0.35 });
        for (const m of members) {
          const active = m.id === activeId;
          for (const st of m.physical) {
            const spec = MAT[st.mat ?? "wood"];
            const panel = st.mat === "sheathing" || st.mat === "gypsum";
            const structural = !panel && st.mat !== "rebar";
            if (panel && (!sheathing || bw)) continue;
            let color = spec.color;
            let opacity = spec.opacity;
            if (bw) {
              color = st.mat === "rebar" ? 0x111111 : 0xffffff;
              opacity = 1;
            } else if (structural && colorBy === "type") color = TYPE_COLOR[groupOf(m)];
            else if (structural && colorBy === "check") color = STATE_COLOR[m.state ?? "none"];
            if (active && structural) color = ACTIVE;
            addStick(st, matFor(color, opacity), m.id, spec.edges || bw ? edgeMat : undefined);
          }
          if (sheathing && !bw)
            for (const q of m.panels) {
              const tri = q.pts.slice(1, -1).flatMap((_, i) => [q.pts[0], q.pts[i + 1], q.pts[i + 2]]);
              const g = new THREE.BufferGeometry().setFromPoints(tri.map(V));
              g.computeVertexNormals();
              // one face, where a sheathing box shows two: more opaque to read the same
              const mesh = new THREE.Mesh(g, matFor(MAT[q.mat].color, Math.min(1, MAT[q.mat].opacity * 1.6)));
              mesh.userData.memberId = m.id;
              pickable.push(mesh);
              scene.add(mesh);
              scene.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(q.pts.map(V)), edgeMat));
            }
          if (m.label) label(labelOf(m), V(m.at).add(new THREE.Vector3(0, 0.4, 0)), active ? "border-blue-600" : "");
        }
        flush();
      } else {
        const colorMats = new Map<number, T.Material>();
        // analytical model: centrelines, surfaces, nodes, supports, releases
        for (const m of members) {
          const active = m.id === activeId;
          const color = active ? ACTIVE : mode === "results" ? utilColor(m.ratio) : bw ? 0x111111 : ANALYTICAL;
          for (const s of m.analytical.surfaces) {
            const g = new THREE.BufferGeometry().setFromPoints([0, 1, 2, 0, 2, 3].map((i) => V(s[i])));
            g.computeVertexNormals();
            const mesh = new THREE.Mesh(
              g,
              new THREE.MeshBasicMaterial({
                color: mode === "results" ? color : bw ? 0xd4d4d4 : 0x93c5fd,
                transparent: true,
                opacity: 0.22,
                side: THREE.DoubleSide,
                depthWrite: false,
              }),
            );
            mesh.userData.memberId = m.id;
            pickable.push(mesh);
            scene.add(mesh);
            const outline = new THREE.LineLoop(
              new THREE.BufferGeometry().setFromPoints(s.map(V)),
              new THREE.LineBasicMaterial({ color }),
            );
            scene.add(outline);
          }
          if (mode === "results") {
            // thick centrelines in the utilisation colour
            if (!colorMats.has(color)) colorMats.set(color, new THREE.MeshLambertMaterial({ color }));
            for (const [a, b] of m.analytical.lines)
              addStick({ a, b, w: sym * 0.35, d: sym * 0.35 }, colorMats.get(color)!, m.id);
          } else if (m.analytical.lines.length) {
            const g = new THREE.BufferGeometry().setFromPoints(m.analytical.lines.flat().map(V));
            const seg = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color }));
            seg.userData.memberId = m.id;
            pickable.push(seg);
            scene.add(seg);
          }
          // supports
          const supMat = new THREE.MeshLambertMaterial({ color: SUPPORT });
          for (const s of m.analytical.supports) {
            const at = V(s.at);
            if (s.kind === "pin" || s.kind === "roller") {
              const cone = new THREE.Mesh(new THREE.ConeGeometry(sym, sym * 1.4, 4), supMat);
              cone.position.copy(at).add(new THREE.Vector3(0, -sym * 0.7, 0));
              scene.add(cone);
              if (s.kind === "roller") {
                const cyl = new THREE.Mesh(new THREE.SphereGeometry(sym * 0.35, 10, 8), supMat);
                cyl.position.copy(at).add(new THREE.Vector3(0, -sym * 1.75, 0));
                scene.add(cyl);
              }
            } else if (s.kind === "fixed") {
              const plate = new THREE.Mesh(new THREE.BoxGeometry(sym * 3, sym * 0.4, sym * 3), supMat);
              plate.position.copy(at).add(new THREE.Vector3(0, -sym * 0.2, 0));
              scene.add(plate);
              edges(plate.geometry, plate);
            } else {
              const len = m.analytical.surfaces[0]
                ? V(m.analytical.surfaces[0][0]).distanceTo(V(m.analytical.surfaces[0][1]))
                : sym * 4;
              const d = s.dir ?? [1, 0, 0];
              const bar = stick(
                {
                  a: [s.at[0] - (d[0] * len) / 2, s.at[1] - (d[1] * len) / 2, s.at[2] - sym * 0.3],
                  b: [s.at[0] + (d[0] * len) / 2, s.at[1] + (d[1] * len) / 2, s.at[2] - sym * 0.3],
                  w: sym * 1.2,
                  d: sym * 0.6,
                },
                supMat,
              );
              scene.add(bar);
            }
          }
          if (mode === "analytical")
            for (const r of m.analytical.releases) {
              const d = document.createElement("div");
              d.className = "h-2 w-2 rounded-full border border-black bg-white";
              const o = new CSS2DObject(d);
              o.position.copy(V(r));
              scene.add(o);
            }
          const util = m.ratio !== undefined ? `  ${fmt(m.ratio, 2)}` : "";
          if (mode === "analytical" || result === "util")
            label(
              labelOf(m, mode === "results" ? util : ""),
              V(m.at).add(new THREE.Vector3(0, 0.4, 0)),
              active ? "border-blue-600" : "",
            );
        }
        flush();
        // nodes, one instanced mesh
        const nodes = new THREE.InstancedMesh(
          new THREE.SphereGeometry(sym * 0.32, 10, 8),
          new THREE.MeshBasicMaterial({ color: 0x111827 }),
          model.nodes.length,
        );
        model.nodes.forEach((nd, i) => {
          dummy.position.copy(V(nd.at));
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          nodes.setMatrixAt(i, dummy.matrix);
        });
        scene.add(nodes);
        for (const nd of model.nodes) {
          if (nodeNos)
            label(
              `N${nd.n}`,
              V(nd.at).add(new THREE.Vector3(sym, sym, 0)),
              "border-transparent bg-transparent text-blue-800",
              true,
            );
        }

        // applied loads (analytical mode)
        if (mode === "analytical" && loadCase !== "none") {
          const types = loadCase === "all" ? presentTypes : [loadCase];
          const ws = members.flatMap((m) =>
            types.flatMap((t) =>
              (m.analytical.element?.loads[t] ?? []).map((l) => Math.max(Math.abs(l.w1 ?? 0), Math.abs(l.w2 ?? 0))),
            ),
          );
          const wMax = Math.max(1, ...ws);
          const H = R * 0.14;
          for (const m of members) {
            const e = m.analytical.element;
            if (!e) continue;
            // values on the selected member, or on all members for one load type (all types at once overlap)
            const active = m.id === activeId;
            const tag = active || (labels && loadCase !== "all");
            types.forEach((t, k) => {
              const col = new THREE.Color(LOAD_COLOR[t]).getHex();
              const lift = new THREE.Vector3(0, sym * 0.6 * k, 0);
              for (const l of e.loads[t] ?? []) {
                if (l.kind === "point" && l.P !== undefined && l.x !== undefined) {
                  const tip = V(alongElement(e, l.x)).add(lift);
                  scene.add(
                    new THREE.ArrowHelper(
                      new THREE.Vector3(0, -1, 0),
                      tip.clone().add(new THREE.Vector3(0, H, 0)),
                      H,
                      col,
                      sym * 1.2,
                      sym * 0.7,
                    ),
                  );
                  if (tag) label(`P = ${kips(l.P)} ${t}`, tip.clone().add(new THREE.Vector3(0, H + sym, 0)), "", true);
                  continue;
                }
                const x1 = l.x1 ?? 0;
                const x2 = l.x2 ?? e.total;
                const w1 = l.w1 ?? 0;
                const w2 = l.kind === "linear" ? (l.w2 ?? w1) : w1;
                const n = Math.max(2, Math.round(((x2 - x1) / e.total) * 12));
                const tops: T.Vector3[] = [];
                for (let i = 0; i <= n; i++) {
                  const x = x1 + ((x2 - x1) * i) / n;
                  const w = w1 + ((w2 - w1) * i) / n;
                  const h = Math.max(sym, (Math.abs(w) / wMax) * H);
                  const tip = V(alongElement(e, x)).add(lift);
                  const tail = tip.clone().add(new THREE.Vector3(0, h, 0));
                  tops.push(tail);
                  scene.add(new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), tail, h, col, sym * 0.7, sym * 0.45));
                }
                scene.add(
                  new THREE.Line(
                    new THREE.BufferGeometry().setFromPoints(tops),
                    new THREE.LineBasicMaterial({ color: col }),
                  ),
                );
                const wm = (w1 + w2) / 2;
                if (tag)
                  label(
                    `${active && l.label ? `${l.label}: ` : ""}${fmt(wm, 0)} plf ${t}`,
                    tops[Math.floor(tops.length / 2)].clone().add(new THREE.Vector3(0, sym * 0.8, 0)),
                    "",
                    true,
                  );
              }
            });
          }
        }

        // results diagrams
        if (mode === "results" && result !== "util") {
          const els = members.filter((m) => m.analytical.element).map((m) => ({ m, e: m.analytical.element! }));
          const absMax = (xs: number[]) => xs.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
          const H = R * 0.16;
          if (result === "M" || result === "V") {
            const sMax = Math.max(
              1e-9,
              ...els.map(({ e }) => (result === "M" ? absMax([...e.Mmax, ...e.Mmin]) : absMax([...e.Vmax, ...e.Vmin]))),
            );
            const col = new THREE.Color(result === "M" ? DC.moment : DC.shear).getHex();
            for (const { m, e } of els) {
              const xs = result === "M" ? e.x : e.shearX;
              for (const ys of result === "M" ? [e.Mmax, e.Mmin] : [e.Vmax, e.Vmin]) {
                // sagging moment drawn below the member (tension face); positive shear above
                const sign = result === "M" ? -1 : 1;
                const base = xs.map((x) => V(alongElement(e, x)));
                const curve = xs.map((x, i) =>
                  base[i].clone().add(UP.clone().multiplyScalar((sign * ys[i] * H) / sMax)),
                );
                const pos: number[] = [];
                for (let i = 0; i < xs.length - 1; i++)
                  for (const p of [base[i], curve[i], curve[i + 1], base[i], curve[i + 1], base[i + 1]])
                    pos.push(p.x, p.y, p.z);
                const g = new THREE.BufferGeometry();
                g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
                scene.add(
                  new THREE.Mesh(
                    g,
                    new THREE.MeshBasicMaterial({
                      color: col,
                      transparent: true,
                      opacity: 0.25,
                      side: THREE.DoubleSide,
                      depthWrite: false,
                    }),
                  ),
                );
                scene.add(
                  new THREE.Line(
                    new THREE.BufferGeometry().setFromPoints(curve),
                    new THREE.LineBasicMaterial({ color: col }),
                  ),
                );
              }
              const ys = result === "M" ? [...e.Mmax, ...e.Mmin] : [...e.Vmax, ...e.Vmin];
              const xsAll = result === "M" ? [...e.x, ...e.x] : [...e.shearX, ...e.shearX];
              const hi = ys.reduce((b, v, i) => (v > ys[b] ? i : b), 0);
              const lo = ys.reduce((b, v, i) => (v < ys[b] ? i : b), 0);
              const tag = (i: number) => {
                const v = ys[i];
                if (Math.abs(v) < 1e-6) return;
                const sign = result === "M" ? -1 : 1;
                const at = V(alongElement(e, xsAll[i])).add(
                  UP.clone().multiplyScalar((sign * v * H) / sMax + sign * Math.sign(v) * sym),
                );
                label(
                  `${m.label} ${result === "M" ? `M = ${fmt(v / 1000, 2)} kip-ft` : `V = ${kips(v)}`}`,
                  at,
                  "",
                  true,
                );
              };
              tag(hi);
              if (lo !== hi && Math.abs(ys[lo]) > 0.05 * Math.abs(ys[hi])) tag(lo);
            }
          }
          if (result === "defl") {
            const dMax = Math.max(1e-9, ...els.map(({ e }) => absMax(e.defl)));
            const col = new THREE.Color(DC.defl).getHex();
            for (const { m, e } of els) {
              if (absMax(e.defl) < 1e-9) continue; // steel beams carry no deflected shape
              const pts = e.x.map((x, i) =>
                V(alongElement(e, x)).add(UP.clone().multiplyScalar((-e.defl[i] * H) / dMax)),
              );
              scene.add(
                new THREE.Line(
                  new THREE.BufferGeometry().setFromPoints(pts),
                  new THREE.LineBasicMaterial({ color: col }),
                ),
              );
              const i = e.defl.reduce((b, v, k) => (Math.abs(v) > Math.abs(e.defl[b]) ? k : b), 0);
              const span = e.supports.length > 1 ? e.supports[1] - e.supports[0] : e.total;
              const ratio = e.defl[i] > 0 ? ` (L/${fmt((span * 12) / e.defl[i], 0)})` : "";
              label(
                `${m.label} Δ = ${fmt(e.defl[i], 3)} in${ratio}`,
                pts[i].clone().add(new THREE.Vector3(0, -sym * 1.5, 0)),
                "",
                true,
              );
            }
          }
          if (result === "react") {
            const all = members.flatMap((m) => m.analytical.reactions);
            const pMax = Math.max(1, ...all.filter((r) => r.unit === "lb").map((r) => Math.abs(r.value)));
            const wMax = Math.max(1, ...all.filter((r) => r.unit === "plf").map((r) => Math.abs(r.value)));
            const col = new THREE.Color(DC.axial).getHex();
            for (const m of members)
              for (const r of m.analytical.reactions) {
                const h = Math.max(sym * 2, (Math.abs(r.value) / (r.unit === "lb" ? pMax : wMax)) * H);
                const base = V(r.at).add(new THREE.Vector3(0, -sym * 2 - h, 0));
                scene.add(new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), base, h, col, sym * 1.2, sym * 0.7));
                label(
                  `${m.label} R = ${r.unit === "lb" ? kips(r.value) : `${fmt(r.value, 0)} plf`}`,
                  base.clone().add(new THREE.Vector3(0, -sym, 0)),
                  "",
                  true,
                );
              }
          }
        }
      }

      // ground grid
      const grid = new THREE.GridHelper(Math.ceil(R * 3), Math.ceil(R * 3), 0xe5e5e5, 0xf0f0f0);
      grid.position.copy(v3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, -0.02));
      scene.add(grid);

      // renderer, camera, controls
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(window.devicePixelRatio);
      el.appendChild(renderer.domElement);
      const css = new CSS2DRenderer();
      css.domElement.style.position = "absolute";
      css.domElement.style.inset = "0";
      css.domElement.style.pointerEvents = "none";
      el.appendChild(css.domElement);

      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -R * 20, R * 20);
      const controls = new OrbitControls(camera, renderer.domElement);
      const center = v3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
      labelObjs.sort((a, b) => a.pri - b.pri);
      const declutter = () => {
        const kept: DOMRect[] = [];
        for (const { o, el, pri } of labelObjs) {
          if (!o.visible) continue;
          el.style.visibility = "";
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          // grid bubbles, level datums and the selected member always show; other labels give way
          if (pri <= 0) {
            kept.push(r);
            continue;
          }
          if (kept.some((k) => r.left < k.right && r.right > k.left && r.top < k.bottom && r.bottom > k.top))
            el.style.visibility = "hidden";
          else kept.push(r);
        }
      };
      const render = () => {
        renderer.render(scene, camera);
        css.render(scene, camera);
        declutter();
      };
      // section cuts (renderer clipping planes), changed without rebuilding the scene
      const planeZ = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
      const planeY = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
      const applyCut = () => {
        const { z, y } = cutRef.current;
        if (z !== undefined) planeZ.constant = z;
        if (y !== undefined) planeY.constant = -y;
        renderer.clippingPlanes = [...(z !== undefined ? [planeZ] : []), ...(y !== undefined ? [planeY] : [])];
        for (const { o } of labelObjs)
          o.visible = (z === undefined || o.position.y <= z + 0.01) && (y === undefined || -o.position.z >= y - 0.01);
        render();
      };
      applyCutRef.current = applyCut;
      const resize = () => {
        const w = el.clientWidth;
        const h = el.clientHeight;
        const half = R * 1.25;
        const a = w / h;
        camera.left = -half * Math.max(a, 1);
        camera.right = half * Math.max(a, 1);
        camera.top = half / Math.min(a, 1);
        camera.bottom = -half / Math.min(a, 1);
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        css.setSize(w, h);
        render();
      };
      const setView = (v: View) => {
        const off = { iso: [1, 0.8, 1], plan: [0, 1, 0.0001], front: [0, 0, 1], side: [1, 0, 0] }[v];
        camera.position.copy(center).add(new THREE.Vector3(...off).normalize().multiplyScalar(R * 4));
        camera.zoom = 1;
        camera.updateProjectionMatrix();
        controls.target.copy(center);
        controls.update();
      };
      setViewRef.current = setView;
      const saved = camState.current;
      if (saved) {
        camera.position.copy(saved.pos);
        camera.zoom = saved.zoom;
        camera.updateProjectionMatrix();
        controls.target.copy(saved.target);
        controls.update();
      } else setView("iso");
      controls.addEventListener("change", () => {
        camState.current = { pos: camera.position.clone(), target: controls.target.clone(), zoom: camera.zoom };
        render();
      });
      const ro = new ResizeObserver(resize);
      ro.observe(el);
      resize();
      applyCut();

      // click (not drag) on a member → edit it
      const ray = new THREE.Raycaster();
      ray.params.Line = { threshold: sym * 0.8 };
      let down: { x: number; y: number } | undefined;
      const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
      const onUp = (e: PointerEvent) => {
        if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
        const r = renderer.domElement.getBoundingClientRect();
        ray.setFromCamera(
          new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
          camera,
        );
        const idOf = (h: T.Intersection) =>
          (h.object.userData.memberId as string | undefined) ??
          (h.object.userData.ids as string[] | undefined)?.[Math.floor((h.faceIndex ?? 0) / 12)];
        const hit = ray.intersectObjects(pickable, false).find(idOf);
        if (hit) selectRef.current(idOf(hit)!);
      };
      renderer.domElement.addEventListener("pointerdown", onDown);
      renderer.domElement.addEventListener("pointerup", onUp);

      cleanup = () => {
        ro.disconnect();
        controls.dispose();
        renderer.domElement.removeEventListener("pointerdown", onDown);
        renderer.domElement.removeEventListener("pointerup", onUp);
        scene.traverse((o) => {
          const m = o as T.Mesh;
          m.geometry?.dispose();
          const mat = m.material as T.Material | T.Material[] | undefined;
          (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
        });
        renderer.dispose();
        el.replaceChildren();
        setViewRef.current = undefined;
        applyCutRef.current = undefined;
      };
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  }, [
    model,
    activeId,
    roof,
    labels,
    floors,
    layers,
    mode,
    result,
    loadCase,
    nodeNos,
    colorBy,
    bw,
    sheathing,
    grids,
    tags,
    presentTypes,
    level,
  ]);

  if (!model)
    return (
      <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
        No building geometry yet. Give members a plan location (Plan location in the member editor), set up the lateral
        model (plan dimensions, stories, wall lines, shear walls), or generate a house with the House wizard.
      </div>
    );

  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted";
  const chk = "flex items-center gap-1 text-xs";
  const sel = "rounded-md border border-border bg-card px-2 py-1 text-xs";
  const seg = (on: boolean) =>
    `px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  const active = model.members.find((m) => m.id === activeId);
  const activeOutcome = activeId ? design.outcomes.get(activeId) : undefined;
  const elements = model.members.filter((m) => m.analytical.element);
  const basis = elements[0]?.analytical.element?.basis;
  const notDrawn = project.members.filter(
    (m) =>
      !model.members.some((x) => x.id === m.id) &&
      !model.shearWalls.some((x) => x.id === m.id) &&
      !(mode === "physical" && model.framing.some((x) => x.id === m.id)),
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-border">
          {(["physical", "analytical", "results"] as Mode[]).map((k) => (
            <button key={k} type="button" className={seg(mode === k)} onClick={() => setMode(k)}>
              {{ physical: "Physical", analytical: "Analytical", results: "Results" }[k]}
            </button>
          ))}
        </div>
        {(["iso", "plan", "front", "side"] as View[]).map((v) => (
          <button key={v} type="button" className={btn} onClick={() => setViewRef.current?.(v)}>
            {{ iso: "3D", plan: "Plan", front: "Front (Y−)", side: "Side (X+)" }[v]}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        {mode === "analytical" ? (
          <label className={chk}>
            Loads
            <select className={sel} value={loadCase} onChange={(e) => setLoadCase(e.target.value as typeof loadCase)}>
              <option value="all">All load types</option>
              {presentTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
              <option value="none">None</option>
            </select>
          </label>
        ) : null}
        {mode === "results" ? (
          <select className={sel} value={result} onChange={(e) => setResult(e.target.value as ResultKind)}>
            <option value="util">Utilization (D/C)</option>
            <option value="M">Bending moment</option>
            <option value="V">Shear</option>
            <option value="defl">Deflected shape</option>
            <option value="react">Support reactions</option>
          </select>
        ) : null}
        {mode !== "physical" ? (
          <label className={chk}>
            <input type="checkbox" checked={nodeNos} onChange={(e) => setNodeNos(e.target.checked)} /> Node numbers
          </label>
        ) : (
          <>
            <select
              className={sel}
              value={colorBy}
              onChange={(e) => setColorBy(e.target.value as typeof colorBy)}
              aria-label="Colour by"
            >
              <option value="material">Colour: material</option>
              <option value="type">Colour: member type</option>
              <option value="check">Colour: check result</option>
            </select>
            <label className={chk}>
              <input type="checkbox" checked={sheathing} onChange={(e) => setSheathing(e.target.checked)} /> Sheathing
            </label>
          </>
        )}
        {model.roof && !model.members.length ? (
          <>
            <label className={chk}>
              <input type="checkbox" checked={roof} onChange={(e) => setRoof(e.target.checked)} /> Roof
            </label>
            <label className={chk}>
              <input type="checkbox" checked={floors} onChange={(e) => setFloors(e.target.checked)} /> Diaphragms
            </label>
          </>
        ) : null}
        <label className={chk}>
          <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Labels
        </label>
        {model.members.length ? (
          <>
            <span className="mx-1 h-4 w-px bg-border" />
            {model.memberLevels.length > 1 ? (
              <select className={sel} value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level">
                <option value="all">All levels</option>
                {model.memberLevels.map((l) => (
                  <option key={`o${l.id}`} value={`only:${l.id}`}>
                    {l.name} only
                  </option>
                ))}
                {model.memberLevels.slice(0, -1).map((l) => (
                  <option key={`u${l.id}`} value={`upto:${l.id}`}>
                    Up to {l.name}
                  </option>
                ))}
              </select>
            ) : null}
            {(["walls", "framing", "foundation"] as Layer[]).map((k) => (
              <label key={k} className={chk}>
                <input
                  type="checkbox"
                  checked={layers[k]}
                  onChange={(e) => setLayers((x) => ({ ...x, [k]: e.target.checked }))}
                />{" "}
                {{ walls: "Walls", framing: "Framing", foundation: "Foundation" }[k]}
              </label>
            ))}
          </>
        ) : null}
      </div>
      {model.members.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className={chk}>
            <input type="checkbox" checked={grids} onChange={(e) => setGrids(e.target.checked)} /> Grids &amp; levels
          </label>
          <select
            className={sel}
            value={tags}
            onChange={(e) => setTags(e.target.value as typeof tags)}
            aria-label="Member tags"
          >
            <option value="mark">Tags: mark</option>
            <option value="size">Tags: mark + size</option>
          </select>
          <label className={chk}>
            <input type="checkbox" checked={bw} onChange={(e) => setBw(e.target.checked)} /> Black &amp; white
          </label>
          <span className="mx-1 h-4 w-px bg-border" />
          <label className={chk}>
            <input
              type="checkbox"
              checked={cutZ !== undefined}
              onChange={(e) =>
                setCutZ(e.target.checked ? Math.round((model.bounds.min[2] + model.bounds.max[2]) * 2) / 4 : undefined)
              }
            />{" "}
            Plan cut
          </label>
          {cutZ !== undefined ? (
            <label className={chk}>
              <input
                type="range"
                min={Math.floor(model.bounds.min[2] * 4) / 4}
                max={Math.ceil(model.bounds.max[2] * 4) / 4}
                step={0.25}
                value={cutZ}
                onChange={(e) => setCutZ(Number(e.target.value))}
                aria-label="Plan cut elevation"
              />
              EL {fmtFtIn(cutZ)}
            </label>
          ) : null}
          <label className={chk}>
            <input
              type="checkbox"
              checked={cutY !== undefined}
              onChange={(e) =>
                setCutY(e.target.checked ? Math.round((model.bounds.min[1] + model.bounds.max[1]) * 2) / 4 : undefined)
              }
            />{" "}
            Section cut
          </label>
          {cutY !== undefined ? (
            <label className={chk}>
              <input
                type="range"
                min={Math.floor(model.bounds.min[1] * 4) / 4}
                max={Math.ceil(model.bounds.max[1] * 4) / 4}
                step={0.25}
                value={cutY}
                onChange={(e) => setCutY(Number(e.target.value))}
                aria-label="Section cut Y"
              />
              Y = {fmtFtIn(cutY)}
            </label>
          ) : null}
          <span className="mx-1 h-4 w-px bg-border" />
          <label className={chk}>
            <input type="checkbox" checked={showTables} onChange={(e) => setShowTables(e.target.checked)} /> Tables
          </label>
        </div>
      ) : null}

      <div className="relative">
        <div
          ref={host}
          className="relative h-[72vh] min-h-[520px] overflow-hidden rounded-md border border-border bg-white"
        />
        {active ? (
          <div className="pointer-events-none absolute left-2 top-2 max-w-[320px] rounded-md border border-border bg-white/95 p-2 text-xs shadow-sm">
            <div className="font-semibold">
              {active.label} — {active.callout ?? active.kind}
            </div>
            {activeOutcome?.result ? (
              <>
                <div>
                  Governing: {activeOutcome.result.governing.name}, D/C = {fmt(activeOutcome.result.governing.ratio, 2)}{" "}
                  <b className={activeOutcome.result.pass ? "text-green-700" : "text-red-600"}>
                    {activeOutcome.result.pass ? "OK" : "NG"}
                  </b>
                </div>
                {active.analytical.reactions.length ? (
                  <div>
                    Reactions:{" "}
                    {active.analytical.reactions
                      .map((r) => (r.unit === "lb" ? kips(r.value) : `${fmt(r.value, 0)} plf`))
                      .join(", ")}
                  </div>
                ) : null}
              </>
            ) : activeOutcome?.error ? (
              <div className="text-red-600">{activeOutcome.error}</div>
            ) : null}
          </div>
        ) : null}
        {mode === "results" && result === "util" ? (
          <div className="pointer-events-none absolute bottom-2 right-2 rounded-md border border-border bg-white/95 p-2 text-[10px]">
            <div className="mb-1 font-semibold">Utilization (D/C)</div>
            <div
              className="h-2 w-40"
              style={{
                background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.7, 0.9, 0.99].map((r) => hex(utilColor(r))).join(", ")}, ${hex(utilColor(1))})`,
              }}
            />
            <div className="flex w-40 justify-between">
              <span>0</span>
              <span>0.5</span>
              <span>0.9</span>
              <span>≥1.0</span>
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        {mode === "physical" ? (
          <>
            {bw
              ? null
              : colorBy === "type"
                ? (Object.keys(TYPE_COLOR) as Group[]).map((k) => (
                    <span key={k} className="flex items-center gap-1">
                      <span
                        className="inline-block h-3 w-3 border border-neutral-400"
                        style={{ background: hex(TYPE_COLOR[k]) }}
                      />
                      {GROUP_NAME[k]}
                    </span>
                  ))
                : colorBy === "check"
                  ? (["PASS", "FAIL", "ERR"] as const).map((k) => (
                      <span key={k} className="flex items-center gap-1">
                        <span className="inline-block h-3 w-3" style={{ background: hex(STATE_COLOR[k]) }} />
                        {k}
                      </span>
                    ))
                  : (Object.keys(MAT) as Mat[])
                      .filter((k) => model.members.some((m) => m.physical.some((p) => (p.mat ?? "wood") === k)))
                      .map((k) => (
                        <span key={k} className="flex items-center gap-1">
                          <span
                            className="inline-block h-3 w-3 border border-neutral-400"
                            style={{ background: hex(MAT[k].color) }}
                          />
                          {MAT_NAME[k]}
                        </span>
                      ))}
          </>
        ) : mode === "analytical" ? (
          <>
            <span>
              {model.nodes.length} nodes · {model.members.reduce((s, m) => s + m.analytical.lines.length, 0)} analytical
              elements · {model.members.reduce((s, m) => s + m.analytical.supports.length, 0)} supports
            </span>
            <span>▲ pin · ▲● roller · ■ fixed (footing on soil) · ▬ line support · ○ moment release</span>
            {presentTypes.map((t) => (
              <span key={t} className="flex items-center gap-1">
                <span className="inline-block h-3 w-3" style={{ background: LOAD_COLOR[t] }} />
                {t}
              </span>
            ))}
          </>
        ) : (
          <span>
            {frameRun.frame
              ? "Diagrams: beams from the 3D frame analysis (ASD envelope, absolute deflection); framing areas show their own typical-member design."
              : basis
                ? `Diagrams: ${basis} (from each member's analysis); framing areas show the typical member.`
                : ""}
          </span>
        )}
        <span>Drag: rotate · Right-drag: pan · Wheel: zoom · Click a member to edit it.</span>
      </div>
      <p className="text-xs text-muted-foreground">
        Plan {fmtFtIn(model.Lx)} × {fmtFtIn(model.Ly)}
        {model.roof
          ? `, ${model.levels.length - 1} ${model.levels.length === 2 ? "story" : "stories"}, ridge along ${model.roof.ridge}`
          : ""}
        . {model.members.length} member{model.members.length === 1 ? "" : "s"} placed on plan
        {notDrawn.length ? `; not drawn (no plan location): ${notDrawn.map((m) => m.mark).join(", ")}` : ""}.
        {model.unplaced.length ? ` Not placed (wall line missing): ${model.unplaced.join(", ")}.` : ""} Each member is
        analysed on its own in HouseCalc, loads passing down by links (found from the geometry below in the Analytical
        view); run the 3D frame analysis below to solve the whole structure at once and compare.
      </p>
      {mode !== "physical" ? (
        <FramePanel
          frame={frameRun.frame}
          error={frameRun.error}
          on={frameOn}
          onToggle={setFrameOn}
          inReport={!!project.frameReport}
          onReport={onProject && ((v) => onProject((p) => ({ ...p, frameReport: v })))}
          activeId={activeId}
          onSelect={onSelect}
        />
      ) : null}
      {mode === "analytical" ? (
        <LoadPathPanel
          project={project}
          design={design}
          activeId={activeId}
          onSelect={onSelect}
          onProject={onProject}
        />
      ) : null}
      {showTables ? <ModelTables model={model} activeId={activeId} onSelect={onSelect} /> : null}
    </div>
  );
}
