// types/index.d.ts
// Shared types for visual-qa. Every script imports from here, none redefine.

/** Which captures to make for one PR. */
export type CaptureMode = 'before-after' | 'walkthrough' | 'both';

/** Which side of the comparison a step or shot belongs to. */
export type Side = 'before' | 'after';

/**
 * An element named the way a person or the accessibility tree sees it:
 * role + accessible name. Resolved to a Browserhand ref at run time.
 * Example: { role: 'button', name: 'Add' }
 *
 * Unlabeled elements (todo checkboxes have an empty accessible name) use
 * name '' with nth, or name '' with near (the element closest to that text).
 */
export interface Target {
  role: string;          // 'button' | 'textbox' | 'checkbox' | 'link' | ... (accessibility role)
  name: string;          // exact match first, then case-insensitive contains. '' matches any name
  nth?: number;          // 0-based among the matches, in page order. Default 0
  near?: string;         // pick the match closest in the snapshot to a node containing this text
}

/** Target that differs per side, for text changes ("Add" before, "New" after). */
export interface SidedTarget {
  before?: Target;
  after?: Target;
}

export type StepAction = 'open' | 'click' | 'type' | 'check' | 'press' | 'wait' | 'shot';

export type ShotKind = 'viewport' | 'fullPage' | 'element';

export interface CaptureStep {
  id: string;                    // 'c1', 'w3' ... unique within the spec, used in filenames
  action: StepAction;
  target?: Target | SidedTarget; // required for click, type, check, and for shot kind 'element'
  path?: string;                 // for 'open': path relative to the app URL, e.g. '/'
  text?: string;                 // for 'type'
  submit?: boolean;              // for 'type': press Enter afterwards
  key?: string;                  // for 'press', e.g. 'Enter'
  waitMs?: number;               // for 'wait': plain pause in milliseconds
  waitForText?: string;          // for 'wait', or after any action: wait until this text is visible
  shot?: ShotKind;               // if set, take a screenshot AFTER this step
  caption?: string;              // shown under the image; required when shot is set
}

/** The parsed visualqa block. Claude converts the YAML in the PR into this JSON. */
export interface CaptureSpec {
  version: 1;
  mode: CaptureMode;
  viewport: { width: number; height: number };  // default 1280x800
  setup: CaptureStep[];        // run on every side that runs, never screenshotted
  compare: CaptureStep[];      // run on BOTH sides; every shot becomes a before/after pair
  walkthrough: CaptureStep[];  // run on the AFTER side only; shots become a numbered strip
  source: 'pr-description' | 'agent-written';
  videoPace?: 'slow' | 'normal' | 'fast';  // video task only: scales the pauses around each action
}

/** Input file for src/capture.mjs, written by Claude. */
export interface RunInput {
  runId: string;               // 'pr7-1a2b3c4' = PR number + first 7 of head SHA
  repo: string;                // 'simfrisk/simple-todo-app'
  prNumber: number;
  baseRef: string;             // 'master'
  headRef: string;             // 'demo/button-new'
  baseSha: string;
  headSha: string;
  beforeUrl: string;           // URL read from get-my-app for vqab<PR>, never from the create response
  afterUrl: string;            // URL read from get-my-app for vqaa<PR>, never from the create response
  browserhandUrl: string;      // from the OSC instance, never hardcoded
  spec: CaptureSpec;
  outDir: string;              // '/tmp/vqa/<runId>'
  runStartedAt?: string;       // ISO, recorded at the start of the whole task run, for the run time line
}

export interface Shot {
  stepId: string;
  side: Side;
  section: 'compare' | 'walkthrough';
  order: number;               // 1-based position within its section, used for numbering
  file: string;                // local path, e.g. '/tmp/vqa/pr7-1a2b3c4/compare-c1-before.png'
  assetPath?: string;          // set by publish: 'pr-7/pr7-1a2b3c4/compare-c1-before.png'
  assetUrl?: string;           // set by publish: full github.com/.../raw/... URL
  caption: string;
  ok: boolean;                 // false = step or screenshot failed; file may be missing
  error?: string;              // Browserhand error code + message when ok is false
}

export interface ConsoleError {
  side: Side;
  text: string;                // first 300 chars
}

export interface RunResult {
  input: Omit<RunInput, 'browserhandUrl'>;   // never echo the Browserhand URL into the report
  startedAt: string;           // ISO
  finishedAt: string;          // ISO. Capture only, not the whole run
  publishedAt?: string;        // ISO, set by publish just before the comment is rendered
  shots: Shot[];
  consoleErrors: ConsoleError[];             // from GET /logs?type=console, error level only
  agentNotes: string[];        // written by Claude after looking at the PNGs
  status: 'ok' | 'partial' | 'failed';
}

/**
 * Contract for src/report.mjs (owned by the Frontend agent):
 *   export function renderComment(result: RunResult): string
 * Returns the full PR comment markdown, hidden marker line first.
 * publish.mjs imports it as: import { renderComment } from './report.mjs'
 */
export type RenderComment = (result: RunResult) => string;

/** One node of a Browserhand snapshot. */
export interface SnapshotNode {
  ref: string;
  role: string;
  name: string;
  tag?: string;
  depth?: number;
  disabled?: boolean;
  checked?: boolean;
}

export interface Snapshot {
  url: string;
  title: string;
  nodes: SnapshotNode[];
  outline: string;
}

/** config.json */
export interface Config {
  repos: string[];
  label: string;
  videoLabel?: string;     // label of the video task, separate from label
  videoPauseBeforeMs?: number;  // pause before each recorded action, default 500
  videoPauseAfterMs?: number;   // pause after each recorded action, default 1000
  videoEndHoldMs?: number;      // hold on the last frame, default 2000
  videoOverlap?: boolean;       // two overlapping screenshot requests, default true
  assetBranch: string;
  browserhandInstance: string;
  maxShotsPerPr: number;
  maxPrsPerRun: number;
  defaultViewport: { width: number; height: number };
}
