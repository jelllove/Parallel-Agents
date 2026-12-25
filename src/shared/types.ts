import type { SessionShellProfile } from './session-terminals';
import type { AgentLaunchOptions, AgentLaunchSettings } from './agent-launch';

export type AgentId = 'claude' | 'codex' | 'gemini' | 'aider' | 'copilot' | 'antigravity';
export { DEFAULT_AGENT_ORDER } from './sidebar-order.ts';
export type WorkspaceMode = 'folder' | 'worktree';

export interface AgentInfo {
  id: AgentId;
  displayName: string;
  iconAsset: string;
  installHint: string;
  installUrl: string;
  hasResume: boolean;
}

export interface AgentStatus {
  available: boolean;
  path: string | null;
}

export interface Project {
  id: string;
  agent: AgentId;
  dirName: string;
  realPath: string;
  displayName: string;
  exists: boolean;
  pinned: boolean;
  hidden: boolean;
  sessionCount: number;
  lastActivity: number | null;
  createdAt?: number;
  historyProjectId?: string;
  worktree?: {
    root: string;
    parentPath: string;
    branch: string | null;
  };
}

export interface RegisteredProject {
  id: string;
  agent: AgentId;
  realPath: string;
  historyPath?: string;
  createdAt?: number;
}

export interface NewProjectOptions {
  agent: AgentId;
  basePath: string;
  mode: WorkspaceMode;
  branch?: string;
  startPoint?: string;
  fetchLatestBase?: boolean;
  targetPath?: string;
  sessionTitle: string;
}

export interface StartupTab {
  projectId: string;
  agent: AgentId;
  sessionId: string | null;
  active: boolean;
  draftTitle?: string;
  shell?: { profile: SessionShellProfile; visible: boolean };
}

export interface AvailableShell {
  id: string;
  label: string;
  command: string;
  args: string[];
}

export interface Session {
  id: string;
  projectId: string;
  agent: AgentId;
  title: string;
  timestamp: number;
  createdAt?: number;
  cwd: string | null;
  gitBranch: string | null;
  version: string | null;
}

export interface FsNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FsNode[];
}

export interface PtySpawnOptions {
  projectId: string;
  cwd: string;
  cols: number;
  rows: number;
  initialCommand?: string;
  extraPath?: string[];
  shellProfile?: SessionShellProfile;
  activitySessionId?: string | null;
  managedLaunch?: {
    projectId: string;
    launchId: string;
    sessionTitle?: string;
    createdAt?: number;
  };
}

export type PaneId = 'sidebar' | 'middle' | 'right';

export interface LayoutConfig {
  order: [PaneId, PaneId, PaneId];
  sizes: [number, number, number];
  hiddenPanes?: ('sidebar' | 'right')[];
}

export type ThemeMode = 'dark' | 'light';

export interface SidebarTreeState {
  agentOrder: AgentId[];
  collapsedAgents: AgentId[];
  expandedProjects: string[];
  showHidden: boolean;
}

export interface AgentLayout {
  agentOrder: AgentId[];
  pinnedAgents: AgentId[];
}

export interface AppConfig extends AgentLayout {
  pinned: string[];
  hidden: string[];
  lastAgentByProject: Record<string, AgentId>;
  projectOrder: Record<AgentId, string[]>;
  sidebarArrangement?: import('./sidebar-arrangement').SidebarArrangement;
  layout: LayoutConfig;
  theme: ThemeMode;
  confirmOnCloseTab: boolean;
  terminalMultilineEnter: boolean;
  terminalCopyPaste: boolean;
  sidebarTree: Omit<SidebarTreeState, 'agentOrder'>;
}

export type GitFileState = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';

export interface GitChange {
  path: string;
  staged: GitFileState | null;
  unstaged: GitFileState | null;
  oldPath?: string;
}

export interface GitStatus {
  branch: string;
  ahead: number;
  behind: number;
  changes: GitChange[];
}

export interface GitDiff {
  oldContent: string;
  newContent: string;
  oldLabel: string;
  newLabel: string;
}

export interface UpdateStatus {
  state:
    | 'unavailable'
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'downloaded'
    | 'installing'
    | 'error';
  currentVersion: string;
  version?: string;
  percent?: number;
  message?: string;
  canInstall: boolean;
}

export interface Api {
  platform: 'win32' | 'darwin' | 'linux' | 'other';
  updates: {
    getStatus(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    install(): Promise<UpdateStatus>;
    onStatus(cb: (status: UpdateStatus) => void): () => void;
  };
  projects: {
    create(options: NewProjectOptions): Promise<Project>;
    list(fresh?: boolean): Promise<Project[]>;
    pin(id: string, pinned: boolean): Promise<void>;
    hide(id: string, hidden: boolean): Promise<void>;
    delete(id: string): Promise<void>;
    deleteMissing(ids: string[]): Promise<void>;
    setOrder(agent: AgentId, ids: string[]): Promise<void>;
  };
  sessions: {
    previewDeletion(
      targets: import('./session-deletion').DeleteTarget[],
      cleanup?: boolean,
    ): Promise<import('./session-deletion').SessionDeletionPreview>;
    deleteReviewed(
      token: string,
      worktreeKeys: string[],
    ): Promise<import('./session-deletion').SessionDeletionResult>;
    finishDeletion(token: string): Promise<import('./session-deletion').SessionDeletionResult>;
    cancelDeletion(token: string): Promise<void>;
    order(projectId: string): Promise<import('./sidebar-arrangement').SessionArrangement>;
    move(
      projectId: string,
      from: string,
      to: string,
      placement: 'before' | 'after',
    ): Promise<import('./sidebar-arrangement').SessionArrangement>;
    promoteDraft(
      projectId: string,
      launchId: string,
      sessionId: string,
    ): Promise<import('./sidebar-arrangement').SessionArrangement>;
    rename(projectId: string, sessionId: string, title: string): Promise<string>;
    listForProject(projectId: string, fresh?: boolean): Promise<Session[]>;
    listIdsForProject(projectId: string): Promise<string[]>;
    inspectManaged(
      terminalKey: string,
      launchId: string,
    ): Promise<import('./managed-session').ManagedSessionResult>;
    delete(projectId: string, sessionId: string): Promise<void>;
  };
  activity: {
    snapshot(): Promise<{
      revision: number;
      records: import('./session-activity').SessionActivity[];
    }>;
    onChange(
      callback: (snapshot: {
        revision: number;
        records: import('./session-activity').SessionActivity[];
      }) => void,
    ): () => void;
    codexStatus(): Promise<{
      path: string;
      digest: string;
      installed: boolean;
      backupPath?: string;
    }>;
    configureCodex(
      install: boolean,
      digest: string,
    ): Promise<{ path: string; digest: string; installed: boolean; backupPath?: string }>;
  };
  pty: {
    spawn(opts: PtySpawnOptions): Promise<void | { warning: string }>;
    write(projectId: string, data: string): Promise<void>;
    resize(projectId: string, cols: number, rows: number): Promise<void>;
    kill(projectId: string): Promise<void>;
    acknowledge(projectId: string, generation: string, sequence: number): void;
    onData(
      cb: (
        projectId: string,
        data: string,
        packet?: { generation: string; sequence: number },
      ) => void,
      terminalKey?: string,
    ): () => void;
    onExit(cb: (projectId: string, code: number) => void): () => void;
  };
  fs: {
    readDir(path: string): Promise<FsNode[]>;
    createFile(path: string): Promise<void>;
    createDir(path: string): Promise<void>;
    rename(oldPath: string, newPath: string): Promise<void>;
    copy(srcPath: string, destPath: string): Promise<void>;
    move(srcPath: string, destPath: string): Promise<void>;
    trash(path: string): Promise<void>;
    reveal(path: string): Promise<void>;
    openFolder(path: string): Promise<void>;
    openDefault(path: string): Promise<void>;
  };
  dialog: {
    pickDirectory(): Promise<string | null>;
  };
  workspace: {
    getRecentFolders(): Promise<string[]>;
    repository(path: string): Promise<import('./workspace-repository').WorkspaceRepository>;
    getMode(): Promise<WorkspaceMode>;
    setMode(mode: WorkspaceMode): Promise<void>;
  };
  agents: {
    list(): Promise<AgentInfo[]>;
    checkAll(): Promise<Record<AgentId, AgentStatus>>;
    getLaunchSettings(): Promise<AgentLaunchSettings>;
    setLaunchOptions(
      agent: AgentId,
      options: AgentLaunchOptions,
      acknowledged: boolean,
    ): Promise<void>;
  };
  config: {
    getAgentLayout(): Promise<AgentLayout>;
    setAgentOrder(ids: AgentId[]): Promise<void>;
    setAgentPinned(agent: AgentId, pinned: boolean): Promise<void>;
    getFontSize(): Promise<number>;
    setFontSize(size: number): Promise<void>;
    getFontFamily(): Promise<string>;
    setFontFamily(fontFamily: string): Promise<void>;
    getFontBold(): Promise<boolean>;
    setFontBold(bold: boolean): Promise<void>;
    getLastAgent(projectId: string): Promise<AgentId | null>;
    setLastAgent(projectId: string, agentId: AgentId): Promise<void>;
    getLayout(): Promise<LayoutConfig>;
    setLayout(layout: LayoutConfig): Promise<void>;
    getSidebarTree(): Promise<SidebarTreeState>;
    setSidebarTree(tree: SidebarTreeState): Promise<void>;
    getTheme(): Promise<ThemeMode>;
    setTheme(theme: ThemeMode): Promise<void>;
    getConfirmOnCloseTab(): Promise<boolean>;
    setConfirmOnCloseTab(v: boolean): Promise<void>;
    getTerminalMultilineEnter(): Promise<boolean>;
    setTerminalMultilineEnter(v: boolean): Promise<void>;
    getTerminalCopyPaste(): Promise<boolean>;
    setTerminalCopyPaste(v: boolean): Promise<void>;
  };
  git: {
    status(repoPath: string): Promise<GitStatus | null>;
    diff(repoPath: string, filePath: string, staged: boolean): Promise<GitDiff>;
    stage(repoPath: string, files: string[]): Promise<void>;
    unstage(repoPath: string, files: string[]): Promise<void>;
    discard(repoPath: string, files: string[]): Promise<void>;
    commit(repoPath: string, message: string): Promise<void>;
    watch(repoPath: string | null): Promise<void>;
    onChanged(cb: (repoPath: string) => void): () => void;
  };
  shell: {
    list(): Promise<AvailableShell[]>;
    openExternal(url: string): Promise<void>;
  };
  window: {
    takeStartupTabs(): Promise<StartupTab[]>;
    onFullscreenChange(cb: (fullscreen: boolean) => void): () => void;
  };
}

declare global {
  interface Window {
    api: Api;
    __getOpenTabs?: () => (StartupTab & { label: string })[];
  }
}
