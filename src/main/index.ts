import {
  app,
  BrowserWindow,
  shell,
  Tray,
  Menu,
  dialog,
  globalShortcut,
  nativeImage,
} from 'electron';
import { existsSync } from 'fs';
import { join } from 'path';
import { registerIpc } from './ipc.ts';
import { saveStartupTabs, takeStartupTabs } from './startup-tabs.ts';
import type { StartupTab } from '../shared/types.ts';
import { ptyManager } from './pty-manager.ts';
import * as git from './git.ts';
import { UpdateController } from './update-controller.ts';
import { loadLoginPath } from './login-path.ts';
import { applicationMenu, hidesOnClose } from './application-menu.ts';
import { titleBarOverlayFor } from './window-titlebar.ts';
import { activityRuntime } from './activity-service.ts';
import { managedSessions } from './managed-session-runtime.ts';
import { createRuntimeDiagnostics } from './runtime-diagnostics.ts';
import { isExternalWebUrl, openExternalWebUrl } from './external-links.ts';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let quitInProgress = false;
let updates: UpdateController;
const APP_USER_MODEL_ID = 'com.jelllove.parallelagents';

function prepareToQuit(): void {
  isQuitting = true;
  ptyManager.detachWindow();
  git.detachWindow();
  git.unwatchAll();
  ptyManager.killAll();
  managedSessions.close();
  void activityRuntime.close();
}

function getIconPath(name: string): string {
  const candidates = app.isPackaged
    ? [
        // Preferred: copied via electron-builder extraResources.
        join(process.resourcesPath, name),
        // Backward-compatible fallback for previous package layouts.
        join(app.getAppPath(), 'resources', name),
      ]
    : [join(__dirname, '../../resources', name)];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0];
}

function startupTabsPath() {
  return join(app.getPath('userData'), 'startup-tabs.json');
}

function createWindow(startupTabs: StartupTab[] = []): void {
  const windowIcon = process.platform === 'win32' ? 'app-icon.ico' : 'app-icon.png';
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 600,
    show: false,
    backgroundColor: '#1e1e1e',
    autoHideMenuBar: process.platform !== 'linux',
    title: 'Parallel Agents',
    icon: getIconPath(windowIcon),
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarOverlayFor('dark') }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.on('ready-to-show', () => mainWindow?.show());
  const logFailure = createRuntimeDiagnostics(
    join(app.getPath('userData'), 'logs', 'runtime-failures.jsonl'),
    app.getVersion(),
  );
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    void logFailure({
      event: 'renderer-gone',
      reason: details.reason,
      exitCode: details.exitCode,
    }).catch((error) => console.warn('Cannot record renderer failure', error));
  });
  const childGone = (_event: Electron.Event, details: Electron.Details) => {
    void logFailure({
      event: 'child-gone',
      reason: details.reason,
      exitCode: details.exitCode,
      processType: details.type,
    }).catch((error) => console.warn('Cannot record child process failure', error));
  };
  app.on('child-process-gone', childGone);
  mainWindow.once('closed', () => app.off('child-process-gone', childGone));

  mainWindow.webContents.setWindowOpenHandler((details) => {
    // xterm's default popup flow starts with about:blank, not the clicked URL.
    if (isExternalWebUrl(details.url))
      void openExternalWebUrl(details.url, (url) => shell.openExternal(url)).catch((error) =>
        console.warn('Cannot open external web link:', error),
      );
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    if (hidesOnClose(process.platform)) mainWindow?.hide();
    else void quitWithConfirm();
  });

  mainWindow.on('enter-full-screen', () => {
    mainWindow?.webContents.send('window:fullscreen', true);
  });
  mainWindow.on('leave-full-screen', () => {
    mainWindow?.webContents.send('window:fullscreen', false);
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  registerIpc(mainWindow, updates, startupTabs);
}

function showOrFocus(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

async function quitWithConfirm(install?: () => void): Promise<boolean> {
  if (quitInProgress || isQuitting) return false;
  quitInProgress = true;
  try {
    // Never install without a visible confirmation, even if the renderer cannot
    // report its tabs (a failed renderer does not imply there are no agents).
    if (install && (!mainWindow || mainWindow.isDestroyed())) {
      throw new Error('Open the application window before restarting to update.');
    }
    const tabs: (StartupTab & { label: string })[] | null =
      mainWindow && !mainWindow.isDestroyed()
        ? await mainWindow.webContents
            .executeJavaScript('window.__getOpenTabs?.() ?? null')
            .catch(() => null)
        : null;
    let reopen = false;
    if (mainWindow && !mainWindow.isDestroyed() && (!tabs || tabs.length > 0 || install)) {
      showOrFocus();
      const list = tabs?.map((tab, i) => `  ${i + 1}. ${tab.label}`).join('\n');
      const details = [
        tabs
          ? `Open sessions (${tabs.length}):\n${list}`
          : 'The list of open sessions is unavailable.',
        'All running agents and terminals will be stopped. Save your work before continuing.',
      ];
      if (tabs?.some((tab) => !tab.sessionId))
        details.push('Tabs without a linked conversation will start fresh if reopened.');
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: install ? 'Restart to update Parallel Agents' : 'Quit Parallel Agents',
        message: install
          ? 'Close all agent sessions and restart to install the update?'
          : 'Close all open agent sessions and quit?',
        detail: details.join('\n\n'),
        ...(tabs?.length
          ? { checkboxLabel: 'Reopen these tabs on the next launch', checkboxChecked: false }
          : {}),
        buttons: [install ? 'Close all & restart' : 'Close all & quit', 'Cancel'],
        defaultId: install ? 1 : 0,
        cancelId: 1,
        noLink: true,
      });
      if (result.response !== 0) return false;
      reopen = result.checkboxChecked;
    }
    try {
      await saveStartupTabs(startupTabsPath(), reopen && tabs ? tabs : []);
    } catch (error) {
      dialog.showErrorBox(
        'Could not save the tab reopening choice',
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
    prepareToQuit();
    if (install) install();
    else app.quit();
    return true;
  } finally {
    quitInProgress = false;
  }
}

function createTray(): void {
  const trayImage = nativeImage.createFromPath(getIconPath('tray-icon.png'));
  const image = trayImage.isEmpty()
    ? nativeImage.createFromPath(getIconPath('app-icon.png'))
    : trayImage;
  tray = new Tray(process.platform === 'darwin' ? image.resize({ width: 18, height: 18 }) : image);
  tray.setToolTip('Parallel Agents');

  const menu = Menu.buildFromTemplate([
    { label: 'Show / Hide', click: () => toggleVisibility() },
    { type: 'separator' },
    { label: 'Quit', click: () => quitWithConfirm() },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => showOrFocus());
}

function toggleVisibility(): void {
  if (!mainWindow) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    showOrFocus();
  }
}

app.whenReady().then(async () => {
  await loadLoginPath();
  const { default: electronUpdater } = await import('electron-updater');
  const { autoUpdater } = electronUpdater;
  updates = new UpdateController({
    updater: autoUpdater,
    enabled: app.isPackaged && process.platform === 'win32',
    currentVersion: app.getVersion(),
    confirmAndInstall: (install) => quitWithConfirm(install),
    onInstallError: () => {
      isQuitting = false;
      if (mainWindow && !mainWindow.isDestroyed()) {
        ptyManager.attachWindow(mainWindow);
        git.attachWindow(mainWindow);
      }
    },
  });
  if (process.platform === 'win32') {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }
  const menu = applicationMenu(process.platform, () => void quitWithConfirm());
  Menu.setApplicationMenu(menu ? Menu.buildFromTemplate(menu) : null);
  const startupTabs = await takeStartupTabs(startupTabsPath()).catch((error: unknown) => {
    dialog.showErrorBox(
      'Could not restore tabs',
      error instanceof Error ? error.message : String(error),
    );
    return [];
  });
  createWindow(startupTabs);
  if (process.platform !== 'linux') createTray();
  updates.start();

  globalShortcut.register('F11', () => {
    if (mainWindow && mainWindow.isFocused()) {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else showOrFocus();
  });
});

app.on('window-all-closed', () => {
  // Registering a listener keeps the tray app alive; this event is not cancelable.
});

app.on('before-quit', (e) => {
  if (!isQuitting) {
    e.preventDefault();
    quitWithConfirm();
    return;
  }
  prepareToQuit();
});

app.on('will-quit', () => {
  updates?.dispose();
  globalShortcut.unregisterAll();
});
