/** The background process of the long calculations (src/lib/background.ts starts it). */
import { runJob, type JobInput, type JobName } from "./jobs";

const post = (m: unknown) => (self as unknown as { postMessage: (m: unknown) => void }).postMessage(m);
self.onmessage = (e: MessageEvent<{ name: JobName; input: JobInput<JobName> }>) => {
  try {
    post({ result: runJob(e.data.name, e.data.input, (text, done) => post({ text, done })) });
  } catch (err) {
    post({ error: err instanceof Error ? err.message : String(err) });
  }
};
post({ ready: true });
