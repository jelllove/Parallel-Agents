import { extraPathFor, resumeCommandFor, startCommandFor } from '../../shared/agent-commands.ts';
import { commandAgent } from '../../shared/agent-launch.ts';
import { makeSessionTabKey, sessionTabLabelSuffix } from '../../shared/session-terminals.ts';
import type { Session, StartupTab } from '../../shared/types.ts';
import { useAppStore, sessionHistoryRevision, type AppState } from './app-store.ts';
import { useBackgroundOperations } from './background-operations.ts';

export function captureOpenTabs(): (StartupTab & { label: string })[] {
  const state = useAppStore.getState();
  return state.openTabs.map((id) => {
    const projectId = state.tabProjectId[id] ?? id;
    const sessionId = state.tabSessionId[id] ?? null;
    const draftTitle = !sessionId ? state.managedTabs[id]?.sessionTitle : undefined;
    const title = state.sessions[projectId]?.find((s) => s.id === sessionId)?.title;
    const label = sessionId
      ? sessionTabLabelSuffix(title ?? '', sessionId)
      : draftTitle || state.findProject(projectId)?.displayName || projectId;
    return {
      label,
      projectId,
      agent: state.tabAgent[id],
      sessionId,
      active: state.activeTabId === id,
      ...(draftTitle ? { draftTitle } : {}),
      ...(state.tabShellOpened[id]
        ? {
            shell: {
              profile: state.tabShellProfile[id] ?? 'default',
              visible: !!state.tabShellVisible[id],
            },
          }
        : {}),
    };
  });
}

// Resolve all identities before mounting terminals. No guessing by name, recency or tab suffix.
export async function reopenTabs(tabs: StartupTab[]) {
  if (!tabs.length) return;
  const initial = useAppStore.getState();
  const revision = sessionHistoryRevision();
  const notify = useBackgroundOperations.getState().notifyError;
  if (initial.openTabs.length || initial.selectedProjectId) {
    notify('Tabs not reopened', 'The workspace is already in use.');
    return;
  }
  const projects = new Map(initial.projects.map((p) => [p.id, p]));
  const available = tabs.filter((tab) => {
    const project = projects.get(tab.projectId);
    return (
      project?.exists && project.agent === tab.agent && initial.agentStatus[tab.agent]?.available
    );
  });
  const histories = new Map<string, Session[]>();
  const baselines = new Map<string, string[]>();
  const linkedProjects = new Set(
    available.filter((tab) => tab.sessionId).map((tab) => tab.projectId),
  );
  // Read each project once. A sidebar refresh can supersede a store load while we are waiting.
  await Promise.all(
    [...new Set(available.map((tab) => tab.projectId))].map(async (id) => {
      try {
        if (linkedProjects.has(id)) {
          histories.set(id, await window.api.sessions.listForProject(id, true));
        }
        const agent = projects.get(id)?.agent;
        if (
          agent !== 'aider' &&
          agent !== 'antigravity' &&
          available.some((tab) => tab.projectId === id && !tab.sessionId)
        ) {
          baselines.set(id, await window.api.sessions.listIdsForProject(id));
        }
      } catch (error) {
        notify(
          'Could not load session history',
          error instanceof Error ? error.message : String(error),
        );
      }
    }),
  );
  const state = useAppStore.getState();
  if (
    state.openTabs !== initial.openTabs ||
    state.selectedProjectId ||
    revision !== sessionHistoryRevision()
  ) {
    notify('Tabs not reopened', 'The workspace changed during startup.');
    return;
  }
  const next: Pick<
    AppState,
    | 'openTabs'
    | 'activeTabId'
    | 'tabProjectId'
    | 'tabSessionId'
    | 'tabAgent'
    | 'managedTabs'
    | 'tabSessionBaseline'
    | 'pendingInitialCommand'
    | 'tabShellProfile'
    | 'tabShellOpened'
    | 'tabShellVisible'
  > = {
    openTabs: [],
    activeTabId: null,
    tabProjectId: {},
    tabSessionId: {},
    tabAgent: {},
    managedTabs: {},
    tabSessionBaseline: {},
    pendingInitialCommand: {},
    tabShellProfile: {},
    tabShellOpened: {},
    tabShellVisible: {},
  };
  const seen = new Set<string>();
  for (const { projectId, agent, sessionId, active, draftTitle, shell } of available) {
    const project = state.findProject(projectId);
    if (
      !project?.exists ||
      project.agent !== agent ||
      project.realPath !== projects.get(projectId)?.realPath ||
      !state.agentStatus[agent]?.available
    )
      continue;
    const command = sessionId ? resumeCommandFor(agent, sessionId) : startCommandFor(agent);
    if (commandAgent(command) !== agent) continue;
    const id = sessionId
      ? makeSessionTabKey(projectId, sessionId)
      : `${projectId}::new:${crypto.randomUUID()}`;
    if (sessionId) {
      const key = `${agent}:${sessionId}`;
      if (
        seen.has(key) ||
        !histories
          .get(projectId)
          ?.some((s) => s.id === sessionId && s.agent === agent && s.projectId === projectId)
      )
        continue;
      seen.add(key);
    } else {
      if (agent !== 'aider' && agent !== 'antigravity') {
        const baseline = baselines.get(projectId);
        if (!baseline) continue;
        next.tabSessionBaseline[id] = baseline;
      }
      next.managedTabs[id] = {
        launchId: crypto.randomUUID(),
        createdAt: Date.now(),
        sessionTitle: draftTitle,
      };
    }
    next.openTabs.push(id);
    next.tabProjectId[id] = projectId;
    next.tabSessionId[id] = sessionId;
    next.tabAgent[id] = agent;
    next.pendingInitialCommand[id] = {
      command,
      extraPath: extraPathFor(state.agentStatus[agent].path),
    };
    next.tabShellProfile[id] = shell?.profile ?? 'default';
    if (shell) {
      next.tabShellOpened[id] = true;
      next.tabShellVisible[id] = shell.visible;
    }
    if (active) next.activeTabId = id;
  }
  next.activeTabId ??= next.openTabs[0] ?? null;
  if (next.activeTabId)
    useAppStore.setState({
      ...next,
      sessions: { ...state.sessions, ...Object.fromEntries(histories) },
      selectedProjectId: next.tabProjectId[next.activeTabId],
    });
  const skipped = tabs.length - next.openTabs.length;
  if (skipped)
    notify(
      `Could not reopen ${skipped} tab(s)`,
      'Check the project folders, installed CLIs and session histories.',
    );
}
