# The visualqa block

Put a fenced code block with the info string `visualqa` in the PR description. YAML inside. The agent turns it into JSON (`CaptureSpec` in `types/index.d.ts`); the scripts never read YAML.

````markdown
```visualqa
mode: before-after
viewport: 1280x800
compare:
  - open: /
    shot: viewport
    caption: Start page, empty list
  - shot: element
    target:
      before: button "Add"
      after: button "New"
    caption: The add button label
```
````

## Top level

| Key | Meaning |
|---|---|
| `mode` | `before-after`: run `setup` and `compare` on both apps. `walkthrough`: run `setup` and `walkthrough` on the after app only (`compare` is skipped). `both`: all three. |
| `viewport` | `WIDTHxHEIGHT`, default 1280x800 |
| `setup` | Steps run on every side that runs, never screenshotted. Use to seed data. |
| `compare` | Steps run on both sides. Every `shot` becomes a before and after pair with one caption. |
| `walkthrough` | Steps run on the after app only, continuing from the state `compare` left behind. Every `shot` becomes a numbered step. |

## Steps

One action per step: `open`, `click`, `type`, `check`, `press`, `wait`, `shot`.

| Step | Fields |
|---|---|
| `open: /path` | Path relative to the app URL |
| `click: button "Name"` | Target |
| `type: textbox "Name"` | Target plus `text:` and optional `submit: true` (press Enter) |
| `check: checkbox` | Target (clicks it) |
| `press: Enter` | A key |
| `wait: 1000` | Pause in milliseconds |
| `shot: viewport` | Screenshot kinds: `viewport`, `fullPage`, `element` |

Any step may also carry `waitForText: "text"` (wait until visible after the action) and `shot:` plus `caption:` (screenshot after the step). A step with `shot` needs a `caption`. `shot: element` needs a `target`.

## Targets

`role "name"` is what the accessibility tree shows: `button "Add"`, `textbox "Add a new task..."`. A textbox is named by its placeholder.

- Name match: exact first, then case-insensitive contains.
- `nth: 1` picks the second match, counted in page order, from 0. **Do not use `nth` for list items.** Page order can differ between the before and after apps (for example two todos added in the same second sort differently), so the same `nth` can hit a different item on each side. Prefer a name. If the element has no name, use `near`, or ask for an aria-label in the PR.
- **Unlabeled elements** (todo checkboxes have no name before an aria-label exists): write `checkbox near "Buy milk"` to pick the checkbox closest to that text in the snapshot. This needs the page text to show up as a node in the Browserhand snapshot, which is not yet confirmed on a real page. A bare `checkbox` with `nth` is the last resort.
- **Text changes or different markup per side**: give a target per side. For `check`, `click` and `type` the action value is a mapping, for example:

  ```
  - check:
      before: checkbox near "Buy milk"
      after: checkbox "Buy milk"
  ```

  For a `shot: element` step, put the same mapping under `target:`.

## Limits

- At most 12 screenshots per PR. A compare shot counts twice. Extra shots are dropped and noted.
- No block: the agent reads the diff and writes a spec, and the comment says so.
- Not a visual change: the comment says "No visual change to show".
