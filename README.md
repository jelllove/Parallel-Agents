<div align="center">
  <img src="resources/app-icon.svg" alt="Parallel Agents — Relay" width="120" height="120" />
  <h1>Parallel Agents</h1>
  <p><strong>CLI coding agents in one desktop window.</strong></p>
  <p>
    <a href="https://github.com/jelllove/Parallel-Agents/releases"><img src="https://img.shields.io/github/v/release/jelllove/Parallel-Agents?color=0e639c&label=release" alt="release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/jelllove/Parallel-Agents?color=73c991" alt="license" /></a>
    <img src="https://img.shields.io/badge/targets-Windows%20%7C%20macOS%20%7C%20Linux-0078D4" alt="desktop targets" />
    <img src="https://img.shields.io/badge/Electron-43.8.1-47848F?logo=electron" alt="Electron 43.8.1" />
  </p>
</div>

Parallel Agents hosts locally installed coding CLIs in real terminals, with a project/session
sidebar, file explorer, and Git panel. It does not replace the agents or supply an AI service.
Launching an agent uses that CLI's own installation, authentication, and permissions.

[Quick start](#quick-start) · [Supported agents](#supported-agents) ·
[Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Agent guide](AGENTS.md)

## Features

- **Project and session discovery** for supported Claude Code, Codex, Copilot CLI, and Gemini CLI
  history formats, including Copilot repository/session metadata. Expand a project to see its
  sessions inline; there is no separate Recent Sessions panel. Git worktree sessions appear under
  their parent project with branch labels, while resuming in their own checkout.
- **Per-session tabs backed by real PTYs**, with agent start/resume commands, remembered agent
  choices, session rename/link flows, and optional attached shell panes. Plain web URLs and CLI-rendered
  hyperlinks open their actual HTTP(S) target in the default browser, without blank popup windows.
- **Hook-reported session activity** for managed Claude Code, Copilot and configured Codex launches:
  🏃‍♂️ processing, ❓ waiting for input/permission, ✅ current turn finished, ❔ unavailable/not running,
  ❌ failure. These passive observers do not approve tools or change CLI authentication.
- **Provider-specific launch settings** for approval modes and model IDs, saved independently
  per agent and applied to managed new/resumed launches without restarting running terminals.
- **Non-blocking project workflows** for opening folders, creating branches/worktrees, and deleting
  project/session histories. Accepted operations run in the background with completion/error notices;
  the create/delete dialogs close immediately so other terminals remain usable.
- **Recently opened folders in the same Create/Open dialog**, with folder icons, full paths and
  one-click reuse for both folder and worktree modes. Successfully opened folders persist across
  restarts, are deduplicated and sorted by latest use, and are not truncated to a fixed count.
- **Project cleanup** for deleting missing provider histories after review and acknowledgement.
- **File explorer** with create, rename, copy, move, trash, reveal, and default-application actions.
- **Git panel** for status, staging, unstaging, discarding, commits, and read-only Monaco diffs
  using locally bundled editor assets loaded on demand.
- **Configurable layout and typography**, including six column orders, saved pane sizes,
  dark/light themes, and persisted font size, family, and bold settings.
- **Focused coding view**: hide or restore the project sidebar and the files/Git sidebar
  independently, or hide both without restarting agent terminals.
- **Automatic updates** for installed Windows builds, with a persistent update button beside
  the native minimize/maximize/close controls, background download progress, and explicit
  restart confirmation.
- **Platform lifecycle**: Windows/macOS close hides the window; Linux close quits after session
  confirmation and does not require a tray. F11 toggles fullscreen.

### Project sidebar

Projects remain grouped by agent. Use the folder icon beside a project (an arrow on hover/focus)
to expand or collapse its sessions without launching a terminal. Projects and sessions default to
creation time **oldest first**; multiple projects can stay expanded. Clicking a project name only selects it and expands
its history; it never starts or automatically resumes an agent. Use the **+** beside that project's
pin to open the existing **New Project** dialog with that provider and folder prefilled. Its
**Current Folder** / **Git Worktree** choices preserve the existing creation behavior;
there is no separate same-folder branch-switch workflow. Accepted creation opens an independent
session tab, never reuses a running one.
Its draft row shows the entered title before the CLI writes history. Distinct named sessions can queue for the same folder. A failed terminal start shows its reason; use **×** on an unlinked draft to close it without deleting histories, branches or folders. Sidebar pin and move failures appear as dismissible notifications. Project order stays
fixed across session switching, activity, title changes, refresh and restarts. Drag projects to adjust
their order; drag a session's grip or focus it and press **Alt+Up/Down** to move that session within its
project group. Right-click the session grip for **Move up/down**. Manual arrangements persist; new
items append without disturbing manually arranged rows. Existing lists reset to oldest-first once on
this update, while pinned sections stay pinned. Older history without a reliable creation date uses
a fixed first-observed fallback, never its continually changing modification time. Draft sessions keep
their position when native history/title appears. Empty checkouts have no **Start session** button.

Project rows show just the name; hover for the full path. Sessions use indented, two-line rows
with muted branch/time metadata and a yellow active-session background (pale yellow in light mode,
warm amber in dark mode), plus an arrow. Selection follows terminal tab switches and remains visible
on hover. Rename/delete
controls appear on hover or keyboard focus and retain their own space, so long names truncate
with an ellipsis rather than overlap the buttons. Widening the sidebar reveals more of each name.
Use **Select sessions** in the sidebar toolbar to reveal checkboxes across expanded projects.
Check the histories to remove, then **Delete selected (N)**. Review the listed titles and checkout
paths, acknowledge permanent deletion, and confirm once. The operation runs in the background;
rows and project counts refresh automatically. Successful deletion also closes that native session's
open tabs and attached terminals, including shared-history aliases. Failed targets remain open;
unrelated sessions are not stopped. Partial failures identify the histories not deleted.
Collapsed/hidden sessions leave the selection; checkbox selection does not switch the active terminal.

Agent headings are separate background blocks with consistently sized icons rather than another
indented tree level. Project and two-line session rows use compact spacing.

Drag an Agent heading up or down to reorder the sections; the insertion line marks whether it
will land before or after the target heading. You can also focus a heading and use **Alt+Up/Down**.
Clicking a heading still expands or collapses it. Pinned and unpinned headings are
reordered separately; dragging or keyboard moves never change pin status.

Agent order, Agent/project expansion and the **show hidden** switch are saved with the existing layout
preferences and restored independently of the opt-in session reopening choice. Inventory
refresh preserves manual collapse. Layout read/write failures appear in the sidebar with a
**Retry** action; controls wait for the saved tree state to load before accepting changes.

Existing Git worktrees, including worktrees created from another worktree, are grouped using
Git metadata rather than directory naming. If only a worktree is known, its parent repository
still supplies the group name. Unavailable directories without usable Git metadata remain
standalone so their histories can still be reviewed and cleaned.
Invalid or stale Git metadata also leaves the affected project standalone, with a warning in the
main-process log, rather than preventing all projects and sessions from loading after an upgrade.
Project files, Git metadata, and provider histories are not reset or repaired automatically.

Session rename/delete actions target the original history, not the parent project. Right-click a
worktree session for that checkout's project actions. Empty worktree placeholders are hidden, without
removing the checkout from disk or cleanup inventory. Cleanup mode
shows individual project histories so deletion selection stays explicit. Hidden histories stay
hidden unless **show hidden** is enabled; dragging a project moves its worktree group together.
Pinning a project-tree row pins its visible checkout histories together. A group with any pinned
checkout appears in the pinned partition; a checkout's context menu still targets that history.

Close the current terminal tab with **Ctrl+W** (macOS: **Cmd+W**), using the same confirmation as
its close button. Chrome's Ctrl+T creates a tab; it does not close one. Closing stops that tab's
terminals but keeps its session history, project and worktree.

Session deletion removes only the histories you selected. Working folders are kept by default.
After checking **I understand**, you can select **Also remove Git worktree and all ignored files**
without waiting for a shared-history scan. Other sessions keep their chat histories, but cannot
resume from the removed folder. This also deletes ignored files (including local secrets and
configuration). Branches remain. On confirmation, the app verifies the selected checkout; tracked
changes, untracked files, locks or open app terminals prevent non-force removal. Close external
terminals first. Failed folder cleanup is reported separately from successful history deletion.

Completed operation notices (including failures and warnings) automatically dismiss after **15 seconds**.
The timer does not depend on window focus, visibility or pointer/keyboard interaction. **Dismiss**
remains available for immediate closure; queued/running work never expires.

### Runtime responsiveness

Background history reads reuse bounded file-metadata caches and unchanged UI snapshots. Pending
launches retain targeted identity checks; linked histories refresh less often, with slower optional
refresh while hidden and an immediate refresh on return. **Refresh** still reads fresh inventory.
Large session groups render a scroll window without truncating history; selection mode keeps every
expanded history available. Terminal output is batched with consumption acknowledgements, and only
changed visible terminal dimensions are resized. Background agents remain running.

### Name a new session

**New Agent Session** requires a manually entered **Session Title** (1–120 single-line characters,
including non-English text). It appears immediately in the sidebar and terminal tab, before native
history exists. **Current Folder** registers and validates only that workspace, without a full
all-provider/Git inventory on the launch path. Claude's fresh pre-launch baseline lists session IDs
without parsing their transcripts; CLI startup and the first status-hook capability probe still take time. Exact managed identity or an explicit Link transfers it to local session metadata;
a later pencil rename always wins. No background title-generation request or retry button remains.
Existing saved names, including previously generated names, stay visible without resuming generation.
Provider history files are not renamed or rewritten.

The dialog combines a repository dropdown/Browse row, **Current Folder / Git Worktree** isolation
controls, and a real **Base Branch** selector for worktree mode. The settings icon opens the selected
agent's approval/model settings. Current Folder never switches branches. Worktree details suggest an
editable `feat/YYYYMMDD_title` branch, show its destination, and offer **Edit directory…** for custom paths.
The date uses the local calendar when the dialog opens (for example `feat/20261111_refactor-auth`);
non-Latin-only titles use a stable suffix. Manually edited branch names are never overwritten.
Local main/master/develop branches are preferred when present; other local/remote refs, tags, HEAD
and custom commit references are listed without fetching. For local and remote branches, **Fetch latest**
is checked by default. Selecting `origin/integration` fetches `integration` directly from `origin`
on submission. Local branches use their configured upstream, or the same name on `origin` if unset.
Only the new worktree uses the fetched commit. Existing branches and folders are unchanged. If the
fetch fails, creation stops. Uncheck to use the local or cached commit offline.
Workspace mode remains remembered.
The form keeps essential field labels and destination details; redundant captions, badges and the
ready-state footer text are omitted. Loading, validation errors and retry actions remain visible.

### Agent status icons

Managed Claude Code launches receive an additional hooks-only settings file; Copilot receives a
launch-only observer plugin when its CLI supports local plugins. Existing user/project hooks and
approval/model choices remain intact. Hover the icon beside a session for its status description.
The running icon (🏃‍♂️) is slightly larger and bobs continuously; waiting (❓) gently wiggles.
A completed turn (✅) pulses until you click its icon or the session title to acknowledge it.
Acknowledgement stops the animation but leaves the checkmark and completed state visible. A later
turn completing starts the pulse again; repeated completion events do not reset an acknowledgement.
Hovering, automatic tab activity, and deletion checkboxes do not acknowledge completion. This is
only a UI acknowledgement, not an answer to a CLI permission prompt.

A completed turn does not mean the CLI exited; another request/tool/model event returns to running.
System reduced-motion preferences disable these animations and retain a static unread-completion cue.
A history session with no linked tab in this window shows a muted **○** (not open), not **New**:
it may be old history, not a newly created conversation. An open but inactive tab keeps its activity
icon; an open session with unavailable/disabled/untrusted hooks shows ❔ rather than guessed activity.

Use **Settings → Agent status hooks... → Add Codex status hooks** for Codex. Confirm the displayed
hooks.json path; installation preserves existing entries and creates a backup before changes.
Codex may require reviewing/trusting the added hooks with `/hooks`. Removal deletes only exact
app-owned additions, not another tool's hooks. Malformed or concurrently modified configuration is
preserved and reported. Installation does not edit authentication or approval/sandbox configuration.

On Windows, new and resumed Claude Code launches report prompt submission in the background on
clients supporting async hooks. Git Bash avoids an extra PowerShell startup when available.
Activity is local and in-memory. The reporter sends only event metadata and session/turn identifiers,
not prompts, transcripts, tool input/output or credentials. Only app-managed launches receive the
private reporting token. A managed new session can link automatically only after its exact hook
launch identity and native history/checkout agree. Otherwise the explicit link flow remains available;
the newest history is never guessed. If a new unlinked tab already exists for the same project/provider
and the selected history appeared after that tab was launched, clicking the history offers **Link to
running tab** instead of blindly resuming a potentially running session twice. Linking only records
identity; it does not restart/stop the CLI. Cancel leaves it untouched. Use **Resume separately** only
if that history is not already running in another terminal. Closing/restarting a terminal invalidates
old reports. No completion popup or timing-based inference is used; without a real exit/failure event, abnormal CLI exit may
remain unknown while its shell stays open. Gemini, Aider and Antigravity CLI do not have activity adapters.

## Quick start

### Quick-create, pin, and arrange projects

The top **New Project** button opens a wider agent picker with readable wrapped names/paths and row
dividers. Each row has **New** to open creation and **Options** for approval/model settings. Missing CLIs
disable only New; Options remains usable. Each agent heading also has a **+**
button that opens the same Create/Open dialog directly for that agent, including recent folders
and its launch settings. The shortcut is disabled when that CLI is not installed.

Use the pin button on an agent heading or a project row to **Pin / Unpin** it. Pinned agents stay
above other agents; pinned projects stay at the top of their own agent group. Drag an agent heading
to arrange groups, or drag a project to arrange it within the same agent. Pinned and unpinned items
are reordered separately: dragging does not change Pin status or move projects between agents.
Right-click a heading or project for **Move up / Move down** as an alternative to dragging.

Agent order, project order, and both kinds of pins are saved across restarts. These actions do not
open projects or restart terminals. Configuration failures are shown in the sidebar with a reload
action; an unsuccessful save is not shown as a persisted change.

### Reopen tabs after quitting or updating

When quitting with tabs open or choosing **Restart to update**, check **Reopen these tabs on the
next launch** to reopen them once, in order, with the active tab and attached shell panes restored.
Leave it unchecked to start empty; this does not delete any history. **Cancel** keeps the app running.
On Windows and macOS the window close button only hides the app. Use **Quit** to exit.

Linked conversations resume by their exact IDs. Unlinked tabs start fresh in the same project;
missing projects, conversations or CLIs are skipped. Shells restart without replaying commands.
Running processes, unsent input and in-progress tasks do not survive a restart.

### Find a session’s folder

Right-click a tab, project, sidebar session or draft to see its working folder. Choose **Open Folder**,
**Copy Folder Path** or **Copy Folder Name**. A worktree session targets its own checkout, even if
another tab is active. In Explorer, right-click the heading or empty space for the root, a folder for
that directory, or a file for **Open Containing Folder** and **Copy File Path**.

### Hide sidebars and focus on coding

Click the arrow halfway down either vertical divider to hide that sidebar. Hover over the thin
line left behind to reveal the reverse arrow, then click to restore the pane. You can also focus
the line with **Tab** and press **Enter** or **Space**. Drag the divider above or below the arrow
to resize as usual.

The bottom status bar always keeps three controls available:

- **Projects** hides/shows the project and session sidebar.
- **Files / Git** hides/shows the Explorer and Git column.
- **Focus coding** hides both sidebars so the terminal area fills the workspace; **Restore panels**
  shows both again.

Visibility is saved across restarts and works with every column order. Hidden panes remain
mounted, so toggling them does not restart agents, recreate terminals, or close session tabs.
The last fully expanded pane widths are preserved for restore; resizing with a sidebar hidden
does not overwrite those saved widths. Save failures are shown in the status bar and revert the
visibility change rather than claiming it persisted.

### Agent approval modes and models

Use **Options** beside an agent in the picker, **Configure ... approval mode and model** inside
New Project, or **Settings → Agent approval modes and models...**. Choose the provider first:
settings are stored independently and never reuse another provider's model ID.

| Agent           | Supported launch modes                                                                                                           | Model input                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| GitHub Copilot  | CLI default; auto-approve tools (`--allow-all-tools`), without adding all-path/all-URL permission flags                          | Exact model ID from Copilot's `/model` picker                      |
| Claude Code     | CLI default; normal prompts; plan; auto-accept edits; auto mode using Claude's safety classifier                                 | `sonnet`, `opus`, `haiku`, or a full supported Claude model ID     |
| Codex           | CLI default; untrusted-command approval with workspace-write sandbox; read-only sandbox; no prompts with workspace-write sandbox | Codex-supported ID from `/model`                                   |
| Gemini CLI      | CLI default; normal prompts; plan; auto-edit; YOLO approval mode                                                                 | Gemini model ID/alias from `/model`                                |
| Antigravity CLI | CLI default; plan; auto-accept workspace edits; auto mode (requires terminal sandbox and eligible account)                       | Model ID from `agy models`                                         |
| Aider           | CLI default; always answer yes (`--yes-always`)                                                                                  | Aider/provider-qualified ID, discoverable with `/models <keyword>` |

Leave the model empty and select **Use CLI defaults** to preserve the previous command exactly.
CLI defaults can inherit previously granted permissions, environment/config settings, and managed
organization policies; it does not force every operation to ask. Copilot/Aider do not expose a
portable "force all manual approvals" override here. The app does not read credentials, contact
provider APIs, or present a supposedly universal/account-verified model list.

Saving a reduced-approval mode requires an explicit acknowledgement. Every actual launch in
that mode also shows a native confirmation with the agent, working folder and generated command;
Cancel is the default. Declining starts no terminal. Closing a tab while confirmation is pending
cannot start a late orphan process. Modes are not equivalent: Codex auto retains its workspace
sandbox; Copilot tool approval is not an all-path/all-URL grant; Aider yes mode creates no sandbox;
Claude auto uses the CLI classifier, not a permission bypass.

Saved choices apply to subsequent managed starts, resumes and restarts, including existing projects.
They do not modify running terminals, attached plain shells, or custom commands entered manually.
Model IDs are passed as one shell-safe token (up to 200 characters); unsupported/missing modes or
models are surfaced by the CLI, not silently replaced. Some modes require recent CLI versions,
model support or account entitlements; check each CLI's help if startup is rejected.

### Reuse an opened folder

Choose **New Project**, select an agent, then select a path under **Recently opened folders**.
This fills the existing folder field without launching anything until you confirm.
The same list is available when choosing a base repository for a Git worktree; selecting a
different base updates generated worktree paths but does not overwrite a manually entered target.
A compact dropdown opens a scrollable keyboard-accessible menu of folder icons, names and full
paths, without a separate search box. Linked worktrees and their subfolders are excluded; base
repositories and ordinary project folders remain available.

**Workspace mode** uses folder/branch icons to distinguish opening a local folder from creating
a Git worktree. The app remembers the last selected mode globally across agents and restarts,
even if you cancel the dialog without creating a project. Existing preferences default to opening
a folder. A loading/saving failure is shown with retry; a failed save retains the previous selection.
The approval/model configuration button is marked with a settings icon.

History is local to the application preferences and shared across agents. Existing registered
project paths seed the list when upgrading; older provider-only folders appear after you open
them again. Successful worktree creation records its eligible base, never the new checkout;
terminal opens apply the same filter. Browsing then cancelling does not add history.
Missing, inaccessible or broken repositories are skipped individually without deleting saved entries. A malformed/unwritable preferences file is reported without
resetting user data. Removing a registered project does not erase its folder history.

### Use a release

Download the asset for your platform from
[jelllove releases](https://github.com/jelllove/Parallel-Agents/releases) or the
[qinqingxu mirror](https://github.com/qinqingxu/Parallel-Agents/releases).
Mirror availability depends on the release; compare the tag and asset list rather than
assuming both repositories' latest versions are identical.
Windows users can run the NSIS installer or extract the entire ZIP before running
`Parallel Agents.exe`. ZIP is an unpack-and-run distribution; preferences and provider histories
still use your home directory, not a portable profile stored alongside the executable.
Available artifacts depend on the release.
Versions before 0.1.10 do not include automatic updates, so install an updater-enabled build
manually once before relying on in-app checks.

### About and updates

The sidebar keeps its original compact **About** entry. Open it to view update status,
download progress, the installed version, source commit, author
website ([www.jelllove.com](http://www.jelllove.com)), and **Check for updates**.
Supported packaged Windows builds check automatically and download in the background;
**Restart to update** still asks for confirmation before stopping agents. Simply opening
About does not start an update check or install.

macOS, Linux, and development builds use manual updates. **View latest release / manual
download** opens the primary repository's latest release in your system browser so you can
choose the correct operating-system and architecture package. Link-opening and update-status
failures are shown in the dialog; a failed initial status read can be retried.

### macOS and Linux targets

Starting with v0.1.16, the release build targets the following platforms. Each release must pass
native and packaged-app smoke checks on its target host before its packages are published.
macOS/Linux are initial desktop ports, not a claim of compatibility with every system.

| Platform       | Architecture          | Main package                                | Additional formats                      |
| -------------- | --------------------- | ------------------------------------------- | --------------------------------------- |
| Windows        | x64                   | `Parallel-Agents-Setup-<version>.exe`       | `Parallel-Agents-<version>-win-x64.zip` |
| macOS          | Apple Silicon / ARM64 | `Parallel-Agents-<version>-mac-arm64.dmg`   | `.zip` with the same basename           |
| macOS          | Intel / x64           | `Parallel-Agents-<version>-mac-x64.dmg`     | `.zip` with the same basename           |
| Linux / Ubuntu | x64, glibc            | `Parallel-Agents-<version>-linux-amd64.deb` | AppImage, tar.gz, RPM (filenames below) |

Windows ZIP, Intel macOS, Linux tar.gz, and RPM are additions in v0.1.17.
Already-published v0.1.16 has the Windows installer, ARM64 Mac DMG/ZIP, and Linux DEB/AppImage;
it does not gain new assets merely because the source configuration changes.

On macOS, open the downloaded DMG and drag the application to
Applications, or extract the ZIP. Initial Mac builds are ad-hoc signed, **not Developer ID signed
or notarized**, and use no hardened-runtime release profile. Gatekeeper may block downloaded
builds; use Apple's per-application approval only for a build you trust, not a global security
bypass. Select the native ARM64 or Intel x64 asset for your Mac; these are separate packages,
not a universal binary. Each Mac architecture must pass its own native build/smoke gate
before its release assets are published.

Linux packages target x64 glibc desktops with X11 or XWayland:

- **Debian/Ubuntu:** `Parallel-Agents-<version>-linux-amd64.deb`; install the local file with
  `apt install` so dependencies are resolved.
- **Fedora/RHEL-style packaging:** `Parallel-Agents-<version>-linux-x86_64.rpm`; install the
  local file with `dnf install`. RPM generation does not establish compatibility with every
  Fedora/RHEL release; verify its dependencies and native behavior on the intended distribution.
- **Portable:** `Parallel-Agents-<version>-linux-x86_64.AppImage`; mark it executable and run it.
- **Archive:** `Parallel-Agents-<version>-linux-x64.tar.gz`; extract the whole directory and run
  its `parallel-agents` executable. Keep the bundled resources, native libraries, and sandbox helper
  together. This archive does not install a desktop entry or system dependencies.

Use the asset list of the release you download as the authority.
AppImage may require FUSE; distribution packages are preferable on systems that restrict
unprivileged user namespaces.
Do not run the app as root or pass `--no-sandbox` to work around a launch failure.
Linux ARM and musl-based distributions are outside this initial target.

#### Verified Linux distribution boundary

| Distribution                                     | Actual evidence                                                                                                                                                                                                     | Not established                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Ubuntu 24.04.5 x64 (GitHub `ubuntu-24.04` image) | [Native CI at commit `86a5292`](https://github.com/jelllove/Parallel-Agents/actions/runs/37736832858): real Electron/PTY and app.asar smoke passed under Xvfb; DEB, AppImage, and RPM generation/hash checks passed | Interactive desktop installation, tar.gz runtime, or every Ubuntu version                                             |
| Debian, Fedora, RHEL and derivatives             | Package formats are available/configured                                                                                                                                                                            | Distribution-specific dependency resolution, installation, SELinux behavior and native runtime have not been verified |

Linux CI is pinned to `ubuntu-24.04` so its qualification target does not change when
`ubuntu-latest` moves. Generating RPM on Ubuntu is not a Fedora/RHEL compatibility certification.
Archive users must still satisfy Electron's system-library and sandbox requirements.

Mac/Linux updates are manual; installed Windows automatic updates remain unchanged.
For the Windows ZIP, replace the extracted folder for archive updates; choosing the Windows
in-app installer update installs the NSIS distribution rather than replacing that folder.
Git and the desired
agent CLIs must be installed separately. Desktop startup loads PATH from your login shell with
a five-second timeout; failures warn and retain inherited PATH. Terminal clipboard shortcuts are
Command+C/V on macOS and Ctrl+Shift+C/V on Linux, preserving Ctrl+C for interruption.

Build and verify **on the target operating system**, then package without publishing:

```sh
npm ci
npm run validate
npm run dist
```

`dist` builds only the current host architecture. On Windows it creates EXE and ZIP; on each
Mac host it creates that architecture's DMG and ZIP, never both architectures from one native receipt.
On Linux, `dist` builds AppImage, DEB, RPM, and tar.gz together. RPM packaging additionally needs
`rpmbuild` (the `rpm` package on Debian/Ubuntu, `rpm-build` on Fedora) and `xz` on PATH.
These are packaging prerequisites, not requirements for ordinary checks or application startup.

`dist` includes native and packaged-app smoke checks. This does not certify every archive,
DMG/AppImage/DEB/RPM
installation, signing, or every desktop environment; review the
[native smoke procedure](CONTRIBUTING.md#windows-native-smoke-test) and perform installation checks.

Release packages include `SHA256SUMS` for download verification. The
[release workflow](.github/workflows/release.yml) runs locked installation, repository checks,
the dependency audit, and `npm run dist` on Windows x64, Apple Silicon macOS, Intel macOS, and
Ubuntu 24.04 x64, using separate native runners and separate Mac artifact names.
It preserves native/packaged smoke evidence and fails if required distribution files are missing.
The Linux release runner installs RPM build tools and retains all four formats. The release
asset checker requires the complete platform matrix, including Windows ZIP and Linux tar.gz,
and records each file's SHA-256 hash; Mac receipts must match the native architecture.
Publication is a separate explicit operation after all four builds succeed. The workflow itself
does not create or replace a GitHub release; local `npm run release` also does not publish.
AI-authored releases must follow the
[release-authoring skill](.github/skills/release-authoring/SKILL.md). The final
**Verify complete release set** job rejects missing platforms, mixed versions/commits,
incorrect native receipts, and changed asset bytes. Its `verified-release-set` artifact includes
all package formats, `SHA256SUMS`, and `release-set.json` for the explicitly authorized publication.
The same guard is available locally as `npm run verify:release -- --artifacts <download-directory>
--commit <source-sha>`. Neither the skill nor the guard grants publication permission or makes
direct manual GitHub uploads technically impossible.

### Develop from source

Use **Windows x64**, **macOS arm64/x64**, or **Linux x64**, with **Node.js 24**, **npm 11**, and **Git on PATH**.
[.node-version](.node-version) pins **24.17.0** for reproducible setup; the compatible engine ranges
in [package.json](package.json) are Node `^24.17.0` and npm `>=11 <12`.
The desktop runtime is **Electron 43** (`^43.6.0`), separate from the Node installation used for
development tooling.

From PowerShell:

```powershell
git clone https://github.com/jelllove/Parallel-Agents.git
Set-Location .\Parallel-Agents
npm ci
npm run dev
```

On macOS/Linux, the same npm commands run in a terminal; use `cd Parallel-Agents` after cloning.

Dependency installation may download Electron and native packages. Standard Windows x64 installation
and packaging use the official N-API prebuilds shipped with `node-pty` 1.2.0-beta.13, including
`win32-x64`; a local C++ compiler is not required for this path. Windows Build Tools and matching
Spectre libraries are only prerequisites for an explicit `npm run rebuild` or other source build.
See [native-terminal troubleshooting](CONTRIBUTING.md#native-terminal-troubleshooting); do not
modify system tools or disable Spectre mitigations to make ordinary packaging succeed.

The running app reads your local provider history and settings. Use disposable projects and an
isolated test profile for destructive/manual testing, not your real session history.

For repeatable onboarding, `npm run doctor` reports prerequisites and `npm run setup` performs
the explicit locked installation/check sequence. A native PowerShell entry point, versioned VS Code
tasks, and an optional non-GUI container are described in the
[development environment guide](docs/development-environment.md). None installs hooks or global tools.

### Local validation

```powershell
npm run check
npm run build
```

`check` runs lint, formatting verification, TypeScript checking, local tests, the documentation
contract check, and the agent instruction corpus check. `build` type-checks and produces the Electron bundles in `out`.
`npm run validate` combines both. These checks do not require AI provider credentials or make live
agent requests; passing them does not prove native terminal behavior or provider compatibility.
Optional `npm run test:coverage` adds Node's built-in coverage reporting for modules loaded by the
tests, not whole-repository or native-runtime coverage.
The complete command reference and targeted test workflow are in [CONTRIBUTING.md](CONTRIBUTING.md#local-commands).

`npm run test:ci` adds JUnit/LCOV artifacts, and `npm run test:e2e` is the conventional alias for
the native smoke for the current desktop target. Optional hook setup starts as a preview and requires explicit
opt-in; security and agent-environment workflows remain separate from application behavior.
See the [engineering automation guide](docs/automation.md) for receipts, prerequisites, and
the distinction between configured workflows and actual hosted enforcement.

For native integration checks, run `npm run test:smoke` **after `npm run build`** on the target host.
It launches real Electron and a native command-shell PTY with generated disposable data and inert
AI-provider CLI shims, not real agent CLIs or provider accounts. The fixture selects its generated
Claude project in the UI and opens a diff with HTTP(S) blocked in the test window's Electron session,
asserting that both revisions render offline. It is separate from both `check` and `validate`.
See the [native smoke procedure](CONTRIBUTING.md#windows-native-smoke-test) for prerequisites,
scope, and the generated `reports\smoke.json` and `reports\smoke.png` artifacts.

## Supported agents

| Agent              | Executable | History discovered by this app                                                     |
| ------------------ | ---------- | ---------------------------------------------------------------------------------- |
| GitHub Copilot CLI | `copilot`  | `$HOME\.copilot\session-state\<session>\events.jsonl`                              |
| Claude Code        | `claude`   | `$HOME\.claude\projects\<project>\*.jsonl`                                         |
| Gemini CLI         | `gemini`   | `$HOME\.gemini\tmp\<project>\chats\*.jsonl`, with `.project_root` project metadata |
| Codex CLI          | `codex`    | `$HOME\.codex\sessions\**\*.jsonl` plus `session_index.jsonl` titles               |
| Antigravity CLI    | `agy`      | No automatic history scan; use `/resume` inside the CLI                            |
| Aider              | `aider`    | No automatic history scan; launch/restore command support                          |

[Install Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) and verify
`agy --version`. Choose **New Project → Antigravity CLI → New** to start `agy` in a folder or worktree.
The [Antigravity icon](https://antigravity.google/assets/image/antigravity-logo.png) is bundled locally from Google.

The Copilot executable is standalone **`copilot`**, not a GitHub CLI subcommand.
[Provider definitions](src/main/agent-providers.ts) describe binary detection and installation links;
[shared command builders](src/shared/agent-commands.ts) define launch/resume syntax.
Missing CLIs show a warning emoji and a small **Install** button in their project-list group.
The button opens the provider's installation guidance rather than installing tools for you.
After installing a CLI, use **Refresh** in the project list to recheck detection. There is no
auto-hiding CLI availability banner.
A missing project means its folder could not be found, not that the app deleted it. **Clean**
counts histories available for review, not selected items. Claude directories without session
logs are not discovered as projects; folders registered in the app still appear.
Provider log formats may change; detection is limited to the formats the current readers support.

## Architecture

| Boundary                                | Responsibility                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Main](src/main/index.ts)               | Electron lifecycle, IPC handlers, provider history, filesystem, Git, configuration, PTYs |
| [Preload](src/preload/index.ts)         | Typed `window.api` bridge from renderer to main                                          |
| [Renderer](src/renderer/App.tsx)        | React UI, Zustand application state, xterm terminals, local Monaco editor bundle         |
| [Shared contracts](src/shared/types.ts) | API and data types used across the boundaries                                            |

The current window explicitly enables `sandbox` and `contextIsolation` and disables
`nodeIntegration`. These process boundaries do not replace validation of privileged IPC inputs.
See [ARCHITECTURE.md](ARCHITECTURE.md) for IPC contracts, data flows, and persistence details.
The [runtime and build toolchain](ARCHITECTURE.md#runtime-and-build-toolchain) records the confirmed
baseline; the manifest and lockfile remain authoritative for dependency ranges and resolved versions.
The [offline diff loader](ARCHITECTURE.md#offline-diff-loading) lazy-loads local Monaco and worker
assets instead of fetching the editor from a CDN. This concerns the diff viewer, not the network
requirements of whichever external coding agent you choose to run.

## User data and destructive actions

App settings live at `$HOME\.claude\parallel-agents.json`. They include pinned/hidden projects,
remembered agents, project order, main-pane layout, theme, and terminal/tab preferences.
The Explorer/Git vertical splitter also uses Chromium local storage. Agent histories and files in
your selected projects are separate data, not contents of the settings file.

- **Hide** changes a visibility preference.
- **Delete project/session** can permanently remove provider history. This is not the Explorer's
  recycle-bin action. Session deletion requires checking the acknowledgement and clicking **Delete
  forever**, without typing `delete`. Project deletion retains its session review and acknowledgement.
  Accepted deletions run in the background; failure notices include details and auto-dismiss after 15 seconds.
- **Explorer trash**, file moves, and **Git discard/commit** operate on real selected project files.

Do not delete settings or provider directories as a routine troubleshooting step. Quit the app and
back up the relevant data before intentional recovery or migration work. Invalid existing settings
are reported rather than silently replaced; there is no automatic recovery promise.

## Demo artwork

These checked-in hackathon illustrations are historical presentation assets, **not screenshots
verifying the current build**.

| Dark presentation                                                                      | Light presentation                                                                       |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ![Historical dark presentation](Hackathon/parallel-agents-dark/01-poster-overview.png) | ![Historical light presentation](Hackathon/parallel-agents-light/01-poster-overview.png) |

## Packaging

Packaging is optional for normal development. `npm run pack` requests a local unpacked build and
`npm run dist` requests configured distribution artifacts. Both run **build → native smoke →
electron-builder with `--publish never` → `test:packaged`**. `build.npmRebuild: false` retains the
upstream N-API prebuilds instead of recompiling them unnecessarily; native smoke gates remain required.
`test:packaged` repeats the same native/offline UI checks against the real `app.asar` bundle with a
fresh isolated home, producing `reports\packaged-smoke.json` and `reports\packaged-smoke.png`.
Script wiring is not evidence of a successful run or installer verification.

`npm run release` is local packaging and promotion, **not network publishing**. It additionally
replaces the existing `release\latest` directory via
[the promotion script](scripts/promote-latest.cjs). Only run it when you intend to replace those
local artifacts. `pack` and `dist` explicitly retain `--publish never`; packaging may still need
dependency/tool downloads even though publishing is disabled.

## Contributing and project intent

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, local checks, and the bounded documentation checker.
[AGENTS.md](AGENTS.md) is the shared guide for coding agents. Changes should preserve existing user
data and unrelated working-tree edits.

The [CI definitions](.github/workflows/ci.yml) configure Windows and Linux validation jobs.
Linux covers non-GUI checks/builds, not a supported desktop runtime. Workflow and CODEOWNERS files
are not evidence that CI ran or that required reviews/checks are enforced; those settings remain
an owner action after publishing. See [CI boundaries](CONTRIBUTING.md#ci-definitions-and-owner-settings).

[SPEC.md](SPEC.md) records product intent, including historical descriptions; use current source
and [ARCHITECTURE.md](ARCHITECTURE.md) for implemented behavior.
Discuss larger changes in [issues](https://github.com/jelllove/Parallel-Agents/issues).
For security reports, follow [SECURITY.md](SECURITY.md), not a public issue.
Contributors are expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © [jelllove](https://github.com/jelllove).
