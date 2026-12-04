// Types for the video task (src/video*.mjs). Shared with index.d.ts, none redefined.
import type { CaptureSpec, CaptureStep } from './index.d.ts';

/** Input file for `node src/video.mjs record`, written by Claude. */
export interface VideoRunInput {
  runId: string;               // 'pr7-1a2b3c4'
  repo: string;
  prNumber: number;
  headRef: string;
  headSha: string;
  appName: string;             // 'vqav7'
  appUrl: string;              // read from get-my-app, never from the create response
  browserhandUrl: string;      // from the OSC instance, never hardcoded
  spec: CaptureSpec;
  outDir: string;              // '/tmp/vqv/<runId>'
  runStartedAt?: string;
}

/** One recorded step: the step plus the caption shown while it runs. */
export interface VideoStep {
  step: CaptureStep;
  caption: string;
}

export interface FrameMeta {
  file: string;                // png file name inside the frames folder
  t: number;                   // seconds from the start of recording
  caption: string;
}

export interface CaptionSpan {
  n: number;                   // 1-based
  text: string;
  start: number;               // seconds in the finished video
  end: number;
}

export interface VideoResult {
  input: Omit<VideoRunInput, 'browserhandUrl'>;
  startedAt: string;
  finishedAt: string;
  publishedAt?: string;
  section: 'walkthrough' | 'compare';
  frames: number;
  fps: number;                 // unique frames per second of recording
  captured: number;            // screenshots taken, before dropping repeats
  captureFps: number;          // captured per second, measured from the captured frames
  singleLoopFps: number;       // what one loop alone would give, from the average latency
  overlap: boolean;            // two overlapping screenshot requests were used
  latencyAvgS: number;
  durationS: number;           // length of the finished video
  burnedIn: boolean;           // captions drawn into the picture
  files: { gif: string; mp4: string };
  sizesMb: { gif: number; mp4: number };
  assetUrls?: { gif: string; mp4: string };   // set by publish
  captions: CaptionSpan[];
  agentNotes: string[];        // written by Claude after looking at extracted frames
  notes: string[];             // from the recorder: failed steps, cut-offs
  status: 'ok' | 'partial' | 'failed';
}
