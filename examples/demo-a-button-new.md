## Rename the add button from Add to New

The button next to the input now reads **New** instead of **Add**.

This PR only changes the label in `public/index.html`. The empty-state text ("No todos yet. Add one above!") is left as it is on purpose.

Label: `visual-qa`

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
