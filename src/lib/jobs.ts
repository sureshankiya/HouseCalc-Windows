/** The long calculations, one function for each, so they run the same in the background and, without it, here. */

import { designProject } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { runAnalysis, type Say } from "./analysisRun";
import { isEtabs, parseEtabs } from "./etabs";
import { analyseFrame } from "./frameModel";
import { importFrame, staadFrame, type FrameFile, type ImportOptions } from "./importModel";
import { parseStaad } from "./interop";
import { checkModel } from "./modelCheck";

export const JOBS = {
  /** a STAAD.Pro or ETABS file as joints, members, sections and loads */
  read: ({ text }: { text: string }) => (isEtabs(text) ? parseEtabs(text) : staadFrame(parseStaad(text))),
  /** the HouseCalc project of such a file */
  import: ({ p, f, o }: { p: Project; f: FrameFile; o: ImportOptions }, say: Say) => importFrame(p, f, o, say),
  frame: ({ p }: { p: Project }, say: Say) => analyseFrame(p, designProject(p), say),
  check: ({ p }: { p: Project }) => checkModel(p, designProject(p)),
  run: ({ p }: { p: Project }, say: Say) => runAnalysis(p, say),
};
export type JobName = keyof typeof JOBS;
export type JobInput<K extends JobName> = Parameters<(typeof JOBS)[K]>[0];
export type JobResult<K extends JobName> = ReturnType<(typeof JOBS)[K]>;
export const runJob = <K extends JobName>(name: K, input: JobInput<K>, say: Say): JobResult<K> =>
  (JOBS[name] as unknown as (input: JobInput<K>, say: Say) => JobResult<K>)(input, say);
