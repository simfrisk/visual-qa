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

Record `runStartedAt` now (`date -u +%FT%TZ`) and keep it for `run.json`. Remember the app ids that this run's own `create-my-app` calls return: step 8 deletes those.

Create two My Apps, type `nodejs`: `vqab<PR>` from `https://github.com/<repo>#<baseRef>` and `vqaa<PR>` from `https://github.com/<repo>#<headRef>`. If an app with that exact name already exists from an earlier run, delete it first, but only if it carries the tag `visualqa`, or if its name is exactly `vqab<PR>` or `vqaa<PR>` for the PR being handled AND `get-my-app` shows its source is `https://github.com/<repo>`. Never touch any other app, and never delete `vqatodo`.

Wait until both are ready (`wait-for-app-ready`, repeat only while `checkAgain` is true). **That is not enough**: it can return ready while the build is still running. Call `get-my-app` on each and require Build Status `running`. If it still says `building`, wait again and re-check, for at most 10 minutes. Then tag both with `visualqa` (`set-resource-tags`, only works after ready).

**Read each app URL with `get-my-app`, after that check.** Never use the URL from the create response, it can be wrong. Re-check `get-my-app` once more right before step 5 and use the URL it shows then.

If an app fails to build (or never reaches `running`): use `diagnose-my-app` and `get-my-app-logs`, write a `result.json` with `status: "failed"`, no shots and the cause in `agentNotes`, publish it (step 7), then clean up (step 8). Cleanup deletes the failed app too, even though it could not be tagged.

## 4. Browserhand and its token

Find the Browserhand instance named `visualqa` of service `birme-browserhand` and read its URL from OSC. Never hardcode it.

Mint a token: `create-service-token` with `serviceId: "birme-browserhand"`. It returns a one-time download link, not the token. The link lets whoever holds it fetch a working token, and run logs store every tool result and every Bash command verbatim, so keep the link out of Bash command strings:

1. Create the folder with `mkdir -p /tmp/vqa`.
2. Use the Write tool (not a Bash command) to create `/tmp/vqa/link.cfg` holding exactly one line: `url = "<link>"`.
3. Download from the config file, so the link is never in a command:

```
curl -fsSL -K /tmp/vqa/link.cfg -o /tmp/vqa/bh-token && chmod 600 /tmp/vqa/bh-token && test -s /tmp/vqa/bh-token && echo token saved
```

4. Only after step 3 succeeded, burn the remaining downloads so the link in the log is dead (it allows 3 downloads, you used 1):

```
curl -s -o /dev/null -K /tmp/vqa/link.cfg; curl -s -o /dev/null -K /tmp/vqa/link.cfg; curl -s -o /dev/null -w '%{http_code}\n' -K /tmp/vqa/link.cfg
```

   The last line prints only an HTTP code. Expect a failure code such as 404 or 410. Put that code in your final run log message. **It is assumed, not yet proven, that using up the downloads kills the link.** If the code is 200, say so plainly in the final message.
5. Delete the config file: `rm -f /tmp/vqa/link.cfg`.

Do not cat or print `bh-token` or the link, and do not open the link any other way.

**If any of this fails** (no token tool, no link, download fails, the later call returns `unauthorized from Browserhand`): stop. Post nothing to the PR. Do step 8 cleanup. Put the exact error text, with no token or link in it, in your final run log message.

## 5. Capture

Write `/tmp/vqa/<runId>/run.json` as a `RunInput`, with `runStartedAt` from step 3 (`runId` is `pr<PR>-<first 7 of headSha>`, `outDir` is `/tmp/vqa/<runId>`). Then:

```
BROWSERHAND_TOKEN_FILE=/tmp/vqa/bh-token node src/capture.mjs /tmp/vqa/<runId>/run.json
```

If it fails with a "no element matches" list, fix the spec using the listed candidates and re-run once.

## 6. Look at every picture

Open each PNG in `outDir` with Read. Check it matches its caption. Add short factual `agentNotes` to `result.json`: what changed, anything inconsistent (for example text elsewhere that no longer matches). Say plainly when a picture looks wrong or a step failed. Do not describe what you did not see. If any picture does not match its caption, or a pair is not like for like, set `status` to `partial` in `result.json`.

## 7. Publish

```
node src/publish.mjs /tmp/vqa/<runId>/result.json
```

This uploads the PNGs to the branch `visualqa-assets` of the target repo and posts one comment. You never need write access to the visual-qa repo.

## 8. Clean up

Delete the two apps this run created, by the ids its own `create-my-app` calls returned (`vqab<PR>` and `vqaa<PR>`), whether they got tagged or not. That includes an app whose build failed. Only delete an app whose name starts with `vqab` or `vqaa`, and never `vqatodo`. Delete `/tmp/vqa/bh-token` and `/tmp/vqa/link.cfg`. Always do this, also after a failure.

## Finish

End with one line per PR: number, status, comment URL. The PR comment is the proof the run worked.
