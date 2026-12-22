# Changelog

All notable changes to the `editor` extension. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/); releases are tagged `editor@<version>`.

## [Unreleased]

## [1.3.0] - 2026-12-22

### Changed
- Confirmations are **Kelbo dialogs** instead of the browser's: closing a tab with unsaved changes offers *Save and close* (Enter), *Close without saving* and *Cancel*; switching project with unsaved files offers to save them all first; a file changed on disk can be overwritten or taken from disk; reload from disk and delete ask in a dialog too. Only closing or reloading the page keeps the browser's warning, which no page can replace.

### Fixed
- "1 lines" in the status bar: line counts and the unsaved files count use plural forms.

## [1.2.0] - 2026-12-22

### Added
- **New files and folders, rename, delete**: buttons in the sidebar head (in the folder chosen last in the tree) and the right-click menu of files and folders. A name with `/` creates the missing folders too (`lib/util.ts`); rename also moves inside the project, never over an existing entry; deleting a folder deletes everything in it, after a confirmation that warns about unsaved changes. Open tabs follow a rename and close on delete. A link is renamed or deleted itself, never what it points to; `.git` is never touched.

### Changed
- The **Diff** button uses the Git section: it is shown only when the *Git* extension is installed and the file has changes, and opens its diff of the saved file (unified or side by side, with the whole file, the revert of blocks…). With Kelbo older than 2.56 it opens the Git section on the repository only. The diff of the editor itself, added in 1.1.0, is removed.

## [1.1.0] - 2026-12-22

### Added
- **Git**: in the sidebar the branch of the project, and files and folders coloured by their state, with the same colours as the Git section (modified, added, untracked, deleted, renamed, in conflict; ignored ones dimmed). A folder takes the colour of the most important change inside it; the project can be a subfolder of the repository. The state is read again on save, on ↻, when returning to the section and every 15 seconds while it is shown; the state of the open file is in the status bar.
- **Diff** button in the status bar: the differences between the last commit and the text in the editor, unsaved changes included, with the old and new line numbers and 3 unchanged lines around each change; a file not in the last commit is shown as all new.

### Changed
- The editor is behind the **master password**: folders, files and git need the vault unlocked, and Kelbo asks for the password when the section is opened. When the vault locks (by hand or after the inactivity timeout) the tree, the tabs and the text are hidden until it is unlocked again; unsaved changes stay.

## [1.0.0] - 2026-12-22

### Added
- **Editor** section: in the sidebar a project is chosen and its folders and files are shown, one folder loaded at a time (folders first, `.git` hidden, at most 2,000 entries per folder); ↻ reloads the open folders.
- Files open in **tabs** (a dot on modified ones, middle click closes); binary files and files above 2 MB are not opened.
- **Syntax highlighting** with [highlight.js](https://highlightjs.org) 11 (BSD-3-Clause, in `vendor/`), coloured with the tokens of the active theme: JavaScript, TypeScript, PHP, HTML/XML (Angular and Vue templates too), CSS, SCSS, Less, JSON, YAML, Markdown, SQL, shell, INI/`.env`, Python and more, chosen from the file name; files above 300 KB are shown without colours.
- **Line numbers**, line and column of the cursor, Tab and Shift+Tab to indent and unindent (with the file's own indentation: tabs or the spaces it uses), Enter keeps the indentation of the line; undo and redo of the browser.
- **Saving** with Ctrl/⌘+S or *Save*, in place (permissions, owner and links of the file stay): if the file changed on disk after it was opened, Kelbo asks before overwriting it; *Reload from disk*. Read-only files are shown as such. The page warns before closing with unsaved changes.
- Every path stays inside the project folder, links included; only existing files are written.
