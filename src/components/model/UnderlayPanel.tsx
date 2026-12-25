/** Plan underlay: the plans under the levels of the model, one row each, and the loading of their files. */

import { useEffect, useRef, useState } from "react";
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import { newId, type Project } from "@/engine/project";
import type { LevelRow } from "@/lib/modelEdit";
import { deletePdf, getPdf, loadPdfJs, putPdf } from "@/lib/pdfStore";
import { aboutCenter, pdfLines, pdfScale, readDxf, SCALES, type Drawing, type Underlay } from "@/lib/underlay";
import { Len, type EditState } from "./ModelEditor";

export interface Sheet extends Drawing {
  picture: HTMLCanvasElement;
  kind: "pdf" | "dxf" | "picture";
  pages: number;
}

/**
 * longest side of the picture on the 3D view, pixels
 * shortcut: a 36 in. PDF sheet has 113 dots per inch, draw the part in view again when small text must be read
 */
const SIZE = 4096;

/** the picture at `k` pixels per sheet unit, on white */
function canvasOf(w: number, h: number, k: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext("2d")!;
  g.fillStyle = "white";
  g.fillRect(0, 0, c.width, c.height);
  return [c, g];
}

/** the text of a DXF; its lines are drawn as lines, sharp at any size */
function dxfText(d: Drawing): HTMLCanvasElement {
  const k = SIZE / Math.max(d.w, d.h);
  const [c, g] = canvasOf(d.w, d.h, k);
  g.fillStyle = "#111";
  for (const t of d.texts) {
    const h = t.h * k;
    if (h < 3) continue;
    g.save();
    g.translate(t.at[0] * k, c.height - t.at[1] * k);
    g.rotate(-Math.atan2(t.dir[1], t.dir[0]));
    // capitals of Arial are 0.716 of the font size
    g.font = `${h / 0.716}px Arial, sans-serif`;
    const deep = h + (t.rows.length - 1) * h * 1.67;
    t.rows.forEach((row, i) =>
      g.fillText(row, -t.back * g.measureText(row).width, h - deep * (1 - t.down) + i * h * 1.67),
    );
    g.restore();
  }
  return c;
}

async function readSheet(data: ArrayBuffer, page: number): Promise<Sheet> {
  const head = new TextDecoder("latin1").decode(data.slice(0, 1024));
  if (head.includes("%PDF-")) {
    const pdfjs = await loadPdfJs();
    const doc = await pdfjs.getDocument({ data: data.slice(0) }).promise;
    try {
      const pg = await doc.getPage(Math.min(page, doc.numPages));
      const one = pg.getViewport({ scale: 1 });
      const viewport = pg.getViewport({ scale: SIZE / Math.max(one.width, one.height) });
      const [picture, canvasContext] = canvasOf(viewport.width, viewport.height, 1);
      await pg.render({ canvas: picture, canvasContext, viewport }).promise;
      const lines = pdfLines(await pg.getOperatorList(), pdfjs.OPS, one.transform, one.height);
      return { kind: "pdf", pages: doc.numPages, w: one.width, h: one.height, lines, curves: [], texts: [], picture };
    } finally {
      void doc.loadingTask.destroy();
    }
  }
  if (/^AC10\d\d/.test(head)) throw new Error("a DWG cannot be read here: save it as DXF or PDF");
  if (/^(.PNG|\xff\xd8\xff|GIF8|BM|RIFF)/.test(head)) {
    const img = await createImageBitmap(new Blob([data]));
    const k = Math.min(1, SIZE / Math.max(img.width, img.height));
    const [picture, g] = canvasOf(img.width, img.height, k);
    g.drawImage(img, 0, 0, picture.width, picture.height);
    return { kind: "picture", pages: 1, w: img.width, h: img.height, lines: [], curves: [], texts: [], picture };
  }
  const d = readDxf(new TextDecoder().decode(data));
  return { ...d, kind: "dxf", pages: 1, picture: dxfText(d) };
}

const sheets = new Map<string, Promise<Sheet>>();
function loadSheet({ file, page }: Pick<Underlay, "file" | "page">): Promise<Sheet> {
  const key = `${file}#${page}`;
  let s = sheets.get(key);
  if (!s) {
    s = getPdf(file).then((data) => {
      if (!data) throw new Error(MISSING);
      return readSheet(data, page);
    });
    s.catch(() => sheets.delete(key));
    sheets.set(key, s);
    // a picture is 40 MB: the last few are enough
    if (sheets.size > 4) sheets.delete(sheets.keys().next().value!);
  }
  return s;
}
const MISSING = "The file is not in this browser: choose it again.";
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** the sheet of an underlay, once it is read */
export function useSheet(u: Underlay | undefined): { sheet?: Sheet; error?: string } {
  const key = u && `${u.file}#${u.page}`;
  const [got, setGot] = useState<{ key?: string; sheet?: Sheet; error?: string }>({});
  useEffect(() => {
    if (!u) return;
    let live = true;
    loadSheet(u).then(
      (sheet) => live && setGot({ key, sheet }),
      (e) => live && setGot({ key, error: said(e) }),
    );
    return () => {
      live = false;
    };
    // the file and the page are what is read, not where it is placed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return got.key === key ? got : {};
}

const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40";
const pickCls = "rounded-md border border-border bg-card px-1.5 py-0.5 text-xs";
const cell = "px-1 py-1 align-middle";
const ACCEPT = ".pdf,.dxf,.png,.jpg,.jpeg,.webp,application/pdf,image/*";

export function UnderlayPanel({
  project,
  rows,
  ed,
  setEd,
  onProject,
  onPlaced,
}: {
  project: Project;
  rows: LevelRow[];
  ed: EditState;
  setEd: (patch: Partial<EditState>) => void;
  onProject: (fn: (p: Project) => Project) => void;
  /** a plan was added: show all of it */
  onPlaced: () => void;
}) {
  const list = project.underlays ?? [];
  const { levelId } = ed;
  const [msg, setMsg] = useState("");
  const input = useRef<HTMLInputElement>(null);
  /** what the chosen file is for: a new plan, or the one whose file is missing */
  const target = useRef<string>(undefined);
  const order = (u: Underlay) => rows.findIndex((r) => r.id === u.levelId);
  const save = (fn: (l: Underlay[]) => Underlay[]) => onProject((p) => ({ ...p, underlays: fn(p.underlays ?? []) }));
  const change = (id: string, fn: (u: Underlay) => Underlay) => {
    setMsg("");
    save((l) => l.map((u) => (u.id === id ? fn(u) : u)));
  };

  const add = async (file: string, name: string, page: number) => {
    const s = await loadSheet({ file, page });
    const like = list.filter((u) => u.file === file).at(-1);
    const g = project.grids ?? [];
    const mid = (v: number[]) => (v.length ? (Math.min(...v) + Math.max(...v)) / 2 : 0);
    const scale = like?.scale ?? s.ft ?? (s.kind === "pdf" ? pdfScale(1 / 4) : 100 / Math.max(s.w, s.h));
    const u: Underlay = {
      id: newId("ul"),
      levelId,
      file,
      name,
      page,
      scale,
      // the same sheet size for every floor of a set: the next floor starts where the last one was put
      x: like?.x ?? mid(g.flatMap((l) => [l.x1, l.x2])) - (s.w * scale) / 2,
      y: like?.y ?? mid(g.flatMap((l) => [l.y1, l.y2])) - (s.h * scale) / 2,
      rot: like?.rot ?? 0,
      opacity: 0.8,
      show: true,
      snap: true,
    };
    save((l) => [...l.filter((x) => x.levelId !== levelId), u]);
    const sized = s.ft || s.kind === "pdf";
    setEd({ tool: like ? "select" : sized ? "sheetMove" : "sheetScale", levelId, planOnly: true });
    onPlaced();
    const place = "Then click a point on the plan and where it belongs.";
    setMsg(
      like
        ? `${name}: placed as under the other level.`
        : s.kind === "pdf"
          ? `${name}: read at 1/4" = 1'-0". Pick its scale below if it has another one. ${place}`
          : s.ft
            ? `${name}: ${fmtFtIn(s.w * scale)} by ${fmtFtIn(s.h * scale)} in the units of the file. ${place}`
            : `${name}: set its scale by two points a known distance apart. ${place}`,
    );
  };
  const choose = async (f: File) => {
    const again = target.current;
    try {
      setMsg(`Reading ${f.name} …`);
      const data = await f.arrayBuffer();
      if (again) {
        await putPdf(again, data);
        // read again by the view as well
        change(list.find((u) => u.file === again)!.id, (u) => ({ ...u, name: f.name }));
        for (const k of sheets.keys()) if (k.startsWith(`${again}#`)) sheets.delete(k);
        setMsg("");
        return;
      }
      const id = newId("pl");
      await readSheet(data, 1);
      await putPdf(id, data);
      await add(id, f.name, 1);
    } catch (e) {
      setMsg(`${f.name}: ${said(e)}`);
    }
  };
  /** PDFs of the Drawings tab and plans already under another level */
  const known = [
    ...new Map([...project.drawings.map((d) => [d.id, d.name]), ...list.map((u) => [u.file, u.name])] as [
      string,
      string,
    ][]),
  ];

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <b>Plan under</b>
        <select
          className={pickCls}
          aria-label="Level of the new plan"
          value={levelId}
          onChange={(e) => setEd({ levelId: e.target.value })}
        >
          {rows.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={btn}
          onClick={() => {
            target.current = undefined;
            input.current?.click();
          }}
        >
          Choose a plan (PDF, DXF or picture)…
        </button>
        {known.length ? (
          <select
            className={pickCls}
            aria-label="Use a loaded file"
            value=""
            onChange={(e) => {
              const file = e.target.value;
              const name = known.find((k) => k[0] === file)![1];
              // the next page of a set for the next floor
              const page = Math.max(
                0,
                ...list.filter((u) => u.file === file && u.levelId !== levelId).map((u) => u.page),
              );
              add(file, name, page + 1).catch((x) => setMsg(`${name}: ${said(x)}`));
            }}
          >
            <option value="" disabled>
              or a file already loaded
            </option>
            {known.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : null}
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="hidden"
          aria-label="Plan file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void choose(f);
            e.target.value = "";
          }}
        />
        <span role="status">{msg}</span>
      </div>
      {list.length ? (
        <table className="border-collapse">
          <thead>
            <tr className="text-left">
              {["Level", "Plan", "Scale", "Place", "Turn (°)", "Shade", "", ""].map((h, i) => (
                <th key={i} className={cell}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...list]
              .sort((a, b) => order(a) - order(b))
              .map((u) => {
                const rest = list.filter((x) => x.id !== u.id);
                return (
                  <Row
                    key={u.id}
                    u={u}
                    level={rows[order(u)]?.name ?? "(level removed)"}
                    ed={ed}
                    setEd={setEd}
                    change={(fn) => change(u.id, fn)}
                    again={() => {
                      target.current = u.file;
                      input.current?.click();
                    }}
                    remove={() => {
                      save(() => rest);
                      if (![...rest.map((x) => x.file), ...project.drawings.map((d) => d.id)].includes(u.file))
                        void deletePdf(u.file);
                    }}
                  />
                );
              })}
          </tbody>
        </table>
      ) : (
        <p className="text-muted-foreground">
          The plan lies under the level while you edit the model, and you draw the members over it. Nothing is read from
          it. Members snap to the centers of its walls and to its line ends. A level without a plan shows the one below.
          The file stays in this browser; the project keeps where it is placed.
        </p>
      )}
    </div>
  );
}

function Row({
  u,
  level,
  ed,
  setEd,
  change,
  again,
  remove,
}: {
  u: Underlay;
  level: string;
  ed: EditState;
  setEd: (patch: Partial<EditState>) => void;
  change: (fn: (u: Underlay) => Underlay) => void;
  again: () => void;
  remove: () => void;
}) {
  const { sheet, error } = useSheet(u);
  const at = SCALES.findIndex(([, inches]) => Math.abs(u.scale / pdfScale(inches) - 1) < 0.001);
  const tool = (t: "sheetMove" | "sheetScale") => ({
    disabled: !u.show,
    "aria-pressed": ed.tool === t && ed.levelId === u.levelId,
    className: `${btn} ${ed.tool === t && ed.levelId === u.levelId ? "border-primary bg-primary/12 text-primary" : ""}`,
    onClick: () => setEd({ tool: t, levelId: u.levelId, planOnly: true }),
  });
  if (error)
    return (
      <tr>
        <td className={cell}>{level}</td>
        <td className={cell}>{u.name}</td>
        <td className={cell} colSpan={5}>
          <span className="mr-2 text-red-700">{error}</span>
          <button type="button" className={btn} onClick={again}>
            Choose the file…
          </button>
        </td>
        <td className={cell}>
          <Remove name={u.name} onClick={remove} />
        </td>
      </tr>
    );
  return (
    <tr>
      <td className={cell}>{level}</td>
      <td className={`${cell} whitespace-nowrap`}>
        <span className="mr-1 inline-block max-w-32 truncate align-middle" title={u.name}>
          {u.name}
        </span>
        {sheet && sheet.pages > 1 ? (
          <select
            className={pickCls}
            aria-label={`Page of ${u.name}`}
            value={u.page}
            onChange={(e) => change((x) => ({ ...x, page: Number(e.target.value) }))}
          >
            {Array.from({ length: sheet.pages }, (_, i) => (
              <option key={i} value={i + 1}>
                p. {i + 1}
              </option>
            ))}
          </select>
        ) : null}
        <div className="tabular-nums text-muted-foreground">
          {sheet ? `${fmt(sheet.w * u.scale, 1)} × ${fmt(sheet.h * u.scale, 1)} ft` : "Reading …"}
        </div>
      </td>
      <td className={cell}>
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          {sheet?.kind === "pdf" ? (
            <select
              className={pickCls}
              aria-label={`Scale of ${u.name}`}
              value={at}
              onChange={(e) =>
                change((x) => aboutCenter(x, sheet, { scale: pdfScale(SCALES[Number(e.target.value)][1]) }))
              }
            >
              {at < 0 ? <option value={-1}>1 in. = {fmtFtIn(u.scale * 72)}</option> : null}
              {SCALES.map(([name], i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          ) : null}
          <button type="button" title="Click two points on the plan that are this far apart" {...tool("sheetScale")}>
            Two points
          </button>
          <Len
            bare
            label="Distance between the two points"
            value={ed.known}
            onChange={(known) => known > 0 && setEd({ known })}
          />
          ft
        </div>
      </td>
      <td className={cell}>
        <button type="button" title="Click a point on the plan, then where it belongs" {...tool("sheetMove")}>
          Move
        </button>
      </td>
      <td className={cell}>
        <Len
          bare
          label="Turn"
          value={u.rot}
          onChange={(rot) => sheet && change((x) => aboutCenter(x, sheet, { rot }))}
        />
      </td>
      <td className={cell}>
        <select
          className={pickCls}
          aria-label={`Shade of ${u.name}`}
          value={u.opacity}
          onChange={(e) => change((x) => ({ ...x, opacity: Number(e.target.value) }))}
        >
          {[
            [0.35, "Light"],
            [0.8, "Normal"],
            [1, "Full"],
          ].map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
      </td>
      <td className={`${cell} whitespace-nowrap`}>
        {(["show", "snap"] as const).map((k) => (
          <label
            key={k}
            className="flex items-center gap-1"
            title={
              k === "show"
                ? "Show the plan while the model is edited"
                : sheet && !sheet.lines.length
                  ? "A picture or scan has no lines to snap to"
                  : "Snap to the wall centers and line ends of the plan"
            }
          >
            <input
              type="checkbox"
              checked={u[k] && (k === "show" || !!sheet?.lines.length)}
              disabled={k === "snap" && !sheet?.lines.length}
              onChange={(e) => change((x) => ({ ...x, [k]: e.target.checked }))}
            />
            {k === "show" ? "Show" : "Snap"}
          </label>
        ))}
      </td>
      <td className={cell}>
        <Remove name={u.name} onClick={remove} />
      </td>
    </tr>
  );
}

const Remove = ({ name, onClick }: { name: string; onClick: () => void }) => (
  <button
    type="button"
    title={`Remove ${name}`}
    aria-label={`Remove ${name}`}
    className="text-muted-foreground hover:text-red-700"
    onClick={onClick}
  >
    ✕
  </button>
);
