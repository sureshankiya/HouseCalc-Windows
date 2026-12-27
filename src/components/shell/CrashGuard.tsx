/**
 * Keeps an error in one part of the window from blanking all of it. Around a view (`on` given): the rest of the
 * program stays, and the view is drawn again as soon as the project or view changes (Undo works). Around the whole
 * program: the unsaved work can be saved to a file, and the program started again (the Recovery Manager has it too).
 */
import { Component, type ReactNode } from "react";
import { softwareText } from "@/engine/version";
import { saveFile } from "@/lib/download";
import { unsavedProjects, unsavedText } from "@/lib/recovery";
import { btn } from "../editors/MarkdownDialog";

export class CrashGuard extends Component<{ on?: unknown[]; children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  override componentDidUpdate(prev: { on?: unknown[] }) {
    if (this.state.error && this.props.on?.some((v, i) => v !== prev.on?.[i])) this.setState({ error: undefined });
  }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const view = !!this.props.on;
    const last = view ? undefined : unsavedProjects()[0];
    return (
      <div role="alert" className="mx-auto max-w-2xl space-y-3 p-6 text-sm">
        <h2 className="text-base font-semibold">
          {view ? "This view could not be drawn" : "HouseCalc stopped because of an error"}
        </h2>
        <p>
          {view
            ? "The rest of the program still works. Undo the last change (Ctrl+Z), or open another view."
            : "Your unsaved work is kept: save it to a file here, or start again and take it from the Recovery Manager."}
        </p>
        {view ? null : (
          <div className="flex flex-wrap gap-2">
            {last ? (
              <button
                type="button"
                className={btn}
                onClick={() =>
                  void saveFile("recovered.housecalc.json", unsavedText(last.key) ?? "", "application/json")
                }
              >
                Save {last.name} to a file
              </button>
            ) : null}
            <button type="button" className={btn} onClick={() => window.location.reload()}>
              Start again
            </button>
          </div>
        )}
        <p className="text-muted-foreground">Send this text with your report of the problem:</p>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap border border-border bg-muted p-2 text-xs">
          {softwareText("2025")}
          {"\n"}
          {error.stack ?? error.message}
        </pre>
      </div>
    );
  }
}
