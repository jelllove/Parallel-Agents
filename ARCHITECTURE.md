# Parallel Agents — Architecture

This is an implementation map, not a claim of live runtime verification. The current source and
[package.json](package.json) are authoritative for behavior, versions, and scripts.
[SPEC.md](SPEC.md) records product intent and contains historical descriptions.
See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and validation.

## Process boundaries

```mermaid
flowchart TB
    UI["Renderer: React, Zustand, xterm, Monaco"]
    API["Preload: typed window.api"]
    IPC["Main: IPC handlers"]
    Services["History readers, config store, filesystem, Git, PTY manager"]
    Local["User files, provider history, Git CLI, native shell"]
    UI --> API
    API --> IPC
    IPC --> Services
    Services --> Local
    Services -->|"PTY / Git / window events"| API
```

- [src/main/index.ts](src/main/index.ts) owns the BrowserWindow, tray, fullscreen shortcut, and quit
  lifecycle. Closing the window normally hides it. Quitting detaches event targets, closes Git
  watchers, and kills PTYs.
- [src/preload/index.ts](src/preload/index.ts) exposes `window.api` through `contextBridge`.
  Requests use `ipcRenderer.invoke`; event subscriptions return unsubscribe callbacks.
- [src/renderer/App.tsx](src/renderer/App.tsx) assembles the React panels.
  [The Zustand store](src/renderer/store/app-store.ts) coordinates domain state and actions, while
  components also own local UI state, effects, and timers. Privileged operations go through `window.api`.
- [src/shared/types.ts](src/shared/types.ts) defines the `Api`, project/session, config, PTY, and Git types.
  These are compile-time contracts, not runtime validation of arbitrary incoming data.

The window explicitly enables `sandbox` and `contextIsolation` and disables `nodeIntegration`.
The sandboxed preload exposes only the typed bridge; these flags do not validate IPC arguments.
Filesystem, process, and Git channels remain privileged operations.

TerminalPane supplies the same explicit activation callback to the web-links addon and xterm's OSC 8
link handler. It sends the actual URL through `shell.openExternal` IPC instead of xterm's default
`window.open()`-then-location flow, whose initial about:blank cannot be forwarded to the OS as a web
link. Main's shared external-link policy validates HTTP(S) URLs at both IPC and popup fallback entry
points; popups are always denied, unsupported protocols never reach the system opener, and asynchronous
opening failures are contained. This does not change Explorer's explicit local-file open operations.

## Responsiveness and runtime failure boundaries

History metadata caches hold decoded records only, keyed by file identity/size/high-resolution times,
with bounded eviction and concurrent-read sharing. Directory manifests are still enumerated; appended,
replaced and deleted histories are rediscovered. Request-local provider indexes share scans within an
inventory operation. Explicit Refresh, launch baselines, native linking and destructive reviews bypass
metadata reuse; filesystem/Git identity and checkout leases remain authoritative for mutations.

The managed-history scheduler coalesces per-project reads. Unbound launches keep a three-second
identity fallback; linked histories use a fifteen-second foreground fallback, sixty seconds when
hidden, plus targeted identity/completion/failure events and visibility restoration. Completion
acknowledgement and repeated running notifications do not schedule history reads. Equal transport
snapshots retain object identity; session groups select their own data/activity, with precomputed
ordering/neighbor maps. Large session groups use the sidebar's existing scroll owner, measured rows
and overscan; selection/drag mode renders the complete logical group to preserve existing controls.
Explorer expansion resets only for root changes, not equivalent project snapshots.

PTY output flow batches for approximately eight milliseconds, splits bounded messages without
breaking surrogate pairs, and pauses/resumes the native read side at high/low watermarks until xterm
acknowledges consumption. A single preload dispatcher routes by terminal key; generation/sequence
validation excludes stale acknowledgements. Native exit drains its remaining tail within the same
in-flight watermark before enqueueing the exit marker; a separate draining entry does not retain a
checkout lease after the process has actually exited. Closing/replacing the terminal cancels only its
obsolete drain. Background terminals still consume output without animation-frame gating. Fit requests share one
cancellable animation frame; unchanged cells do not resize native PTYs. Git watch interest follows the focused checkout and releases old timers; status
bursts share reads with a trailing refresh. Optional polling is suppressed while hidden.

Diff teardown detaches the Monaco model pair before disposing either model; React retains ownership
of editor disposal. Delayed native startup-command write failures are contained and reported rather
than escaping a timer. Local process-exit metadata is bounded/rotated under userData/logs without
recording prompts, terminal output or credentials. These safeguards do not establish the cause of an
unobserved user-reported crash, and JavaScript teardown errors are distinct from native process exits.

## Runtime and build toolchain

### Desktop portability contract

The packaging contract targets Windows x64, macOS Apple Silicon (`arm64`) and Intel (`x64`),
and Linux x64 (Ubuntu 24.04 glibc desktops with X11 or XWayland). Linux ARM,
musl distributions, signed/notarized Mac releases, and automatic updates outside Windows
are outside this initial scope. Existing Windows installer/update behavior must remain intact.

Main owns platform integration: a bounded login-shell PATH import precedes CLI discovery
and Git operations on POSIX, Bourne-style agent terminals use login shells, and platform menus preserve
quit confirmation. Windows/macOS close hides the window; Linux close requests a confirmed
quit so desktop environments without a tray cannot strand the application.
Windows explicitly removes the application menu before creating windows, so Alt cannot reveal
Electron's default menu bar. macOS/Linux retain their native application menus.
Preload adds a read-only `platform` identifier alongside the existing typed API for renderer
shortcuts. Command+C/V on macOS
and Ctrl+Shift+C/V on Linux leave Ctrl+C available to interrupt POSIX terminals.
Custom clipboard paste cancels the browser key default as well as xterm's key handler; returning
false to xterm alone does not suppress Chromium's separate native paste event. Clipboard text enters
through Terminal.paste so newline normalization and bracketed-paste framing stay owned by xterm,
then the single onData listener writes to the PTY. Context-menu paste reuses this path; late clipboard
reads are discarded if the terminal was disposed or replaced.

Packaging uses upstream node-pty prebuilds and real app.asar smoke checks for each target,
with generated homes and inert executable provider shims. CI must require native checks
on all three platforms (Xvfb on Linux), rather than counting skipped checks as success.
Static Windows tests cannot establish native Mac/Linux operation; native receipts and
manual installation checks on those hosts remain necessary before a release claim.

The distribution matrix adds an uninstalled Windows ZIP alongside the existing NSIS installer,
separate native Intel Mac DMG/ZIP files alongside ARM64, and Linux tar.gz alongside DEB,
AppImage, and RPM. These changes do not migrate user data or change application runtime code.
Windows ZIP is an unpack-and-run application, not a profile-isolated portable-data mode.
Linux archives preserve the full Electron application; they are not system packages.

[package-desktop.mjs](scripts/package-desktop.mjs) reads the manifest's target list and invokes
the builder with explicit target names and exactly the host architecture, retaining
`--publish never`, the Node environment proxy, and the fetch timeout adapter. Merely passing
`--x64` while leaving target names empty causes electron-builder to expand both configured Mac
architectures; explicit targets prevent cross-architecture builds from borrowing a native receipt.
Intel smoke resolves `release/mac/Parallel Agents.app`; ARM64 resolves `release/mac-arm64`.
CI and release jobs use separate Mac labels and artifacts; both pass `macOS` to the existing
v3 CI receipt platform field, while native smoke records the actual architecture.

Linux distribution output preserves AppImage, DEB, and RPM and adds tar.gz for x64, without
changing application runtime code. Electron-builder maps x64 to `amd64` for DEB and `x86_64`
for RPM/AppImage filenames. The release workflow supplies `rpmbuild` on its Linux runner and
uploads both installer formats and the archives. Release readiness requires all four nonempty Linux assets
and records their hashes alongside native/packaged smoke receipts. RPM generation is not proof
of Fedora/RHEL installation compatibility; validate the target distribution separately.

The confirmed stable refresh uses these declared ranges in [package.json](package.json).
[package-lock.json](package-lock.json) records the exact resolved dependency graph.

| Package             | Declared range | Role                                      |
| ------------------- | -------------- | ----------------------------------------- |
| `electron`          | `^43.6.0`      | Desktop runtime                           |
| `electron-vite`     | `^5.0.0`       | Main/preload/renderer build orchestration |
| `vite`              | `^7.3.6`       | Bundling and development tooling          |
| `electron-builder`  | `26.17.0`      | Local unpacked/distribution packaging     |
| `@electron/rebuild` | `^4.2.0`       | Explicit native source rebuilds           |
| `sharp`             | `^0.35.5`      | Image processing for icon generation      |

Node **24.17.0** remains the pinned host-tooling baseline; Electron supplies its own runtime.
The v0.1.22 security lockfile refresh resolves Electron **43.8.1**, Vite **7.3.7**,
DOMPurify **3.4.17**, Undici **6.29.1 / 7.30.1**, and Zod **4.6.7** within the existing
compatible ranges. The scoped overrides and pinned packaging toolchain remain unchanged.
The installed `node-pty` 1.2.0-beta.13 uses `node-addon-api` and ships official N-API prebuilds,
including `win32-x64`. Standard Windows installation/packaging retains these upstream binaries,
which have passed the Electron 43.6 native PTY fixture, instead of recompiling them for a
different host/Electron version number.

`build.npmRebuild: false` prevents electron-builder's unnecessary source rebuild; it is not a
Spectre-disable flag or a system modification. Windows C++ Build Tools and matching MSVC Spectre
libraries are needed only for explicit `npm run rebuild` / source builds. See
[native-terminal troubleshooting](CONTRIBUTING.md#native-terminal-troubleshooting).
This tooling refresh leaves the React 18, xterm, and Monaco API contracts unchanged; an installation
or audit result alone is not native or packaged-runtime verification.

The manifest scopes a `dompurify: ^3.5.0` override to `monaco-editor`. Monaco's pinned transitive
dependency could not be made safe by a normal compatible `npm audit fix` alone; the scoped override
updates that subtree without imposing a global DOMPurify override. Remove it only when upstream
Monaco allows a safe version and the refreshed lockfile resolves it without the override.
The [dependency-maintenance procedure](CONTRIBUTING.md#dependency-maintenance) gives the verification
and removal conditions.

Packaging pins electron-builder 26.17.0 and scopes `@electron/get: ^5.1.0` under app-builder-lib,
removing the vulnerable Got HTTP-cache subtree. The packaging CLI uses Node's environment proxy
and [fetch-downloads.mjs](scripts/fetch-downloads.mjs) to translate request deadlines to Fetch abort
signals while preserving cancellation. The adapter is loaded only into the builder process,
not the Electron app. Local proxy/timeout fixtures, actual target-host distribution packaging,
and the full audit are the validation gate.

`pack` and `dist` run build → native smoke → electron-builder with `--publish never` →
`test:packaged`; `pack` selects the builder's `dir` target for unpacked output. `test:packaged` runs the same native/offline
UI fixture against the real `app.asar` bundle with fresh isolated data and emits
`reports\packaged-smoke.json` / `reports\packaged-smoke.png`.
`release` runs `pack` and promotes to `release\latest` only after both smoke gates succeed.
It does not publish over the network, but it can replace existing local artifacts.

Release authoring is governed by the mandatory
[project skill](.github/skills/release-authoring/SKILL.md), not by local build success alone.
[release-assets.mjs](scripts/release-assets.mjs) exposes the shared four-target/filename and
streamed hash contracts used by both the native jobs and
[verify-release-set.mjs](scripts/verify-release-set.mjs). The latter aggregates one run's
downloaded receipts/packages, requires the same exact source/version, verifies both native
smoke identities and byte hashes, rejects links/unexpected or missing inputs, and creates a
fresh checksum-bound publication set. The release workflow's aggregate job depends on all four
native jobs and emits `verified-release-set`; publication remains an explicit separate action.
The release-set v1 manifest records artifact consistency, not independent native execution or
installer/signing qualification. Runtime, packaging target selection, and provider state do not
depend on this authoring skill or aggregate verifier.

## Source map

| Module                                                                   | Responsibility                                                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| [src/main/ipc.ts](src/main/ipc.ts)                                       | Register IPC handlers and attach main-process event destinations                                                          |
| [src/main/projects.ts](src/main/projects.ts)                             | Discover/register supported provider projects, create worktree projects, apply saved preferences, remove provider history |
| [src/main/sessions.ts](src/main/sessions.ts)                             | List/delete provider sessions and map metadata into the shared session model                                              |
| [src/main/session-metadata.ts](src/main/session-metadata.ts)             | Read and validate Claude, Copilot, and Gemini JSONL metadata without Electron                                             |
| [src/main/codex-storage.ts](src/main/codex-storage.ts)                   | Scan Codex rollout files and session index metadata                                                                       |
| [src/main/agent-providers.ts](src/main/agent-providers.ts)               | Agent catalogue, installation guidance, binary discovery via `where`/`which` and fallback install paths                   |
| [src/main/login-path.ts](src/main/login-path.ts)                         | Bounded POSIX login-shell PATH import; diagnostic fallback preserves inherited environment                                |
| [src/main/application-menu.ts](src/main/application-menu.ts)             | Platform application menus and close-to-hide versus close-to-quit policy                                                  |
| [src/renderer/terminal-shortcuts.ts](src/renderer/terminal-shortcuts.ts) | Pure platform-aware terminal key mapping                                                                                  |
| [src/shared/agent-commands.ts](src/shared/agent-commands.ts)             | Pure start/resume commands and executable-directory PATH hints                                                            |
| [src/main/pty-manager.ts](src/main/pty-manager.ts)                       | Bind the PTY manager to the native `node-pty` spawn implementation                                                        |
| [src/main/pty-session-manager.ts](src/main/pty-session-manager.ts)       | Manage keyed agent/shell PTYs, initial-command timers, resize, exit, shell profile resolution, and cleanup                |
| [src/main/shell-profiles.ts](src/main/shell-profiles.ts)                 | Discover interactive shell choices for attached shell panes                                                               |
| [src/main/update-controller.ts](src/main/update-controller.ts)           | Wrap updater checks/download/install state and restart confirmation                                                       |
| [src/main/window-messenger.ts](src/main/window-messenger.ts)             | Send events only to usable window/webContents targets                                                                     |
| [src/main/fs-explorer.ts](src/main/fs-explorer.ts)                       | Filesystem operations plus Electron trash/reveal/default-application integration                                          |
| [src/main/git.ts](src/main/git.ts)                                       | Local Git commands, NUL-delimited status, diff content, and repository watchers                                           |
| [src/main/config.ts](src/main/config.ts)                                 | Electron home-path adapter for the config store                                                                           |
| [src/main/config-schema.ts](src/main/config-schema.ts)                   | Defaults, persisted-value validation, and legacy project-ID migration                                                     |
| [src/main/config-store.ts](src/main/config-store.ts)                     | Path-injected, queued configuration reads/updates and staged-file replacement                                             |
| [src/renderer/store/app-store.ts](src/renderer/store/app-store.ts)       | Projects, sessions, tabs, agent choices, preferences, and Git state                                                       |
| [src/renderer/monaco.ts](src/renderer/monaco.ts)                         | Local Monaco editor/worker setup used by the diff UI                                                                      |
| [src/renderer/styles/theme.css](src/renderer/styles/theme.css)           | Shared styling and theme variables                                                                                        |

## IPC contract

For any API change, keep the shared `Api`, main handler, preload wrapper, and renderer caller aligned.
The table lists suffixes under each namespace; main-to-renderer event names are shown in full.

| Namespace  | Requests (renderer → main)                                                                                                                                                                                                                                                                                                                 | Events (main → renderer) |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `updates`  | `getStatus`, `check`, `install`                                                                                                                                                                                                                                                                                                            | `updates:status`         |
| `projects` | `list`, `create`, `pin`, `hide`, `delete`, `deleteMissing`, `setOrder`                                                                                                                                                                                                                                                                     | —                        |
| `sessions` | `listForProject`, `inspectManaged`, `order`, `move`, `promoteDraft`, `delete`, `rename`                                                                                                                                                                                                                                                    | —                        |
| `pty`      | `spawn`, `write`, `resize`, `kill`, `acknowledge`                                                                                                                                                                                                                                                                                          | `pty:data`, `pty:exit`   |
| `fs`       | `readDir`, `createFile`, `createDir`, `rename`, `copy`, `move`, `trash`, `reveal`, `openDefault`, `openFolder`                                                                                                                                                                                                                             | —                        |
| `git`      | `status`, `diff`, `stage`, `unstage`, `discard`, `commit`, `watch`                                                                                                                                                                                                                                                                         | `git:changed`            |
| `dialog`   | `pickDirectory`                                                                                                                                                                                                                                                                                                                            | —                        |
| `agents`   | `list`, `checkAll`                                                                                                                                                                                                                                                                                                                         | —                        |
| `config`   | `getLastAgent`, `setLastAgent`, `getLayout`, `setLayout`, `getSidebarTree`, `setSidebarTree`, `getTheme`, `setTheme`, `getConfirmOnCloseTab`, `setConfirmOnCloseTab`, `getTerminalMultilineEnter`, `setTerminalMultilineEnter`, `getTerminalCopyPaste`, `setTerminalCopyPaste`, `getFontSize`, `setFontSize`, `getFontBold`, `setFontBold` | —                        |
| `shell`    | `list`, `openExternal`                                                                                                                                                                                                                                                                                                                     | —                        |
| `window`   | `takeStartupTabs`                                                                                                                                                                                                                                                                                                                          | `window:fullscreen`      |

PTY events carry the same terminal key used to spawn the PTY. Git events carry a repository path.
Callers must release subscriptions when effects unmount; quitting the app cleans up main-process
watchers and PTYs. A channel's TypeScript annotation does not validate an arbitrary runtime payload.

## Update and CLI availability UI

[AppHeader](src/renderer/components/AppHeader.tsx) subscribes to update status before loading its
initial snapshot, so a stale snapshot cannot hide a newer event. Available Windows updates show
a persistent title-bar action beside Windows' native minimize/maximize/close buttons:
download progress while the existing updater downloads automatically,
then **Restart to update**. The action uses the existing install IPC and main-process restart
confirmation; cancelling leaves it available. Download and installation failures remain visible
with a retry action. The About dialog retains its check/install controls, and macOS/Linux updates
remain manual. Windows uses a hidden native title bar with Electron's native window-controls
overlay, not replacement HTML caption buttons. Its application header remains visible as the
draggable title row, uses the overlay's CSS safe area to avoid the native controls, and excludes
interactive update controls from dragging. Native caption colors track the loaded/saved app theme.
Fullscreen removes caption spacing while retaining the update action. macOS/Linux retain their
existing native title bars; without an update or a status-load error, their application header is
only shown in fullscreen mode.

[ProjectList](src/renderer/components/ProjectList.tsx) shows a warning emoji and an **Install**
button next to each missing CLI's group, including collapsed and empty groups. Installation links
and command hints come from the provider catalogue. Opening a guide does not toggle the group or
install software; failures appear inline. The store marks availability checked only after detection
succeeds, avoiding false missing indicators during startup. The existing inventory refresh and
periodic scan update these indicators. There is no global CLI availability banner.

### About and update discovery

[AboutDialog](src/renderer/components/AboutDialog.tsx) uses
[useUpdateStatus](src/renderer/hooks/use-update-status.ts) to subscribe before reading the
updater snapshot. Live events take precedence over stale reads; unmount removes listeners
and ignores pending responses. Status-read failures can be retried without initiating an
update check, and pending actions reject duplicate clicks.

The sidebar retains its original compact **About** button, without a status badge or an
update-status subscription. The dialog adds installed
version/update controls, an author website, and a latest-release link. Links use the existing
`shell.openExternal` bridge and surface browser-opening failures instead of navigating the
renderer. This does not change updater policy: automatic checks/downloads remain Windows
packaged-build only, macOS/Linux/development builds use manual downloads, and installing still
passes through the existing explicit main-process restart confirmation.

## Identity and terminal flow

### One-time reopening and working directories

Actual quit and update restart share a native opt-in prompt. Main validates and atomically saves
only tab identities, active state, draft titles and shell profile/visibility in `userData/startup-tabs.json`
before stopping PTYs. An unchecked confirmation clears the request; a failed write aborts shutdown.
Main consumes the file before creating the window and hands the list to its main frame once. After
layout and inventory load, the renderer checks exact provider/project/session matches, then creates
fresh terminal state in one update. Commands and executable paths come from current builders and
CLI detection, never the saved file. An existing user selection wins over delayed restoration.

Folder menus use the clicked tab or sidebar row’s project path, not the grouped parent or a history
file. Explorer resolves the selected directory or file parent. The main process checks for an absolute,
existing directory before opening it; path copying uses the text clipboard, not Explorer’s cut/copy state.

### Agent and project sidebar arrangement

[ProjectList](src/renderer/components/ProjectList.tsx) routes each agent heading's quick-create
button through [Sidebar](src/renderer/components/Sidebar.tsx) to the existing
[NewProjectDialog](src/renderer/components/NewProjectDialog.tsx). The global agent picker remains.
Unavailable CLIs retain the same create restriction as the picker.

The existing config store now persists `agentOrder` and `pinnedAgents`, separately from project
`pinned` and `projectOrder`. Legacy configs gain the former fixed agent order and no pinned groups.
The schema rejects missing/duplicate/unknown entries in a supplied order, rather than resetting
invalid files. Typed config IPC exposes get-agent-layout, set-agent-order, and set-agent-pinned
operations; independent field mutations use the same serialized atomic store as project settings.

[Sidebar ordering](src/shared/sidebar-order.ts) keeps pinned groups first while preserving saved
order inside each section. Projects reuse their existing pin/order APIs. Drag/drop and the
up/down menus are limited to the same pin section, and projects stay within their own agent.
Project listing sorts by agent, pin partition and persisted project rank. Versioned sidebar arrangement
metadata seeds oldest-created-first ranks once, retaining immutable creation dates separately from
activity timestamps (including Codex index updated_at). Project-tree path anchors prevent a later
worktree from moving its parent. Default groups insert by creation time; manually arranged groups
append new IDs and retain temporarily absent entries. Unknown creation dates use fixed first-observed
fallbacks. Serialized config deltas preserve concurrent ordering/pin writes and unrelated preferences.

Session history and managed drafts share a single ordered projection, with native provider/session
keys or temporary launch UUID keys. Main resolves current group membership before read/move requests;
exact managed or explicit linking promotes draft rank/date in place, rather than recreating the row at
an activity-dependent position. Session grip drag and keyboard/context-menu moves do not resume,
acknowledge or transfer a session to another checkout. Stale reads, failed writes, closed drafts and
successful deletions retain the same lifecycle/identity guards as the session store.
Cancelled drags clear highlights; writes are guarded against duplicate clicks and failures remain
visible as dismissible notifications for pin and move actions. On Windows, config and preferences retry only the final atomic rename on transient sharing errors, with bounded backoff; they never delete the original to force replacement. Reordering never changes project/session IDs, tab identity, or PTYs.

### Scoped creation, draft sessions and manual titles

Project-row + passes a source-project snapshot through Sidebar to the existing NewProjectDialog,
prefilling only its provider/folder. The original folder/worktree modes, remembered selection and Git
worktree implementation remain unchanged; no same-folder branch-switch path is added. Successful
creation replaces project metadata in place and opens a unique fresh tab. Registration/launch failure
is reported separately from an already-completed Git mutation.

Current Folder registration resolves the selected provider/path from persisted registration and the
last inventory snapshot, rather than calling full inventory and decorating every checkout twice. Only
the target's Git grouping/recent-folder eligibility is inspected. Managed PTY preparation validates its
persisted/discovered address directly under the existing checkout lease, without rediscovering all
projects. Snapshot display/identity reuse does not replace fresh filesystem checks or authorize cleanup.
The fresh Claude launch baseline reads JSONL filenames only through an identity-only IPC; other storage
formats retain their native metadata reader where filenames are not identities. CLI initialization and
the bounded, once-per-provider help probe for status-hook compatibility remain separate startup costs.

Managed tab metadata records launch ID, creation time and optional initial manual title. The creation
dialog requires that name; other existing launch paths can retain a generic draft label. SessionList
projects an unbound row without inventing a native history or deletion target. The identity-only main
registry correlates terminal/provider/generation/native ID and checkout before non-focusing binding;
ambiguous launches retain explicit linking. Draft promotion handles both proof-based and explicit
links, atomically setting the initial manual name only if no later rename exists. Cancellation guards
prevent stale writes; native names refresh after persistence. Existing order promotion stays in place.

Automatic title subprocesses, prompt extraction and retry/status plumbing are removed. Validated
legacy generatedTitles are inert display-only preference data, preserving existing names without new
requests. No naming operation invokes a model or reads a first-prompt excerpt.

NewProjectDialog uses scoped local CSS matching the supplied provider-header/repository/isolation/
branch-card/title/footer design in both themes. The repository hook rejects stale path responses.
The main workspace repository reader exposes bounded read-only full refs, verified HEAD and current
branch with main/master/develop preference, using isolated Git environment and execFile rather than
shell interpolation. Current Folder never checks out branches; worktree mutation still uses the
original validation and outside-working-tree target policy. The destination remains manually editable.
For checked branch selections, main verifies the full ref. Local branches resolve their configured
upstream or fall back to the same branch on `origin`. Remote-tracking names must identify a unique
configured remote; the remaining path is the remote branch, including nested names. Main fetches
one branch into a unique temporary ref with a 60-second timeout,
ignoring configured fetch destinations, pruning, tags, submodules and `FETCH_HEAD`. The ref is
removed after creation or failure. Git creates the worktree from the verified commit without
pulling, merging or moving an existing local branch; fetch errors stop the background operation.
A renderer-only name helper formats feat/YYYYMMDD_title from the dialog's frozen local calendar date
and existing title slug/stable suffix. Explicit branch/directory overrides stay authoritative.
The agent picker measures its actual wrapped rows with ResizeObserver and clamps to viewport gutters;
New/Options retain separate creation/settings callbacks without implicit row-click launch behavior.

### Persistent side-pane visibility

`LayoutConfig.hiddenPanes` optionally contains `sidebar` and/or `right`; old layouts keep their
exact shape and default to visible. The config schema rejects invalid/duplicate names and cannot
hide `middle`. [pane-visibility.ts](src/shared/pane-visibility.ts) projects hidden widths to zero
and transfers that space to the terminal for all six column orders without changing stored
expanded sizes. Divider buttons and the status bar share the same visibility action and save guard.
Each divider controls the pane on the side away from the terminal. Its button is a sibling of the
resize handle, so a hidden pane leaves a 4 px restore rail that reveals its arrow on hover or
keyboard focus. When both sidebars are on the same side, the buttons are staggered vertically.

App keeps the same panel/content nodes and stable horizontal group key while visibility changes,
updates native panel constraints, disables the corresponding resize handles, and applies the projected
layout through its imperative group handle. Hidden contents remain mounted and receive
`hidden`/`aria-hidden`, preserving PTYs/session tabs and removing hidden actions from keyboard
navigation. Layout transitions do not persist intermediate collapsed sizes; focus mode keeps
original expanded widths for restore. Persistence errors are explicit, with failed visibility
changes rolled back and surfaced in a status-bar alert. The native fixture checks full-width
focus, restore accessibility, original dimensions, terminal DOM identity and PTY identities.

### Provider-specific launch configuration

[agent-launch.ts](src/shared/agent-launch.ts) owns the per-provider mode catalog, model guidance,
strict saved-options validation and fixed managed start/resume command recognition. Only known
approval flag arrays are generated. Models are one bounded shell-safe token, not arbitrary extra
arguments; no model list is inferred from another provider or queried from live accounts.
The unchanged [agent-commands.ts](src/shared/agent-commands.ts) still builds base commands and
session identity; an empty/default launch setting leaves them byte-for-byte compatible.

[PreferencesStore](src/main/preferences-store.ts) atomically saves `agentLaunchOptions` keyed
by agent, with empty legacy defaults and explicit rejection/preservation of malformed settings.
The typed `agents.getLaunchSettings` / `agents.setLaunchOptions` IPC/preload methods connect
the [launch dialog](src/renderer/components/AgentLaunchDialog.tsx) through agent selection,
New Project and Settings. Saving reduced-approval choices requires acknowledgement; async form
loads are guarded, errors are visible and failed reads cannot overwrite unknown saved choices.

`pty:spawn` injects [prepareAgentLaunch](src/main/agent-launcher.ts) into the manager's starting
token lifecycle, so every managed new/resume/restart path reads current provider settings before
native spawn. Reduced-approval modes require a native confirmation for each actual launch,
showing cwd and command with Cancel selected by default. Duplicate pending starts cannot show
duplicate prompts; killing a pending tab invalidates its token and prevents later native creation.
Only an actually created PTY records recent-folder history. The external API remains Promise<void>;
the injected manager returns a boolean for actual creation.

The isolated native fixture uses inert shims that print received argv; it verifies independent
provider settings, rejected unacknowledged writes, rendered options, exact new/resume arguments,
and preserved session IDs. This is argument/UX verification, not live-provider compatibility or
proof that a particular CLI/model/account supports a flag. CLI default permissions, managed
policies, version differences and provider-specific sandbox semantics remain authoritative.

### Passive managed-agent status hooks

The main-process activity runtime creates a private named pipe (Windows) or mode-0600 Unix socket,
registers a random per-launch token and accepts bounded event frames only for active managed launches.
Provider-specific hooks normalize running/waiting/turn-finished/unknown/error without reading terminal
text or transcript files. Root/subagent filtering, expected native-session identity and token revocation
prevent a child Stop or a prior PTY from changing the current session. A Stop event is not a CLI exit.

A small `resources/activity-reporter.cjs` reads hook stdin, strips everything except allowed event
categories/session identity and reports silently with exit zero. Electron's Node mode supplies its
runtime; the application copies this bundled script to stable app-owned storage. No global Node
installation or provider credentials are needed. Tokens are confined to managed agent environments,
and plain shells/custom commands receive no observer context. Closed terminals revoke registration
and clean their launch-only settings/plugin directories.

Windows Claude launches reuse a cached Git Bash availability check without enumerating WSL.
With Git Bash, the hook shell invokes the reporter directly; otherwise it retains the PowerShell
wrapper. Only `UserPromptSubmit` requests background execution, with a 10-second fallback for
synchronous clients. The reporter still exits after 1.2 seconds once started. Tool and stop hooks
remain ordered by the CLI. A bounded per-launch set of recent prompt IDs lets the bridge ignore
late submit reports for already observed prompts without passing those IDs to the renderer.

Claude receives additional hooks-only `--settings`; Copilot receives a local hooks-only `--plugin-dir`.
A bounded help probe avoids adding flags an installed CLI does not advertise. Codex instead uses an
explicitly confirmed additive user hooks.json installer with byte backups, path checks, own-write
serialization and before-replacement digest checks. The CLI still owns hook trust/managed policy.
Exact-owned-entry removal preserves third-party hooks; changing the app executable path may require
reviewing/reinstalling status hooks. Filesystem replacement has no cross-process locking guarantee.

Read-only typed IPC supplies revisioned activity snapshots/events to an App-level renderer subscription.
The session icon projects records onto open, explicitly linked provider/native sessions; initial stale
reads cannot overwrite live events. Closing a tab removes row association and displays the renderer-only
not-open indicator ○; open/inactive linked tabs retain activity, and open sessions without usable hooks
retain ❔. Openness is provider/native-session membership in openTabs, not the selected tab or existence
of a historical activity record. This does not claim that a session is not running outside this window.
Icons are independent of workspace-operation notices and yellow active-row selection.
Renderer-only completion attention is keyed to the terminal/generation/native identity and the revision
entering completed. Repeated completed snapshots preserve the acknowledgement; a new turn/generation
creates a new token, so a stale click cannot dismiss it. The completion icon is a sibling button to the
session-open button; icon clicks acknowledge without launching, while title clicks also preserve resume.
CSS animates only glyph transforms/opacity, with static reduced-motion cues and no animation timers.
Feature fixtures inject disposable homes/configuration and synthetic reporter payloads; they do not
establish compatibility with every installed CLI version or guarantee abnormal child-process exit detection.

### Recent workspace folders

[PreferencesStore](src/main/preferences-store.ts) persists a shared `recentFolders` array beside
registered projects. Legacy preferences seed normalized unique paths from registered projects;
reads do not write migration data. The main-owned workspace-history policy uses verified Git linked
checkout metadata to filter insertion and legacy reads, including worktree subfolders. Registration
atomically records only eligible folders (the base, not target, for worktree creation). Successful
`pty:spawn` records its eligible cwd after native spawn resolves; native failure adds nothing, and a subsequent
history-write error is explicitly reported as "Terminal opened, but saving folder history failed".
Windows path identities ignore case, POSIX identities retain case, and paths must be absolute.
There is no fixed history-count cap; duplicate opens move a path to the front.

The typed `workspace.getRecentFolders` preload/IPC method feeds
[NewProjectDialog](src/renderer/components/NewProjectDialog.tsx). Its compact RecentFolderDropdown
opens a bounded-height icon-labeled listbox inside the modal for both workspace modes; selection fills
the path but never submits. Keyboard navigation, Escape/outside dismissal and focus restoration are local.
Async loads are guarded on unmount and errors are visible rather than converted to empty success.
Missing or uninspectable entries are skipped individually on dropdown reads only. Stored preferences
are not edited; preference errors and failures inspecting explicitly selected folders still surface. Generated targets update while explicit targets
remain untouched. The native fixture verifies real persistence, list rendering, path selection,
and dialog reopening with generated provider data only.

The same preferences store persists `workspaceMode` (`folder` or `worktree`) through typed
`workspace.getMode` / `workspace.setMode` IPC. It is global, saved on selection rather than on
project creation, and defaults to `folder` for legacy files without rewriting them on read.
Invalid stored modes are reported and preserved. The modal blocks submission until mode loading
or saving finishes, retains the previous mode on write failure, and provides an explicit retry.
The segmented Current Folder/Git Worktree controls use accessible pressed states and local icons;
recent repositories use a keyboard-accessible dropdown with no search field. Async mode responses are ignored
after unmount, and duplicate writes are guarded.

The production [src/main/pty-manager.ts](src/main/pty-manager.ts) module is the thin native adapter:
it exports the `ptyManager` singleton using `node-pty`'s real `spawn`.
[src/main/pty-session-manager.ts](src/main/pty-session-manager.ts) owns the lifecycle class and
accepts an injected spawn function. Deterministic tests import that class, not the native singleton.
It also accepts platform/environment injection. Agent PTYs retain `cmd.exe` on Windows and use
login shells on POSIX (PowerShell/Nushell retain their own default arguments). When an initial
agent command has executable-directory hints, POSIX wraps
it with `/usr/bin/env` and a quoted PATH so a login profile cannot discard those hints.

Discovered project IDs are provider-namespaced. Claude/Gemini IDs use their provider directory name;
Copilot projects are grouped by the project path recorded in session metadata. Directory-picker
projects can use an `adhoc:` prefix. The `realPath` field is the filesystem location; do not derive
every real path by splitting the project ID or decoding a provider directory name.

`openTabs` uses tab IDs. Existing plain project tabs use the project ID; per-project **+** creates
an independent unbound `<projectId>::new:<local-id>` tab. Resumed sessions use
`<projectId>::session:<sessionId>`. The explicit tabProjectId/tabAgent/tabSessionId mappings remain
identity authority; a local new-tab suffix is not a native session ID. PTY keys add `::agent` or
`::shell:<profile>` so an agent and an
attached shell can share one tab without colliding. Reopening an already-open native session focuses
its tab; a newly launched tab can be linked to the native session it creates before renaming.

1. Selecting a project loads its sessions and requests Git status/watch for an existing directory.
2. The sidebar is one expandable project/session list. Project-name clicks only select/expand history.
   The adjacent **+** opens the original New Project dialog with the provider/folder prefilled; submission creates an independent tab,
   baseline, draft row and pending command. Folder submissions deduplicate by provider, folder and title; worktree destinations remain exclusive. Registration invalidates older in-flight inventory responses so the terminal does not unmount mid-launch, and
   later navigation is not overridden. Native session-row clicks retain explicit resume behavior.
3. The store remembers the selected agent, records the tab/project/session mapping, and holds a
   pending command plus PATH hints.
   [TerminalPane](src/renderer/components/TerminalPane.tsx) consumes this pending launch and requests a PTY.
4. The manager starts the default command shell for agent terminals, or a resolved shell profile for
   attached shell panes, with the project working directory, minimum terminal dimensions, and optional PATH additions.
   The initial command is sent after a short timer.
5. PTY data and exit events return through preload to xterm. Close/restart/quit paths must cancel
   obsolete timers and prevent late events from a previous PTY affecting a replacement.

[Worktree discovery](src/main/worktrees.ts) decorates existing project records with optional
`worktree.parentPath` and `worktree.branch` metadata using Git's NUL-delimited worktree listing.
It does not merge project IDs or rewrite provider histories. Metadata is resolved on inventory
refresh and project creation, including existing external worktrees and detached checkouts.
Missing directories remain independent entries when their Git relationship cannot be resolved;
failed Git/metadata lookups log a main-process warning with the affected project path and original
error, and leave that project standalone without failing the inventory. Duplicate provider paths
share one lookup and warning per refresh. Canonical paths captured during inspection are reused for
parent matching so a stale directory cannot fail a second resolution pass. This best-effort policy
applies only to optional grouping metadata; explicit Git actions and worktree creation still reject
their errors.

[Project tree helpers](src/shared/project-tree.ts) group visible records within each agent,
preserve source project/session identities, and supply oldest-created-first defaults to the persisted
session arrangement; explicit manual ranks override chronological presentation.
[SessionList](src/renderer/components/SessionList.tsx) receives explicit group members rather than
reading the globally selected project. Expanded groups load their members' histories, report
loading/errors with retry, and refresh when the inventory changes. Resume, rename, and deletion
use the original member's ID; resume selects that checkout so Git and terminal paths stay aligned.
Worktree branch badges distinguish child-checkout sessions without another navigation level.
Project reordering moves the whole group; cleanup mode exposes individual histories for selection.

`AppConfig.sidebarTree` stores collapsed Agent sections, expanded project-tree keys, and the
show-hidden filter through the validated, serialized config store and the
`config.getSidebarTree` / `config.setSidebarTree` bridge. Renderer hydration is gated before
tree controls can write; load/save failures remain visible with retry. Only a new selection or
explicit session-selection request automatically expands a project, so inventory refresh cannot
undo a manual collapse. Restoring tree state does not resume terminals.
The upstream top-level `AppConfig.agentOrder` and `pinnedAgents` are the single persisted source
of Agent arrangement. Legacy `sidebarTree.agentOrder` migrates when no top-level order exists;
the top-level order wins if both exist, and subsequent writes omit the legacy nested order.
`getSidebarTree` projects that same order for compatibility, while `getAgentLayout` exposes it
with pins. Saved five-agent orders gain Antigravity at the end without changing existing pins.
New orders must contain every supported Agent exactly once. Header drag/drop,
context-menu moves, and Alt+Up/Down share this order without changing disclosure or pin state;
movement stays within the same pinned partition. Agent dragging is isolated from project dragging.

[The lifecycle tests](tests/pty-session-manager.test.mjs) use mocked timers and injected PTYs to
cover stale exit/data/startup-command races, current-session forwarding, minimum dimensions, and
cleanup. Caught native resize/kill failures are logged explicitly; a failed kill must not prevent
cleanup of other entries. These unit tests do not load native `node-pty` or contact an agent.

Start commands are `claude`, `copilot`, `gemini`, `codex`, `aider`, and `agy` (Antigravity CLI); Copilot is not a `gh` subcommand.
The command-builder module, not this prose, is the exact resume-syntax authority.
Binary detection does not verify authentication or a live provider response.

### Non-blocking workspace operations

[background-operations.ts](src/renderer/store/background-operations.ts) owns the renderer's
in-process serial mutation queue independently of dialog/component lifetimes. Requests capture
inputs before closing create/delete dialogs; pending target identities prevent duplicate submissions,
including overlapping single/bulk project deletion and single/batch native session targets.
ProjectList owns transient checkbox selection across visible expanded trees, separate from active
terminal identity. A reviewed batch snapshots original provider/session IDs and checkout paths;
collapsing/hiding/disappearing rows removes their selection from subsequent reviews.
Existing async IPC still performs filesystem/Git
work in main; this is not a new daemon or a persistent/resumable job system.

[workspace-operations.ts](src/renderer/store/workspace-operations.ts) connects accepted requests to
existing application store actions. A short-lived navigation subscription prevents late create
completion from replacing a project/tab the user chose while waiting. Launch preparation can create
its own tab without activating it. Success is reported only after the operation settles, and later
refresh/launch errors explicitly distinguish completed mutations from incomplete follow-up work.
No automatic retry risks repeating a partial mutation. Project deletion retains its pre-submit review;
Explorer's typed confirmation is unaffected. Shared session aliases are removed only after deletion
IPC succeeds, without removing identical IDs from other providers. Batch deletion continues individual
failures and reports counts plus named failures. Single and batch paths share post-delete refresh of
affected loaded aliases and project counts. A mutation generation and per-list read versions reject
stale pre-delete responses, preventing removed history from reappearing during asynchronous refresh.
Refresh failures are warnings about follow-up work; local successful removals are retained. Successful
session deletion uses provider/native identity to close matching open tabs through closeTabs, cleaning
attached shells, pending commands and hook registrations. Partial failures retain their tabs; unrelated
provider collisions and unbound tabs remain open. The same deletion review warns about terminal closure.

SessionDeleteDialog resolves the selected native identities once for review. The main-owned token
captures their cwd and candidate checkout roots/branches from existing project inventory. A missing
cwd or a history belonging to a different project checkout does not authorize removal. Toggling a
folder changes renderer state only. Confirmation freshly resolves the selected histories and inspects
only requested Git checkouts; renderer paths cannot expand the token. No phase enumerates histories
to establish folder ownership, and no unselected history is deleted or closed.

After successful histories' tabs close, finish waits for native PTY exit under a canonical-checkout
guard and revalidates the captured Git identity, lock and status before non-force removal. Branches
are retained. Ignored files are included by explicit consent. History success never implies folder
success. Other histories may lose their resume directory. Sidebar inventory refresh after mutation
is separate from deletion authorization; only affected loaded history lists need explicit refresh.

Ctrl+W/Cmd+W and tab buttons share TerminalTabs.requestClose and the existing confirmation/preference;
modal guards prevent closing an underlying terminal, and close never removes native history.

[OperationNotices](src/renderer/components/OperationNotices.tsx) stays mounted at App level so pending
work and result/error notices survive closing a dialog or collapsing a project. It exposes accessible
status/alert messages and dismissible results, with an explicit **Open project** action for creation.
Each completed notice, including failures and warning results, gets a single 15-second timeout.
Expiry is independent of window focus/visibility and pointer/keyboard interaction. Only terminal
operation states expire; queued/running jobs remain. Stable per-card effects avoid resetting expiry on
unrelated rerenders and cancel timers on unmount. The former foreground subscription/IPC is removed;
notification dismissal does not cancel jobs or change their outcomes.
Terminal readiness/provider compatibility remains a separate PTY concern; a queued launch is not a
verified live agent response. Quitting or reloading can interrupt renderer-managed queued work.

## History and persistence

| Location                                         | Data and ownership                                                                                                           |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `$HOME\.claude\parallel-agents.json`             | Application preferences: pin/hide state, last agent, project order, horizontal layout, theme, tab-close and terminal options |
| `$HOME\.claude\parallel-agents-preferences.json` | Session display names, font preferences, and registered manual/worktree projects                                             |
| `$HOME\.claude\projects`                         | Claude project/session JSONL history                                                                                         |
| `$HOME\.codex`                                   | Codex rollout files and `session_index.jsonl` metadata                                                                       |
| `$HOME\.gemini\tmp`                              | Gemini project roots and the supported JSONL chat format                                                                     |
| `$HOME\.copilot\session-state`                   | Copilot session directories with `events.jsonl`                                                                              |
| Chromium local storage                           | The Explorer/Git vertical panel group's `autoSaveId` layout                                                                  |
| Selected project directories                     | Real working files and Git metadata, owned by the user                                                                       |

The app scans Claude, Codex, Gemini, and Copilot histories, not Aider or Antigravity CLI histories. The session readers
validate the fields they consume, tolerate unusable records, and distinguish missing files from
other I/O failures. Provider format compatibility is bounded by those readers; there is no universal
provider schema or live-provider compatibility guarantee.

Configuration is a separate boundary:

- The schema supplies defaults for missing settings and validates present values, including layout
  permutations/percentages and known agent IDs.
- The store serializes operations **within that store instance**, works on snapshots, and stages a
  write beside the config before replacing it. Its queue is not an inter-process lock.
- Missing config uses defaults. Invalid JSON/schema or operational I/O failures are reported, not
  treated as permission to overwrite existing user data with defaults.
- Legacy bare Claude project IDs are migrated in the supported preference fields. Migration/save
  failures must be visible; a cache update is not proof that persistence succeeded.

The main horizontal panel layout is loaded from config; changing column order remaps sizes by pane
identity. Drag updates are debounced before persistence. The vertical Explorer/Git splitter is a
separate local-storage setting, so "all user state is in one JSON file" would be inaccurate.

### Destructive operations

Explorer deletion uses Electron's trash operation. Project/session deletion instead removes provider
history directly; it is not a recycle-bin operation. Git discard and file moves alter real work.
Keep the existing confirmation UI and test these flows only with disposable fixture data.
Never delete home config or histories automatically to make a test, migration, or troubleshooting
step succeed. Close the app and back up data before intentional manual recovery.

## Git flow

[src/main/git.ts](src/main/git.ts) executes local Git commands and parses NUL-delimited status
records so spaces, renames, and unusual filenames are not split as ordinary lines.

- **Staged diff:** HEAD → index, accounting for a staged rename's original path.
- **Unstaged diff:** index → working tree, not HEAD → working tree.
- The command wrapper supplies `--literal-pathspecs`; file operations also separate filenames from
  options with `--`. Staging a filename containing brackets therefore stages that literal filename,
  not other files matched by Git pathspec syntax.
- Missing old/new files produce the appropriate empty side; operational Git/filesystem failures
  must not masquerade as a successful empty diff.
- Watchers monitor the Git metadata directory, not a permanently opened index file. For a linked
  worktree, the `.git` pointer is resolved to that worktree's metadata directory. Directory
  notifications observe index replacement; the existing five-second polling fallback remains.
  Events are throttled to at most one per 800 ms for each watched repository.
- `git:changed` reloads the actual focused checkout's status. Watch interest follows that checkout;
  previous watchers/timers are released on navigation and all remaining watchers close on quit.
  Concurrent status requests share work with a trailing refresh; hidden/minimized windows skip
  optional polling and refresh on visibility restoration.

These are local operations, not automatic fetch/push/publish behavior.

## Offline diff loading

[DiffWindow](src/renderer/components/DiffWindow.tsx) uses `React.lazy` to import both
`@monaco-editor/react` and [src/renderer/monaco.ts](src/renderer/monaco.ts) on demand.
Before returning the `DiffEditor` component, it calls `loader.config({ monaco })` with the local
Monaco module. This avoids the wrapper's remote editor-loader path while keeping the heavy
editor payload behind the diff's lazy-loading boundary.

The local Monaco module supplies `MonacoEnvironment.getWorker` using Vite `?worker` imports:
an editor worker plus JSON, CSS-family, HTML-family, and TypeScript/JavaScript workers.
Those worker factories are bundled locally and instantiate workers when Monaco requests them.
Keep this module behind the lazy diff import rather than moving it into renderer startup.

The existing read-only diff model and Git revision semantics are unchanged. Local editor assets
allow the built diff viewer to render without a CDN connection; this does not make external
AI-provider CLIs offline or remove their own authentication/network requirements.
The native smoke fixture checks real UI diff rendering with HTTP(S) blocked, not just the presence
of a locally bundled Monaco dependency.

## Verification surfaces

The linked tests and command entry points identify verification surfaces, not completed runs.
The development baseline is Node **24.17.0**, pinned by [.node-version](.node-version), with the
manifest permitting Node `^24.17.0` and npm `>=11 <12`.

| Surface                                                    | Local evidence                                                                                                                               |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent command construction                                 | [tests/agent-commands.test.mjs](tests/agent-commands.test.mjs)                                                                               |
| Configuration defaults, migration, validation, persistence | [tests/config.test.mjs](tests/config.test.mjs)                                                                                               |
| Provider metadata and session mapping                      | [tests/session-metadata.test.mjs](tests/session-metadata.test.mjs), [tests/sessions.test.mjs](tests/sessions.test.mjs)                       |
| PTY lifecycle and event destinations                       | [tests/pty-session-manager.test.mjs](tests/pty-session-manager.test.mjs), [tests/window-messenger.test.mjs](tests/window-messenger.test.mjs) |
| Renderer store regressions                                 | [tests/renderer-store.test.mjs](tests/renderer-store.test.mjs)                                                                               |
| Git index/diff/watch behavior                              | [tests/git.test.mjs](tests/git.test.mjs)                                                                                                     |
| Bounded documentation contracts                            | [tests/check-docs.test.mjs](tests/check-docs.test.mjs)                                                                                       |
| Native/bundled smoke harness                               | [scripts/smoke.mjs](scripts/smoke.mjs), [tests/e2e/electron.e2e.cjs](tests/e2e/electron.e2e.cjs)                                             |

`npm run check` combines lint, formatting verification, type checking, Node tests, and documentation
checks. `npm run build` runs `tsc --noEmit` through `typecheck` before electron-vite bundles the main,
preload, and renderer outputs. `npm run validate` runs `check` followed by `build`.
The TypeScript configuration uses `verbatimModuleSyntax`; type-only references must use
`import type` rather than leaving runtime imports for interfaces or annotations.

Optional `npm run test:coverage` adds Node's built-in coverage instrumentation to the same test
selection. This reports **tested-module coverage**, not whole-repository coverage: modules never
loaded by the tests are not thereby proven covered. It does not establish native PTY/Electron or
live-provider coverage, and it is not included in `check` or `validate`.

### Desktop native smoke

Run `npm run build` before `npm run test:smoke` on Windows x64, macOS arm64/x64, or Linux x64.
Linux needs a graphical session or Xvfb. This is a separate native
integration surface, not part of the fast `check` gate or `validate` (which remains check plus build).
The runner launches real Electron against the built application, with generated temporary
home/userData/sessionData directories, Claude history, and a disposable Git repository.
HOME/USERPROFILE, XDG paths, and provider roots are isolated; PATH includes inert `.cmd`
shims on Windows and executable shell shims on POSIX. POSIX smoke uses a generated home and
`/bin/sh`, not the user's shell startup files.
Real Git and a native command shell are used, but no real AI-provider CLIs or accounts are contacted.

The fixture exercises preload/renderer boundaries, concurrent settings updates, Git's
index-to-working-tree diff, filesystem IPC, native shell PTY echo/exit, and the
`window-all-closed` tray lifecycle event. It selects the generated Claude project through the UI,
checks delivery of the inert initial terminal command, and opens the Git diff. HTTP(S) requests
are blocked in that Electron session, and the fixture asserts that both revisions render in
Monaco offline. This is not a host-wide network sandbox or complete UI/tray coverage.

The runner cleans its temporary home. Successful runs produce `reports\smoke.json` and
`reports\smoke.png`; inspect the current exit status and report before claiming verification.
See [CONTRIBUTING.md](CONTRIBUTING.md#windows-native-smoke-test) for prerequisites and failure/report
handling. The JSON records the Electron version, platform, CPU architecture, and whether the
input was the unpacked bundle.
A successful ordinary smoke run (`packaged: false`) does not prove packaging or installer startup,
and neither smoke mode proves live-provider compatibility.

### Documentation contract scope

The documentation checker verifies selected command names and local references, not the semantic
accuracy of this architecture or the IPC table. See its
[coverage and exclusions](CONTRIBUTING.md#documentation-contract-check).
Passing static tests/builds does not demonstrate that a live UI, native binary, remote CI run, or
AI provider was exercised.

### CI configuration boundary

[The CI workflow](.github/workflows/ci.yml) configures `Validate (Windows)`, `Validate (macOS)`,
`Validate (macOS-Intel)`, and `Validate (Linux)` for pull requests, `main` pushes, and manual dispatch.
Linux is pinned to Ubuntu 24.04; Mac runs use native ARM64 and Intel hosts. All install locked
dependencies, run checks, build, and audit at the high-advisory threshold. All invoke `npm run pack`
(wrapped in Xvfb on Linux),
which includes native smoke and local unpacked-bundle packaging/testing with `--publish never`.
Native validation is required for each configured desktop target. This configuration alone does
not prove Mac/Linux execution or installation qualification.

The definitions use SHA-pinned actions, read-only repository contents permissions, cancellation
of superseded workflow/ref runs, 20-minute job timeouts, and report artifacts/job summaries.
[CODEOWNERS](.github/CODEOWNERS) and [Dependabot](.github/dependabot.yml) supply review routing and
bounded weekly dependency-update configuration. They do not prove remote CI execution or enforce
branch protection by themselves. Requiring both status checks and Code Owner review remains a
repository-owner action after publishing; see the
[owner-settings guidance](CONTRIBUTING.md#ci-definitions-and-owner-settings).
