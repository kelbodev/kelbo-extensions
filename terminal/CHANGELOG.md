# Changelog

All notable changes to the `terminal` extension. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/); releases are tagged `terminal@<version>`.

## [Unreleased]

## [1.4.0] - 2026-12-29

### Added

- Quick commands for the agents, above the agent's terminal in the editor: keys sent at once (mode switch, interrupt) and commands written and sent (Alt+click: written without sending), with defaults for Claude Code, Codex CLI and Gemini CLI recognized from the agent's command. Each agent's list can be changed in the agents' configuration (`commands`, validated: keys from a fixed list, one-line texts).

## [1.3.0] - 2026-12-28

### Changed

- In the editor the agents have their own pane on the right of the code (editor 2.18.0 or later; with older versions under the code as before), the shells stay in the pane under the code.

## [1.2.0] - 2026-12-23

### Added
- **Terminal in the Editor** (optional add-on of `editor` 2.16 or later): *Terminal* in the editor's status bar opens the shell of the project under the code (again: hides it); the pane lists the terminals of the project, opens new ones and goes to the Terminal section. They are the same sessions as in the Terminal section.
- **Agents**: commands chosen by the user — a name and a command, typed into the shell of the project as the user would type them, with the PATH, aliases and login of their shell; the program itself is installed separately. *Agent* in the status bar starts it or goes back to its session; with several agents a menu. From the code menu, *File reference* / *Line reference* types the reference to the file or to the selected lines into the agent **without sending it**, in the format set for that agent (`{path}`, `{line}`, `{start}`, `{end}`; `@{path}` and `@{path}#{start}-{end}` by default). Agents are saved in the `terminalAgents` section of `config.json` and have their own box in Export / Import.
- Sessions can be opened with a `title` and a `tag` (`POST /sessions`).

### Changed
- Requires Kelbo 2.45 or later (add-on of more than one extension).

## [1.1.1] - 2026-11-16

### Fixed
- **Run in shell** starts the tunnels linked to the project first, as **Run** of the NPM section does (NPM ≥ 1.2); a tunnel that does not start is reported and the script runs anyway.

## [1.1.0] - 2026-11-15

### Added
- **Run in shell** on every script of the NPM section (`npm install` too): opens a terminal in the project folder and runs `npm run <script>` there, where you can answer prompts, stop it with Ctrl+C and run it again with ↑. The Terminal is an *optional add-on* of NPM (Kelbo ≥ 2.39, NPM ≥ 1.1): without the NPM section it works as before, only the button is missing.

## [1.0.1] - 2026-11-15

### Fixed
- "Home folder" in the sidebar answered "Unknown project" instead of opening a terminal in the home folder.

## [1.0.0] - 2026-11-15

### Added
- **Integrated terminal**: real shells in a pseudo-terminal (`@lydell/node-pty`, the node-pty of VS Code with binaries already built for macOS, Linux and Windows on x64 and arm64: nothing to compile) shown with xterm.js — colours, cursor, full-screen programs (`vim`, `htop`, `top`), mouse and resizing that follows the panel.
- A terminal in the folder of a project from the sidebar (or in the home folder), several sessions in tabs, renamed with a double click; the shell is chosen among those installed (the user's shell first: zsh, bash, fish, PowerShell, cmd, Git Bash).
- Sessions keep running while Kelbo runs: reloading the page, or opening another window, reconnects to them with their recent output. They are listed among what stops when Kelbo restarts for an update.
- Colours from the Kelbo theme (`--terminal-*` and `--ansi-*`), followed when the theme changes; text size remembered; Ctrl+Shift+C / Ctrl+Shift+V to copy and paste on Linux and Windows.
- Other extensions can open a terminal with `ctx.open('terminal', { project, command })`: a shell in the project that runs the command as soon as it is ready.
- xterm.js is served by the extension itself (no CDN), so the terminal works offline too.
