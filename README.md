# visual-qa

Real-browser before and after screenshots for pull requests. An OSC agent task deploys the base branch and the PR branch as throwaway My Apps, drives both with real clicks in Chromium (OSC service Browserhand), looks at the pictures, and posts one PR comment.

Pilot target: `simfrisk/simple-todo-app`. Plain Node 18+ ES modules. The screenshot task has no runtime dependencies; only the video task needs `npm ci` (for ffmpeg-static).

## How it runs

1. A PR gets the label `visual-qa` and, ideally, a `visualqa` block in its description ([docs/spec-format.md](docs/spec-format.md)).
2. Someone starts the "Visual QA" agent task in workspace `videodemo`. The task prompt is one line pointing at [docs/visualqa-task-prompt.md](docs/visualqa-task-prompt.md), which holds all the steps.
3. The task uses the scripts here:
   - `node src/github.mjs prs` lists PRs still needing a report
   - `node src/capture.mjs run.json` captures PNGs and writes `result.json`
   - `node src/publish.mjs result.json` uploads PNGs to the branch `visualqa-assets` and posts the comment

## Local use

```bash
npm install        # typescript only, for checking
npm test
npm run check
VQA_DRY_RUN=1 node src/publish.mjs path/to/result.json   # writes out/<runId>/comment.md, calls nothing
```

`capture.mjs` reads the Browserhand token from `BROWSERHAND_TOKEN` or the file named by `BROWSERHAND_TOKEN_FILE`. The header is `x-jwt: Bearer <token>`. The token is never logged or written to a result file.

## Video task

A second, separate task records the PR's flow as a GIF and MP4 instead of screenshots. Label `visual-qa-video`, report marker `[visualqa-video]: # "run sha=..."`, temp app `vqav<PR>` (PR branch only), steps in [docs/visualqa-video-task-prompt.md](docs/visualqa-video-task-prompt.md). Both tasks can run at once.

- `node src/video.mjs prs` lists PRs still needing a video
- `node src/video.mjs record run.json` drives Browserhand with a screenshot loop (two overlapping requests, falls back to one), pauses around each action so steps are readable, and stitches frames with their real timing
- `node src/video.mjs publish result.json` uploads to `visualqa-assets` under `video/pr-<n>/<runId>/` and posts one comment (`VQA_DRY_RUN=1` writes `out/<runId>/video-comment.md` instead)

Each click, check and type first hovers its target, so the hover style shows before the press. Pauses and hold come from `videoPauseBeforeMs`, `videoPauseAfterMs`, `videoEndHoldMs` in `config.json`, and `videoPace: slow|normal|fast` in the spec. Captions are drawn into the video when the ffmpeg build has `drawtext`; the comment always carries the numbered caption timeline. Font: DejaVu Sans Bold, licence in `fonts/`.

## Limits

- The agent chooses what to show when a PR has no block, and says so in the comment.
- A screenshot shows that the page rendered and the clicks worked, not that the data is right. Not a pixel-diff tool.
- Non-visual changes get "No visual change to show".
- Screenshots in a public repo are public. Desktop viewport only. Fork PRs are skipped.
- A run takes a few minutes for a small Node app, longer for bigger builds. The two app builds dominate.
