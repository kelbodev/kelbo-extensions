# Add-ons of the Editor

The Editor accepts add-ons (Kelbo's `addonPoints`, see `docs/EXTENSIONS.md` in the Kelbo repository) from version 2.15.

| Point | What it adds |
|---|---|
| `preview` | A preview next to the code for some files (*Preview* in the status bar, Ctrl/⌘+Shift+V) |

## `preview`

```json
"addon": { "host": "editor", "version": ">=2.15", "js": "addon.js", "css": "addon.css", "points": ["preview"], "optional": true }
```

```js
// addon.js
export default {
  activate(ctx, editor) {
    editor.addPreview({
      id: 'openapi',                          // one previewer per id; the same id again replaces it
      label: () => ctx.t('preview.label'),    // title of the pane (text, or a function for the active language)
      icon: 'file-code',                      // Lucide name
      matches: ({ path, lang, text }) => /\.ya?ml$/.test(path) && /^openapi:/m.test(text),
      mount(el, { path, text, project, open }) {
        // el: the pane under its title, empty and scrollable; text: the text of the tab (unsaved too)
        // open(file, { line, column }?) opens a file of the same project in the editor
        render(el, text);
        return {
          update(text) { render(el, text); }, // while typing, a moment after the last change
          destroy() { el.innerHTML = ''; },   // the pane is closed, or the tab changes
        };
      },
    });
  },
};
```

- `matches` is called for the active tab when the status bar is drawn: keep it fast (look at the path and the first lines). The first previewer that matches is used; the Editor's own Markdown preview comes after the add-ons.
- The preview is per tab: it stays open when coming back to the tab and is mounted again (a new `mount`) each time the tab is shown.
- `mount` runs inside the Editor's page: escape what comes from the file before putting it in HTML (`ctx.ui.esc`), and remember that the CSP allows images only from Kelbo itself and `data:` URLs.
- An add-on that throws in `mount` gets its error shown in the pane; the editor keeps working.

Used by: `swagger` (OpenAPI 3 and Swagger 2 specifications in Swagger UI).
