# Visual QA video task instructions

Follow these steps exactly. Workspace is `videodemo`. Work in `/tmp/vqv`. Never print, echo, commit or paste a token, a Browserhand URL or an app URL anywhere: not in a PR comment, a log line or a file in a repo.

This task records a real video (GIF and MP4) of the PR's flow on the PR branch. It is separate from the screenshot task: own label (`visual-qa-video`), own app name (`vqav<PR>`), own report marker. Never touch apps named `vqab*`, `vqaa*`, `vqatodo` or `vqavid`.

Find OSC tool names with `osc_search_tools`, call reads through `osc_call_tool` and writes through `osc_write_tool`. Bare `sleep 60` is blocked by the runner: wait with short sleeps in a loop.

The first run in a fresh checkout needs `npm ci` (it installs ffmpeg-static). Run it in the repo root before step 1, and check the binary runs:

```
npm ci
node -e "import('ffmpeg-static').then(m=>console.log(require('child_process').execFileSync(m.default,['-version']).toString().split('\n')[0]))"
```

If the binary does not run, post nothing, put the exact error in your final message and stop.

## 1. Find work

Run `node src/video.mjs prs`. It prints `todo` (PRs with the label `visual-qa-video` that have no video report for their head SHA yet), `skipped` and `deferred`. If `todo` is empty, say so and stop. Handle each `todo` PR in turn, one at a time.

## 2. Get the steps

Read the PR body. If it has a fenced `visualqa` block, convert it to a `CaptureSpec` JSON ([spec-format.md](spec-format.md), types in `types/index.d.ts`) with `source: "pr-description"`. Give every step a unique `id` (`s1`, `c1`, `w1`). The YAML shorthand `button "Add"` becomes `{ "role": "button", "name": "Add" }`.

How the video uses the block:

- `setup` steps run first and are not recorded.
- `walkthrough` steps are recorded. If there is no `walkthrough`, the `compare` steps are recorded instead. Only the PR branch is recorded, never the base.
- A step's `caption` is shown while it runs. A step without one gets a plain caption such as "Click Settings".
- A `shot` step is only a caption marker in the video, no screenshot is taken.
- `wait` and `waitForText` are respected, so loading and progress bars are captured. If the flow has a slow step (progress, loading), give it `waitForText` for the text that appears when it is done.
- Optional top-level `videoPace: slow | normal | fast` changes the pauses around each action. Use `slow` for a flow with many quick clicks.
- A target that differs per side resolves to the `after` target.

If there is no block, read the diff with `gh pr diff`, write the steps yourself with `source: "agent-written"` (use `walkthrough`, with a caption on every step), and the comment will say so.

If the change is not visual (API only, config, docs), post one comment and stop for this PR. Include the video marker so it is not retried:

```
gh pr comment <n> --repo <repo> --body '[visualqa-video]: # "run sha=<headSha>"

No visual change to show.'
```

Never invent a flow.

## 3. Deploy the PR branch

Record `runStartedAt` now (`date -u +%FT%TZ`). Remember the app id that this run's own `create-my-app` call returns: step 8 deletes it.

Create ONE My App, type `nodejs`, named `vqav<PR>`, from `https://github.com/<repo>#<headRef>`. If an app with that exact name already exists from an earlier run, delete it first, but only if it carries the tag `visualqa`, or if its name is exactly `vqav<PR>` for the PR being handled AND `get-my-app` shows its source is `https://github.com/<repo>`. Never touch any other app.

Wait until it is ready (`wait-for-app-ready`, repeat only while `checkAgain` is true). **That is not enough**: it can return ready while the build is still running. Call `get-my-app` and require Build Status `running`. If it still says `building`, wait again and re-check, for at most 10 minutes. Then tag it with `visualqa` (`set-resource-tags`, only works after ready).

**Read the app URL with `get-my-app`, after that check.** Never use the URL from the create response, it can be wrong. Re-check `get-my-app` once more right before step 5 and use the URL it shows then.

If the app fails to build (or never reaches `running`): use `diagnose-my-app` and `get-my-app-logs`, write a `result.json` by hand with `status: "failed"`, `frames: 0`, no captions and the cause in `notes`, publish it (step 7), then clean up (step 8). Cleanup deletes the failed app too.

## 4. Browserhand and its token

Find the Browserhand instance named `visualqa` of service `birme-browserhand` and read its URL from OSC. Never hardcode it.

Mint a token: `create-service-token` with `serviceId: "birme-browserhand"`. It returns a one-time download link, not the token. The link lets whoever holds it fetch a working token, and run logs store every tool result and every Bash command verbatim, so keep the link out of Bash command strings:

1. Create the folder with `mkdir -p /tmp/vqv`.
2. Use the Write tool (not a Bash command) to create `/tmp/vqv/link.cfg` holding exactly one line: `url = "<link>"`.
3. Download from the config file, so the link is never in a command:

```
curl -fsSL -K /tmp/vqv/link.cfg -o /tmp/vqv/bh-token && chmod 600 /tmp/vqv/bh-token && test -s /tmp/vqv/bh-token && echo token saved
```

4. Only after step 3 succeeded, burn the remaining downloads so the link in the log is dead (it allows 3 downloads, you used 1):

```
curl -s -o /dev/null -K /tmp/vqv/link.cfg; curl -s -o /dev/null -K /tmp/vqv/link.cfg; curl -s -o /dev/null -w '%{http_code}\n' -K /tmp/vqv/link.cfg
```

   The last line prints only an HTTP code. Expect a failure code such as 404 or 410. Put that code in your final run log message. If the code is 200, say so plainly.
5. Delete the config file: `rm -f /tmp/vqv/link.cfg`.

Do not cat or print `bh-token` or the link, and do not open the link any other way.

**If any of this fails** (no token tool, no link, download fails, the later call returns `unauthorized from Browserhand`): stop. Post nothing to the PR. Do step 8 cleanup. Put the exact error text, with no token or link in it, in your final run log message.

## 5. Record

Write `/tmp/vqv/<runId>/run.json` as a `VideoRunInput` (types in `types/video.d.ts`): `runId` is `pr<PR>-<first 7 of headSha>`, `appName` is `vqav<PR>`, `appUrl` from `get-my-app`, `browserhandUrl` from OSC, `outDir` is `/tmp/vqv/<runId>`, `runStartedAt` from step 3. Then:

```
BROWSERHAND_TOKEN_FILE=/tmp/vqv/bh-token node src/video.mjs record /tmp/vqv/<runId>/run.json
```

It prints frames, achieved fps, latency, duration and file sizes, and writes `result.json`, `flow.gif`, `flow.mp4` and a `frames` folder in `outDir`. Recording stops by itself after 100 s. If it prints a note about a step that failed with "no element matches", fix the step using the listed candidates and re-run once.

## 6. Look at the frames

Extract 3 to 4 frames from the MP4 at points that matter (start, mid-flow, a loading or progress moment, the end), then open each with Read:

```
node -e "import('ffmpeg-static').then(m=>{for(const t of [<seconds>])require('child_process').execFileSync(m.default,['-y','-loglevel','error','-ss',String(t),'-i','/tmp/vqv/<runId>/flow.mp4','-frames:v','1','/tmp/vqv/<runId>/frame'+t+'.png'])})"
```

Check the first frame matches the first caption (the right screen is showing, for example). If the walkthrough starts on the wrong screen or needs state that setup did not create, fix the steps and re-record once. Seeded data cannot be reset, so a re-record leaves duplicated seed data in the app: say so honestly in `agentNotes` rather than re-recording more than once. Check each frame matches its caption. Add short factual lines to `agentNotes` in `result.json` (a JSON list of strings): what the flow shows, anything inconsistent (for example text elsewhere that does not match). Say plainly when a frame looks wrong or a step failed. Do not describe what you did not see. If a frame contradicts its caption, set `status` to `partial`.

## 7. Publish

```
node src/video.mjs publish /tmp/vqv/<runId>/result.json
```

This uploads the GIF and MP4 to the branch `visualqa-assets` of the target repo under `video/pr-<n>/<runId>/` and posts one comment, marker line first. You never need write access to the visual-qa repo.

## 8. Clean up

Delete the app this run created, by the id its own `create-my-app` call returned (`vqav<PR>`), whether it got tagged or not. That includes an app whose build failed. Only delete an app whose name is `vqav<PR>`, and never `vqatodo`, `vqavid` or anything else. Delete `/tmp/vqv/bh-token` and `/tmp/vqv/link.cfg`. Always do this, also after a failure.

## Finish

End with one line per PR: number, status, frames, fps, comment URL. The PR comment is the proof the run worked.
