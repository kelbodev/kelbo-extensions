# Changelog

All notable changes to the `editor` extension. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/); releases are tagged `editor@<version>`.

## [Unreleased]

## [1.0.0] - 2026-12-22

### Added
- **Editor** section: in the sidebar a project is chosen and its folders and files are shown, one folder loaded at a time (folders first, `.git` hidden, at most 2,000 entries per folder); ↻ reloads the open folders.
- Files open in **tabs** (a dot on modified ones, middle click closes); binary files and files above 2 MB are not opened.
- **Syntax highlighting** with [highlight.js](https://highlightjs.org) 11 (BSD-3-Clause, in `vendor/`), coloured with the tokens of the active theme: JavaScript, TypeScript, PHP, HTML/XML (Angular and Vue templates too), CSS, SCSS, Less, JSON, YAML, Markdown, SQL, shell, INI/`.env`, Python and more, chosen from the file name; files above 300 KB are shown without colours.
- **Line numbers**, line and column of the cursor, Tab and Shift+Tab to indent and unindent (with the file's own indentation: tabs or the spaces it uses), Enter keeps the indentation of the line; undo and redo of the browser.
- **Saving** with Ctrl/⌘+S or *Save*, in place (permissions, owner and links of the file stay): if the file changed on disk after it was opened, Kelbo asks before overwriting it; *Reload from disk*. Read-only files are shown as such. The page warns before closing with unsaved changes.
- Every path stays inside the project folder, links included; only existing files are written.
