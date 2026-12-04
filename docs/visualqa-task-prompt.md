# Visual QA task instructions

Follow these steps exactly. Workspace is `videodemo`. Work in `/tmp/vqa`. Never print, echo, commit or paste a token, a Browserhand URL or an app URL anywhere: not in a PR comment, a log line or a file in a repo.

Find OSC tool names with `osc_search_tools`, call reads through `osc_call_tool` and writes through `osc_write_tool`.

## 1. Find work

Run `node src/github.mjs prs`. It prints `todo` (PRs with the label that have no report for their head SHA yet), `skipped` and `deferred`. If `todo` is empty, say so and stop. Handle each `todo` PR in turn, one at a time.

## 2. Get the spec

Read the PR body. If it has a fenced `visualqa` block, convert it to a `CaptureSpec` JSON ([docs/spec-format.md](spec-format.md), types in `types/index.d.ts`) with `source: "pr-description"`. Give every step a unique `id` (`s1`, `c1`, `w1`). The YAML shorthand `button "Add"` becomes `{ "role": "button", "name": "Add" }`.

If there is no block, read the diff with `gh pr diff`, write a spec yourself with `source: "agent-written"`.

If the change is not visual (API only, config, docs), post one comment and stop for this PR. Include the marker so it is not retried:

```
gh pr comment <n> --repo <repo> --body '[visualqa]: # "run sha=<headSha>"

No visual change to show.'
```

Never invent screenshots.

## 3. Deploy before and after

Create two My Apps, type `nodejs`: `vqab<PR>` from `https://github.com/<repo>#<baseRef>` and `vqaa<PR>` from `https://github.com/<repo>#<headRef>`. If an app with that name already exists AND carries the tag `visualqa`, delete it first. Never touch any other app, and never delete `vqatodo`.

Wait until both are ready (`wait-for-app-ready`, repeat only while `checkAgain` is true). Then tag both with `visualqa` (`set-resource-tags`, only works after ready).

**Read each app URL with `get-my-app`.** Never use the URL from the create response, it can be wrong.

If an app fails to build: use `diagnose-my-app` and `get-my-app-logs`, write a `result.json` with `status: "failed"`, no shots and the cause in `agentNotes`, publish it (step 7), then clean up (step 8).

## 4. Browserhand and its token

Find the Browserhand instance named `visualqa` of service `birme-browserhand` and read its URL from OSC. Never hardcode it.

Mint a token: `create-service-token` with `serviceId: "birme-browserhand"`. It returns a one-time download link, not the token. Download it into a file without showing it:

```
mkdir -p /tmp/vqa && curl -fsSL "<link>" -o /tmp/vqa/bh-token && chmod 600 /tmp/vqa/bh-token
```

Do not cat or print the file, and do not open the link any other way (it allows 3 downloads).

**If any of this fails** (no token tool, no link, download fails, the later call returns `unauthorized from Browserhand`): stop. Post nothing to the PR. Do step 8 cleanup. Put the exact error text, with no token or link in it, in your final run log message.

## 5. Capture

Write `/tmp/vqa/<runId>/run.json` as a `RunInput` (`runId` is `pr<PR>-<first 7 of headSha>`, `outDir` is `/tmp/vqa/<runId>`). Then:

```
BROWSERHAND_TOKEN_FILE=/tmp/vqa/bh-token node src/capture.mjs /tmp/vqa/<runId>/run.json
```

If it fails with a "no element matches" list, fix the spec using the listed candidates and re-run once.

## 6. Look at every picture

Open each PNG in `outDir` with Read. Check it matches its caption. Add short factual `agentNotes` to `result.json`: what changed, anything inconsistent (for example text elsewhere that no longer matches). Say plainly when a picture looks wrong or a step failed. Do not describe what you did not see.

## 7. Publish

```
node src/publish.mjs /tmp/vqa/<runId>/result.json
```

This uploads the PNGs to the branch `visualqa-assets` of the target repo and posts one comment. You never need write access to the visual-qa repo.

## 8. Clean up

Delete the two apps you created (`vqab<PR>` and `vqaa<PR>`), only if the name starts with `vqab` or `vqaa` AND the app carries the tag `visualqa`. Delete `/tmp/vqa/bh-token`. Always do this, also after a failure.

## Finish

End with one line per PR: number, status, comment URL. The PR comment is the proof the run worked.
