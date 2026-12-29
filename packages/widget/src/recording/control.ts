import type { Report } from "../guard.ts";
import type { Privacy } from "../privacy.ts";
import type { RecorderChunk, RunningRecorder } from "../recorder.ts";

export interface RecordingExport {
  blob: Blob;
  startedAt: number;
  durationMs: number;
}

interface ControlOptions {
  load: () => Promise<RecorderChunk>;
  privacy: Privacy;
  report: Report;
  /** `failed` means recording turned out to be impossible on this page. */
  onChange: (failed: boolean) => void;
}

/** Loads the recorder on first use and tracks whether it runs. The code for it is never fetched before. */
export function createRecordingControl({ load, privacy, report, onChange }: ControlOptions) {
  let recorder: RunningRecorder | null = null;
  let since: number | null = null;
  /** Changes with every start and stop, so a recorder that finishes loading after a stop does not begin. */
  let turn = 0;

  const reset = () => {
    turn++;
    recorder?.stop();
    recorder = null;
    since = null;
  };

  return {
    /** When recording began, or null while it is off. */
    since: () => since,
    /** Resolves to whether recording runs. A failure to load is reported, not thrown. */
    async start(): Promise<boolean> {
      if (recorder) return true;
      const mine = ++turn;
      try {
        const chunk = await load();
        if (mine !== turn) return recorder !== null;
        recorder = chunk.startRecorder({
          privacy,
          onError: report,
          onGiveUp: () => {
            reset();
            onChange(true);
          },
        });
        since = Date.now();
      } catch (error) {
        reset();
        report(error);
      }
      onChange(recorder === null);
      return recorder !== null;
    },
    /** Stops and forgets everything recorded so far. */
    stop() {
      reset();
      onChange(false);
    },
    export: async (): Promise<RecordingExport | null> => (recorder ? recorder.export() : null),
  };
}
export type RecordingControl = ReturnType<typeof createRecordingControl>;
