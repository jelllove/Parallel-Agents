import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { saveStartupTabs, takeStartupTabs } from '../src/main/startup-tabs.ts';
import { useAppStore } from '../src/renderer/store/app-store.ts';
import { captureOpenTabs, reopenTabs } from '../src/renderer/store/startup-tabs.ts';

const project = {
  id: 'claude:repo',
  agent: 'claude',
  realPath: '/repo',
  displayName: 'repo',
  exists: true,
};
const tab = { projectId: project.id, agent: project.agent, sessionId: 'abc-1', active: true };
const session = {
  id: tab.sessionId,
  agent: tab.agent,
  projectId: project.id,
  title: 'Original session',
};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pa-startup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'startup.json');
}

test('startup file is consumed once, strips display labels and commands, and opting out clears stale tabs', async (t) => {
  const path = await fixture(t);
  await saveStartupTabs(path, [
    { ...tab, label: 'Private conversation', command: 'never run', cwd: '/other' },
  ]);
  assert.doesNotMatch(await readFile(path, 'utf8'), /Private|never run|other/);
  const reads = await Promise.all([takeStartupTabs(path), takeStartupTabs(path)]);
  assert.deepEqual(reads.flat(), [tab]);
  assert.deepEqual(await takeStartupTabs(path), []);
  await saveStartupTabs(path, [tab]);
  await saveStartupTabs(path, []);
  assert.deepEqual(await takeStartupTabs(path), []);
});

test('invalid startup data cannot become a command or a different provider', async (t) => {
  const path = await fixture(t);
  for (const invalid of [
    { sessionId: 'a; echo hi' },
    { sessionId: '--help' },
    { agent: 'codex' },
    { agent: 'unknown' },
    { active: 'yes' },
  ]) {
    await assert.rejects(saveStartupTabs(path, [{ ...tab, ...invalid }]));
  }
  await writeFile(path, 'broken');
  await assert.rejects(takeStartupTabs(path), /Startup tabs preserved/);
  const [preserved] = await readdir(dirname(path));
  assert.match(preserved, /\.pending$/);
  assert.equal(await readFile(join(dirname(path), preserved), 'utf8'), 'broken');
  assert.deepEqual(await takeStartupTabs(path), []);
});

function setup(t) {
  const previous = globalThis.window;
  globalThis.window = {
    api: {
      sessions: {
        listForProject: async () => [session],
        listIdsForProject: async () => [session.id],
      },
    },
  };
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    projects: [project],
    agentStatus: { claude: { available: true, path: '/bin/claude' } },
  });
  t.after(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    globalThis.window = previous;
  });
}

test('reopens exact sessions and distinct unlinked tabs in order with active tab and shell state', async (t) => {
  setup(t);
  const draft = { ...tab, sessionId: null, active: false, draftTitle: 'Draft' };
  const shell = { profile: 'default', visible: false };
  await reopenTabs([draft, { ...tab, shell }, { ...draft, draftTitle: 'Second' }]);
  const state = useAppStore.getState();
  const [first, second, third] = state.openTabs;
  assert.equal(state.openTabs.length, 3);
  assert.equal(state.activeTabId, second);
  assert.equal(state.selectedProjectId, project.id);
  assert.equal(state.tabSessionId[second], session.id);
  assert.equal(state.tabShellOpened[second], true);
  assert.equal(state.tabShellVisible[second], false);
  assert.deepEqual(state.pendingInitialCommand[second], {
    command: 'claude --resume abc-1',
    extraPath: ['/bin'],
  });
  assert.equal(state.pendingInitialCommand[first].command, 'claude');
  assert.notEqual(state.managedTabs[first].launchId, state.managedTabs[third].launchId);
  assert.deepEqual(state.tabSessionBaseline[first], [session.id]);
  assert.deepEqual(
    captureOpenTabs().map((t) => t.label),
    ['Draft', 'Original session', 'Second'],
  );
  assert.deepEqual(captureOpenTabs()[1], { ...tab, shell, label: 'Original session' });
});

test('missing histories, projects and CLIs are skipped without guessing another conversation', async (t) => {
  setup(t);
  useAppStore.setState({ projects: [project, { ...project, id: 'codex:repo', agent: 'codex' }] });
  await reopenTabs([
    { ...tab, sessionId: 'lost' },
    { ...tab, projectId: 'claude:missing' },
    { ...tab, projectId: 'codex:repo', agent: 'codex' },
    tab,
    tab,
  ]);
  assert.deepEqual(useAppStore.getState().openTabs, ['claude:repo::session:abc-1']);
});

test('new user activity during startup wins over a delayed restore', async (t) => {
  setup(t);
  const pending = Promise.withResolvers();
  globalThis.window.api.sessions.listForProject = () => pending.promise;
  const restoring = reopenTabs([tab]);
  useAppStore.setState({ openTabs: ['manual'], activeTabId: 'manual' });
  pending.resolve([session]);
  await restoring;
  assert.deepEqual(useAppStore.getState().openTabs, ['manual']);
});
