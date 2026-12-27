import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exampleProject, parseProject } from "@/engine/project";
import { dropUnsaved, keepUnsaved, newKey, unsavedProjects, unsavedText } from "@/lib/recovery";

/** a browser storage that holds `room` characters */
function storage(room: number) {
  const m: Record<string, string> = {};
  const methods = {
    getItem: (k: string) => (k in m ? m[k] : null),
    removeItem: (k: string) => void delete m[k],
    setItem: (k: string, v: string) => {
      const used = Object.entries(m).reduce((n, [a, b]) => (a === k ? n : n + a.length + b.length), 0);
      if (used + k.length + v.length > room) throw new Error("QuotaExceededError");
      m[k] = v;
    },
  };
  // the entries are its own keys, as in a browser
  return new Proxy(m, { get: (_, k) => methods[k as keyof typeof methods] ?? m[k as string] });
}
const use = (room = 5e6) => vi.stubGlobal("window", { localStorage: storage(room) });

describe("work that is in no file", () => {
  beforeEach(() => use());
  afterEach(() => vi.unstubAllGlobals());
  const p = exampleProject();
  const size = JSON.stringify(p).length;

  it("is kept, listed and opened again as it was", () => {
    const key = newKey();
    expect(keepUnsaved(key, p)).toBe(true);
    const [u] = unsavedProjects();
    expect(u).toMatchObject({ key, name: p.info.name, members: p.members.length });
    const r = parseProject(unsavedText(key)!);
    expect(r.ok && r.project.members).toEqual(p.members);
    dropUnsaved(key);
    expect(unsavedProjects()).toEqual([]);
  });

  it("the project an older version kept is offered too, even one that cannot be read", () => {
    window.localStorage.setItem("housecalc:autosave:v1", JSON.stringify(p));
    expect(unsavedProjects()).toMatchObject([{ name: p.info.name, members: p.members.length }]);
    use();
    window.localStorage.setItem("housecalc:autosave:v1", "{cut off");
    const [u] = unsavedProjects();
    expect(unsavedText(u.key)).toBe("{cut off");
  });

  it("the oldest gives way when the storage is full, and it says when there is no room at all", () => {
    use(size * 2.5);
    keepUnsaved("housecalc:unsaved:a", p);
    keepUnsaved("housecalc:unsaved:b", p);
    expect(keepUnsaved("housecalc:unsaved:c", p)).toBe(true);
    expect(unsavedProjects().map((u) => u.key)).toContain("housecalc:unsaved:c");
    expect(unsavedProjects()).toHaveLength(2);
    use(100);
    expect(keepUnsaved("housecalc:unsaved:a", p)).toBe(false);
  });
});
