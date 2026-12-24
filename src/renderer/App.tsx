import {
  Fragment,
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import type { ImperativePanelGroupHandle } from 'react-resizable-panels';
import { projectedPanelSizes, dividerPane } from '../shared/pane-visibility';
import { useAppStore } from './store/app-store';
import { StatusBar } from './components/StatusBar';
import { AppHeader } from './components/AppHeader';
import { OperationNotices } from './components/OperationNotices';
import { subscribeActivity } from './store/activity-store';
import { subscribeManagedSessions } from './store/managed-sessions';
import type { PaneId } from '../shared/types';
import { INVENTORY_AUTO_REFRESH_MS } from '../shared/constants';
import { sessionTabLabelSuffix } from '../shared/session-terminals';
import { handleSessionTabShortcut } from './session-shortcuts';

const Sidebar = lazy(async () => ({
  default: (await import('./components/Sidebar')).Sidebar,
}));
const TerminalTabs = lazy(async () => ({
  default: (await import('./components/TerminalTabs')).TerminalTabs,
}));
const Explorer = lazy(async () => ({
  default: (await import('./components/Explorer')).Explorer,
}));
const GitPanel = lazy(async () => ({
  default: (await import('./components/GitPanel')).GitPanel,
}));
const AboutDialog = lazy(async () => ({
  default: (await import('./components/AboutDialog')).AboutDialog,
}));
const AgentLaunchDialog = lazy(async () => ({
  default: (await import('./components/AgentLaunchDialog')).AgentLaunchDialog,
}));

function PaneFallback() {
  return <div className="pane-loading">Loading…</div>;
}

function WorkspaceDivider({ order, index }: { order: PaneId[]; index: number }) {
  const { pane, left, paired } = dividerPane(order, index);
  const collapsed = useAppStore((s) => s.layout?.hiddenPanes?.includes(pane) ?? false);
  const unavailable = useAppStore((s) => !s.layout || s.layoutSaving);
  const toggle = useAppStore((s) => s.togglePaneVisibility);
  const name = pane === 'sidebar' ? 'project sidebar' : 'files and Git sidebar';
  const label = `${collapsed ? 'Show' : 'Hide'} ${name}`;

  return (
    <div
      className="workspace-divider"
      data-side={left ? 'left' : 'right'}
      data-paired={paired ? index : undefined}
    >
      <PanelResizeHandle
        className="resize-handle"
        disabled={collapsed}
        style={{ display: collapsed ? 'none' : undefined }}
      />
      <button
        type="button"
        className="pane-edge-toggle"
        aria-label={label}
        aria-controls={`pane-${pane}`}
        aria-expanded={!collapsed}
        title={label}
        disabled={unavailable}
        onClick={() => void toggle(pane)}
      >
        <span aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={left !== collapsed ? 'M10 3 5 8l5 5' : 'M6 3l5 5-5 5'} />
          </svg>
        </span>
      </button>
    </div>
  );
}

function RightColumn() {
  return (
    <PanelGroup direction="vertical" autoSaveId="parallel-agents-right-layout">
      <Panel defaultSize={60} minSize={20}>
        <Explorer />
      </Panel>
      <PanelResizeHandle className="resize-handle-h" />
      <Panel defaultSize={40} minSize={15}>
        <GitPanel />
      </Panel>
    </PanelGroup>
  );
}

export default function App() {
  const launchSettingsAgent = useAppStore((s) => s.launchSettingsAgent);
  const showAgentLaunchSettings = useAppStore((s) => s.showAgentLaunchSettings);
  const refreshProjectsAndAgents = useAppStore((s) => s.refreshProjectsAndAgents);
  const subscribeGitChanges = useAppStore((s) => s.subscribeGitChanges);
  const loadLayout = useAppStore((s) => s.loadLayout);
  const layout = useAppStore((s) => s.layout);
  const updateLayoutSizes = useAppStore((s) => s.updateLayoutSizes);
  const loadTheme = useAppStore((s) => s.loadTheme);
  const loadSettings = useAppStore((s) => s.loadSettings);
  const loadSidebarTree = useAppStore((s) => s.loadSidebarTree);
  const openTabs = useAppStore((s) => s.openTabs);
  const tabProjectId = useAppStore((s) => s.tabProjectId);
  const tabSessionId = useAppStore((s) => s.tabSessionId);
  const managedTabs = useAppStore((s) => s.managedTabs);
  const sessions = useAppStore((s) => s.sessions);
  const findProject = useAppStore((s) => s.findProject);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const panelGroup = useRef<ImperativePanelGroupHandle>(null);
  const currentLayout = useRef(layout);
  currentLayout.current = layout;
  const appliedVisibility = useRef('');
  const resizingVisibility = useRef(false);

  useEffect(() => subscribeActivity(), []);
  useEffect(() => subscribeManagedSessions(), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const state = useAppStore.getState();
      const modalOpen = !!document.querySelector(
        'dialog[open], .modal-backdrop, .modal-overlay, .diff-backdrop',
      );
      handleSessionTabShortcut(
        event,
        state.openTabs,
        state.activeTabId,
        state.setActiveTab,
        modalOpen,
      );
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    void refreshProjectsAndAgents();
    loadLayout();
    loadTheme();
    loadSettings();
    void loadSidebarTree();
    const off = subscribeGitChanges();
    return off;
  }, [
    refreshProjectsAndAgents,
    loadLayout,
    loadTheme,
    loadSettings,
    loadSidebarTree,
    subscribeGitChanges,
  ]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshProjectsAndAgents();
    }, INVENTORY_AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refreshProjectsAndAgents]);

  useEffect(() => {
    const off = window.api.window.onFullscreenChange((on) => setFullscreen(on));
    return off;
  }, []);

  useEffect(() => {
    (window as unknown as { __getOpenTabs: () => string[] }).__getOpenTabs = () =>
      openTabs.map((tabId) => {
        const projectId = tabProjectId[tabId] ?? tabId;
        const project = findProject(projectId);
        if (!project) return tabId;
        const sessionId = tabSessionId[tabId] ?? null;
        if (!sessionId) return managedTabs[tabId]?.sessionTitle || project.displayName;
        const session = (sessions[projectId] ?? []).find((item) => item.id === sessionId);
        return sessionTabLabelSuffix(session?.title ?? '', sessionId);
      });
  }, [openTabs, tabProjectId, tabSessionId, sessions, findProject, managedTabs]);

  const panes = useMemo(
    () => ({
      sidebar: {
        node: (
          <Suspense fallback={<PaneFallback />}>
            <Sidebar onAbout={() => setAboutOpen(true)} />
          </Suspense>
        ),
        minSize: 14,
        maxSize: 40 as number | undefined,
      },
      middle: {
        node: (
          <div className="middle">
            <Suspense fallback={<PaneFallback />}>
              <TerminalTabs />
            </Suspense>
          </div>
        ),
        minSize: 20,
        maxSize: undefined as number | undefined,
      },
      right: {
        node: (
          <Suspense fallback={<PaneFallback />}>
            <RightColumn />
          </Suspense>
        ),
        minSize: 14,
        maxSize: 50 as number | undefined,
      },
    }),
    [],
  );

  const order: [PaneId, PaneId, PaneId] = layout?.order ?? ['sidebar', 'middle', 'right'];
  const sizes: [number, number, number] = layout?.sizes ?? [20, 58, 22];
  const groupKey = order.join('-');
  const hidden = layout?.hiddenPanes ?? [];
  const visibilityKey = `${groupKey}:${hidden.join(',')}`;
  const visibilityChanged = appliedVisibility.current !== visibilityKey;
  const layoutReady = layout !== null;
  if (visibilityChanged) resizingVisibility.current = true;
  useLayoutEffect(() => {
    const current = currentLayout.current;
    if (!current) return;
    resizingVisibility.current = true;
    panelGroup.current?.setLayout(projectedPanelSizes(current));
    appliedVisibility.current = visibilityKey;
    const frame = requestAnimationFrame(() => {
      resizingVisibility.current = false;
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [visibilityKey, layoutReady]);

  return (
    <div className="app">
      <AppHeader fullscreen={fullscreen} />
      <div className="app-body">
        <PanelGroup
          key={groupKey}
          ref={panelGroup}
          direction="horizontal"
          onLayout={(s) => {
            if (!resizingVisibility.current) updateLayoutSizes(s);
          }}
        >
          {order.map((paneId, i) => {
            const pane = panes[paneId];
            const collapsed = hidden.some((id) => id === paneId);
            return (
              <Fragment key={paneId}>
                <Panel
                  id={`workspace-${paneId}`}
                  order={i}
                  defaultSize={sizes[i]}
                  minSize={collapsed ? 0 : pane.minSize}
                  maxSize={collapsed ? 0 : pane.maxSize}
                >
                  <div
                    id={`pane-${paneId}`}
                    className="workspace-pane"
                    data-pane={paneId}
                    hidden={collapsed}
                    aria-hidden={collapsed}
                  >
                    {pane.node}
                  </div>
                </Panel>
                {i < order.length - 1 && <WorkspaceDivider order={order} index={i} />}
              </Fragment>
            );
          })}
        </PanelGroup>
      </div>
      <StatusBar />
      <OperationNotices />
      <Suspense fallback={null}>
        {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
        {launchSettingsAgent && (
          <AgentLaunchDialog
            key={launchSettingsAgent}
            agent={launchSettingsAgent}
            onClose={() => showAgentLaunchSettings(null)}
          />
        )}
      </Suspense>
    </div>
  );
}
