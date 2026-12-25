# kelbo-extensions — notes for Claude Code

Official Kelbo extensions: one folder per extension, catalog in `index.json`. The extension contract is Kelbo's `docs/EXTENSIONS.md` (repository `kelbodev/kelbo`).

- Commit messages in Italian; README, CHANGELOGs and docs in English. UI text only in the catalogs (`<code>/i18n/<lang>.json`, Italian is the source and must be complete).
- Every change to an extension goes in the `## [Unreleased]` section of its `CHANGELOG.md`; releases only through `npm run release <code> <level>` (version, changelog, catalog, tag `<code>@<version>`).
- After changing a manifest run `npm run catalog` and commit `index.json`.
- Tests: `npm test`; each extension's tests use `require('kelbo/testkit')` and start Kelbo with the extension installed (`{ install: [path.join(__dirname, '..')] }`).
- Extensions rewritten in Rust (Kelbo 3 only, README "Extensions in Rust"): crate in the folder, member of the root Cargo workspace; tests with `require('../../scripts/testkit3')` (`KELBO_SERVER`, `KELBO3_EXTENSIONS`); compare the raw answers with the JavaScript version before removing it. Before committing: `cargo fmt --all`, `cargo clippy --workspace --all-targets -- -D warnings`. No local `[patch]` of kelbo-ext here: `Cargo.lock` must point to the git commit of extensions-rs (CI builds with `--locked`).
