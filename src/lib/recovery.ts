/**
 * Work that is in no file yet: each open project with changes is kept in the browser's storage until it is saved to a
 * file or deleted, and offered in the Recovery Manager at the next start. Storage can be unavailable or full: every
 * access is guarded and tells whether it worked.
 */

import type { Project } from "@/engine/project";
import { softwareStamp } from "@/engine/version";

const KEY = "housecalc:unsaved:";
/** versions before the Recovery Manager kept their last project here, saved or not */
const OLD_KEY = "housecalc:autosave:v1";
const KEEP = 5;
/** what the browser's storage holds, characters */
const ROOM = 5.2e6;

export interface Unsaved {
  key: string;
  name: string;
  members: number;
  /** ISO time of the last change; unknown for work of an older version */
  at?: string;
}

/** a new place for the project being opened */
export const newKey = () => `${KEY}${Date.now().toString(36)}`;

// stored as one line about the project, then the project file as it is
const pack = (about: Omit<Unsaved, "key">, project: string) => `${JSON.stringify(about)}\n${project}`;

/** newest first */
export function unsavedProjects(): Unsaved[] {
  try {
    const old = window.localStorage.getItem(OLD_KEY);
    if (old) {
      let about = { name: "Last project", members: 0 };
      try {
        const p = JSON.parse(old) as Project;
        about = { name: p.info.name || about.name, members: p.members.length };
      } catch {
        /* kept as it is: it can still be saved to a file */
      }
      window.localStorage.removeItem(OLD_KEY);
      try {
        window.localStorage.setItem(`${KEY}0`, pack(about, old));
      } catch (e) {
        window.localStorage.setItem(OLD_KEY, old);
        throw e;
      }
    }
    return Object.keys(window.localStorage)
      .filter((k) => k.startsWith(KEY))
      .flatMap((key): Unsaved[] => {
        const text = window.localStorage.getItem(key)!;
        try {
          return [{ ...(JSON.parse(text.slice(0, text.indexOf("\n"))) as Omit<Unsaved, "key">), key }];
        } catch {
          return [{ key, name: "Unreadable project", members: 0 }];
        }
      })
      .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  } catch {
    return [];
  }
}

/** the project file of one of them */
export function unsavedText(key: string): string | undefined {
  try {
    const text = window.localStorage.getItem(key);
    return text?.slice(text.indexOf("\n") + 1);
  } catch {
    return undefined;
  }
}

/** false: it could not be stored */
export function keepUnsaved(key: string, p: Project): boolean {
  const about = { name: p.info.name || "Untitled project", members: p.members.length, at: new Date().toISOString() };
  const text = pack(about, JSON.stringify({ ...p, software: softwareStamp() }));
  if (text.length > ROOM) return false;
  const others = unsavedProjects().filter((x) => x.key !== key);
  // the oldest give way when there are many, or when the storage is full
  for (const x of others.splice(KEEP - 1)) dropUnsaved(x.key);
  for (;;) {
    try {
      window.localStorage.setItem(key, text);
      return true;
    } catch {
      const oldest = others.pop();
      if (!oldest) return false;
      dropUnsaved(oldest.key);
    }
  }
}

export function dropUnsaved(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}
