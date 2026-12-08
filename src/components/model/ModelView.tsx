/**
 * 3D model view: the building from the lateral model (stories, diaphragms, wall lines with
 * openings, shear-wall segments, gable roof) and every member placed on plan (posts, beams,
 * walls, joists / trusses at their spacing, footings), coloured by its check. Orbit / pan /
 * zoom, preset views, click a member to open it in the editor.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type * as T from "three";
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { buildModel3D, type CheckState, type ModelMember, type ModelWall, type Stick } from "@/lib/model3d";

type View = "iso" | "plan" | "front" | "side";

const STATE_COLOR: Record<CheckState | "none", number> = {
  PASS: 0x15803d,
  FAIL: 0xdc2626,
  ERR: 0xd97706,
  none: 0x6b7280,
};
const ACTIVE = 0x2563eb;
const SHEAR_T = 0.5; // ft, drawn thickness of a shear-wall segment

type Layer = "walls" | "framing" | "foundation";
const layerOf = (m: ModelMember): Layer | undefined =>
  m.kind === "wall" || m.kind === "shearWall" ? "walls" : m.kind === "footing" ? "foundation" : "framing";

export function ModelView({
  project,
  design,
  activeId,
  onSelect,
}: {
  project: Project;
  design: ProjectDesign;
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  const model = useMemo(() => buildModel3D(project, design), [project, design]);
  const host = useRef<HTMLDivElement>(null);
  const setViewRef = useRef<(v: View) => void>(undefined);
  const camState = useRef<{ pos: T.Vector3; target: T.Vector3; zoom: number }>(undefined);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const [roof, setRoof] = useState(true);
  const [labels, setLabels] = useState(true);
  const [floors, setFloors] = useState(true);
  const [layers, setLayers] = useState<Record<Layer, boolean>>({ walls: true, framing: true, foundation: true });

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
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xffffff);
      scene.add(new THREE.AmbientLight(0xffffff, 0.75));
      const sun = new THREE.DirectionalLight(0xffffff, 0.9);
      sun.position.set(1, 2, 1.5);
      scene.add(sun);

      const ink = new THREE.LineBasicMaterial({ color: 0x111111 });
      const edges = (g: T.BufferGeometry, parent: T.Object3D, mat: T.LineBasicMaterial = ink) =>
        parent.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 1), mat));
      const label = (text: string, at: T.Vector3, cls = "") => {
        if (!labels) return;
        const d = document.createElement("div");
        d.textContent = text;
        d.className = `rounded-sm border border-neutral-400 bg-white/90 px-1 text-[10px] leading-tight text-black ${cls}`;
        const o = new CSS2DObject(d);
        o.position.copy(at);
        scene.add(o);
      };

      /** wall face in its own plane (u along the wall, v up) with the openings as holes */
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

      const pickable: T.Mesh[] = [];
      /** one prismatic piece; horizontal / sloped pieces are turned to point along their axis */
      const stick = (st: Stick, mat: T.Material, edge: T.LineBasicMaterial, memberId: string) => {
        const a = v3(...st.a);
        const b = v3(...st.b);
        const len = Math.max(a.distanceTo(b), 0.01);
        const vertical = Math.abs(st.b[2] - st.a[2]) > Math.hypot(st.b[0] - st.a[0], st.b[1] - st.a[1]);
        const g = vertical ? new THREE.BoxGeometry(st.w, len, st.d) : new THREE.BoxGeometry(st.w, st.d, len);
        const mesh = new THREE.Mesh(g, mat);
        mesh.position.copy(a).add(b).multiplyScalar(0.5);
        if (!vertical) mesh.lookAt(b);
        mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 1), edge));
        mesh.userData.memberId = memberId;
        pickable.push(mesh);
        return mesh;
      };

      // diaphragms / floors
      if (floors)
        for (const lv of model.levels) {
          const g = new THREE.PlaneGeometry(model.Lx, model.Ly);
          g.rotateX(-Math.PI / 2);
          g.translate(model.Lx / 2, lv.z, -model.Ly / 2);
          const m = new THREE.Mesh(
            g,
            new THREE.MeshBasicMaterial({
              color: 0xd4d4d8,
              transparent: true,
              opacity: 0.25,
              side: THREE.DoubleSide,
              depthWrite: false,
            }),
          );
          scene.add(m);
          edges(g, scene, new THREE.LineBasicMaterial({ color: 0x737373 }));
          label(`${lv.name}  EL ${fmtFtIn(lv.z)}`, v3(model.Lx + 1, model.Ly, lv.z), "text-neutral-600");
        }

      // wall lines
      const lineMat = new THREE.MeshLambertMaterial({
        color: 0xe5e7eb,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      for (const w of model.lines) {
        const g = new THREE.ShapeGeometry(wallShape(w));
        const grp = new THREE.Group();
        grp.add(new THREE.Mesh(g, lineMat));
        edges(g, grp, new THREE.LineBasicMaterial({ color: 0x525252 }));
        place(grp, w);
        scene.add(grp);
        const out = w.dir === "X" ? v3(-2, w.y0, w.z0) : v3(w.x0, w.y0 + w.length + 2, w.z0);
        label(w.id, out, "font-semibold");
      }

      // shear-wall segments on their wall lines
      for (const w of model.shearWalls) {
        const g = new THREE.ExtrudeGeometry(wallShape(w), { depth: SHEAR_T, bevelEnabled: false });
        g.translate(0, 0, -SHEAR_T / 2);
        const active = w.memberId === activeId;
        const mesh = new THREE.Mesh(
          g,
          new THREE.MeshLambertMaterial({ color: active ? ACTIVE : STATE_COLOR[w.state ?? "none"] }),
        );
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

      // members placed on plan
      for (const m of model.members) {
        const layer = layerOf(m);
        if (layer && !layers[layer]) continue;
        const active = m.id === activeId;
        const mat = new THREE.MeshLambertMaterial({
          color: active ? ACTIVE : STATE_COLOR[m.state ?? "none"],
          transparent: layer === "walls",
          opacity: layer === "walls" ? 0.55 : 1,
        });
        const edge = new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.6 });
        for (const st of m.parts) scene.add(stick(st, mat, edge, m.id));
        const at = v3(...m.at);
        at.y += 0.4;
        label(`${m.label}${m.ratio !== undefined ? `  ${fmt(m.ratio, 2)}` : ""}`, at, active ? "border-blue-600" : "");
      }

      // gable roof
      if (roof && model.roof) {
        const { ridge, eave, rise } = model.roof;
        const X = model.Lx;
        const Y = model.Ly;
        const top = eave + rise;
        const p =
          ridge === "X"
            ? [v3(0, 0, eave), v3(X, 0, eave), v3(X, Y / 2, top), v3(0, Y / 2, top), v3(0, Y, eave), v3(X, Y, eave)]
            : [v3(0, 0, eave), v3(0, Y, eave), v3(X / 2, Y, top), v3(X / 2, 0, top), v3(X, 0, eave), v3(X, Y, eave)];
        // two slopes and two gable ends, as triangles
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

      // ground grid
      const { min, max } = model.bounds;
      const R = Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, 5);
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
      const render = () => {
        renderer.render(scene, camera);
        css.render(scene, camera);
      };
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

      // click (not drag) on a shear wall → edit that member
      const ray = new THREE.Raycaster();
      let down: { x: number; y: number } | undefined;
      const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
      const onUp = (e: PointerEvent) => {
        if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
        const r = renderer.domElement.getBoundingClientRect();
        ray.setFromCamera(
          new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
          camera,
        );
        const id = ray.intersectObjects(pickable)[0]?.object.userData.memberId as string | undefined;
        if (id) selectRef.current(id);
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
      };
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  }, [model, activeId, roof, labels, floors, layers]);

  if (!model)
    return (
      <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
        No building geometry yet. Give members a plan location (Plan location in the member editor), set up the lateral
        model (plan dimensions, stories, wall lines, shear walls), or generate a house with the House wizard.
      </div>
    );

  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted";
  const chk = "flex items-center gap-1 text-xs";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {(["iso", "plan", "front", "side"] as View[]).map((v) => (
          <button key={v} type="button" className={btn} onClick={() => setViewRef.current?.(v)}>
            {{ iso: "3D", plan: "Plan", front: "Front (Y−)", side: "Side (X+)" }[v]}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        <label className={chk}>
          <input type="checkbox" checked={roof} onChange={(e) => setRoof(e.target.checked)} /> Roof
        </label>
        <label className={chk}>
          <input type="checkbox" checked={floors} onChange={(e) => setFloors(e.target.checked)} /> Diaphragms
        </label>
        <label className={chk}>
          <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Labels
        </label>
        {model.members.length ? <span className="mx-1 h-4 w-px bg-border" /> : null}
        {model.members.length
          ? (["walls", "framing", "foundation"] as Layer[]).map((k) => (
              <label key={k} className={chk}>
                <input
                  type="checkbox"
                  checked={layers[k]}
                  onChange={(e) => setLayers((x) => ({ ...x, [k]: e.target.checked }))}
                />{" "}
                {{ walls: "Walls", framing: "Framing", foundation: "Foundation" }[k]}
              </label>
            ))
          : null}
      </div>
      <div
        ref={host}
        className="relative h-[70vh] min-h-[480px] overflow-hidden rounded-md border border-border bg-white"
      />
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        {(["PASS", "FAIL", "ERR"] as const).map((s) => (
          <span key={s} className="flex items-center gap-1">
            <span
              className="inline-block h-3 w-3"
              style={{ background: `#${STATE_COLOR[s].toString(16).padStart(6, "0")}` }}
            />
            {s}
          </span>
        ))}
        <span>Label: mark and governing D/C.</span>
        <span>Drag: rotate · Right-drag: pan · Wheel: zoom · Click a member to edit it.</span>
      </div>
      <p className="text-xs text-muted-foreground">
        Plan {fmtFtIn(model.Lx)} × {fmtFtIn(model.Ly)}
        {model.roof
          ? `, ${model.levels.length - 1} ${model.levels.length === 2 ? "story" : "stories"}, ridge along ${model.roof.ridge}`
          : ""}
        . {model.members.length} member{model.members.length === 1 ? "" : "s"} placed on plan
        {project.members.length > model.members.length
          ? `; not drawn (no plan location): ${project.members
              .filter((m) => !model.members.some((x) => x.id === m.id) && !model.shearWalls.some((x) => x.id === m.id))
              .map((m) => m.mark)
              .join(", ")}`
          : ""}
        .{model.unplaced.length ? ` Not placed (wall line missing): ${model.unplaced.join(", ")}.` : ""}
      </p>
    </div>
  );
}
