# Kelbo extensions

Official extensions for [Kelbo](https://github.com/kelbodev/kelbo), the local developer dashboard. Each folder is one extension; `index.json` is the official catalog that the Kelbo **Extensions** panel (🧩) reads by default.

| Extension | Folder | What it does |
|---|---|---|
| ⚙️ PM2 | [`pm2`](pm2) | PM2 processes: list, start/stop/restart/delete, streaming logs; npm scripts started under PM2 from the NPM section |
| 🔌 Ports | [`ports`](ports) | Listening TCP ports with their process, linked to what Kelbo started (npm, PM2, tunnels); stop of the process that holds a port |
| 🍃 MongoDB | [`mongo-client`](mongo-client) | MongoDB client with the features of the Kelbo Database section: connections (host, URI or SSH tunnel) in folders with passwords in the Kelbo vault, mongosh editor with history, documents as JSON or table with inline edit, every change shown and confirmed, collections and indexes designer, structure, export as JSON/CSV/script, read-only MCP tools |
| 📜 Scripts | [`script`](script) | Scripts of the projects' `bin`, `scripts`, `tools`, `deploy`… folders and root (JavaScript, TypeScript, shell, fish, PowerShell, `#!` files) run as tracked processes like npm scripts: live output in the bottom panel, stop, restart, arguments, copies of a script with their own name and arguments (Kelbo 2.18 or later) |
| 📝 Notes | [`notes`](notes) | To-do lists and sticky notes per project (plus *General*), encrypted with the master password, placed and resized freely on one board: lists of items to check, reorderable, with the open items on the tab; coloured notes saved automatically |
| 📄 Swagger | [`swagger`](swagger) | Preview of an OpenAPI `.yaml`/`.json` file loaded from disk (Swagger UI from CDN); with the Editor also next to the specification being edited |
| 🐘 PostgreSQL | [`db-postgres`](db-postgres) | PostgreSQL engine for the Database section: schemas, queries, data, table designer, migrations (Kelbo 2.30 or later; on Kelbo 3 without Node.js) |
| 🗄️ SQL Server | [`db-mssql`](db-mssql) | Microsoft SQL Server engine for the Database section: schemas, queries, data, table designer, migrations (Kelbo 2.30 or later; on Kelbo 3 without Node.js) |
| 🪶 SQLite | [`db-sqlite`](db-sqlite) | SQLite engine for the Database section: `.sqlite`/`.db` files of the projects, queries, data, table designer, migrations (Kelbo 2.30 and Node 22.13 or later; on Kelbo 3 SQLite is built in) |
| 🏛️ Oracle | [`db-oracle`](db-oracle) | Oracle Database engine for the Database section: schemas, queries and PL/SQL blocks, data, table designer, migrations (Thin mode, no Instant Client; Kelbo 2.30 or later) |
| 🅰️ Angular CLI | [`angular-cli`](angular-cli) | Angular CLI generators of the Angular workspaces with a form from their options and a preview of the files before writing them; `ng add`, `ng update`, dashboard widget, MCP tools (Kelbo 2.31 or later) |
| 🧮 Calculator | [`calculator`](calculator) | Calculator in a floating window that doesn't block the page, opened from the header of every output and from the database toolbar; numbers in the outputs go to it with a click, those in the database cells with a right-click. Expressions with parentheses, powers, remainder, functions, `0x`/`0b` numbers, hex and binary of the result, history; the calculator button in the right bar opens it too; an add-on of the core (Kelbo 2.54 or later) |
| 📝 Editor | [`editor`](editor) | Text editor for the files of the projects, built on CodeMirror 6: folders and files in the sidebar, tabs with their own undo history, syntax highlighting with the colours of the theme (JavaScript, TypeScript, PHP, HTML, CSS, JSON, YAML, Markdown, SQL, shell…), line numbers, multiple cursors, folding, completion, problems from the project's ESLint, language servers from other extensions (completion from the server, hover, signature, parameter names, go to definition, references, rename, type errors), context menu on the code, quick fixes and refactorings (Ctrl/⌘+.), author of the line from git blame, breadcrumb of folders and symbols, Markdown preview (OpenAPI with the Swagger extension), color swatches in style sheets linked to the Color picker, files changed on disk taken into the open tabs, SQL highlighted inside template strings, enclosing blocks kept at the top while scrolling, output of an npm script under the editor, files reopened where they were closed, outline of the file, minimap, SQL tables and columns completed from a database (also in JS/TS templates and PHP strings), HTTP routes (Express, CodeIgniter 3 and 4) sent with ▶ from the margin, `.http`/`.rest` files, last HTTP call sent again from the status bar and *Open in the code* from the HTTP section, indentation, Ctrl/⌘+S with a warning when the file changed on disk, new files and folders, rename, delete, find and replace, replace in the project, quick open (Ctrl/⌘+P), line operations, matching bracket, changed lines in the margin, tabs restored, search in the project, go to line, comments, Prettier of the project, paths in the outputs opened at the line, git state of files and their diff in the Git section, behind the master password (Kelbo 2.31 or later) |
| 🟪 PHP for the editor | [`lsp-php`](lsp-php) | PHP language server for the Editor (Intelephense): completion, hover, signatures, go to definition, references, outline, errors while you type; with CodeIgniter 3 and 4 also the models, libraries, services and configurations loaded at runtime (editor 2.7 and Node 20 or later) |
| 🅰️ Angular for the editor | [`lsp-angular`](lsp-angular) | Angular language service for the Editor (`@angular/language-server`, the project's own `@angular/language-service` when installed): in component templates (`.html` and inline) errors while you type, completion of properties, inputs, outputs, pipes and `@if`/`@for`, hover, go to definition from the template to the component, references and rename that include the templates; next to `lsp-typescript` in the `.ts` files (editor 2.14 and Node 22.22 or later) |
| 🔷 TypeScript for the editor | [`lsp-typescript`](lsp-typescript) | TypeScript and JavaScript language server for the Editor, with the project's own TypeScript (native server of TypeScript 7, typescript-language-server up to 6): completion of members and imports, hover, signatures, parameter names, go to definition, references, rename, type errors while you type (editor 2.1 and Node 20 or later) |
| 🎨 Color picker | [`color-picker`](color-picker) | Color picker with eyedropper, HEX/RGB/HSL/OKLCH to copy, WCAG contrast, 50–950 shades and harmonies, saved palettes, the colors used in a project's files, colors picked for the Editor; in the right bar (Kelbo 2.31 or later) |
| 🗺️ ER diagram | [`db-diagram`](db-diagram) | **Add-on** of the Database section: entity-relationship diagram of a database in a tab of the section (tables, PK/FK, relations), automatic layout and draggable tables, filter and focus on a table, export to vector PDF, SVG and PNG; every engine (Kelbo 2.38 or later) |
| 🐳 Docker | [`docker`](docker) | Containers and Compose projects live (logs, actions, stats); compose files of the projects as a **graph of the services** with a visual editor, ready service templates on free ports, analysis (ports in use, dependencies, volumes, variables, secrets) with one-click fixes; Compose commands; tunnels to unpublished container ports; database connections from containers; MCP tools (Kelbo 2.36 or later, Docker with Compose v2) |
| ☸️ Kubernetes | [`kubectl`](kubectl) | Pods of your kubeconfig contexts, live; describe, logs, delete, rollout restart and scale with confirmation (protected contexts ask for their name); **Kubernetes port-forward** as a tunnel of the Tunnels section; MCP tools (Kelbo 2.34 or later, `kubectl` on the machine) |
| 🖥️ Terminal | [`terminal`](terminal) | Real shells (zsh, bash, fish, PowerShell) in a pseudo-terminal, in the folder of a project, several sessions in tabs that survive a page reload, theme colours; prebuilt binaries for macOS, Linux and Windows, nothing to compile. *Run in shell* on the scripts of the NPM section and, in the Editor, the terminal of the project under the code with your own agents (a name and a command typed into the shell, plus the reference to the file or the selected lines), as optional add-ons. The shell runs with your user's rights, like a terminal of your own (Kelbo 2.45 or later) |
| 🧰 Toolbox | [`toolbox`](toolbox) | JWT decode, signature check and signing (HS, RS, PS, ES; extra header entries; keys opened from `.key` / `.pub` files, PEM, OpenSSH or JWK), also with the tokens in memory of the HTTP client; JSON formatter and validator with a tree view; text and JSON compare; Base64/URL/HTML/hex/Unicode encode and decode; MD5/SHA hashes and HMAC of text or files; UUID v4/v7, random strings, timestamps; in the right bar. *JSON* and *Compare* on the responses of the HTTP section, and the JSON bodies of the mock routes edited in the JSON tab and saved back, as an optional add-on of both (Kelbo 2.45 or later) |
| 🖥️ Monitor | [`monitor`](monitor) | Output of several npm scripts and scripts of the Scripts extension side by side (1, 2, 3 columns or 2×2), each with restart, stop and run again; layouts saved with their scripts (Kelbo 2.28.1 or later) |
| ☀️ Light theme | [`theme-light`](theme-light) | *Kelbo Light*: light background and dark text for the whole interface, extensions included (Kelbo 2.26 or later) |
| 🌙 Dim theme | [`theme-dim`](theme-dim) | *Kelbo Dim*: a softer dark theme, slate grey instead of near-black, with less saturated colors (Kelbo 2.26 or later) |

PM2 and Ports were built into Kelbo up to 1.23, Swagger up to 2.0. All of them require Kelbo 2.25 or later (Lucide icons from the core); older Kelbo versions keep the previous releases.

## Install

From Kelbo: 🧩 **Extensions** → **Catalog** → *Install…*, or from the command line in the Kelbo folder:

```bash
npm run ext -- install pm2
npm run ext -- install ports
npm run ext -- install mongo-client
npm run ext -- install swagger
npm run ext -- install notes
npm run ext -- install script
```

Any extension can also be installed by URL (🧩 → **From URL**): `https://github.com/kelbodev/kelbo-extensions.git` with the folder of the extension (`pm2`, `ports`, `mongo-client`, `swagger`, `notes`, `script`).

## Versions

Every extension has its own version, in its `setting.json` and in its `CHANGELOG.md`, and its own git tags with the code as prefix: `pm2@1.0.0`, `ports@1.2.0`. Kelbo proposes the latest tag whose `devdock` range includes the running version, and checks for new tags once a day.

## Development

```bash
npm install          # installs Kelbo (devDependency) with its test kit, and the extensions' packages (npm workspaces)
npm test             # every extension's tests (Kelbo started with the extension installed)
npm run catalog      # rewrites index.json from the manifests
```

The `mongo-client` tests start a real MongoDB with [mongodb-memory-server](https://github.com/typegoose/mongodb-memory-server), which downloads the `mongod` binary on first use (cached in `~/.cache/mongodb-binaries`); without network access to `fastdl.mongodb.org` those tests are skipped.

To try an extension in a running Kelbo while developing it, link its folder into the installed extensions:

```bash
ln -s "$PWD/pm2" ~/.kelbo/extensions/pm2     # then restart Kelbo, or reload it from the 🧩 panel
```

The extension contract (manifest, backend and frontend `ctx`, configuration, translations, test kit) is in Kelbo's [docs/EXTENSIONS.md](https://github.com/kelbodev/kelbo/blob/main/docs/EXTENSIONS.md).

## Extensions in Rust (Kelbo 3)

An extension can be rewritten in Rust for Kelbo 3: same routes, answers, errors, configuration sections and translations, with the backend as a small executable of its own instead of a Node.js module. Done: `toolbox`, `notes`, `terminal`, `color-picker`, `editor`, `ports`, `pm2`, `monitor`, `script`, `db-diagram`, `angular-cli`, `kubectl`, `mongo-client` (on the official MongoDB Rust driver), `db-sqlite` (SQLite built in, served to `db-client` as a `db-engine` provider), `db-postgres` (its own client of the PostgreSQL protocol, served the same way), `db-mssql` (its own client of the TDS protocol, served the same way). `docker` stays JavaScript (its compose editor needs the npm `yaml` library, with no Rust equivalent that keeps comments and layout the same way), as does `db-oracle`; both run on Kelbo 3 through its Node.js host.

- The crate is in the extension's folder (`Cargo.toml`, `src/main.rs`, a member of the root Cargo workspace) and uses `kelbo-ext` and `kelbo-ext-process` of [extensions-rs](https://github.com/kelbodev/extensions-rs): `fn main() { kelbo_ext_process::run(|ctx| Box::new(MyExtension { ctx })) }`.
- The manifest says `"kelbo": ">=3"` and `"kelbo3": "<range of Kelbo 3 versions>"`, and `"backend": { "executable": "<name>", "module": "kelbo2.js", "routes": [...] }`. `kelbo2.js` is a stub never loaded: Kelbo 2 wants a valid `backend.module` before it reads the range, then skips the version and installs the last JavaScript one, so Kelbo 2 users keep that.
- The executable is `bin/<name>` in the folder, not committed: the `Release` workflow builds it for Linux x86_64 and arm64, macOS arm64 and Windows x86_64 when the tag `<code>@<version>` is pushed and attaches it to the tag's GitHub release (`<name>-<target>[.exe]`, `SHA256SUMS`), where Kelbo 3 downloads it from when installing.
- Tests use `require('../../scripts/testkit3')`: the Kelbo 2 test kit with Kelbo 3 as the server (`KELBO_SERVER`, or `../core-rs/target/release/kelbo`) and its built-in extensions (`KELBO3_EXTENSIONS`, or `../extensions-rs`); `build(dir)` compiles the executable into `bin/`. Without Kelbo 3 they are skipped; the CI job `kelbo3` runs them, with `cargo fmt`, `clippy` and `cargo test`.
- A rewrite must answer exactly as the JavaScript it replaces: run its tests against Kelbo 3 with the JavaScript version first, then with the Rust one, and compare the raw answers.

## Adding an extension

1. Create a folder named as the extension `code`, with `setting.json` (`version` and `devdock` are required), the backend and frontend files, `i18n/it.json` and `i18n/en.json`, `CHANGELOG.md` with an `## [Unreleased]` section, and `tests/` (they use `require('kelbo/testkit')`: `startServer(config, { install: [path.join(__dirname, '..')] })` starts Kelbo with the extension installed, `i18nProblems(dir)` checks its translations).
   A theme extension only needs `setting.json` with `themes` and the stylesheet (see *Themes* in Kelbo's docs/EXTENSIONS.md), plus a test that runs `themeProblems(css)` on it — `theme-light` is the example.
2. npm packages used by the extension go in its own `package.json` (`dependencies`), and the folder goes in the `workspaces` of the root `package.json` so that `npm install` makes them available to the tests: an installed extension doesn't see Kelbo's packages. They are installed with `--ignore-scripts`, so packages that need to compile native code at install time can't be used.
3. `npm run catalog` and commit `index.json` (the CI fails when it is out of date).

## Release

```bash
npm run release <code> <patch|minor|major>        # e.g. npm run release pm2 minor
git push origin HEAD <code>@<version>             # or add --push to the command above
```

The script refuses to run with uncommitted changes or an empty `[Unreleased]` section; it bumps the version in `setting.json` (and `package.json`, or `Cargo.toml` and `Cargo.lock` for an extension in Rust), turns `[Unreleased]` into the new version in `CHANGELOG.md`, regenerates `index.json`, commits and creates the annotated tag `<code>@<version>`.

## License

Copyright 2026 The Kelbo authors. Licensed under the [Apache License, Version 2.0](LICENSE).
