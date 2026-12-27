/**
 * Long calculations in a process of their own, so that the window keeps answering: they tell how far they are and can
 * be stopped. Where a page may not start one (some viewers), they run in the window as before.
 */

import { useEffect, useRef, useState } from "react";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import type { Say } from "./analysisRun";
import { keepFrame, solvedFrame, type FrameResult } from "./frameModel";
import { runJob, type JobInput, type JobName, type JobResult } from "./jobs";
import JobWorker from "./jobs.worker?worker&inline";

/** false: this page may not start a worker */
let allowed = typeof Worker === "function";

type Told = { ready?: true; text?: string; done?: number; result?: unknown; error?: string };

/** one background process: one job at a time, and it keeps what it has designed for the next one */
export class Background {
  private worker?: Worker;
  private fail?: (e: Error) => void;

  run<K extends JobName>(name: K, input: JobInput<K>, say: Say = () => {}): Promise<JobResult<K>> {
    const here = () =>
      // the message first: it cannot be drawn while the job runs
      new Promise<void>((next) => setTimeout(next, 30)).then(() => runJob(name, input, say));
    if (!allowed) return here();
    return new Promise((resolve, reject) => {
      let ready = !!this.worker;
      const without = () => {
        allowed = false;
        this.fail = undefined;
        this.stop();
        here().then(resolve, reject);
      };
      try {
        this.worker ??= new JobWorker();
      } catch {
        return without();
      }
      const w = this.worker;
      this.fail = reject;
      w.onmessage = ({ data }: MessageEvent<Told>) => {
        if (data.ready) ready = true;
        else if (data.text !== undefined) say(data.text, data.done);
        else if (data.error !== undefined) reject(new Error(data.error));
        else resolve(data.result as JobResult<K>);
      };
      w.onerror = (e) => {
        e.preventDefault();
        if (!ready) return without();
        this.stop();
        reject(new Error(e.message || "The calculation stopped: not enough memory for this model"));
      };
      w.postMessage({ name, input });
    });
  }

  /** ends the job that runs */
  stop() {
    this.worker?.terminate();
    this.worker = undefined;
    this.fail?.(new Error("Stopped"));
    this.fail = undefined;
  }
}

/** the results shown while modelling: one process for all of them, one job after the other */
const live = new Background();
let queue: Promise<unknown> = Promise.resolve();
const next = <K extends JobName>(name: K, input: JobInput<K>): Promise<JobResult<K>> => {
  const job = queue.then(() => live.run(name, input));
  queue = job.catch(() => {});
  return job;
};

/**
 * A result kept up to date with the project while `on`: one job at a time, always of the latest project. Until the
 * next one is there, `result` is the one of the project `of`.
 */
export function useBackground<K extends "frame" | "check">(name: K, p: Project, on: boolean) {
  const [state, setState] = useState<{ of?: Project; result?: JobResult<K>; error?: string }>({});
  const busy = useRef(false);
  useEffect(() => {
    if (!on || busy.current || state.of === p) return;
    busy.current = true;
    next(name, { p } as JobInput<K>)
      .then(
        (result) => ({ of: p, result }),
        (e: Error) => ({ of: p, error: e.message }),
      )
      .then((done) => {
        busy.current = false;
        // starts the next one when the project has changed meanwhile
        setState(done);
      });
  }, [name, on, p, state]);
  return { ...state, busy: on && state.of !== p };
}

/** the 3D frame of a project, solved in the background; busy: `last` is the one before */
export function useFrame(p: Project, design: ProjectDesign, on: boolean) {
  const known = on ? solvedFrame(p, design) : undefined;
  const job = useBackground("frame", p, on && !known);
  const own = known ?? (on && job.of === p ? job.result : undefined);
  if (own && !known) keepFrame(p, design, own);
  const last = useRef<FrameResult>(undefined);
  if (own) last.current = own;
  return {
    frame: own,
    last: on ? last.current : undefined,
    error: !own && job.of === p ? job.error : undefined,
    busy: on && !own && job.busy,
  };
}
