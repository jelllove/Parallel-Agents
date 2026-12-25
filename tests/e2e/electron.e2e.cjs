/* global window, document, MouseEvent, DragEvent, DataTransfer, KeyboardEvent, getComputedStyle */
const assert = require('node:assert/strict');
const {
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require('node:fs');
const { dirname, join } = require('node:path');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { app, shell, Menu, ipcMain } = require('electron');
const { trackNativePtys } = require('../helpers/native-pty-lifecycle.cjs');
const { verifyAgentPicker } = require('../helpers/agent-picker-layout.cjs');
const { verifyPaneEdges } = require('../helpers/pane-edges.cjs');
const { assertSessionPreservation } = require('../helpers/session-preservation.cjs');
const nativePtys = trackNativePtys();
const nativePty = require('node-pty');
const nativeSpawn = nativePty.spawn;
const trackedSpawn = (...args) => nativePtys.track(nativeSpawn(...args));
nativePty.spawn = trackedSpawn;
const { createRequire } = require('node:module');

const openedFolders = [];
shell.openPath = async (path) => {
  openedFolders.push(path);
  return '';
};
const externalLinks = [];
const rendererErrors = [];
shell.openExternal = async (url) => {
  externalLinks.push(url);
};

const [home, project, reports, mainEntry, reportName] = process.argv.slice(2);
assert.ok(
  home && project && reports && mainEntry && reportName,
  'Run this fixture through npm run test:smoke',
);
// app.asar resolves its own unpacked node-pty module, not the repository copy.
const payloadPty = createRequire(mainEntry)('node-pty');
if (payloadPty !== nativePty) {
  const payloadSpawn = payloadPty.spawn;
  payloadPty.spawn = (...args) => nativePtys.track(payloadSpawn(...args));
}
const fixtureCreatePath = join(home, 'background-created-project');
mkdirSync(fixtureCreatePath);
const handle = ipcMain.handle.bind(ipcMain);
const fixtureBranches = new Set();
const fixturePasteWrites = [];
const capturedDialogThemes = new Set();
const originalFixtureBounds = new WeakMap();
const fixturePathKey = (path) => {
  const canonical = realpathSync(path);
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
};
const nativeFixtureSpawn = nativePty.spawn;
nativePty.spawn = (command, args, options) =>
  nativeFixtureSpawn(command, args, {
    ...options,
    env: {
      ...options.env,
      PA_FIXTURE_WRITE_NEW_HISTORY: fixtureBranches.has(fixturePathKey(options.cwd)) ? '1' : '0',
    },
  });
if (payloadPty !== nativePty) {
  const spawn = payloadPty.spawn;
  payloadPty.spawn = (command, args, options) =>
    spawn(command, args, {
      ...options,
      env: {
        ...options.env,
        PA_FIXTURE_WRITE_NEW_HISTORY: fixtureBranches.has(fixturePathKey(options.cwd)) ? '1' : '0',
      },
    });
}
ipcMain.handle = (channel, listener) =>
  handle(channel, async (event, ...args) => {
    if (
      (channel === 'projects:create' && args[0]?.basePath === fixtureCreatePath) ||
      channel === 'projects:delete'
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    if (channel === 'workspace:repository' && windowUnderTest) {
      const marker = await windowUnderTest.webContents.executeJavaScript(
        'window.__dialogLayoutProbe ?? null',
      );
      if (marker === 'compact') {
        originalFixtureBounds.set(windowUnderTest, windowUnderTest.getBounds());
        windowUnderTest.setContentSize(1000, 600);
      } else if (marker === 'restore' && originalFixtureBounds.has(windowUnderTest)) {
        windowUnderTest.setBounds(originalFixtureBounds.get(windowUnderTest));
        originalFixtureBounds.delete(windowUnderTest);
      }
    }
    if (
      channel === 'pty:write' &&
      typeof args[1] === 'string' &&
      args[1].includes('PA_CLIPBOARD_ONCE_FIXTURE')
    ) {
      fixturePasteWrites.push(args[1]);
      // Record synthetic renderer input without submitting anything to a shell/provider.
      return;
    }
    if (channel === 'pty:write' && args[1] === 'PA_TERMINAL_LINK_FIXTURE') {
      // Synthetic output only: never submit the marker or URLs to a shell/provider.
      windowUnderTest.webContents.send(
        'pty:data',
        args[0],
        '\x1b[2J\x1b[Hhttps://example.invalid/plain\r\n\x1b]8;;https://example.invalid/osc8\x07Terminal OSC link\x1b]8;;\x07\r\n',
      );
      return;
    }
    const result = await listener(event, ...args);
    if (channel === 'projects:create' && args[0]?.branch === 'fixture/two') {
      const revision = (cwd, ref) =>
        execFileSync('git', ['-C', cwd, 'rev-parse', ref], { encoding: 'utf8' }).trim();
      const upstream = join(home, 'upstream');
      assert.equal(args[0].fetchLatestBase, true);
      assert.equal(revision(result.realPath, 'HEAD'), revision(upstream, 'main'));
      assert.equal(revision(project, 'main'), revision(upstream, 'main^'));
    }
    if (channel === 'workspace:repository' && windowUnderTest) {
      const theme = await windowUnderTest.webContents.executeJavaScript(`(() => {
        const dialog = document.querySelector('.new-session-dialog[open]');
        return dialog?.querySelector('input[aria-label="Session Title"]')?.value === 'Refactor authentication' ? document.documentElement.dataset.theme : null;
      })()`);
      const compact = await windowUnderTest.webContents.executeJavaScript(
        'window.__dialogLayoutProbe === "compact"',
      );
      const imageKey = compact ? `${theme}-compact` : theme;
      if (['dark', 'light'].includes(theme) && !capturedDialogThemes.has(imageKey)) {
        capturedDialogThemes.add(imageKey);
        writeFileSync(
          join(reports, `${reportName}-new-session-${imageKey}.png`),
          (await windowUnderTest.capturePage()).toPNG(),
        );
      }
    }
    if (
      channel === 'projects:create' &&
      (args[0]?.branch?.startsWith('fixture/') ||
        (args[0]?.mode === 'folder' && typeof args[0]?.sessionTitle === 'string'))
    )
      fixtureBranches.add(fixturePathKey(result.realPath));
    return result;
  });
const startedAt = Date.now();
const smokeTimeoutMs = 120_000;
let finished = false;
let windowUnderTest;
let initialJavaScriptBytes;

for (const name of ['userData', 'sessionData']) {
  const path = join(home, name);
  mkdirSync(path, { recursive: true });
  app.setPath(name, path);
}
app.setPath('home', home);

async function finish(error, checks = []) {
  if (finished) return;
  finished = true;
  try {
    nativePtys.terminate();
    await nativePtys.drain();
  } catch (shutdownError) {
    error = error
      ? new AggregateError([error, shutdownError], 'Smoke or native shutdown failed')
      : shutdownError;
  }
  const report = {
    success: !error,
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    packaged: reportName === 'packaged-smoke',
    initialJavaScriptBytes,
    durationMs: Date.now() - startedAt,
    checks,
    error: error ? String(error.stack ?? error) : null,
  };
  writeFileSync(join(reports, `${reportName}.json`), JSON.stringify(report, null, 2) + '\n');
  if (error) console.error(error);
  else console.log(`Electron smoke passed: ${checks.join(', ')}`);
  app.exit(error ? 1 : 0);
}

process.on('uncaughtException', (error) => finish(error));
process.on('unhandledRejection', (error) => finish(error));
setTimeout(async () => {
  const error = new Error(`Electron smoke test exceeded ${smokeTimeoutMs / 1000} seconds`);
  if (!windowUnderTest || windowUnderTest.isDestroyed()) return finish(error);
  try {
    const checks = await windowUnderTest.webContents.executeJavaScript(
      'window.__smokeChecks ?? []',
    );
    finish(error, checks);
  } catch (diagnosticError) {
    finish(new AggregateError([error, diagnosticError], error.message));
  }
}, smokeTimeoutMs).unref();

async function checkRenderer(projectPath, createPath) {
  const checks = [];
  window.__smokeChecks = checks;
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
    checks.push(message);
  };
  const deadline = Date.now() + 10_000;
  while (!document.querySelector('#root')?.children.length) {
    if (Date.now() > deadline) throw new Error('React did not render within 10 seconds');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  check(typeof window.api?.git?.diff === 'function', 'preload bridge is available');
  check(
    ['win32', 'darwin', 'linux'].includes(window.api.platform),
    'preload exposes a desktop platform',
  );
  check(typeof window.require === 'undefined', 'renderer has no Node require');
  const projects = await window.api.projects.list();
  const primary = projects.find((item) => item.realPath === projectPath);
  const worktree = projects.find((item) => item.worktree?.parentPath === projectPath);
  const invalidRepository = projects.find((item) => item.dirName === 'C--smoke-invalid-repository');
  check(
    projects.length === 3 && primary && worktree && invalidRepository,
    `provider and worktree data are isolated: ${JSON.stringify(projects.map(({ realPath, worktree }) => ({ realPath, worktree })))}`,
  );
  check(
    invalidRepository.exists &&
      invalidRepository.hidden &&
      invalidRepository.sessionCount === 1 &&
      !invalidRepository.worktree,
    'legacy invalid Git metadata does not block project inventory or reset hidden preferences',
  );
  const legacySessions = await window.api.sessions.listForProject(invalidRepository.id);
  check(
    legacySessions.length === 1 &&
      legacySessions[0].title === 'Isolated legacy session with invalid Git metadata',
    'history from a project with invalid Git metadata remains readable',
  );
  const projectId = primary.id;
  await window.api.agents.setLaunchOptions(
    'claude',
    { approvalMode: 'plan', model: 'sonnet' },
    false,
  );
  await window.api.agents.setLaunchOptions(
    'copilot',
    { approvalMode: 'default', model: 'smoke-copilot-model' },
    false,
  );
  const launchSettings = await window.api.agents.getLaunchSettings();
  check(
    launchSettings.claude.model === 'sonnet' &&
      launchSettings.copilot.model === 'smoke-copilot-model',
    'launch settings persist models independently for each provider',
  );
  let rejectedUnsafeSave = false;
  try {
    await window.api.agents.setLaunchOptions(
      'copilot',
      { approvalMode: 'auto-tools', model: '' },
      false,
    );
  } catch (error) {
    rejectedUnsafeSave = /acknowledge/i.test(String(error));
  }
  check(rejectedUnsafeSave, 'main rejects unacknowledged reduced-approval settings');
  await Promise.all([
    window.api.projects.pin(projectId, true),
    window.api.projects.hide(projectId, true),
  ]);
  const updatedProject = (await window.api.projects.list()).find((item) => item.id === projectId);
  check(
    updatedProject?.pinned && updatedProject.hidden,
    'concurrent pin and hide IPC preserve both settings',
  );
  await Promise.all([
    window.api.projects.pin(projectId, false),
    window.api.projects.hide(projectId, false),
  ]);
  await Promise.all([
    window.api.config.setTheme('light'),
    window.api.config.setConfirmOnCloseTab(false),
    window.api.config.setTerminalMultilineEnter(false),
    window.api.config.setTerminalCopyPaste(false),
  ]);
  const settings = await Promise.all([
    window.api.config.getTheme(),
    window.api.config.getConfirmOnCloseTab(),
    window.api.config.getTerminalMultilineEnter(),
    window.api.config.getTerminalCopyPaste(),
  ]);
  check(JSON.stringify(settings) === '["light",false,false,false]', 'concurrent settings persist');
  await window.api.config.setTheme('dark');

  const diff = await window.api.git.diff(projectPath, 'notes.txt', false);
  check(
    diff.oldContent === 'staged\n' && diff.newContent === 'working\n' && diff.oldLabel === 'index',
    'Git IPC compares index to working tree',
  );
  const files = await window.api.fs.readDir(projectPath);
  check(
    files.some((file) => file.name === 'notes.txt'),
    'filesystem IPC reads the fixture',
  );
  check(!files.some((file) => file.name === '.git'), 'filesystem IPC hides Git metadata');

  let output = '';
  let resolveExit;
  const exited = new Promise((resolve) => {
    resolveExit = resolve;
  });
  const unsubscribeData = window.api.pty.onData((id, data) => {
    if (id === 'smoke-terminal') output += data;
  });
  const unsubscribeExit = window.api.pty.onExit((id, code) => {
    if (id === 'smoke-terminal') resolveExit(code);
  });
  let timer;
  try {
    await window.api.pty.spawn({
      projectId: 'smoke-terminal',
      cwd: projectPath,
      cols: 100,
      rows: 24,
      initialCommand: 'echo PARALLEL_AGENTS_SMOKE_OK && exit',
    });
    const code = await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Native PTY did not exit within 20 seconds')),
          20_000,
        );
      }),
    ]);
    // eslint-disable-next-line no-control-regex -- PTY output contains ANSI escape sequences.
    const plainOutput = output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
    check(
      code === 0 &&
        plainOutput.split(/\r?\n/).some((line) => line.trim() === 'PARALLEL_AGENTS_SMOKE_OK'),
      `native PTY executes and exits successfully (code ${code}, output ${JSON.stringify(plainOutput)})`,
    );
  } finally {
    clearTimeout(timer);
    await window.api.pty.kill('smoke-terminal');
    unsubscribeData();
    unsubscribeExit();
  }

  const uiPtys = new Set();
  let uiOutput = '';
  const unsubscribeUi = window.api.pty.onData((id, data) => {
    uiPtys.add(id);
    uiOutput += data;
  });
  const waitFor = async (predicate, message, timeoutMs = 12_000) => {
    const until = Date.now() + timeoutMs;
    while (!(await predicate())) {
      if (Date.now() > until) throw new Error(typeof message === 'function' ? message() : message);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  try {
    const aboutButton = document.querySelector('.sidebar-about');
    check(aboutButton?.textContent.trim() === 'iAbout', 'original simple About entry is preserved');
    check(
      !aboutButton.querySelector('.about-update-badge'),
      'About entry has no update status badge',
    );
    aboutButton.click();
    await waitFor(
      () => document.querySelector('[role="dialog"][aria-labelledby="about-title"]'),
      'About dialog did not open',
    );
    const about = document.querySelector('.about-dialog');
    await waitFor(
      () => !about.textContent.includes('Loading update status'),
      'About update status did not load',
    );
    check(
      about.textContent.includes('Installed version:') &&
        about.querySelector('[aria-label="Application updates"]'),
      'About displays installed version and application update controls',
    );
    for (const url of [
      'http://www.jelllove.com',
      'https://github.com/jelllove/Parallel-Agents/releases/latest',
    ]) {
      const link = about.querySelector(`a[href="${url}"]`);
      check(Boolean(link), `About provides external link: ${url}`);
      link.click();
    }
    check(!about.querySelector('[role="alert"]'), 'About external links do not produce UI errors');
    about.querySelector('button[aria-label="Close About"]').click();
    await waitFor(() => !document.querySelector('.about-dialog'), 'About did not close');
    await waitFor(
      () =>
        document.querySelector(
          '[data-agent-id="codex"] button[aria-label="New project with Codex CLI"]',
        ),
      'Agent header does not expose a quick New Project button',
    );
    const quickCreate = document.querySelector(
      '[data-agent-id="codex"] button[aria-label="New project with Codex CLI"]',
    );
    await waitFor(() => !quickCreate.disabled, 'Codex quick-create remains disabled');
    quickCreate.click();
    await waitFor(
      () => document.querySelector('.new-session-provider')?.textContent.includes('Codex'),
      'Agent quick-create did not open the Codex project dialog',
    );
    const workspaceButton = (mode) =>
      document.querySelectorAll('.new-session-modes button')[mode === 'folder' ? 0 : 1];
    await waitFor(
      () => workspaceButton('folder') && !workspaceButton('folder').disabled,
      'Workspace mode did not load',
    );
    check(
      document.querySelector('.workflow-launch-settings svg') !== null,
      'launch configuration button displays a settings icon',
    );
    check(
      !document.querySelector('.recent-folders-section input[type="search"]'),
      'recent folders no longer show a search box',
    );
    check(
      workspaceButton('folder').querySelector('svg') &&
        workspaceButton('worktree').textContent.includes('Git Worktree'),
      'workspace isolation uses icon-labeled segmented controls',
    );
    check(
      !document.querySelector('.new-session-dialog input[type="checkbox"]'),
      'automatic title checkbox is absent',
    );
    workspaceButton('worktree').click();
    await waitFor(
      () =>
        workspaceButton('worktree').getAttribute('aria-pressed') === 'true' &&
        !workspaceButton('worktree').disabled,
      'Workspace mode did not finish saving',
    );
    [...document.querySelectorAll('.workflow-dialog button')]
      .find((button) => button.textContent === 'Cancel')
      .click();
    document.querySelector('[data-agent-id="claude"] .agent-quick-create').click();
    await waitFor(
      () =>
        document.querySelector('.new-session-provider')?.textContent.includes('Claude') &&
        workspaceButton('worktree')?.getAttribute('aria-pressed') === 'true' &&
        !workspaceButton('worktree').disabled,
      'Cancelled workspace mode was not restored for a different agent',
    );
    check(
      (await window.api.workspace.getMode()) === 'worktree',
      'workspace mode is saved before creation and shared across agent dialogs',
    );
    workspaceButton('folder').click();
    await waitFor(
      () =>
        workspaceButton('folder').getAttribute('aria-pressed') === 'true' &&
        !workspaceButton('folder').disabled,
      'Workspace mode could not switch back to opening a folder',
    );
    [...document.querySelectorAll('.workflow-dialog button')]
      .find((button) => button.textContent === 'Cancel')
      .click();
    checks.push('agent-specific quick-create opens the existing dialog with the correct provider');
    let refresh;
    await waitFor(() => {
      refresh = [...document.querySelectorAll('button')].find((button) =>
        /refresh projects/i.test(
          `${button.getAttribute('aria-label') ?? ''} ${button.getAttribute('title') ?? ''} ${button.textContent ?? ''}`,
        ),
      );
      return refresh && !refresh.disabled;
    }, 'The inventory refresh action is unavailable');
    refresh.click();
    await waitFor(
      () =>
        document.querySelector('.project-item') &&
        document.querySelector('.agent-group-header[title="Claude Code"]:not(.unavailable)'),
      'The isolated project and CLI did not appear',
    );
    check(
      !document.querySelector('.agents-banner-region, .agents-banner'),
      'the global CLI availability banner is absent',
    );
    check(
      document.querySelector('.agent-group-toggle[aria-expanded]'),
      'project agent groups have keyboard-accessible controls',
    );
    check(!document.querySelector('.section-sessions'), 'there is no separate sessions panel');
    check(
      document.querySelectorAll('.project-item').length === 1,
      'worktree is grouped under its project',
    );
    document.querySelector('.project-open').click();
    await waitFor(
      () => document.querySelectorAll('.project-sessions .session-open').length === 2,
      'Both main and worktree sessions did not appear inline',
    );
    const sessionTitles = () =>
      [...document.querySelectorAll('.project-sessions .session-item .list-item-title')].map(
        (item) => item.textContent,
      );
    check(
      sessionTitles().join('|') === 'Isolated smoke fixture|Isolated worktree session',
      'sessions default to oldest-created first',
    );
    const moveHandle = (title) =>
      document.querySelector(`button[aria-label="Move session ${title}"]`);
    await waitFor(
      () =>
        moveHandle('Isolated worktree session') &&
        !moveHandle('Isolated worktree session').disabled,
      'Session ordering did not hydrate',
    );
    moveHandle('Isolated worktree session').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
    );
    await waitFor(
      () => sessionTitles()[0] === 'Isolated worktree session',
      'Keyboard session move did not persist',
    );
    moveHandle('Isolated worktree session').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
    );
    await waitFor(
      () => sessionTitles()[0] === 'Isolated smoke fixture',
      'Keyboard session move down failed',
    );
    checks.push('manual session movement persists without changing terminal selection');
    check(
      !document.querySelector('.tab-bar .tab') && uiPtys.size === 0,
      'project-name click selects and expands history without launching a session',
    );
    check(
      document.querySelector('.session-branch')?.textContent === 'feature/sidebar',
      'worktree session displays its branch',
    );
    check(
      [...document.querySelectorAll('.agent-group-icon')].every((icon) => {
        const rect = icon.getBoundingClientRect();
        return rect.width === 14 && rect.height === 14;
      }),
      'all sidebar Agent icons including Codex use the same 14px box',
    );
    check(
      document.querySelector('.project-item').getBoundingClientRect().height === 30 &&
        parseFloat(
          window.getComputedStyle(document.querySelector('.project-sessions')).marginBottom,
        ) === 4,
      'project rows and spacing between project groups are compact',
    );
    check(
      [...document.querySelectorAll('.project-sessions .session-item')].every(
        (row) => row.getBoundingClientRect().height <= 52,
      ),
      'two-line session rows retain compact spacing',
    );
    check(
      [...document.querySelectorAll('.project-sessions .session-item')].every((row) => {
        const icon = row.querySelector('.session-activity-icon');
        return (
          icon?.classList.contains('not-open') &&
          icon.textContent.trim() === '○' &&
          icon.getAttribute('aria-label') === 'Not open in this window' &&
          getComputedStyle(icon.querySelector('.session-activity-glyph')).animationName === 'none'
        );
      }),
      'unopened history uses a static accessible hollow circle rather than unknown activity',
    );
    const baseSession = [...document.querySelectorAll('.session-open')].find((button) =>
      button.textContent.includes('Isolated smoke fixture'),
    );
    baseSession.click();
    await waitFor(() => uiOutput.includes('SMOKE_AGENT'), 'The initial inert CLI command was lost');
    await waitFor(
      () =>
        uiOutput.includes(
          'SMOKE_AGENT_ARGS --resume smoke-session --permission-mode plan --model sonnet',
        ),
      'The selected provider mode/model did not reach the actual inert CLI argv',
    );
    checks.push(
      'existing project session receives exact provider-specific mode and model arguments',
    );
    checks.push('the initial CLI command reaches the mounted terminal');
    check(
      [...document.querySelectorAll('.session-item')]
        .find(
          (row) =>
            row.querySelector('.list-item-title')?.textContent === 'Isolated worktree session',
        )
        ?.querySelector('.session-activity-icon')
        .classList.contains('not-open'),
      'opening one session leaves the other history marked not open',
    );
    await waitFor(
      () =>
        document.querySelector('.session-item.active .session-activity-icon')?.textContent === '✅',
      'Synthetic Claude hooks did not update the session completion icon',
    );
    check(
      document
        .querySelector('.session-item.active .session-activity-icon')
        .title.includes('Current turn finished'),
      'hook completion is distinct from CLI process exit',
    );
    const activityRow = () =>
      [...document.querySelectorAll('.session-item')].find(
        (row) => row.querySelector('.list-item-title')?.textContent === 'Isolated smoke fixture',
      );
    const activityIcon = () => activityRow().querySelector('.session-activity-icon');
    const glyphAnimation = () =>
      getComputedStyle(activityIcon().querySelector('.session-activity-glyph')).animationName;
    await waitFor(
      () => activityIcon().classList.contains('needs-attention'),
      'Completion attention was not armed',
    );
    check(
      glyphAnimation() === 'activity-complete',
      `unacknowledged completion gently pulses even on the active session (animation=${glyphAnimation()}, reducedMotion=${window.matchMedia('(prefers-reduced-motion: reduce)').matches})`,
    );
    activityIcon().click();
    await waitFor(
      () => !activityIcon().classList.contains('needs-attention'),
      'Completion acknowledgement did not settle',
    );
    check(
      activityIcon().textContent === '✅' && glyphAnimation() === 'none',
      'acknowledgement leaves completion visible but stops its animation',
    );
    const activityPty = [...uiPtys].find(
      (id) => id.includes('smoke-session') && id.endsWith('::agent'),
    );
    // Click real plain-text and OSC 8 links in the mounted xterm, with the OS opener replaced
    // by the main-process recorder. Neither route may call window.open/about:blank.
    await window.api.pty.write(activityPty, 'PA_TERMINAL_LINK_FIXTURE');
    const terminalElement = document.querySelector(
      '.terminal-tab-panel.active .terminal-agent-pane .xterm',
    );
    const screen = terminalElement.querySelector('.xterm-screen');
    const viewport = terminalElement.querySelector('.xterm-viewport');
    const lastColumnFits = () =>
      viewport.clientWidth > 0 &&
      screen.getBoundingClientRect().right - viewport.getBoundingClientRect().left <=
        viewport.clientWidth + 1; // Allow fractional CSS-pixel rounding, not a clipped cell.
    const rowGeometry = () => [...terminalElement.querySelectorAll('.xterm-rows > div')];
    await waitFor(
      () =>
        rowGeometry().some((row) =>
          row.textContent.replace(/\s/g, ' ').includes('Terminal OSC link'),
        ),
      () =>
        `Terminal link output was not rendered: ${JSON.stringify({ activityPty, output: uiOutput.slice(-500), rows: rowGeometry().map((row) => row.textContent) })}`,
    );
    check(lastColumnFits(), 'the rightmost chat column fits before the terminal scrollbar');
    const linkRow = rowGeometry().find(
      (row) => row.textContent.trim() === 'https://example.invalid/plain',
    );
    const cell = linkRow.getBoundingClientRect();
    for (const index of [
      rowGeometry().indexOf(linkRow),
      rowGeometry().findIndex((row) =>
        row.textContent.replace(/\s/g, ' ').includes('Terminal OSC link'),
      ),
    ]) {
      const target = rowGeometry()[index].getBoundingClientRect();
      const coordinates = {
        clientX: cell.left + 5,
        clientY: target.top + target.height / 2,
        bubbles: true,
        cancelable: true,
      };
      screen.dispatchEvent(new MouseEvent('mousemove', coordinates));
      await waitFor(
        () => screen.classList.contains('xterm-cursor-pointer'),
        'Terminal web link did not become clickable',
      );
      screen.dispatchEvent(new MouseEvent('mousedown', { ...coordinates, button: 0, buttons: 1 }));
      screen.dispatchEvent(new MouseEvent('mouseup', { ...coordinates, button: 0, buttons: 0 }));
      screen.dispatchEvent(new MouseEvent('mouseleave', coordinates));
    }
    await window.api.activity.snapshot();
    checks.push('real plain-text and OSC 8 terminal clicks route their actual web URL through IPC');
    const pasteTextarea =
      document.querySelector(
        '.terminal-tab-panel.active .terminal-agent-pane .xterm-helper-textarea',
      ) ?? document.querySelector('.terminal-tab-panel.active .xterm-helper-textarea');
    check(Boolean(pasteTextarea), 'active terminal exposes its native paste input');
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { readText: async () => 'PA_CLIPBOARD_ONCE_FIXTURE' },
      });
      const platform = window.api.platform;
      const pasteKey = new KeyboardEvent('keydown', {
        key: 'v',
        keyCode: 86,
        which: 86,
        ctrlKey: platform !== 'darwin',
        metaKey: platform === 'darwin',
        shiftKey: platform === 'linux',
        bubbles: true,
        cancelable: true,
      });
      pasteTextarea.dispatchEvent(pasteKey);
      check(pasteKey.defaultPrevented, 'custom paste shortcut cancels Chromium default paste');
      // A failure to cancel the native default would emit this second xterm paste path.
      if (!pasteKey.defaultPrevented) {
        const data = new DataTransfer();
        data.setData('text/plain', 'PA_CLIPBOARD_ONCE_FIXTURE');
        pasteTextarea.dispatchEvent(
          new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true }),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      await window.api.activity.snapshot();
      checks.push('keyboard paste uses one xterm input path without duplicate default paste');
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
      else delete navigator.clipboard;
    }
    const emitActivity = async (event, state) => {
      const previousRevision = (await window.api.activity.snapshot()).revision;
      await window.api.pty.write(
        activityPty,
        `claude --resume smoke-session --activity-event ${event}\r`,
      );
      await waitFor(
        async () =>
          (await window.api.activity.snapshot()).revision > previousRevision &&
          activityIcon().classList.contains(state),
        `Synthetic ${state} state did not settle`,
      );
    };
    await emitActivity('Stop', 'completed');
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    check(
      !activityIcon().classList.contains('needs-attention'),
      'repeated Stop does not re-arm acknowledged completion',
    );
    await emitActivity('UserPromptSubmit', 'running');
    check(
      glyphAnimation() === 'activity-run' &&
        getComputedStyle(activityIcon().querySelector('.session-activity-glyph')).fontSize ===
          '18px',
      'running icon is enlarged and bobs continuously',
    );
    await emitActivity('PermissionRequest', 'waiting');
    check(glyphAnimation() === 'activity-wait', 'waiting icon uses a gentle attention wiggle');
    await emitActivity('Stop', 'completed');
    await waitFor(
      () => activityIcon().classList.contains('needs-attention'),
      'New turn completion did not re-arm attention',
    );
    activityRow().querySelector('.session-open').click();
    await waitFor(
      () => !activityIcon().classList.contains('needs-attention'),
      'Session title click did not acknowledge completion',
    );
    check(
      glyphAnimation() === 'none',
      'session title acknowledges completion without clearing the checkmark',
    );
    const originalTerminal = document.querySelector('.xterm');
    const originalTabCount = document.querySelectorAll('.terminal-tab').length;
    const originalPtys = [...uiPtys].sort().join(',');
    const header = (id) => document.querySelector(`[data-agent-id="${id}"] .agent-group-header`);
    const groupOrder = () =>
      [...document.querySelectorAll('[data-agent-id]')].map((group) => group.dataset.agentId);
    const settleSidebar = async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
      await waitFor(
        () => !header('claude').querySelector('.sidebar-pin').disabled,
        'Sidebar order did not finish saving',
      );
    };
    const dragSidebar = async (from, to) => {
      const dataTransfer = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
      to.dispatchEvent(
        new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }),
      );
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
      to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
      await settleSidebar();
    };
    await settleSidebar();
    await dragSidebar(header('gemini'), header('copilot'));
    await waitFor(() => groupOrder()[0] === 'gemini', 'Dragging agent groups did not reorder them');
    header('claude').querySelector('.sidebar-pin').click();
    await waitFor(
      () => groupOrder()[0] === 'claude',
      'Agent Pin did not move the group to the top',
    );
    await settleSidebar();
    header('copilot').querySelector('.sidebar-pin').click();
    await settleSidebar();
    await dragSidebar(header('claude'), header('copilot'));
    await waitFor(
      () => groupOrder()[0] === 'claude',
      'Pinned agent groups cannot be manually reordered',
    );
    const pinnedOrder = groupOrder().join(',');
    await dragSidebar(header('gemini'), header('claude'));
    check(
      groupOrder().join(',') === pinnedOrder,
      'agent dragging cannot cross the pinned boundary',
    );
    const savedAgentLayout = await window.api.config.getAgentLayout();
    check(
      savedAgentLayout.agentOrder[0] === 'claude' &&
        savedAgentLayout.pinnedAgents.includes('claude') &&
        savedAgentLayout.pinnedAgents.includes('copilot'),
      'agent pins and manual ordering cross IPC and persist',
    );
    const separator = projectPath.includes('\\') ? '\\' : '/';
    for (const name of ['sidebar-order-one', 'sidebar-order-two']) {
      const path = `${projectPath}${separator}${name}`;
      await window.api.fs.createDir(path);
      await window.api.projects.create({
        agent: 'claude',
        mode: 'folder',
        basePath: path,
        sessionTitle: 'Sidebar fixture',
      });
    }
    document.querySelector('button[aria-label="Refresh projects and agents"]').click();
    const projectRow = (name) =>
      [...document.querySelectorAll('[data-agent-id="claude"] .project-item')].find(
        (item) => item.querySelector('.list-item-title').textContent === name,
      );
    await waitFor(() => projectRow('sidebar-order-two'), 'New fixture projects did not appear');
    check(
      projectRow('sidebar-order-two').querySelector(':scope > .sidebar-pin') !== null,
      'project pin stays beside the compact name/path column',
    );
    for (const name of ['sidebar-order-one', 'sidebar-order-two']) {
      projectRow(name).querySelector('.sidebar-pin').click();
      await waitFor(
        () =>
          projectRow(name).querySelector('.sidebar-pin').getAttribute('aria-pressed') === 'true',
        'Project Pin did not save',
      );
      await settleSidebar();
    }
    const projectNames = () =>
      [...document.querySelectorAll('[data-agent-id="claude"] .project-item .list-item-title')].map(
        (item) => item.textContent,
      );
    await dragSidebar(projectRow('sidebar-order-two'), projectRow('sidebar-order-one'));
    await waitFor(
      () => projectNames()[0] === 'sidebar-order-two',
      'Pinned projects did not reorder',
    );
    const persistedProjects = (await window.api.projects.list()).filter(
      (item) => item.agent === 'claude',
    );
    check(
      persistedProjects[0].displayName === 'sidebar-order-two' &&
        persistedProjects[0].pinned &&
        persistedProjects[1].pinned,
      'project pins and manual ordering persist within their agent',
    );
    check(
      document.querySelector('.xterm') === originalTerminal &&
        document.querySelectorAll('.terminal-tab').length === originalTabCount &&
        [...uiPtys].sort().join(',') === originalPtys,
      'sidebar quick actions and ordering do not open projects or recreate running terminals',
    );
    for (const item of persistedProjects) {
      if (['sidebar-order-one', 'sidebar-order-two'].includes(item.displayName)) {
        await window.api.projects.delete(item.id);
      }
    }
    for (const agent of ['claude', 'copilot']) {
      header(agent).querySelector('.sidebar-pin').click();
      await settleSidebar();
    }
    for (const agent of ['antigravity', 'aider', 'gemini', 'claude', 'codex', 'copilot']) {
      const first = groupOrder()[0];
      if (agent !== first) await dragSidebar(header(agent), header(first));
    }
    document.querySelector('button[aria-label="Refresh projects and agents"]').click();
    await waitFor(
      () => document.querySelectorAll('.project-item').length === 1,
      'Sidebar arrangement fixtures were not removed',
    );
    const beforeLayout = await window.api.config.getLayout();
    const togglePane = async (label, isHidden) => {
      const control = document.querySelector(`button[aria-label="${label}"]`);
      await waitFor(() => !control.disabled, `${label} control is unavailable`);
      control.click();
      await waitFor(isHidden, `${label} did not update pane visibility`);
      await waitFor(() => !control.disabled, `${label} did not persist pane visibility`);
    };
    const projectPane = () => document.querySelector('.workspace-pane[data-pane="sidebar"]');
    const filesPane = () => document.querySelector('.workspace-pane[data-pane="right"]');
    const codingPane = () => document.querySelector('.workspace-pane[data-pane="middle"]');
    await togglePane('Toggle project sidebar', () => projectPane().hidden);
    check(
      !filesPane().hidden && codingPane().getBoundingClientRect().width > 200,
      'project sidebar hides independently while coding remains visible',
    );
    await togglePane('Toggle project sidebar', () => !projectPane().hidden);
    await togglePane('Toggle files and Git sidebar', () => filesPane().hidden);
    check(!projectPane().hidden, 'files and Git sidebar hides independently');
    await togglePane('Toggle files and Git sidebar', () => !filesPane().hidden);
    await togglePane('Focus coding', () => filesPane().hidden && projectPane().hidden);
    await waitFor(
      () =>
        codingPane().getBoundingClientRect().width >=
        document.querySelector('.app-body').getBoundingClientRect().width - 8,
      'focused terminal did not fill the coding workspace',
    );
    check(
      document.querySelector('.xterm') === originalTerminal,
      'focus coding preserves the mounted terminal rather than recreating it',
    );
    check(
      document.querySelector('button[aria-label="Focus coding"]') !== null,
      'restore controls remain accessible with both sidebars hidden',
    );
    const focusedLayout = await window.api.config.getLayout();
    check(
      focusedLayout.hiddenPanes.includes('sidebar') && focusedLayout.hiddenPanes.includes('right'),
      'focus mode persists sidebar visibility',
    );
    await togglePane('Focus coding', () => !filesPane().hidden && !projectPane().hidden);
    await waitFor(lastColumnFits, 'Restoring sidebars clipped the rightmost chat column');
    const afterLayout = await window.api.config.getLayout();
    check(
      afterLayout.sizes.every((size, index) => Math.abs(size - beforeLayout.sizes[index]) < 0.1),
      'restoring sidebars retains the original expanded widths',
    );
    check(
      document.querySelector('.xterm') === originalTerminal &&
        document.querySelectorAll('.terminal-tab').length === originalTabCount &&
        [...uiPtys].sort().join(',') === originalPtys,
      'sidebar toggles keep session tabs and PTY identities unchanged',
    );
    check(
      (await window.api.workspace.getRecentFolders()).includes(projectPath),
      'opening an existing project persists its folder history',
    );
    const openNewDialog = async () => {
      const newProject = [...document.querySelectorAll('button')].find((button) =>
        button.textContent.includes('New Project'),
      );
      newProject.click();
      await waitFor(
        () =>
          document.querySelector('.agent-picker button[aria-label="New project with Claude Code"]'),
        'New Project agent picker unavailable',
      );
      const pickerRows = [...document.querySelectorAll('.agent-picker-row')];
      check(
        pickerRows.every(
          (row) =>
            [...row.querySelectorAll('button')]
              .map((button) => button.textContent.trim())
              .join('|') === 'New|Options',
        ),
        'every agent picker row exposes explicit New and Options buttons',
      );
      const picker = document.querySelector('.agent-picker');
      const bounds = picker.getBoundingClientRect();
      check(
        bounds.width >= 500 &&
          bounds.left >= 8 &&
          bounds.right <= window.innerWidth - 8 &&
          bounds.top >= 8 &&
          bounds.bottom <= window.innerHeight - 8,
        'wide measured agent picker stays inside the viewport',
      );
      check(
        pickerRows.slice(1).every((row) => {
          const width = parseFloat(getComputedStyle(row).borderTopWidth);
          return width > 0 && width <= 1;
        }) && getComputedStyle(pickerRows[0]).borderTopWidth === '0px',
        'agent picker uses dividers only between rows',
      );
      check(
        pickerRows.every((row) => {
          const name = row.querySelector('.agent-picker-name');
          const path = row.querySelector('.agent-picker-sub');
          const actions = row.querySelector('.agent-picker-actions');
          return (
            getComputedStyle(name).whiteSpace === 'normal' &&
            getComputedStyle(path).overflowWrap === 'anywhere' &&
            path.scrollWidth <= path.clientWidth &&
            actions.getBoundingClientRect().left >= name.getBoundingClientRect().right
          );
        }),
        'agent names and executable paths wrap without overlapping New and Options',
      );
      document
        .querySelector('.agent-picker button[aria-label="New project with Claude Code"]')
        .click();
      await waitFor(
        () => document.querySelector('dialog[open] .recent-folder-trigger:not(:disabled)'),
        'Recent folder dropdown did not appear',
      );
      check(
        !document.querySelector('dialog[open] .recent-folder-menu'),
        'recent folders start as a collapsed dropdown',
      );
    };
    await openNewDialog();
    document
      .querySelector('button[aria-label="Configure Claude Code approval mode and model"]')
      .click();
    await waitFor(
      () =>
        document.querySelector('.agent-launch-dialog[open] input[aria-label="Model ID"]')?.value ===
        'sonnet',
      'Agent launch options did not load in the actual dialog',
    );
    const launchDialog = document.querySelector('.agent-launch-dialog[open]');
    check(
      launchDialog.querySelector('select[aria-label="Approval mode"]').value === 'plan',
      'launch dialog shows Claude mode and model without mixing Copilot settings',
    );
    [...launchDialog.querySelectorAll('button')]
      .find((button) => button.textContent === 'Cancel')
      .click();
    await waitFor(
      () => !document.querySelector('.agent-launch-dialog[open]'),
      'Launch options dialog did not close',
    );
    document.querySelector('dialog[open] .recent-folder-trigger').click();
    await waitFor(
      () => document.querySelector('dialog[open] .recent-folder-menu'),
      'Recent dropdown did not expand',
    );
    const recent = [...document.querySelectorAll('.recent-folder')].find(
      (button) => button.title === projectPath,
    );
    check(Boolean(recent), 'Create/Open dialog displays the previously opened folder');
    await waitFor(
      () =>
        [...document.querySelectorAll('.recent-folder img')].every(
          (image) => image.complete && image.naturalWidth > 0,
        ),
      'Recent folder icons did not load from local assets',
    );
    check(
      document.querySelectorAll('.recent-folder img').length ===
        document.querySelectorAll('.recent-folder').length,
      'every recent folder has a local folder icon',
    );
    recent.click();
    await waitFor(
      () =>
        document.querySelector('dialog[open] .recent-folder-trigger .recent-folder-path')
          ?.textContent === projectPath,
      'recent folder selection did not update the project path',
    );
    check(
      document.querySelector('dialog[open] .recent-folder-trigger .recent-folder-path')
        ?.textContent === projectPath,
      'recent folder selection fills the existing project path',
    );
    workspaceButton('worktree').click();
    await waitFor(
      () =>
        document.querySelector('.new-session-worktree-details') &&
        !document.querySelector('select[aria-label="Base Branch"]').disabled,
      'Reference dialog worktree details unavailable',
    );
    const dialogTitle = document.querySelector('input[aria-label="Session Title"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(
      dialogTitle,
      'Refactor authentication',
    );
    dialogTitle.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    const originalDialogTheme = document.documentElement.dataset.theme;
    try {
      for (const theme of ['dark', 'light']) {
        document.documentElement.dataset.theme = theme;
        await new Promise((resolve) => window.requestAnimationFrame(resolve));
        const card = document.querySelector('.new-session-dialog');
        const color = getComputedStyle(card).backgroundColor;
        check(
          color === (theme === 'dark' ? 'rgb(22, 24, 27)' : 'rgb(255, 255, 255)'),
          `${theme} creation card follows supplied palette`,
        );
        const footer = card.querySelector('footer').getBoundingClientRect();
        check(
          footer.bottom <= window.innerHeight && footer.top >= 0,
          `${theme} creation footer stays within the window`,
        );
        // Existing read-only IPC lets the isolated harness capture the current theme.
        await window.api.workspace.repository(projectPath);
      }
      document.documentElement.style.setProperty('--app-font-size', '24px');
      window.__dialogLayoutProbe = 'compact';
      await window.api.workspace.repository(projectPath);
      await waitFor(
        () =>
          window.innerWidth <= 1000 + Math.ceil(window.devicePixelRatio) &&
          window.innerHeight <= 600 + Math.ceil(window.devicePixelRatio),
        () =>
          `Compact creation fixture did not resize: ${window.innerWidth}x${window.innerHeight}, DPR=${window.devicePixelRatio}`,
      );
      const compactCard = document.querySelector('.new-session-dialog');
      const body = compactCard.querySelector('.new-session-body');
      const footer = compactCard.querySelector('footer').getBoundingClientRect();
      const launch = compactCard.querySelector('button[type="submit"]').getBoundingClientRect();
      check(
        footer.bottom <= window.innerHeight &&
          launch.right <= compactCard.getBoundingClientRect().right &&
          body.clientHeight < body.scrollHeight,
        'creation body scrolls and footer remains visible at minimum window and maximum app font',
      );
    } finally {
      document.documentElement.style.removeProperty('--app-font-size');
      window.__dialogLayoutProbe = 'restore';
      await window.api.workspace.repository(projectPath);
      delete window.__dialogLayoutProbe;
      document.documentElement.dataset.theme = originalDialogTheme;
    }
    workspaceButton('folder').click();
    await waitFor(
      () => !workspaceButton('folder').disabled,
      'Folder mode did not settle after design checks',
    );
    const cancelNew = () =>
      [...document.querySelectorAll('dialog[open] button')]
        .find((button) => button.textContent === 'Cancel')
        .click();
    cancelNew();
    let resumed = '';
    const offResume = window.api.pty.onData((id, data) => {
      if (id === 'smoke-resume-options') resumed += data;
    });
    try {
      await window.api.pty.spawn({
        projectId: 'smoke-resume-options',
        cwd: projectPath,
        cols: 100,
        rows: 24,
        initialCommand: 'claude --resume smoke-session',
      });
      await waitFor(
        () =>
          resumed.includes(
            'SMOKE_AGENT_ARGS --resume smoke-session --permission-mode plan --model sonnet',
          ),
        'Resume command lost its session ID or provider launch settings',
      );
      checks.push('resumed agent receives the same mode/model while preserving its session ID');
    } finally {
      offResume();
      await window.api.pty.kill('smoke-resume-options');
    }
    let started = '';
    const offStart = window.api.pty.onData((id, data) => {
      if (id === 'smoke-start-options') started += data;
    });
    try {
      await window.api.pty.spawn({
        projectId: 'smoke-start-options',
        cwd: projectPath,
        cols: 100,
        rows: 24,
        initialCommand: 'claude',
      });
      await waitFor(
        () => started.includes('SMOKE_AGENT_ARGS --permission-mode plan --model sonnet'),
        'New agent command did not receive its configured mode/model',
      );
      checks.push('new agent launches receive exact provider-specific mode and model arguments');
    } finally {
      offStart();
      await window.api.pty.kill('smoke-start-options');
    }
    await openNewDialog();
    document.querySelector('dialog[open] .recent-folder-trigger').click();
    await waitFor(
      () => document.querySelector('.recent-folder-menu'),
      'Reopened history dropdown did not expand',
    );
    check(
      [...document.querySelectorAll('.recent-folder')].some(
        (button) => button.title === projectPath,
      ),
      'folder history survives closing and reopening the Create/Open dialog',
    );
    cancelNew();
    await waitFor(
      () => document.querySelectorAll('.git-row[title="notes.txt"]').length === 2,
      'Git panel did not show the fixture changes',
    );
    const rows = document.querySelectorAll('.git-row[title="notes.txt"]');
    rows[rows.length - 1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    let text = '';
    await waitFor(
      () => {
        text = document.querySelector('.monaco-diff-editor')?.textContent ?? '';
        return text.includes('staged') || text.includes('working');
      },
      () => `Offline diff revisions did not render; observed ${JSON.stringify(text.slice(0, 200))}`,
      25_000,
    );
    check(
      text.includes('staged') || text.includes('working'),
      'offline diff opens with a fixture revision rendered',
    );
    document.querySelector('.diff-close').click();
    await waitFor(() => !document.querySelector('.diff-backdrop'), 'Diff close did not settle');
    for (let reopen = 0; reopen < 3; reopen++) {
      const changed = document.querySelectorAll('.git-row[title="notes.txt"]');
      changed[changed.length - 1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await waitFor(
        () => document.querySelector('.monaco-diff-editor')?.textContent.includes('working'),
        'Reopened diff did not render',
      );
      document.querySelector('.diff-close').click();
      await waitFor(
        () => !document.querySelector('.diff-backdrop'),
        'Repeated diff close did not settle',
      );
    }
    checks.push('repeated offline diff mount and teardown keeps the renderer responsive');
    const worktreeSession = [...document.querySelectorAll('.session-open')].find((button) =>
      button.textContent.includes('Isolated worktree session'),
    );
    worktreeSession.click();
    await waitFor(
      () => [...uiPtys].some((id) => id.includes('worktree-session')),
      'Worktree session did not start its own terminal',
    );
    const worktreePty = [...uiPtys].find(
      (id) => id.includes('worktree-session') && id.endsWith('::agent'),
    );
    check(
      Boolean(worktreePty),
      'worktree session retains its original project and session identity',
    );
    uiOutput = '';
    await window.api.pty.write(worktreePty, window.api.platform === 'win32' ? 'cd\r' : 'pwd\r');
    await waitFor(
      () => uiOutput.replaceAll('\\', '/').includes(worktree.realPath.replaceAll('\\', '/')),
      'Resumed worktree terminal did not use the worktree directory',
    );
    checks.push('inline worktree session resumes in its own working directory');
    check(
      !document.querySelector('.project-text .list-item-sub') &&
        document.querySelector('.project-caret svg'),
      'project row uses a line folder icon and a single-line name',
    );
    let activeSession = document.querySelector('.project-sessions .session-item.active');
    check(
      activeSession.querySelector('.session-marker').textContent.trim() === '▶',
      'active inline session displays an arrow',
    );
    const baseTab = [...document.querySelectorAll('.tab-bar .tab')].find((tab) =>
      tab.textContent.includes('Isolated smoke fixture'),
    );
    baseTab.click();
    await waitFor(
      () =>
        document
          .querySelector('.session-item.active')
          ?.textContent.includes('Isolated smoke fixture'),
      'Tab switching did not update inline selection',
    );
    const worktreeTab = [...document.querySelectorAll('.tab-bar .tab')].find((tab) =>
      tab.textContent.includes('Isolated worktree session'),
    );
    worktreeTab.click();
    await waitFor(
      () =>
        document
          .querySelector('.session-item.active')
          ?.textContent.includes('Isolated worktree session'),
      'Worktree tab did not restore selection',
    );
    activeSession = document.querySelector('.project-sessions .session-item.active');
    check(
      !activityRow().classList.contains('active') &&
        !activityIcon().classList.contains('not-open') &&
        !activeSession.querySelector('.session-activity-icon').classList.contains('not-open'),
      'inactive linked tabs retain activity icons instead of appearing unopened',
    );
    checks.push('inline session arrow and highlight follow terminal tab switching');
    const captured = window.__getOpenTabs();
    check(
      captured.some(
        (tab) =>
          tab.projectId === worktree.id && tab.sessionId === 'worktree-session' && tab.active,
      ) &&
        captured.some(
          (tab) => tab.projectId === projectId && tab.sessionId === 'smoke-session' && !tab.active,
        ),
      'shutdown snapshot preserves the active worktree and exact inactive session',
    );
    check(
      (await window.api.window.takeStartupTabs()).length === 0,
      'startup IPC never replays a consumed snapshot',
    );
    const folderAction = async (element, label, folder) => {
      element.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          clientX: window.innerWidth - 2,
          clientY: window.innerHeight - 2,
        }),
      );
      await waitFor(() => document.querySelector('.folder-menu'), 'Folder menu unavailable');
      const menu = document.querySelector('.folder-menu');
      const bounds = menu.getBoundingClientRect();
      if (
        bounds.right > window.innerWidth ||
        bounds.bottom > window.innerHeight ||
        menu.querySelector('.folder-menu-path').textContent !== folder
      )
        throw new Error('Folder menu clipped or opened for the wrong checkout');
      const action = [...menu.querySelectorAll('button')].find(
        (button) => button.textContent === label,
      );
      if (!action || action.disabled) throw new Error(`Missing folder action: ${label}`);
      action.click();
      await waitFor(() => !document.querySelector('.folder-menu'), 'Folder menu did not close');
    };
    const copiedPaths = [];
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => copiedPaths.push(text) },
      });
      await folderAction(baseTab, 'Copy Folder Path', projectPath);
      await folderAction(activeSession, 'Open Folder', worktree.realPath);
      await folderAction(
        document.querySelector('.explorer-header'),
        'Copy Folder Name',
        worktree.realPath,
      );
      const note = () =>
        [...document.querySelectorAll('.explorer .tree-node.file')].find(
          (item) => item.title.endsWith('notes.txt') && item.title.startsWith(worktree.realPath),
        );
      await waitFor(note, 'Explorer worktree fixture file unavailable');
      const file = note();
      await folderAction(file, 'Copy File Path', worktree.realPath);
      check(
        copiedPaths[0] === projectPath &&
          copiedPaths[1] === 'feature-checkout' &&
          copiedPaths[2] === file.title &&
          worktreeTab.classList.contains('active'),
        'tab, session and Explorer folder actions use the right checkout without switching tabs',
      );
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
      else delete navigator.clipboard;
    }
    const originalTheme = document.documentElement.dataset.theme;
    try {
      for (const [theme, background] of [
        ['dark', 'rgb(98, 77, 22)'],
        ['light', 'rgb(255, 241, 168)'],
      ]) {
        document.documentElement.dataset.theme = theme;
        await waitFor(
          () => window.getComputedStyle(activeSession).backgroundColor === background,
          `${theme} yellow session selection did not settle`,
        );
        const style = window.getComputedStyle(activeSession);
        check(
          style.backgroundColor === background && style.borderLeftWidth === '0px',
          `${theme} active session uses visible yellow selection without changing project borders`,
        );
        check(
          window.getComputedStyle(document.querySelector('.project-sessions')).borderLeftWidth ===
            '0px',
          `${theme} sidebar has no vertical tree rule`,
        );
        const headerStyle = window.getComputedStyle(document.querySelector('.agent-group-header'));
        check(
          headerStyle.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            headerStyle.backgroundColor !==
              window.getComputedStyle(document.querySelector('.project-tree')).backgroundColor &&
            parseFloat(headerStyle.borderRadius) >= 4,
          `${theme} Agent header is a distinct background block`,
        );
      }
    } finally {
      document.documentElement.dataset.theme = originalTheme;
    }
    const sidebar = document.querySelector('.sidebar');
    const projectTitle = document.querySelector('.project-open .list-item-title');
    const sessionTitle = activeSession.querySelector('.list-item-title');
    const originalWidth = sidebar.style.width;
    const originalProjectTitle = projectTitle.textContent;
    const originalSessionTitle = sessionTitle.textContent;
    const longTitle =
      'A long project and session title that needs responsive truncation without overlapping actions';
    try {
      projectTitle.textContent = longTitle;
      sessionTitle.textContent = longTitle;
      let narrowTitleWidth;
      for (const width of [240, 480]) {
        sidebar.style.width = `${width}px`;
        const titleRect = sessionTitle.getBoundingClientRect();
        const rename = activeSession.querySelector('.session-rename');
        const remove = activeSession.querySelector('.session-delete');
        const renameRect = rename.getBoundingClientRect();
        check(
          titleRect.right <= renameRect.left &&
            renameRect.right <= remove.getBoundingClientRect().left &&
            remove.getBoundingClientRect().right <= sidebar.getBoundingClientRect().right,
          `session title and action buttons do not overlap at ${width}px`,
        );
        check(
          window.getComputedStyle(sessionTitle).textOverflow === 'ellipsis' &&
            window.getComputedStyle(projectTitle).textOverflow === 'ellipsis' &&
            projectTitle.scrollWidth > projectTitle.clientWidth,
          `long project and session names use ellipsis at ${width}px`,
        );
        rename.focus();
        check(
          window.getComputedStyle(rename).opacity === '1',
          'rename action remains visible on keyboard focus',
        );
        rename.blur();
        if (width === 240) narrowTitleWidth = titleRect.width;
        else
          check(
            titleRect.width > narrowTitleWidth + 150,
            'widening the sidebar gives titles more space',
          );
      }
    } finally {
      sidebar.style.width = originalWidth;
      projectTitle.textContent = originalProjectTitle;
      sessionTitle.textContent = originalSessionTitle;
    }
    document.querySelector('.project-caret').click();
    await waitFor(
      async () => (await window.api.config.getSidebarTree()).expandedProjects.length === 0,
      'Project collapse was not saved',
    );
    const refreshInventory = async () => {
      const button = document.querySelector('button[aria-label="Refresh projects and agents"]');
      await waitFor(() => !button.disabled, 'Inventory refresh is already pending');
      // Fast refreshes can finish between polling ticks. Observe before the click so even
      // batched disabled -> enabled transitions are recorded (oldValue is non-null on removal).
      let finished = false;
      const observer = new window.MutationObserver((records) => {
        if (records.some((record) => record.oldValue !== null) && !button.disabled) finished = true;
      });
      observer.observe(button, {
        attributes: true,
        attributeFilter: ['disabled'],
        attributeOldValue: true,
      });
      try {
        button.click();
        await waitFor(() => finished, 'Inventory refresh did not complete its busy cycle');
      } finally {
        observer.disconnect();
      }
    };
    await refreshInventory();
    check(
      document.querySelector('.project-caret').getAttribute('aria-expanded') === 'false',
      'inventory refresh preserves a manually collapsed selected project',
    );
    document.querySelector('.project-caret').click();
    document.querySelector('.agent-group-header[title="GitHub Copilot"]').click();
    document.querySelector('.agent-group-header[title="Gemini CLI"]').click();
    await waitFor(async () => {
      const tree = await window.api.config.getSidebarTree();
      return (
        tree.expandedProjects.length === 1 &&
        tree.collapsedAgents.includes('copilot') &&
        tree.collapsedAgents.includes('gemini')
      );
    }, 'Expanded project and collapsed Agent sections were not saved');
    checks.push('tree expansion changes persist through the real config bridge');
    const order = () =>
      [...document.querySelectorAll('.agent-group-header')]
        .map((item) => item.dataset.agent)
        .join(',');
    const initialOrder = 'copilot,codex,claude,gemini,aider,antigravity';
    check(order() === initialOrder, 'Agent headers expose their default ordering');
    const drag = (source, target, after = false, cancel = false) => {
      const dataTransfer = new window.DataTransfer();
      const bounds = target.getBoundingClientRect();
      const options = {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientY: after ? bounds.bottom - 2 : bounds.top + 2,
      };
      source.dispatchEvent(new window.DragEvent('dragstart', options));
      target.dispatchEvent(new window.DragEvent('dragover', options));
      if (!cancel) target.dispatchEvent(new window.DragEvent('drop', options));
      source.dispatchEvent(new window.DragEvent('dragend', options));
    };
    check(header('copilot')?.draggable, 'Agent header blocks are draggable');
    drag(header('copilot'), header('aider'), true, true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    check(order() === initialOrder, 'cancelling an Agent drag leaves the order unchanged');
    drag(document.querySelector('.project-item'), header('aider'), true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    check(order() === initialOrder, 'project drags cannot reorder Agent sections');
    drag(header('copilot'), header('aider'), true);
    await waitFor(
      () => order() === 'codex,claude,gemini,aider,copilot,antigravity',
      'Downward Agent drag failed',
    );
    await settleSidebar();
    drag(header('gemini'), header('codex'));
    await waitFor(
      () => order() === 'gemini,codex,claude,aider,copilot,antigravity',
      'Upward Agent drag failed',
    );
    await settleSidebar();
    header('gemini').focus();
    header('gemini').dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'ArrowDown',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await waitFor(
      () => order() === 'codex,gemini,claude,aider,copilot,antigravity',
      'Keyboard Agent reorder failed',
    );
    await settleSidebar();
    header('gemini').dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'ArrowUp',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await waitFor(
      () => order() === 'gemini,codex,claude,aider,copilot,antigravity',
      'Keyboard move-up failed',
    );
    await waitFor(
      async () => (await window.api.config.getSidebarTree()).agentOrder.join(',') === order(),
      'Final Agent order was not persisted',
    );
    check(
      header('gemini').getAttribute('aria-expanded') === 'false' &&
        header('copilot').getAttribute('aria-expanded') === 'false' &&
        document.querySelector('.project-caret').getAttribute('aria-expanded') === 'true',
      'Agent reordering preserves Agent and project disclosure state',
    );
    await refreshInventory();
    check(
      order() === 'gemini,codex,claude,aider,copilot,antigravity',
      'Agent order survives inventory refresh',
    );
    checks.push(
      'Agent sections support up/down drag and keyboard reorder with durable final order',
    );
    const deleteTarget = [...document.querySelectorAll('.session-item')].find((row) =>
      row.textContent.includes('Isolated smoke fixture'),
    );
    deleteTarget.querySelector('.session-delete').click();
    await waitFor(
      () => document.querySelector('.modal-backdrop'),
      'Session delete confirmation unavailable',
    );
    let modal = document.querySelector('.modal-backdrop');
    check(
      !modal.querySelector('.modal-input') && modal.querySelector('.btn-danger').disabled,
      'session deletion uses unchecked acknowledgement without typing delete',
    );
    modal.querySelector('.btn-secondary').click();
    await waitFor(
      () => !document.querySelector('.modal-backdrop'),
      'Session cancellation did not dismiss',
    );
    check(
      (await window.api.sessions.listForProject(projectId)).length === 1,
      'session cancellation preserves fixture history',
    );
    deleteTarget.querySelector('.session-delete').click();
    await waitFor(
      () => document.querySelector('.modal-backdrop'),
      'Session deletion did not reopen',
    );
    modal = document.querySelector('.modal-backdrop');
    await waitFor(
      () => modal.querySelector('.session-delete-review li'),
      'Session deletion preview did not load',
    );
    modal.querySelector('input[type="checkbox"]').click();
    await waitFor(
      () => !modal.querySelector('.btn-danger').disabled,
      'Checkbox did not enable deletion',
    );
    modal.querySelector('.btn-danger').click();
    await waitFor(
      () => !document.querySelector('.modal-backdrop'),
      'Accepted deletion kept the modal open',
    );
    await waitFor(
      () => document.querySelector('.operation-notice.succeeded'),
      'Deletion completion notice unavailable',
    );
    check(
      (await window.api.sessions.listForProject(projectId)).length === 0,
      'background deletion removes only the confirmed fixture history',
    );
    await waitFor(() => !baseTab.isConnected, 'Deleting history did not close its open tab');
    check(worktreeTab.isConnected, 'deleting a session keeps an unrelated worktree tab open');
    const explicitPlus = () =>
      [...document.querySelectorAll('.project-new-session')].find((button) => !button.disabled);
    const tabCount = () => document.querySelectorAll('.tab-bar .tab').length;
    const createFromPlus = async (name, mode = 'folder') => {
      const before = tabCount();
      await waitFor(() => explicitPlus(), 'Project creation action unavailable');
      explicitPlus().click();
      await waitFor(
        () => document.querySelector('dialog[open] .new-session-modes button:not(:disabled)'),
        'Project creation dialog unavailable',
      );
      const dialog = document.querySelector('dialog[open]');
      check(
        tabCount() === before &&
          dialog.querySelector('.recent-folder-trigger .recent-folder-path')?.textContent,
        'project plus opens a prefilled dialog without launching',
      );
      const control = dialog.querySelectorAll('.new-session-modes button')[
        mode === 'folder' ? 0 : 1
      ];
      control.click();
      await waitFor(
        () => !control.disabled && control.getAttribute('aria-pressed') === 'true',
        'Workspace mode did not settle',
      );
      const titleInput = dialog.querySelector('input[aria-label="Session Title"]');
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(
        titleInput,
        `Manual fixture ${name}`,
      );
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      checks.push(`project creation mode ready: ${mode}`);
      if (mode === 'worktree') {
        const input = dialog.querySelector('input[aria-label="New branch"]');
        await waitFor(
          () => /^feat\/\d{8}_manual-fixture-/.test(input.value),
          'Default branch did not use feat/local date/title format',
        );
        const baseBranch = dialog.querySelector('select[aria-label="Base Branch"]');
        await waitFor(() => !baseBranch.disabled, 'Worktree base branches did not load');
        check(
          baseBranch.value === 'refs/heads/main' &&
            dialog.querySelector('input[aria-label="Fetch latest main before creating worktree"]')
              ?.checked,
          `local main worktree creation defaults to fetching before launch (base: ${baseBranch.value})`,
        );
        checks.push(
          'new branch defaults use feat/YYYYMMDD_title without changing custom branch editing',
        );
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(
          input,
          `fixture/${name}`,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await waitFor(
        () => !dialog.querySelector('button[type="submit"]').disabled,
        'Required title/repository did not enable launch',
      );
      dialog.querySelector('form').requestSubmit();
      await waitFor(
        () => !document.querySelector('dialog[open]') && tabCount() === before + 1,
        'Accepted project creation did not open an independent tab',
      );
      const tab = document.querySelector('.tab-bar .tab.active');
      await waitFor(
        () => tab.textContent.includes(`Manual fixture ${name}`),
        'Manual title was not visible immediately on the tab',
      );
      await waitFor(
        () =>
          [...document.querySelectorAll('.session-open')].some((button) =>
            button.textContent.includes(`Manual fixture ${name}`),
          ),
        'Manual title did not reach the sidebar draft',
      );
      check(
        !document.querySelector('[aria-label^="Retry title"]'),
        'automatic title retry control is absent',
      );
      await waitFor(
        () =>
          [...document.querySelectorAll('.session-item:not(.session-draft)')].some(
            (row) =>
              row.querySelector('.list-item-title')?.textContent === `Manual fixture ${name}`,
          ),
        'Exact native binding did not retain the manual title',
      );
      checks.push(
        'manual session title appears immediately and persists through exact native linking',
      );
      return tab;
    };
    const beforePlus = tabCount();
    const firstFresh = await createFromPlus('one');
    const secondFresh = await createFromPlus('two', 'worktree');
    check(firstFresh !== secondFresh, 'project dialog creates independent new-session tabs');
    check(
      (await window.api.workspace.getRecentFolders()).every((path) => !path.includes('.worktrees')),
      'recent history excludes generated worktree folders',
    );
    check(
      ![...document.querySelectorAll('.session-notice')].some(
        (item) => item.textContent.includes('fixture/') && item.textContent.includes('No sessions'),
      ),
      'empty worktree notices are hidden',
    );
    for (const tab of [firstFresh, secondFresh]) {
      tab.click();
      await waitFor(
        () => tab.classList.contains('active'),
        'Shortcut close target did not activate',
      );
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'w',
          ctrlKey: window.api.platform !== 'darwin',
          metaKey: window.api.platform === 'darwin',
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitFor(
        () => !tab.isConnected || document.querySelector('.modal-backdrop'),
        'Close-tab action did not settle',
      );
      const confirmation = document.querySelector('.modal-backdrop');
      if (confirmation) confirmation.querySelector('.btn-primary').click();
      await waitFor(
        () => !tab.isConnected,
        () =>
          `Disposable new-session tab did not close: ${tab.textContent}; open=${[...document.querySelectorAll('.tab-bar .tab')].map((item) => item.textContent).join('|')}; modal=${document.querySelector('.modal-backdrop')?.textContent ?? 'none'}`,
      );
    }
    await waitFor(() => tabCount() === beforePlus, 'Disposable new-session tabs did not close');
    await waitFor(() => {
      const histories = [...document.querySelectorAll('.session-item')].filter((row) =>
        ['Manual fixture one', 'Manual fixture two'].includes(
          row.querySelector('.list-item-title')?.textContent,
        ),
      );
      return (
        histories.length === 2 &&
        histories.every((row) =>
          row.querySelector('.session-activity-icon')?.classList.contains('not-open'),
        )
      );
    }, 'Closing linked tabs did not restore the unopened-history circles');
    checks.push('closed native histories remain listed with not-open icons');
    const beforeNameClick = tabCount();
    document.querySelector('.project-open').click();
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    check(
      tabCount() === beforeNameClick,
      'empty project-name click does not start a replacement session',
    );
    check(
      ![...document.querySelectorAll('button')].some(
        (button) => button.textContent.trim() === 'Start session',
      ),
      'empty checkout has no Start session button',
    );
    checks.push('session confirmation closes immediately and background completion is announced');
    [...document.querySelectorAll('.session-open')]
      .find((button) => button.textContent.includes('Isolated worktree session'))
      .click();
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    await createFromPlus('navigation');
    await openNewDialog();
    const createDialog = document.querySelector('dialog[open]');
    const globalMode = createDialog.querySelector('.new-session-modes button');
    await waitFor(() => !globalMode.disabled, 'Workspace mode did not load');
    globalMode.click();
    await waitFor(
      () => !globalMode.disabled && globalMode.getAttribute('aria-pressed') === 'true',
      'Global folder mode did not settle',
    );
    [...createDialog.querySelectorAll('button')]
      .find((button) => button.textContent === 'Enter path manually')
      .click();
    await waitFor(
      () => createDialog.querySelector('input[aria-label="Project folder"]'),
      'Manual path input did not open',
    );
    const pathInput = createDialog.querySelector('input[aria-label="Project folder"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(
      pathInput,
      createPath,
    );
    pathInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    const manualTitle = createDialog.querySelector('input[aria-label="Session Title"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(
      manualTitle,
      'Background creation fixture',
    );
    manualTitle.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(
      () => !createDialog.querySelector('button[type="submit"]').disabled,
      'Required manual title did not enable background creation',
    );
    createDialog.querySelector('form').requestSubmit();
    await waitFor(
      () => !document.querySelector('dialog[open]'),
      'Creation retained its blocking dialog',
    );
    await waitFor(
      () => document.querySelector('.operation-notice.running'),
      'Background creation was not tracked',
    );
    const noticeText = () =>
      [...document.querySelectorAll('.operation-notice')].find((notice) =>
        notice.textContent.includes(createPath),
      );
    check(
      noticeText()?.classList.contains('running'),
      'create dialog closes while slow registration is still running',
    );
    const worktreeAfterRerender = [...document.querySelectorAll('.tab-bar .tab')].find((tab) =>
      tab.textContent.includes('Isolated worktree session'),
    );
    worktreeAfterRerender.click();
    await waitFor(
      () => noticeText()?.classList.contains('succeeded'),
      'Create completion was not announced',
    );
    check(
      worktreeAfterRerender.classList.contains('active'),
      'background creation does not steal focus after navigation',
    );
    const createdProject = (await window.api.projects.list()).find(
      (item) => item.realPath === createPath,
    );
    check(Boolean(createdProject), 'background creation registers the requested fixture project');
    await waitFor(
      () =>
        [...document.querySelectorAll('[data-project-row]')].some(
          (row) => row.dataset.projectRow === createdProject.id,
        ),
      'Created project row did not appear',
    );
    const createdRow = [...document.querySelectorAll('[data-project-row]')].find(
      (row) => row.dataset.projectRow === createdProject.id,
    );
    createdRow.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }),
    );
    await waitFor(
      () =>
        [...document.querySelectorAll('.ctx-menu-item')].some(
          (item) => item.textContent.trim() === 'Delete...',
        ),
      'Project delete menu unavailable',
    );
    [...document.querySelectorAll('.ctx-menu-item')]
      .find((item) => item.textContent.trim() === 'Delete...')
      .click();
    await waitFor(
      () =>
        document.querySelector(
          '.project-delete-dialog[open] input[type="checkbox"]:not(:disabled)',
        ),
      'Project deletion review did not load',
    );
    const deleteDialog = document.querySelector('.project-delete-dialog[open]');
    deleteDialog.querySelector('input[type="checkbox"]').click();
    await waitFor(
      () => !deleteDialog.querySelector('button[type="submit"]').disabled,
      'Project acknowledgement did not enable deletion',
    );
    deleteDialog.querySelector('form').requestSubmit();
    await waitFor(
      () => !document.querySelector('.project-delete-dialog[open]'),
      'Project deletion retained its dialog',
    );
    check(
      document.querySelector('.operation-notice.running'),
      'project delete confirmation closes before slow IPC finishes',
    );
    await waitFor(
      async () => !(await window.api.projects.list()).some((item) => item.id === createdProject.id),
      'Background project deletion did not finish',
    );
    await waitFor(
      () => !document.querySelector('.operation-notice.running'),
      'Project deletion completion did not settle',
    );
    checks.push(
      'slow project creation and deletion run behind closed dialogs with completion notices and no focus theft',
    );
  } finally {
    unsubscribeUi();
    await Promise.all([...uiPtys].map((id) => window.api.pty.kill(id)));
  }
  return checks;
}

async function checkWorktreeDeleteDialog() {
  const assert = {
    equal(actual, expected, message = 'Incorrect deletion checkbox state') {
      if (actual !== expected) throw new Error(message);
    },
  };
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 12000;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error('Worktree deletion dialog did not settle');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const refresh = document.querySelector('button[aria-label="Refresh projects and agents"]');
  await waitFor(() => !refresh.disabled);
  refresh.click();
  const row = () =>
    [...document.querySelectorAll('.session-item')].find((item) =>
      item.textContent.includes('cleanup-one'),
    );
  await waitFor(row);
  row().querySelector('.session-delete').click();
  await waitFor(() => document.querySelector('.modal-backdrop'));
  const modal = document.querySelector('.modal-backdrop');
  const checkbox = (label) =>
    [...modal.querySelectorAll('label')]
      .find((item) => item.textContent.includes(label))
      ?.querySelector('input');
  await waitFor(() => checkbox('Also remove Git worktree'));
  assert.equal(
    modal.textContent.includes('all ignored files'),
    true,
    'whole-folder consent must include ignored data',
  );
  assert.equal(
    modal.textContent.includes('secrets or configuration'),
    true,
    'ignored local configuration is not necessarily disposable',
  );
  assert.equal(checkbox('Also remove Git worktree').disabled, true);
  checkbox('I understand').click();
  await waitFor(() => !checkbox('Also remove Git worktree').disabled);
  checkbox('Also remove Git worktree').click();
  await waitFor(() => checkbox('Also remove Git worktree').checked);
  assert.equal(checkbox('I understand').checked, true);
  assert.equal(
    modal.querySelectorAll('.session-delete-review li').length,
    1,
    'folder cleanup must not expand the history selection',
  );
  checkbox('I understand').click();
  await waitFor(() => checkbox('Also remove Git worktree').disabled);
  assert.equal(checkbox('Also remove Git worktree').checked, true);
  assert.equal(modal.querySelector('.btn-danger').disabled, true);
  modal.querySelector('.modal-actions .btn-secondary').click();
  await waitFor(() => !document.querySelector('.modal-backdrop'));
  return 'worktree selection is immediate, keeps acknowledgement and never expands the history selection';
}

async function checkBatchSelection(confirm = false) {
  const waitFor = async (predicate) => {
    const until = Date.now() + 12000;
    while (!(await predicate())) {
      if (Date.now() > until) throw new Error('Batch session fixture did not settle');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  if (!confirm) {
    const refresh = document.querySelector('button[aria-label="Refresh projects and agents"]');
    await waitFor(() => !refresh.disabled);
    refresh.click();
    await waitFor(
      () =>
        [...document.querySelectorAll('.session-item')].filter((row) =>
          row.textContent.includes('Batch fixture'),
        ).length === 2,
    );
    const active = [...document.querySelectorAll('.session-open')].find((button) =>
      button.textContent.includes('Isolated worktree session'),
    );
    active.click();
    await waitFor(() =>
      document
        .querySelector('.session-item.active')
        ?.textContent.includes('Isolated worktree session'),
    );
    document.querySelector('[aria-label="Select sessions"]').click();
    await waitFor(() => document.querySelector('.session-selection-check'));
    const selected = [...document.querySelectorAll('.session-item')].filter((row) =>
      row.textContent.includes('Batch fixture'),
    );
    for (const row of selected) row.querySelector('.session-selection-check').click();
    await waitFor(() =>
      document.querySelector('[aria-label="Delete selected sessions"]').textContent.includes('(2)'),
    );
    if (
      !document
        .querySelector('.session-item.active')
        .textContent.includes('Isolated worktree session')
    )
      throw new Error('Checkbox selection changed active session');
    return 'batch checkboxes select two histories without changing the active terminal';
  }
  document.querySelector('[aria-label="Delete selected sessions"]').click();
  await waitFor(() => document.querySelectorAll('.session-delete-review li').length === 2);
  const modal = document.querySelector('.modal-backdrop');
  if (
    modal.querySelectorAll('.session-delete-review li').length !== 2 ||
    !modal.querySelector('.btn-danger').disabled ||
    modal.querySelector('.modal-input')
  )
    throw new Error('Incorrect batch deletion review');
  modal.querySelector('input[type="checkbox"]').click();
  await waitFor(() => !modal.querySelector('.btn-danger').disabled);
  modal.querySelector('.btn-danger').click();
  await waitFor(() => !document.querySelector('.modal-backdrop'));
  await waitFor(
    () =>
      ![...document.querySelectorAll('.session-item')].some((row) =>
        row.textContent.includes('Batch fixture'),
      ),
  );
  await waitFor(() =>
    [...document.querySelectorAll('.operation-notice.succeeded')].some(
      (notice) =>
        notice.textContent.includes('Delete 2 sessions') &&
        notice.textContent.includes('2 sessions deleted.'),
    ),
  );
  const remaining = [...document.querySelectorAll('.session-item .list-item-title')].map(
    (node) => node.textContent,
  );
  const missing = window.__unselectedSmokeSessions.filter((title) => !remaining.includes(title));
  if (missing.length)
    throw new Error(
      `Batch deletion removed unselected rows: ${JSON.stringify({ missing, remaining })}`,
    );
  return 'acknowledged batch deletion refreshes rows automatically without manually refreshing';
}

async function inspectUpdateHeader(expectedLabel, nativeTitleBar) {
  const deadline = Date.now() + 5000;
  let observed;
  while (true) {
    const button = document.querySelector('.app-update-button');
    const nativeReady = nativeTitleBar
      ? navigator.windowControlsOverlay?.visible && document.querySelector('.app-titlebar')
      : !document.querySelector('.app-titlebar');
    if (button?.textContent.includes(expectedLabel) && nativeReady) {
      const headerElement = document.querySelector('.app-header');
      const header = headerElement.getBoundingClientRect();
      const panels = document.querySelector('.app-body').getBoundingClientRect();
      const action = button.getBoundingClientRect();
      const safe = nativeTitleBar
        ? navigator.windowControlsOverlay.getTitlebarAreaRect()
        : { x: 0, width: window.innerWidth };
      observed = {
        disabled: button.disabled,
        atTop: header.top === 0 && action.bottom <= panels.top,
        atRight: action.right <= safe.x + safe.width && action.right >= safe.x + safe.width - 16,
        ...(nativeTitleBar
          ? {
              sameCaptionRow: action.top >= safe.y && action.bottom <= safe.y + safe.height,
              nativeControlsReserved: safe.width > 0 && safe.x + safe.width < window.innerWidth,
              draggable: getComputedStyle(headerElement).webkitAppRegion === 'drag',
              buttonClickable: getComputedStyle(button).webkitAppRegion === 'no-drag',
            }
          : {}),
      };
      if (Object.entries(observed).every(([key, value]) => key === 'disabled' || value))
        return observed;
    }
    if (Date.now() > deadline)
      throw new Error(
        `Update titlebar ${expectedLabel} was incorrect: ${JSON.stringify({ observed, label: document.querySelector('.app-update-button')?.textContent, overlayVisible: navigator.windowControlsOverlay?.visible, hasNativeTitlebar: Boolean(document.querySelector('.app-titlebar')), fullscreen: Boolean(document.fullscreenElement), viewport: [window.innerWidth, window.innerHeight] })}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function checkRestoredSidebar(expanded, expectedTitles) {
  const waitFor = async (predicate, message) => {
    const deadline = Date.now() + 12_000;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(message);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await waitFor(
    () =>
      document.querySelector('.project-caret')?.getAttribute('aria-expanded') ===
        String(expanded) &&
      document
        .querySelector('.agent-group-header[title="GitHub Copilot"]')
        ?.getAttribute('aria-expanded') === 'false' &&
      document
        .querySelector('.agent-group-header[title="Gemini CLI"]')
        ?.getAttribute('aria-expanded') === 'false',
    'Saved Agent/project expansion was not restored after reload',
  );
  const restoredOrder = [...document.querySelectorAll('.agent-group-header')].map(
    (item) => item.dataset.agent,
  );
  if (restoredOrder.join(',') !== 'gemini,codex,claude,aider,copilot,antigravity') {
    throw new Error(`Saved Agent order was not restored: ${restoredOrder.join(',')}`);
  }
  if (document.querySelector('.tab-bar .tab')) {
    throw new Error('Restoring the sidebar must not launch a terminal');
  }
  if (expanded) {
    await waitFor(
      () =>
        expectedTitles.every((title) =>
          [...document.querySelectorAll('.project-sessions .list-item-title')].some(
            (item) => item.textContent === title,
          ),
        ),
      'Restored project did not load its inline sessions',
    );
  }
  await waitFor(
    () => !document.querySelector('.project-caret').disabled,
    'Restored tree is not hydrated',
  );
  const expandedBeforeToggle = (await window.api.config.getSidebarTree()).expandedProjects.length;
  document.querySelector('.project-caret').click();
  await waitFor(
    async () =>
      (await window.api.config.getSidebarTree()).expandedProjects.length ===
      expandedBeforeToggle + (expanded ? -1 : 1),
    'Toggling a restored project did not persist',
  );
  if (!expanded) {
    await waitFor(
      () =>
        expectedTitles.every((title) =>
          [...document.querySelectorAll('.project-sessions .list-item-title')].some(
            (item) => item.textContent === title,
          ),
        ),
      'Reopened project did not load its inline sessions',
    );
  }
  return `renderer reload restores Agent order, ${expanded ? 'expanded' : 'collapsed'} projects and collapsed Agent sections without launching terminals`;
}

app.on('browser-window-created', (_event, win) => {
  if (windowUnderTest) return;
  windowUnderTest = win;
  // Keep fixture animation-frame waits progressing when another window covers the smoke UI.
  win.webContents.setBackgroundThrottling(false);
  const preferences = win.webContents.getLastWebPreferences();
  assert.equal(preferences.sandbox, true, 'The preload must run in the Electron sandbox');
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (_request, callback) => callback({ cancel: true }),
  );
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') {
      rendererErrors.push(details.message);
      console.error('Renderer error:', details.message);
    }
  });
  win.webContents.once('did-fail-load', (_loadEvent, code, description) => {
    finish(new Error(`Renderer load failed (${code}): ${description}`));
  });
  win.webContents.once('render-process-gone', (_goneEvent, details) => {
    finish(new Error(`Renderer terminated: ${details.reason}`));
  });
  win.webContents.once('did-finish-load', async () => {
    try {
      const agents = await win.webContents.executeJavaScript('window.api.agents.checkAll()');
      const normalize = (path) => {
        const resolved = realpathSync.native(path);
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      };
      for (const agent of ['claude', 'copilot', 'codex', 'gemini', 'aider', 'antigravity']) {
        const binary = agent === 'antigravity' ? 'agy' : agent;
        const expected = join(
          home,
          'bin',
          `${binary}${process.platform === 'win32' ? '.cmd' : ''}`,
        );
        assert.ok(agents[agent]?.path, `${agent} fixture shim must be available`);
        assert.equal(
          normalize(agents[agent].path),
          normalize(expected),
          `${agent} must resolve only to its inert fixture shim`,
        );
      }
      // Verify animation explicitly, independently of the host's accessibility preference.
      win.webContents.debugger.attach('1.3');
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      });
      const pickerChecks = await verifyAgentPicker(win, reports, reportName);
      console.log(`Agent picker verified: ${pickerChecks.join('; ')}`);
      pickerChecks.push(await verifyPaneEdges(win));
      const checks = await win.webContents.executeJavaScript(
        `(${checkRenderer.toString()})(${JSON.stringify(project)}, ${JSON.stringify(fixtureCreatePath)})`,
      );
      checks.push(...pickerChecks);
      assert.deepEqual(openedFolders.map(normalize), [normalize(join(home, 'feature-checkout'))]);
      assert.ok(
        !rendererErrors.some((message) => message.includes('TextModel got disposed')),
        'Diff teardown must detach models before disposal',
      );
      assert.deepEqual(
        fixturePasteWrites,
        ['PA_CLIPBOARD_ONCE_FIXTURE'],
        'A single clipboard shortcut must produce one PTY write',
      );
      // Restore only the generated record deleted by the UI test before exercising renderer reload.
      writeFileSync(
        join(home, '.claude', 'projects', 'C--smoke-project', 'smoke-session.jsonl'),
        JSON.stringify({
          type: 'user',
          cwd: project,
          timestamp: '2026-01-01T00:00:00Z',
          message: { content: 'Isolated smoke fixture' },
        }) + '\n',
      );
      for (const id of ['batch-one', 'batch-two']) {
        writeFileSync(
          join(home, '.claude', 'projects', 'C--smoke-project', `${id}.jsonl`),
          JSON.stringify({
            type: 'user',
            cwd: project,
            timestamp: '2026-01-03T00:00:00Z',
            message: { content: `Batch fixture ${id}` },
          }) + '\n',
        );
      }
      // Reduced motion disables glyph animation without removing the unread completion cue.
      try {
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
        });
        assert.equal(
          await win.webContents.executeJavaScript(`(() => {
          const icon = document.createElement('span');
          icon.className = 'session-activity-icon completed needs-attention';
          const glyph = document.createElement('span');
          glyph.className = 'session-activity-glyph';
          glyph.textContent = '✅';
          icon.append(glyph); document.body.append(icon);
          const reduced = getComputedStyle(glyph).animationName === 'none' && getComputedStyle(icon, '::after').content !== 'none';
          icon.remove(); return reduced;
        })()`),
          true,
          'Reduced motion must retain unread completion without animation',
        );
        checks.push('reduced motion retains completion attention without animated glyphs');
      } finally {
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
        win.webContents.debugger.detach();
      }
      const nativeInventory = () =>
        win.webContents.executeJavaScript(`(async () => {
        const projects = await window.api.projects.list();
        const sessions = (await Promise.all(projects.map(project => window.api.sessions.listForProject(project.id)))).flat();
        return sessions.map(({ agent, id, title }) => ({ agent, id, title }));
      })()`);
      const historiesBeforeBatch = await nativeInventory();
      checks.push(
        await win.webContents.executeJavaScript(`(${checkBatchSelection.toString()})(false)`),
      );
      // Capture after refresh/selection settles, not a transient pre-refresh subset of rows.
      await win.webContents
        .executeJavaScript(`window.__unselectedSmokeSessions = [...document.querySelectorAll('.session-item')]
        .filter(row => !row.textContent.includes('Batch fixture'))
        .map(row => row.querySelector('.list-item-title')?.textContent)`);
      writeFileSync(
        join(reports, `${reportName}-selection.png`),
        (await win.capturePage()).toPNG(),
      );
      checks.push(
        await win.webContents.executeJavaScript(`(${checkBatchSelection.toString()})(true)`),
      );
      assertSessionPreservation(historiesBeforeBatch, await nativeInventory(), [
        { agent: 'claude', id: 'batch-one' },
        { agent: 'claude', id: 'batch-two' },
      ]);
      checks.push(
        'batch deletion preserves every unselected native identity even when histories arrive during refresh',
      );
      // Completed notices use a plain fifteen-second timer, even when the app is hidden.
      win.hide();
      await win.webContents.executeJavaScript(`(async () => {
        const deadline = Date.now() + 18000;
        while ([...document.querySelectorAll('.operation-notice.succeeded')].some(item => item.textContent.includes('Delete 2 sessions'))) {
          if (Date.now() > deadline) throw new Error('Completed deletion notice did not expire while hidden');
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      })()`);
      win.show();
      win.focus();
      checks.push(
        'completed deletion notices auto-dismiss after fifteen seconds without foreground gating',
      );
      // Verify optional checkout removal through real main IPC using only disposable Git data.
      const cleanupPath = join(home, 'cleanup-checkout');
      const cleanupGit = (...args) =>
        execFileSync(
          'git',
          ['-C', project, '-c', `core.hooksPath=${join(home, 'disabled-hooks')}`, ...args],
          { encoding: 'utf8' },
        );
      cleanupGit('worktree', 'add', '-b', 'fixture/cleanup-review', cleanupPath);
      const fixtureExclude = join(project, '.git', 'info', 'exclude');
      writeFileSync(
        fixtureExclude,
        readFileSync(fixtureExclude, 'utf8') + '\n/ignored-cleanup-fixture/\n',
      );
      mkdirSync(join(cleanupPath, 'ignored-cleanup-fixture'));
      writeFileSync(
        join(cleanupPath, 'ignored-cleanup-fixture', 'cache.txt'),
        'Disposable ignored output\n',
      );
      const cleanupHistory = join(home, '.claude', 'projects', 'C--cleanup-review');
      mkdirSync(cleanupHistory);
      for (const id of ['cleanup-one', 'cleanup-two'])
        writeFileSync(
          join(cleanupHistory, `${id}.jsonl`),
          JSON.stringify({
            type: 'user',
            cwd: cleanupPath,
            timestamp: '2026-01-05T00:00:00Z',
            message: { content: id },
          }) + '\n',
        );
      const survivor = join(cleanupHistory, 'unselected.jsonl');
      const survivorBytes = readFileSync(join(cleanupHistory, 'cleanup-two.jsonl'), 'utf8').replace(
        'cleanup-two',
        'Retained history',
      );
      writeFileSync(survivor, survivorBytes);
      checks.push(
        await win.webContents.executeJavaScript(`(${checkWorktreeDeleteDialog.toString()})()`),
      );
      await win.webContents.executeJavaScript(`window.__smokeChecks = ${JSON.stringify(checks)}`);
      const cleanupRequest = async (id, remove) =>
        win.webContents.executeJavaScript(`(async () => {
        const project = (await window.api.projects.list()).find(item => item.realPath.replaceAll('\\\\', '/').toLowerCase() === ${JSON.stringify(cleanupPath.replaceAll('\\', '/').toLowerCase())});
        if (!project) throw new Error('Cleanup fixture project unavailable');
        const preview = await window.api.sessions.previewDeletion([{ projectId: project.id, sessionId: ${JSON.stringify(id)} }], ${remove});
        const result = await window.api.sessions.deleteReviewed(preview.token, ${remove} ? preview.worktrees.map(item => item.key) : []);
        if (result.failures.length) throw new Error(result.failures.join('; '));
        return { offered: preview.worktrees.length, result: await window.api.sessions.finishDeletion(preview.token) };
      })()`);
      const retained = await cleanupRequest('cleanup-one', false);
      assert.equal(retained.offered, 0, 'history-only preview does not offer cleanup');
      assert.equal(retained.result.deleted.length, 1);
      assert.equal(statSync(cleanupPath).isDirectory(), true);
      const removed = await cleanupRequest('cleanup-two', true);
      assert.deepEqual(
        removed.result.deleted.map((item) => item.sessionId),
        ['cleanup-two'],
      );
      assert.equal(
        readFileSync(survivor, 'utf8'),
        survivorBytes,
        'unselected history must survive worktree removal byte-for-byte',
      );
      assert.equal(removed.result.removedWorktrees.length, 1);
      assert.equal(removed.result.retainedWorktrees.length, 0);
      assert.throws(() => statSync(cleanupPath), { code: 'ENOENT' });
      // This dialog probe loads the checkout's rows, unlike the former IPC-only fixture. Refresh
      // after direct test IPC removes it so later reload checks do not capture stale deleted rows.
      await win.webContents.executeJavaScript(`(async () => {
        const refresh = document.querySelector('button[aria-label="Refresh projects and agents"]');
        const deadline = Date.now() + 12000;
        while (refresh.disabled) {
          if (Date.now() > deadline) throw new Error('Cleanup fixture refresh unavailable');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        refresh.click();
        while ([...document.querySelectorAll('.session-item')].some(row => /cleanup-one|cleanup-two/.test(row.textContent))) {
          if (Date.now() > deadline) throw new Error('Deleted cleanup fixture rows did not refresh');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      })()`);
      assert.ok(
        cleanupGit('branch', '--list', 'fixture/cleanup-review').includes('fixture/cleanup-review'),
      );
      checks.push(
        'optional cleanup retains checkout when declined, removes only after consent, and retains its Git branch',
      );
      const nativeTitleBar = process.platform === 'win32';
      const verifyUpdateHeader = async (label, disabled, native = nativeTitleBar) => {
        console.log(`Checking update titlebar: ${label}, native caption=${native}`);
        const action = await win.webContents.executeJavaScript(
          `(${inspectUpdateHeader.toString()})(${JSON.stringify(label)}, ${native})`,
        );
        assert.deepEqual(action, {
          disabled,
          atTop: true,
          atRight: true,
          ...(native
            ? {
                sameCaptionRow: true,
                nativeControlsReserved: true,
                draggable: true,
                buttonClickable: true,
              }
            : {}),
        });
      };
      for (const [state, expectedLabel, disabled] of [
        ['downloading', '42%', true],
        ['downloaded', 'Restart to update', false],
      ]) {
        win.webContents.send('updates:status', {
          state,
          currentVersion: app.getVersion(),
          version: '99.0.0-smoke',
          percent: 42,
          canInstall: state === 'downloaded',
        });
        await verifyUpdateHeader(expectedLabel, disabled);
      }
      checks.push(
        'fixture update events render progress and a persistent top-right restart action',
      );
      if (nativeTitleBar) {
        const transition = async (event, action) => {
          console.log(`Checking native window transition: ${event}`);
          const completed = once(win, event, { signal: AbortSignal.timeout(5000) });
          action();
          await completed;
        };
        const originalBounds = win.getBounds();
        win.setSize(1000, 600);
        await win.webContents.executeJavaScript(
          "document.documentElement.style.setProperty('--app-font-size', '24px')",
        );
        await verifyUpdateHeader('Restart to update', false);
        await win.webContents.executeJavaScript(
          "document.documentElement.style.removeProperty('--app-font-size')",
        );
        await transition('maximize', () => win.maximize());
        await verifyUpdateHeader('Restart to update', false);
        await transition('unmaximize', () => win.unmaximize());
        await transition('minimize', () => win.minimize());
        assert.equal(win.isMinimized(), true);
        await transition('restore', () => win.restore());
        await transition('enter-full-screen', () => win.setFullScreen(true));
        await verifyUpdateHeader('Restart to update', false, false);
        await transition('leave-full-screen', () => win.setFullScreen(false));
        win.setBounds(originalBounds);
        await verifyUpdateHeader('Restart to update', false);
        checks.push(
          'Windows update shares the native caption row without overlap at minimum size, maximum font, maximized and restored sizes',
          'native minimize/restore and fullscreen preserve the update action and correct caption spacing',
        );
      }
      if (process.platform === 'win32') {
        assert.equal(Menu.getApplicationMenu(), null, 'Windows must not retain the default menu');
        assert.equal(win.isMenuBarVisible(), false);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Alt' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' });
        await win.webContents.executeJavaScript('Promise.resolve()');
        assert.equal(win.isMenuBarVisible(), false, 'Alt must not reveal a Windows menu bar');
        checks.push('Windows has no application menu and Alt does not reveal a menu bar');
      }
      assert.deepEqual(externalLinks, [
        'http://www.jelllove.com',
        'https://github.com/jelllove/Parallel-Agents/releases/latest',
        'https://example.invalid/plain',
        'https://example.invalid/osc8',
      ]);
      await assert.rejects(
        win.webContents.executeJavaScript("window.api.shell.openExternal('about:blank')"),
        /Only HTTP and HTTPS/,
      );
      await win.webContents.executeJavaScript("window.open('about:blank')");
      assert.equal(externalLinks.length, 4, 'about:blank must never reach the OS opener');
      checks.push(
        'terminal and About links open exact web URLs once; blank popup and unsupported protocol are blocked without opening a real browser',
      );
      checks.push('all provider executables resolve to inert fixture shims');
      assert.equal(
        await win.webContents.executeJavaScript('window.api.platform'),
        process.platform,
        'preload platform matches the actual runtime',
      );
      const copilotRoot = join(home, '.copilot', 'session-state');
      mkdirSync(dirname(copilotRoot), { recursive: true });
      writeFileSync(copilotRoot, 'not a directory');
      const deleteCopilotProject = `window.api.projects.delete(${JSON.stringify(`copilot:${project}`)})`;
      console.log('Checking expected ENOTDIR rejection for isolated provider storage');
      await assert.rejects(
        win.webContents.executeJavaScript(deleteCopilotProject),
        /ENOTDIR|not a directory/i,
      );
      unlinkSync(copilotRoot);
      mkdirSync(copilotRoot);
      const controlFile = join(copilotRoot, 'metadata.json');
      writeFileSync(controlFile, '{}');
      await win.webContents.executeJavaScript(deleteCopilotProject);
      assert.equal(readFileSync(controlFile, 'utf8'), '{}');
      checks.push('project deletion surfaces storage errors and preserves non-session files');
      const restoredTitles = await win.webContents.executeJavaScript(
        "[...document.querySelectorAll('.project-sessions .list-item-title')].map((item) => item.textContent)",
      );
      for (const expanded of [true, false]) {
        const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
        win.webContents.reload();
        await loaded;
        checks.push(
          await win.webContents.executeJavaScript(
            `(${checkRestoredSidebar.toString()})(${expanded}, ${JSON.stringify(restoredTitles)})`,
          ),
        );
      }
      checks.unshift('initial entry and preload JavaScript stay below 800 KB');
      checks.unshift('sandboxed preload and context isolation are enabled');
      assert.doesNotThrow(() => app.emit('window-all-closed'));
      checks.push('tray lifecycle event is safe');
      const image = await win.capturePage();
      writeFileSync(join(reports, `${reportName}.png`), image.toPNG());
      finish(null, checks);
    } catch (error) {
      let observed = [];
      try {
        observed = await win.webContents.executeJavaScript('window.__smokeChecks ?? []');
      } catch {
        /* Renderer may have exited. */
      }
      finish(error, observed);
    }
  });
});

const rendererRoot = join(dirname(mainEntry), '..', 'renderer');
const rendererHtml = readFileSync(join(rendererRoot, 'index.html'), 'utf8');
const initialAssets = [
  ...new Set(
    [...rendererHtml.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+\.js)"/g)].map(
      (match) => match[1],
    ),
  ),
];
assert.ok(initialAssets.length > 0, 'Expected initial renderer JavaScript assets');
initialJavaScriptBytes = initialAssets.reduce(
  (total, asset) => total + statSync(join(rendererRoot, asset)).size,
  0,
);
assert.ok(
  initialJavaScriptBytes < 800_000,
  `Initial entry and preload JavaScript exceed 800 KB: ${initialJavaScriptBytes}`,
);

require(mainEntry);
