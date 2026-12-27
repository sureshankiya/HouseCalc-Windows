/**
 * Save a generated file.
 *  - Normal hosting: a browser download.
 *  - claude.ai Artifact viewer with the `downloads` capability: the viewer's save (the
 *    viewer confirms it).
 *  - Viewer refuses the extension (its allowlist has no .dxf, for example): the file is saved
 *    inside a .zip of the same name, which the viewer accepts.
 *  - Artifact viewer without it: pages cannot start downloads there, so the contents are
 *    copied to the clipboard and the message says what to paste them into.
 * The capability is resolved at start-up so a click can act synchronously (clipboard writes
 * need the click's user activation).
 */

type DownloadsNs = { save(r: { filename: string; data: string | Blob }): Promise<{ status: string }> };
type ClaudeWindow = Window & { claude?: { use?: (name: string) => Promise<unknown> } };

export type SaveOutcome =
  | "saved"
  | "zipped"
  | "copied"
  | "declined"
  | "unavailable"
  | "error"
  /** saved under the path chosen in the save window (desktop program) */
  | { path: string };

const inViewer = () => typeof window !== "undefined" && typeof (window as ClaudeWindow).claude?.use === "function";

let ns: DownloadsNs | null | undefined;
let nsPromise: Promise<DownloadsNs | null> | undefined;
/** Start resolving the viewer's downloads capability (call once at start-up). */
export function prepareDownloads(): Promise<DownloadsNs | null> {
  if (!inViewer()) return Promise.resolve(null);
  const w = window as ClaudeWindow;
  nsPromise ??= w.claude!.use!("downloads").then(
    (x) => (ns = (x as DownloadsNs | null) ?? null),
    () => (ns = null),
  );
  return nsPromise;
}

function copyText(text: string): Promise<boolean> {
  try {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

export async function saveFile(filename: string, data: string | Blob | Uint8Array, mime: string): Promise<SaveOutcome> {
  const blobOf = () => (data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime }));
  if (inViewer()) {
    // capability already resolved: act inside the click; otherwise wait for it
    const cap = ns === undefined ? await prepareDownloads() : ns;
    if (cap) {
      try {
        await cap.save({ filename, data: typeof data === "string" ? data : blobOf() });
        return "saved";
      } catch (e) {
        let code = (e as { code?: string })?.code;
        if (code === "rejected_extension") {
          try {
            const zip = new (await import("jszip")).default();
            zip.file(filename, data instanceof Blob ? await data.arrayBuffer() : data);
            await cap.save({ filename: `${filename}.zip`, data: await zip.generateAsync({ type: "blob" }) });
            return "zipped";
          } catch (z) {
            code = (z as { code?: string })?.code;
          }
        }
        if (code === "declined") return "declined";
        if (code === "rate_limited" || code === "bad_request") return "error";
      }
    }
    // binary files cannot go through the clipboard
    return typeof data === "string" && (await copyText(data)) ? "copied" : "unavailable";
  }
  const told = savedPath();
  const url = URL.createObjectURL(blobOf());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // the desktop program reads it after the save window is answered
  void Promise.resolve(told).then(() => setTimeout(() => URL.revokeObjectURL(url), 1000));
  return (await told) ?? "saved";
}

/** desktop program: what became of the next file, told by electron/main.cjs once the save window is answered */
function savedPath(): Promise<SaveOutcome> | undefined {
  if (!/ Electron\//.test(navigator.userAgent)) return undefined;
  return new Promise((resolve) =>
    window.addEventListener(
      "housecalc-saved",
      (e) => {
        const { path, state } = (e as CustomEvent<{ path: string; state: string }>).detail;
        resolve(state === "completed" ? { path } : state === "cancelled" ? "declined" : "error");
      },
      { once: true },
    ),
  );
}

/** a file on the disk that the program may write again */
export interface FileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}
type Pickers = Window & {
  showSaveFilePicker?: (o: object) => Promise<FileHandle>;
  showOpenFilePicker?: (o: object) => Promise<FileHandle[]>;
};
const PROJECT = [{ description: "HouseCalc project", accept: { "application/json": [".json"] } }];
const cancelled = (e: unknown) => (e as { name?: string })?.name === "AbortError";

/** to the file it came from (handle), else to the one chosen in the save window; a download where there is none */
export async function saveToFile(
  handle: FileHandle | undefined,
  name: string,
  text: string,
): Promise<{ outcome: SaveOutcome; handle?: FileHandle }> {
  const pick = (window as Pickers).showSaveFilePicker;
  if (inViewer() || (!handle && !pick)) return { outcome: await saveFile(name, text, "application/json") };
  try {
    const to = handle ?? (await pick!.call(window, { suggestedName: name, types: PROJECT }));
    const file = await to.createWritable();
    await file.write(text);
    await file.close();
    return { outcome: "saved", handle: to };
  } catch (e) {
    if (cancelled(e)) return { outcome: "declined" };
    // the file was moved, or the program may not write there: choose again
    return handle ? saveToFile(undefined, name, text) : { outcome: await saveFile(name, text, "application/json") };
  }
}

/** the open window of the system; undefined: cancelled; false: not available here */
export async function openFromFile(): Promise<{ file: File; handle: FileHandle } | undefined | false> {
  const pick = (window as Pickers).showOpenFilePicker;
  if (inViewer() || !pick) return false;
  try {
    const [handle] = await pick.call(window, { types: PROJECT });
    return { file: await handle.getFile(), handle };
  } catch (e) {
    return cancelled(e) ? undefined : false;
  }
}

/** Text for the message bar after a save attempt. */
export function saveMessage(filename: string, outcome: SaveOutcome): { tone: "info" | "error"; text: string } {
  if (typeof outcome === "object") return { tone: "info", text: `Saved ${outcome.path}.` };
  switch (outcome) {
    case "saved":
      return { tone: "info", text: `Saved ${filename}.` };
    case "zipped":
      return {
        tone: "info",
        text: `Saved ${filename}.zip — this view saves this file type only inside a zip; unzip it to get ${filename}.`,
      };
    case "copied":
      return {
        tone: "info",
        text: `This view cannot save files, so the contents were copied to the clipboard — paste them into a plain-text editor and save as ${filename}.`,
      };
    case "declined":
      return { tone: "info", text: `Save of ${filename} cancelled.` };
    default:
      return {
        tone: "error",
        text: `Could not save or copy ${filename} in this view — open HouseCalc from a regular web host to save files.`,
      };
  }
}
