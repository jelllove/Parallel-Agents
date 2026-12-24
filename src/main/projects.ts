import { readdir, stat, readFile, rm, realpath } from 'fs/promises';
import { join, normalize, isAbsolute } from 'path';
import { homedir } from 'os';
import { loadConfig, forgetProject, reconcileProjectOrder } from './config.ts';
import {
  readCopilotSessionStart,
  readClaudeSessionMeta,
  readGeminiSessionMeta,
  readSessionProjectDirectory,
} from './session-metadata.ts';
import {
  deleteCodexProject,
  groupCodexSessionsByProject,
  listCodexSessions,
} from './codex-storage.ts';
import {
  removeProjectsFromSnapshot,
  stabilizeCopilotProjects,
  validateMissingProjectIds,
  type CopilotScanResult,
} from './project-policies.ts';
import type { Project, AgentId } from '../shared/types.ts';
import type { NewProjectOptions } from '../shared/types.ts';
import { preferences } from './preferences-store.ts';
import {
  addProjectWorktreeMetadata,
  createProjectWorktree,
  findProjectRepositoryRoot,
} from './worktrees.ts';
import { AGENT_IDS } from './agent-providers.ts';
import { orderedAgents } from '../shared/sidebar-order.ts';
import { eligibleRecentFolders } from './workspace-history.ts';
import { validateSessionName } from '../shared/session-presentation.ts';
import { freshHistoryRead, withFreshHistory, withHistoryRead } from './history-read-context.ts';

const CLAUDE_ROOT = join(homedir(), '.claude', 'projects');
const GEMINI_TMP_ROOT = join(homedir(), '.gemini', 'tmp');
const COPILOT_SESSION_STATE_ROOT = join(homedir(), '.copilot', 'session-state');
let lastSuccessfulCopilotProjects: Project[] = [];

// C--jelllove-ParallelAgents   →  C:\jelllove\ParallelAgents
// c--Users-jelllove            →  c:\Users\jelllove
// Naive fallback: every `-` becomes `\`. Loses real `.` in folder names
// (Claude encodes `.` as `-` too — so `Mr.Translator` becomes `Mr-Translator`).
// Prefer the recorded working directory from `claudeHistory`.
export function decodeDirName(name: string): string {
  const m = name.match(/^([a-zA-Z])--(.*)$/);
  if (!m) return name.replaceAll('-', '\\');
  const drive = m[1];
  const rest = m[2].replaceAll('-', '\\');
  return `${drive}:\\${rest}`;
}

// Claude may create a memory-only directory before writing any sessions. Its encoded
// name alone cannot distinguish path separators from dots, underscores or hyphens.
async function claudeHistory(dirName: string) {
  const projectDir = join(CLAUDE_ROOT, dirName);
  let files: string[];
  try {
    files = (await readdir(projectDir)).filter((file) => file.endsWith('.jsonl'));
  } catch {
    return null;
  }
  if (!files.length) return null;
  for (const file of files) {
    try {
      const realPath = await readSessionProjectDirectory(join(projectDir, file));
      if (realPath) return { realPath, files };
    } catch {}
  }
  return { realPath: decodeDirName(dirName), files };
}

export function displayNameFor(realPath: string): string {
  const parts = realPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || realPath;
}

export function makeProjectId(agent: AgentId, dirName: string): string {
  return `${agent}:${dirName}`;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function normalizeProjectPath(p: string): string {
  const n = normalize(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

async function listClaudeProjects(pinned: Set<string>, hidden: Set<string>): Promise<Project[]> {
  let entries: string[];
  try {
    entries = await readdir(CLAUDE_ROOT);
  } catch {
    return [];
  }

  const knownCreation = freshHistoryRead()
    ? {}
    : ((await loadConfig()).sidebarArrangement?.projects.claude?.createdAt ?? {});
  const out: Project[] = [];
  for (const dirName of entries) {
    const full = join(CLAUDE_ROOT, dirName);
    try {
      if (!(await stat(full)).isDirectory()) continue;
    } catch {
      continue;
    }

    const history = await claudeHistory(dirName);
    if (!history) continue;
    const { realPath, files } = history;
    const exists = await pathExists(realPath);
    const id = makeProjectId('claude', dirName);

    let lastActivity: number | null = null;
    let createdAt: number | undefined;
    for (const f of files) {
      try {
        const file = join(full, f);
        const s = await stat(file);
        const creation = knownCreation[id] ?? (await readClaudeSessionMeta(file))?.createdAt;
        if (creation !== undefined) createdAt = Math.min(createdAt ?? creation, creation);
        if (lastActivity === null || s.mtimeMs > lastActivity) lastActivity = s.mtimeMs;
      } catch {}
    }

    out.push({
      id,
      agent: 'claude',
      dirName,
      realPath,
      displayName: displayNameFor(realPath),
      exists,
      pinned: pinned.has(id),
      hidden: hidden.has(id),
      sessionCount: files.length,
      lastActivity,
      createdAt,
    });
  }
  return out;
}

async function listGeminiProjects(pinned: Set<string>, hidden: Set<string>): Promise<Project[]> {
  let entries: string[];
  try {
    entries = await readdir(GEMINI_TMP_ROOT);
  } catch {
    return [];
  }

  const knownCreation = freshHistoryRead()
    ? {}
    : ((await loadConfig()).sidebarArrangement?.projects.gemini?.createdAt ?? {});
  const out: Project[] = [];
  for (const dirName of entries) {
    const full = join(GEMINI_TMP_ROOT, dirName);
    try {
      if (!(await stat(full)).isDirectory()) continue;
    } catch {
      continue;
    }

    let realPath: string;
    try {
      realPath = (await readFile(join(full, '.project_root'), 'utf-8')).trim();
    } catch {
      continue; // no .project_root → not a usable Gemini project
    }
    if (!realPath) continue;

    const exists = await pathExists(realPath);
    const id = makeProjectId('gemini', dirName);

    let sessionCount = 0;
    let lastActivity: number | null = null;
    let createdAt: number | undefined;
    try {
      const chatFiles = await readdir(join(full, 'chats'));
      for (const f of chatFiles) {
        if (!f.endsWith('.jsonl')) continue;
        sessionCount++;
        try {
          const file = join(full, 'chats', f);
          const s = await stat(file);
          const creation = knownCreation[id] ?? (await readGeminiSessionMeta(file))?.createdAt;
          if (creation !== undefined) createdAt = Math.min(createdAt ?? creation, creation);
          if (lastActivity === null || s.mtimeMs > lastActivity) lastActivity = s.mtimeMs;
        } catch {}
      }
    } catch {}

    out.push({
      id,
      agent: 'gemini',
      dirName,
      realPath,
      displayName: displayNameFor(realPath),
      exists,
      pinned: pinned.has(id),
      hidden: hidden.has(id),
      sessionCount,
      lastActivity,
      createdAt,
    });
  }
  return out;
}

async function listCopilotProjects(
  pinned: Set<string>,
  hidden: Set<string>,
): Promise<CopilotScanResult> {
  let entries: string[];
  try {
    entries = await readdir(COPILOT_SESSION_STATE_ROOT);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return { projects: [], valid: missing, candidateCount: 0, parsedCount: 0 };
  }
  let candidateCount = 0;
  let parsedCount = 0;

  const grouped = new Map<
    string,
    {
      realPath: string;
      sessionCount: number;
      lastActivity: number | null;
      createdAt?: number;
    }
  >();

  for (const dirName of entries) {
    const sessionDir = join(COPILOT_SESSION_STATE_ROOT, dirName);
    try {
      if (!(await stat(sessionDir)).isDirectory()) continue;
    } catch {
      continue;
    }

    const eventsPath = join(sessionDir, 'events.jsonl');
    let mtimeMs: number;
    try {
      const s = await stat(eventsPath);
      if (!s.isFile()) continue;
      mtimeMs = s.mtimeMs;
    } catch {
      continue;
    }
    candidateCount++;

    const meta = await readCopilotSessionStart(eventsPath);
    if (!meta) continue;
    parsedCount++;

    const key = normalizeProjectPath(meta.projectPath);
    const existing = grouped.get(key);
    const activityTs = Number.isFinite(mtimeMs) ? mtimeMs : meta.timestamp;
    if (!existing) {
      grouped.set(key, {
        realPath: meta.projectPath,
        sessionCount: 1,
        lastActivity: activityTs || null,
        createdAt: meta.createdAt,
      });
      continue;
    }

    existing.sessionCount += 1;
    if (meta.createdAt !== undefined)
      existing.createdAt = Math.min(existing.createdAt ?? meta.createdAt, meta.createdAt);
    if (activityTs && (existing.lastActivity === null || activityTs > existing.lastActivity)) {
      existing.lastActivity = activityTs;
    }
  }

  const out: Project[] = [];
  for (const agg of grouped.values()) {
    const dirName = agg.realPath;
    const id = makeProjectId('copilot', dirName);
    out.push({
      id,
      agent: 'copilot',
      dirName,
      realPath: agg.realPath,
      displayName: displayNameFor(agg.realPath),
      exists: await pathExists(agg.realPath),
      pinned: pinned.has(id),
      hidden: hidden.has(id),
      sessionCount: agg.sessionCount,
      lastActivity: agg.lastActivity,
      createdAt: agg.createdAt,
    });
  }
  return { projects: out, valid: true, candidateCount, parsedCount };
}

async function listCodexProjects(pinned: Set<string>, hidden: Set<string>): Promise<Project[]> {
  const groups = groupCodexSessionsByProject(await listCodexSessions());
  return Promise.all(
    groups.map(async (group) => {
      const id = makeProjectId('codex', group.realPath);
      return {
        id,
        agent: 'codex',
        dirName: group.realPath,
        realPath: group.realPath,
        displayName: displayNameFor(group.realPath),
        exists: await pathExists(group.realPath),
        pinned: pinned.has(id),
        hidden: hidden.has(id),
        sessionCount: group.sessionCount,
        lastActivity: group.lastActivity,
        createdAt: group.createdAt,
      };
    }),
  );
}

let discovery: Promise<Project[]> | undefined;
async function listDiscoveredProjects(): Promise<Project[]> {
  if (freshHistoryRead()) return discoverProjects();
  discovery ??= discoverProjects().finally(() => {
    discovery = undefined;
  });
  return structuredClone(await discovery);
}
async function discoverProjects(): Promise<Project[]> {
  const cfg = await loadConfig();
  const pinned = new Set(cfg.pinned);
  const hidden = new Set(cfg.hidden);

  const [claude, codex, gemini, copilotScan] = await Promise.all([
    listClaudeProjects(pinned, hidden),
    listCodexProjects(pinned, hidden),
    listGeminiProjects(pinned, hidden),
    listCopilotProjects(pinned, hidden),
  ]);
  const stabilizedCopilot = stabilizeCopilotProjects(lastSuccessfulCopilotProjects, copilotScan);
  if (copilotScan.valid && (copilotScan.candidateCount === 0 || copilotScan.parsedCount > 0)) {
    lastSuccessfulCopilotProjects = stabilizedCopilot;
  }
  const copilot = stabilizedCopilot.map((project) => ({
    ...project,
    pinned: pinned.has(project.id),
    hidden: hidden.has(project.id),
  }));

  const out = [...claude, ...codex, ...gemini, ...copilot];
  const orderIndex = (p: Project): number => {
    const ids = cfg.projectOrder?.[p.agent] ?? [];
    const i = ids.indexOf(p.id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  out.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.agent === b.agent) {
      const ai = orderIndex(a);
      const bi = orderIndex(b);
      if (ai !== bi) return ai - bi;
    }
    return (
      (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id)
    );
  });
  return out;
}

let lastProjectSnapshot: Project[] = [];
let registrationVersion = 0;

/** A display candidate only. Cleanup must independently inspect the selected session's cwd. */
export function knownProjectWorktree(projectId: string): Project['worktree'] {
  return lastProjectSnapshot.find((project) => project.id === projectId)?.worktree;
}
let inventoryRead: Promise<Project[]> | undefined;
export async function listProjects(fresh = false): Promise<Project[]> {
  if (fresh || freshHistoryRead()) return withFreshHistory(readProjects);
  if (!inventoryRead) {
    const request = withHistoryRead(readProjects).finally(() => {
      if (inventoryRead === request) inventoryRead = undefined;
    });
    inventoryRead = request;
  }
  return structuredClone(await inventoryRead);
}
async function readProjects(): Promise<Project[]> {
  const version = registrationVersion;
  const [discovered, stored, cfg] = await Promise.all([
    listDiscoveredProjects(),
    preferences.read(),
    loadConfig(),
  ]);
  const out = [...discovered];
  for (const registered of stored.projects) {
    const match = discovered.find(
      (project) =>
        project.agent === registered.agent &&
        normalizeProjectPath(project.realPath) ===
          normalizeProjectPath(registered.historyPath ?? registered.realPath),
    );
    if (match) {
      const project = {
        ...match,
        id: registered.id,
        realPath: registered.realPath,
        historyProjectId: match.id,
        createdAt: match.createdAt ?? registered.createdAt,
        displayName: displayNameFor(registered.realPath),
        exists: await pathExists(registered.realPath),
        pinned: cfg.pinned.includes(registered.id),
        hidden: cfg.hidden.includes(registered.id),
      };
      const index = out.findIndex((p) => p.id === match.id);
      if (index >= 0) out.splice(index, 1, project);
      else out.push(project);
      continue;
    }
    out.push({
      ...registered,
      dirName: `manual:${registered.realPath}`,
      displayName: displayNameFor(registered.realPath),
      exists: await pathExists(registered.realPath),
      pinned: cfg.pinned.includes(registered.id),
      hidden: cfg.hidden.includes(registered.id),
      sessionCount: 0,
      lastActivity: null,
    });
  }
  const decorated = await addProjectWorktreeMetadata(out);
  const arranged = await reconcileProjectOrder(decorated);
  const agentOrder = orderedAgents(arranged);
  const result = decorated
    .map((project) => ({
      ...project,
      pinned: arranged.pinned.includes(project.id),
      hidden: arranged.hidden.includes(project.id),
      createdAt:
        arranged.sidebarArrangement?.projects[project.agent]?.createdAt[project.id] ??
        project.createdAt,
    }))
    .sort((a, b) => {
      if (a.agent !== b.agent) return agentOrder.indexOf(a.agent) - agentOrder.indexOf(b.agent);
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const order = arranged.projectOrder[a.agent] ?? [];
      return order.indexOf(a.id) - order.indexOf(b.id);
    });
  if (version === registrationVersion) lastProjectSnapshot = result;
  return result;
}

export async function createProject(options: NewProjectOptions): Promise<Project> {
  if (!options || !AGENT_IDS.includes(options.agent)) throw new Error('Choose a valid agent.');
  if (options.mode !== 'folder' && options.mode !== 'worktree')
    throw new Error('Invalid project mode.');
  validateSessionName(options.sessionTitle);
  if (
    (options.fetchLatestBase !== undefined && typeof options.fetchLatestBase !== 'boolean') ||
    (options.fetchLatestBase && options.mode !== 'worktree')
  )
    throw new Error('Fetching a base branch is only available for worktree creation.');
  if (
    typeof options.basePath !== 'string' ||
    !isAbsolute(options.basePath) ||
    !(await pathExists(options.basePath))
  ) {
    throw new Error('Choose an existing absolute project folder.');
  }
  const realPath =
    options.mode === 'worktree'
      ? await createProjectWorktree({
          basePath: options.basePath,
          branch: options.branch ?? '',
          startPoint: options.startPoint || 'HEAD',
          targetPath: options.targetPath ?? '',
          fetchLatestBase: options.fetchLatestBase,
        })
      : normalize(options.basePath);
  // Registration is path-scoped; the sidebar's full provider/Git inventory is not a launch gate.
  const [stored, cfg] = await Promise.all([preferences.read(), loadConfig()]);
  const registered = stored.projects.find(
    (project) =>
      project.agent === options.agent &&
      normalizeProjectPath(project.realPath) === normalizeProjectPath(realPath),
  );
  const snapshot = lastProjectSnapshot.find(
    (project) =>
      project.agent === options.agent &&
      normalizeProjectPath(project.realPath) === normalizeProjectPath(realPath),
  );
  const historyPath =
    options.agent === 'copilot'
      ? ((await findProjectRepositoryRoot(realPath)) ?? realPath)
      : realPath;
  const historyId =
    registered || snapshot || options.agent === 'codex' || options.agent === 'copilot'
      ? null
      : await findHistoryProjectId(options.agent, historyPath);
  const id =
    registered?.id ??
    snapshot?.id ??
    historyId ??
    `${options.agent}:manual:${normalizeProjectPath(realPath)}`;
  const project: Project = {
    ...snapshot,
    worktree: undefined,
    id,
    agent: options.agent,
    realPath,
    dirName: id.slice(id.indexOf(':') + 1),
    displayName: displayNameFor(realPath),
    exists: true,
    pinned: cfg.pinned.includes(id),
    hidden: cfg.hidden.includes(id),
    createdAt: snapshot?.createdAt ?? registered?.createdAt ?? Date.now(),
    sessionCount: snapshot?.sessionCount ?? 0,
    lastActivity: snapshot?.lastActivity ?? null,
  };
  // Retain correct grouping when opening an existing linked checkout, without inspecting other paths.
  const [decorated] = await addProjectWorktreeMetadata([project]);
  if (decorated.worktree) {
    const parentKey = normalizeProjectPath(await realpath(decorated.worktree.parentPath));
    const parent = stored.projects.find(
      (item) =>
        item.agent === options.agent &&
        normalizeProjectPath(item.realPath) === normalizeProjectPath(options.basePath),
    );
    if (parent && normalizeProjectPath(await realpath(parent.realPath)) === parentKey)
      decorated.worktree.parentPath = parent.realPath;
  }
  try {
    await preferences.registerProject(
      { id, agent: options.agent, realPath, historyPath },
      await eligibleRecentFolders([options.mode === 'worktree' ? options.basePath : realPath]),
    );
  } catch (error) {
    throw new Error(
      `Folder is ready at "${realPath}", but saving the project failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  ++registrationVersion;
  inventoryRead = undefined;
  lastProjectSnapshot = [...lastProjectSnapshot.filter((item) => item.id !== id), decorated];
  await reconcileProjectOrder(lastProjectSnapshot);
  return decorated;
}

export async function resolveHistoryProjectId(projectId: string): Promise<string | null> {
  const registered = (await preferences.read()).projects.find((p) => p.id === projectId);
  if (!registered && projectId.includes(':manual:'))
    throw new Error(`Unknown registered project: ${projectId}`);
  if (!registered || !projectId.includes(':manual:')) return projectId;
  return findHistoryProjectId(registered.agent, registered.historyPath ?? registered.realPath);
}

async function findHistoryProjectId(agent: AgentId, path: string): Promise<string | null> {
  // Resolve only this provider's history address, without inventory counts or Git decoration.
  if (agent === 'copilot' || agent === 'codex') return makeProjectId(agent, path);
  if (agent !== 'claude' && agent !== 'gemini') return null;
  const root = agent === 'claude' ? CLAUDE_ROOT : GEMINI_TMP_ROOT;
  let directories;
  try {
    directories = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  for (const entry of directories) {
    if (!entry.isDirectory()) continue;
    const directory = entry.name;
    let historyPath: string;
    if (agent === 'claude') {
      const history = await claudeHistory(directory);
      if (!history) continue;
      historyPath = history.realPath;
    } else {
      try {
        historyPath = (await readFile(join(root, directory, '.project_root'), 'utf8')).trim();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    }
    if (normalizeProjectPath(historyPath) === normalizeProjectPath(path))
      return makeProjectId(agent, directory);
  }
  return null;
}

/** Validate the selected launch address without reading the all-project inventory or Git metadata. */
export async function resolveLaunchProject(
  projectId: string,
  agent: AgentId,
): Promise<{ realPath: string }> {
  if (!freshHistoryRead()) return withFreshHistory(() => resolveLaunchProject(projectId, agent));
  const registered = (await preferences.read()).projects.find(
    (project) => project.id === projectId && project.agent === agent,
  );
  if (registered) return { realPath: registered.realPath };
  if (
    projectId.includes(':manual:') ||
    !lastProjectSnapshot.some((project) => project.id === projectId && project.agent === agent)
  )
    throw new Error('Managed launch project identity is unavailable.');
  const realPath = await resolveHistoryProjectPath(projectId);
  if (!(await pathExists(realPath))) throw new Error('Managed launch checkout is unavailable.');
  return { realPath };
}

export async function resolveHistoryProjectPath(projectId: string): Promise<string> {
  const registered = (await preferences.read()).projects.find(
    (project) => project.id === projectId,
  );
  if (registered) return registered.realPath;
  const colon = projectId.indexOf(':');
  const agent = projectId.slice(0, colon);
  const directory = projectId.slice(colon + 1);
  if (agent === 'claude') {
    const history = await claudeHistory(directory);
    if (history) return history.realPath;
  }
  if (agent === 'gemini')
    return (await readFile(join(GEMINI_TMP_ROOT, directory, '.project_root'), 'utf8')).trim();
  if (agent === 'copilot' || agent === 'codex') return directory;
  throw new Error(`Cannot resolve history project path: ${projectId}`);
}

async function deleteProjectHistory(projectId: string): Promise<void> {
  const registered = (await preferences.read()).projects.find((p) => p.id === projectId);
  if (
    registered?.agent === 'copilot' &&
    registered.historyPath &&
    normalizeProjectPath(registered.realPath) !== normalizeProjectPath(registered.historyPath)
  ) {
    // Subfolder registrations share repository history with other workspaces.
    return;
  }
  if (projectId.includes(':manual:')) {
    const historyId = await resolveHistoryProjectId(projectId);
    if (historyId) await deleteProjectHistory(historyId);
    return;
  }
  const colon = projectId.indexOf(':');
  if (colon < 0) throw new Error(`Invalid projectId: ${projectId}`);
  const agent = projectId.slice(0, colon) as AgentId;
  const dirName = projectId.slice(colon + 1);

  if (agent === 'claude') {
    await rm(join(CLAUDE_ROOT, dirName), { recursive: true, force: true });
  } else if (agent === 'codex') {
    await deleteCodexProject(dirName);
  } else if (agent === 'gemini') {
    await rm(join(GEMINI_TMP_ROOT, dirName), { recursive: true, force: true });
  } else if (agent === 'copilot') {
    const target = normalizeProjectPath(dirName);
    let entries: string[];
    try {
      entries = await readdir(COPILOT_SESSION_STATE_ROOT);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      entries = [];
    }
    for (const sessionDirName of entries) {
      const sessionDir = join(COPILOT_SESSION_STATE_ROOT, sessionDirName);
      try {
        if (!(await stat(sessionDir)).isDirectory()) continue;
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
        throw error;
      }
      const eventsPath = join(sessionDir, 'events.jsonl');
      const meta = await readCopilotSessionStart(eventsPath, true);
      if (!meta) continue;
      if (normalizeProjectPath(meta.projectPath) !== target) continue;
      await rm(sessionDir, { recursive: true, force: true });
    }
  } else {
    throw new Error(`Delete not supported for agent: ${agent}`);
  }
}

export async function deleteProject(projectId: string): Promise<void> {
  await withFreshHistory(() => deleteProjectHistory(projectId));
  lastSuccessfulCopilotProjects = removeProjectsFromSnapshot(lastSuccessfulCopilotProjects, [
    projectId,
  ]);
  await forgetProject(projectId);
  await preferences.forgetProject(projectId);
}

export async function deleteMissingProjects(projectIds: string[]): Promise<void> {
  if (projectIds.length === 0) throw new Error('No projects selected');
  const targets = validateMissingProjectIds(await listProjects(true), projectIds);
  for (const project of targets) {
    if (await pathExists(project.realPath)) {
      throw new Error(`Project is not missing: ${project.id}`);
    }
  }
  for (const project of targets) {
    await deleteProjectHistory(project.id);
    lastSuccessfulCopilotProjects = removeProjectsFromSnapshot(lastSuccessfulCopilotProjects, [
      project.id,
    ]);
    await forgetProject(project.id);
    await preferences.forgetProject(project.id);
  }
}
