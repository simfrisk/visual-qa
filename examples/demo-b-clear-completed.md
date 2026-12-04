## Add a Clear completed button

Adds a "Clear completed" button under the todo list. It removes every todo that is ticked as done and is hidden while nothing is done.

- `server.js`: new route `DELETE /api/todos/completed`. It deletes rows where `completed = 1` and returns `{ "deleted": <number> }`. It is registered above `DELETE /api/todos/:id` so Express does not read `completed` as an id.
- `public/index.html`: the button, full card width, using the existing button style. It calls the route and then reloads the list.
- `public/index.html`: each todo checkbox now has an `aria-label` like `Mark "Buy milk" done`. This is a small extra change so the visual QA capture can find a checkbox by name (the after side targets `checkbox "Buy milk"`; master has no labels, so the before side uses `near`). It also gives screen readers a name for the checkbox.

Label: `visual-qa`

```visualqa
mode: both
viewport: 1280x800
setup:
  - open: /
compare:
  - type: textbox "Add a new task..."
    text: Buy milk
    submit: true
    waitForText: Buy milk
  - type: textbox "Add a new task..."
    text: Call mum
    submit: true
    waitForText: Call mum
  - check:
      before: checkbox near "Buy milk"
      after: checkbox "Buy milk"
    shot: viewport
    caption: Two todos, Buy milk done. Before has no Clear completed button
walkthrough:
  - type: textbox "Add a new task..."
    text: Water plants
    submit: true
    waitForText: Water plants
    shot: viewport
    caption: 1. Add a todo
  - check: checkbox "Water plants"
    shot: viewport
    caption: 2. Tick it as done
  - click: button "Clear completed"
    shot: viewport
    caption: 3. Press Clear completed
  - wait: 1000
    shot: viewport
    caption: 4. Buy milk and Water plants are gone, Call mum is left
```
