import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsPromises from 'node:fs/promises';

async function backend(home, { rejectGit = false } = {}) {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'pa-project-backend-bundle-'));
  const outputFile = join(outputDirectory, 'backend.cjs');
  const result = await build({
    stdin: {
      contents:
        "export * from './src/main/projects.ts'; export * from './src/main/sessions.ts'; export * from './src/main/session-arrangement-service.ts'; export { preferences } from './src/main/preferences-store.ts'; export { setProjectOrder, setProjectPinned } from './src/main/config.ts';",
      resolveDir: process.cwd(),
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    write: false,
    plugins: [
      {
        name: 'isolated-application-home',
        setup(builder) {
          if (rejectGit) {
            builder.onResolve({ filter: /^(node:)?child_process$/ }, () => ({
              path: 'blocked-process',
              namespace: 'test-process',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'test-process' }, () => ({
              contents:
                'export function execFile() { throw new Error("Unrelated Git subprocess"); } export const exec = execFile;',
            }));
          }
          builder.onResolve({ filter: /^(electron|os)$/ }, (args) => ({
            path: args.path,
            namespace: 'test-home',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'test-home' }, (args) => ({
            contents:
              args.path === 'electron'
                ? 'export const app = { getPath: () => process.env.PARALLEL_AGENTS_TEST_HOME };'
                : 'export const homedir = () => process.env.PARALLEL_AGENTS_TEST_HOME;',
          }));
        },
      },
    ],
  });
  await writeFile(outputFile, result.outputFiles[0].text, 'utf8');
  const bundledRequire = createRequire(outputFile);
  const previousHome = process.env.PARALLEL_AGENTS_TEST_HOME;
  process.env.PARALLEL_AGENTS_TEST_HOME = home;
  try {
    return bundledRequire(outputFile);
  } finally {
    if (previousHome === undefined) delete process.env.PARALLEL_AGENTS_TEST_HOME;
    else process.env.PARALLEL_AGENTS_TEST_HOME = previousHome;
    await rm(outputDirectory, { recursive: true, force: true });
  }
}

test('Current Folder registration and launch lookup never scan unrelated providers or query unrelated Git checkouts', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-folder-start-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(home, 'selected');
  const unrelated = join(home, 'unrelated');
  await mkdir(folder);
  await mkdir(join(unrelated, '.git'), { recursive: true });
  for (const [directory, cwd] of [
    ['selected-history', folder],
    ['unrelated-history', unrelated],
  ]) {
    const history = join(home, '.claude', 'projects', directory);
    await mkdir(history, { recursive: true });
    await writeFile(
      join(history, 'one.jsonl'),
      JSON.stringify({ type: 'user', cwd, message: { content: directory } }) + '\n',
    );
  }
  const api = await backend(home, { rejectGit: true });
  const reads = [];
  const warning = t.mock.method(console, 'warn', () => {});
  const originalRead = fsPromises.readdir;
  t.mock.method(fsPromises, 'readdir', async (...args) => {
    reads.push(String(args[0]));
    return originalRead(...args);
  });
  const registered = await api.createProject({
    agent: 'claude',
    mode: 'folder',
    basePath: folder,
    sessionTitle: 'Fast start',
  });
  assert.equal(registered.id, 'claude:selected-history');
  assert.equal(registered.realPath, folder);
  assert.equal(registered.worktree, undefined);
  assert.equal(
    warning.mock.callCount(),
    0,
    'unrelated Git failures must not be hidden as optional metadata warnings',
  );
  assert.ok(
    !reads.some((path) => /[\\/]\.(codex|copilot|gemini)([\\/]|$)/.test(path)),
    `Unrelated provider read: ${reads}`,
  );
  assert.ok(
    !reads.some((path) => path.endsWith('unrelated-history')),
    `Unrelated history parsed: ${reads}`,
  );
  const resolved = await api.resolveLaunchProject(registered.id, 'claude');
  assert.equal(resolved.realPath, folder);
  await assert.rejects(api.resolveLaunchProject(registered.id, 'codex'), /unavailable|identity/i);
});

test('empty Claude history folders never create phantom cleanup targets for dotted or worktree paths', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-empty-history-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const api = await backend(home);
  const folder = join(home, 'My.Project');
  await mkdir(folder);
  const registered = await api.createProject({
    agent: 'claude',
    mode: 'folder',
    basePath: folder,
    sessionTitle: 'Keep me',
  });
  const root = join(home, '.claude', 'projects');
  const empty = join(root, 'C--fixture-My-Project');
  const worktree = join(root, 'C--fixture-repo-worktrees-feat-123-resolve');
  await mkdir(join(empty, 'memory'), { recursive: true });
  await mkdir(worktree);
  const inventory = await api.listProjects(true);
  assert.deepEqual(
    inventory.map((p) => p.id),
    [registered.id],
  );
  assert.equal(inventory[0].exists, true);
  await assert.rejects(api.deleteMissingProjects(['claude:C--fixture-My-Project']));
  assert.deepEqual(await readdir(empty), ['memory']);
  const missing = join(home, 'removed-checkout');
  await writeFile(
    join(worktree, 'session.jsonl'),
    JSON.stringify({ cwd: missing, type: 'user', message: { content: 'Real history' } }) + '\n',
  );
  const refreshed = await api.listProjects(true);
  assert.deepEqual(
    refreshed.filter((p) => !p.exists).map((p) => p.realPath),
    [missing],
  );
});

test('Antigravity folder registrations survive restart independently of Gemini', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-antigravity-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(home, 'repo');
  await mkdir(folder);
  const api = await backend(home);
  const options = { mode: 'folder', basePath: folder, sessionTitle: 'New' };
  const project = await api.createProject({ ...options, agent: 'antigravity' });
  await api.createProject({ ...options, agent: 'gemini' });
  const restarted = await backend(home);
  assert.match(project.id, /^antigravity:manual:/);
  assert.deepEqual((await restarted.listProjects()).map((p) => p.agent).sort(), [
    'antigravity',
    'gemini',
  ]);
  assert.equal((await restarted.resolveLaunchProject(project.id, 'antigravity')).realPath, folder);
  assert.deepEqual(await restarted.listSessionsForProject(project.id), []);
});

test('inventory requested after registration does not reuse an older in-flight project list', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-register-in-flight-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const repo = join(home, 'workspace');
  await mkdir(repo);
  const api = await backend(home);
  const read = api.preferences.read.bind(api.preferences);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  let first = true;
  t.mock.method(api.preferences, 'read', async () => {
    const result = await read();
    if (first) {
      first = false;
      started.resolve();
      await release.promise;
    }
    return result;
  });
  const before = api.listProjects();
  await started.promise;
  try {
    const created = await api.createProject({
      agent: 'claude',
      mode: 'folder',
      basePath: repo,
      sessionTitle: 'New',
    });
    const after = api.listProjects();
    release.resolve();
    await before;
    assert.ok((await after).some((p) => p.id === created.id));
  } finally {
    release.resolve();
    await before;
  }
});

test('manual draft titles transfer only to explicitly linked native identities and persist without overwriting rename', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-title-link-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(home, 'repo');
  await mkdir(folder);
  const api = await backend(home);
  const project = await api.createProject({
    agent: 'codex',
    mode: 'folder',
    basePath: folder,
    sessionTitle: 'Chosen title',
  });
  const histories = join(home, '.codex', 'sessions');
  await mkdir(histories, { recursive: true });
  for (const id of ['one', 'external'])
    await writeFile(
      join(histories, `${id}.jsonl`),
      JSON.stringify({
        type: 'session_meta',
        payload: { id, cwd: folder, timestamp: '2026-01-01T00:00:00Z' },
      }) + '\n',
    );
  api.registerSessionDraft({
    launchId: '00000000-0000-4000-8000-000000000001',
    terminalKey: 'tab::agent',
    projectId: project.id,
    agent: 'codex',
    cwd: folder,
    sessionTitle: 'Chosen title',
    createdAt: 1,
  });
  await api.promoteSessionDraft('00000000-0000-4000-8000-000000000001', project.id, 'one', true);
  let list = await api.listSessionsForProject(project.id);
  assert.equal(list.find((item) => item.id === 'one').title, 'Chosen title');
  assert.notEqual(list.find((item) => item.id === 'external').title, 'Chosen title');
  await api.renameSession(project.id, 'one', 'Later name');
  await api.promoteSessionDraft('00000000-0000-4000-8000-000000000001', project.id, 'one', true);
  assert.equal(
    (await api.listSessionsForProject(project.id)).find((item) => item.id === 'one').title,
    'Later name',
  );
  const restarted = await backend(home);
  assert.equal(
    (await restarted.listSessionsForProject(project.id)).find((item) => item.id === 'one').title,
    'Later name',
  );
  api.forgetSessionDraft('00000000-0000-4000-8000-000000000001');
});

test('invalid required names cannot create a worktree or register a folder', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-title-guard-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const api = await backend(home);
  for (const title of [undefined, '', ' ', 'a\nb', 'x'.repeat(121)])
    await assert.rejects(
      api.createProject({
        agent: 'codex',
        mode: 'worktree',
        basePath: home,
        targetPath: join(home, 'must-not-exist'),
        branch: 'feat/no',
        sessionTitle: title,
      }),
      /name/i,
    );
  assert.deepEqual(await readdir(home), []);
});

test('legacy histories remain usable when one project has invalid Git metadata', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-legacy-repository-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const invalid = join(home, 'old-workspace');
  const healthy = join(home, 'working-workspace');
  await mkdir(join(invalid, '.git'), { recursive: true });
  await mkdir(healthy);
  const histories = [
    ['old-history', invalid, 'Old project session'],
    ['healthy-history', healthy, 'Working project session'],
  ];
  for (const [id, cwd, title] of histories) {
    const directory = join(home, '.claude', 'projects', id);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'session.jsonl'),
      JSON.stringify({
        type: 'user',
        cwd,
        timestamp: '2026-01-01T00:00:00Z',
        message: { content: title },
      }) + '\n',
    );
  }
  await writeFile(
    join(home, '.claude', 'parallel-agents.json'),
    JSON.stringify({ pinned: ['old-history'], hidden: [], lastAgentByProject: {} }),
  );
  const warning = t.mock.method(console, 'warn', () => {});
  const api = await backend(home);

  for (const instance of [api, await backend(home)]) {
    const projects = await instance.listProjects();
    assert.equal(projects.length, 2);
    assert.equal(projects.find((item) => item.id === 'claude:old-history').pinned, true);
    for (const [id, cwd, title] of histories) {
      const found = projects.find((item) => item.id === `claude:${id}`);
      assert.equal(found.realPath, cwd);
      assert.equal(found.exists, true);
      assert.equal(found.sessionCount, 1);
      assert.equal(found.worktree, undefined);
      const sessions = await instance.listSessionsForProject(found.id);
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].title, title);
      assert.equal(sessions[0].cwd, cwd);
    }
  }
  assert.equal(warning.mock.callCount(), 2);
  assert.deepEqual(await readdir(join(invalid, '.git')), []);
  await assert.rejects(readFile(join(home, '.claude', 'parallel-agents-preferences.json')), {
    code: 'ENOENT',
  });
});

test('created worktree metadata survives discovery without merging its session identity', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-worktree-integration-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const root = join(home, 'repo');
  await mkdir(root);
  const git = (...args) =>
    promisify(execFile)('git', [
      '-C',
      root,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      `core.hooksPath=${join(home, 'no-hooks')}`,
      ...args,
    ]);
  await git('init', '-b', 'main');
  await writeFile(join(root, 'file.txt'), 'fixture\n');
  await git('add', '.');
  await git('commit', '-m', 'Fixture');
  const api = await backend(home);
  const parent = await api.createProject({
    sessionTitle: 'Fixture session',
    agent: 'codex',
    mode: 'folder',
    basePath: root,
  });
  const child = await api.createProject({
    sessionTitle: 'Fixture session',
    agent: 'codex',
    mode: 'worktree',
    basePath: root,
    targetPath: join(home, 'elsewhere'),
    branch: 'feature/inline',
  });
  assert.equal(child.worktree.branch, 'feature/inline');
  assert.notEqual(child.id, parent.id);
  const history = join(home, '.codex', 'sessions');
  await mkdir(history, { recursive: true });
  await writeFile(
    join(history, 'rollout-child.jsonl'),
    JSON.stringify({
      type: 'session_meta',
      payload: { id: 'child-session', cwd: child.realPath, timestamp: '2026-10-16T08:00:00Z' },
    }) + '\n',
  );
  const restarted = await backend(home);
  const projects = await restarted.listProjects();
  assert.equal(projects.length, 2);
  assert.deepEqual(projects.find((p) => p.id === child.id).worktree, child.worktree);
  assert.equal((await restarted.listSessionsForProject(child.id))[0].projectId, child.id);
  assert.deepEqual(await restarted.listSessionsForProject(parent.id), []);
});

test('manual project ordering remains deterministic when different agents are interleaved', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-interleaved-project-order-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const api = await backend(home);
  const created = [];
  for (const [name, agent] of [
    ['one', 'claude'],
    ['foreign', 'copilot'],
    ['two', 'claude'],
  ]) {
    const basePath = join(home, name);
    await mkdir(basePath);
    created.push(
      await api.createProject({ sessionTitle: 'Fixture session', agent, mode: 'folder', basePath }),
    );
  }
  await api.setProjectOrder('claude', [created[2].id, created[0].id]);
  assert.deepEqual(
    (await api.listProjects()).filter((p) => p.agent === 'claude').map((p) => p.id),
    [created[2].id, created[0].id],
  );
  await api.setProjectPinned(created[0].id, true);
  assert.deepEqual(
    (await api.listProjects()).filter((p) => p.agent === 'claude').map((p) => p.id),
    [created[0].id, created[2].id],
  );
  const restarted = await backend(home);
  assert.deepEqual(
    (await restarted.listProjects()).filter((p) => p.agent === 'claude').map((p) => p.id),
    [created[0].id, created[2].id],
  );
});

test('activity and title changes never reorder projects across refresh or restart', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-stable-inventory-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const api = await backend(home);
  const files = [];
  for (const [index, name] of ['alpha', 'beta', 'gamma'].entries()) {
    const cwd = join(home, name);
    const directory = join(home, '.claude', 'projects', name);
    await mkdir(cwd);
    await mkdir(directory, { recursive: true });
    const file = join(directory, 'session.jsonl');
    await writeFile(file, JSON.stringify({ type: 'user', cwd, message: { content: name } }));
    await utimes(file, new Date(10000 + index * 1000), new Date(10000 + index * 1000));
    files.push(file);
  }
  const before = (await api.listProjects()).map((project) => project.id);
  await utimes(files[0], new Date(), new Date());
  await api.renameSession('claude:beta', 'session', 'Rename must not move this project');
  assert.deepEqual(
    (await api.listProjects()).map((project) => project.id),
    before,
  );
  assert.deepEqual(
    (await (await backend(home)).listProjects()).map((project) => project.id),
    before,
  );
});

test('new project survives restart, discovers history under stable ID, and renames persist', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-project-integration-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = join(home, 'workspace');
  await mkdir(folder);
  const api = await backend(home);
  const created = await api.createProject({
    sessionTitle: 'Fixture session',
    agent: 'codex',
    mode: 'folder',
    basePath: folder,
  });
  assert.equal(created.agent, 'codex');
  const preferencesPath = join(home, '.claude', 'parallel-agents-preferences.json');
  assert.deepEqual(JSON.parse(await readFile(preferencesPath, 'utf8')).recentFolders, [folder]);
  await assert.rejects(
    api.createProject({
      sessionTitle: 'Fixture session',
      agent: 'codex',
      mode: 'folder',
      basePath: join(home, 'missing'),
    }),
    /existing absolute/,
  );
  assert.deepEqual(JSON.parse(await readFile(preferencesPath, 'utf8')).recentFolders, [folder]);
  assert.equal((await api.listProjects()).length, 1);
  assert.deepEqual(await api.listSessionsForProject(created.id), []);
  const rollout = join(home, '.codex', 'sessions', '2026');
  await mkdir(rollout, { recursive: true });
  await writeFile(
    join(rollout, 'rollout-test.jsonl'),
    [
      {
        type: 'session_meta',
        payload: { id: 'session-one', cwd: folder, timestamp: '2026-09-10T08:00:00Z' },
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Original title' }],
        },
      },
    ]
      .map(JSON.stringify)
      .join('\n') + '\n',
  );
  const discovered = await api.listProjects();
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].id, created.id);
  assert.equal(discovered[0].sessionCount, 1);
  assert.equal((await api.listSessionsForProject(created.id))[0].title, 'Original title');
  await api.renameSession(created.id, 'session-one', 'Implement workspace picker');
  const restarted = await backend(home);
  assert.equal(
    (await restarted.listSessionsForProject(created.id))[0].title,
    'Implement workspace picker',
  );
  assert.equal(
    (
      await restarted.createProject({
        sessionTitle: 'Fixture session',
        agent: 'codex',
        mode: 'folder',
        basePath: folder,
      })
    ).id,
    created.id,
  );
  const copilot = await restarted.createProject({
    sessionTitle: 'Fixture session',
    agent: 'copilot',
    mode: 'folder',
    basePath: folder,
  });
  assert.notEqual(copilot.id, created.id);
  await rm(folder, { recursive: true });
  await restarted.deleteMissingProjects([created.id]);
  assert.equal(
    (await restarted.listProjects()).some((p) => p.id === created.id),
    false,
  );
  assert.equal(
    (await restarted.listProjects()).some((p) => p.id === copilot.id),
    true,
  );
  await assert.rejects(restarted.deleteProject(created.id), /Unknown registered project/);
});

test('Copilot subfolder projects share repository history while preserving launch directories', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-copilot-subfolder-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'repo');
  const folder = join(root, 'packages', 'app');
  const sibling = join(root, 'packages', 'lib');
  await mkdir(folder, { recursive: true });
  await mkdir(sibling);
  await promisify(execFile)('git', ['init', root]);
  const gitRoot = (
    await promisify(execFile)('git', ['-C', root, 'rev-parse', '--show-toplevel'])
  ).stdout.trim();
  const api = await backend(home);
  const app = await api.createProject({
    sessionTitle: 'Fixture session',
    agent: 'copilot',
    mode: 'folder',
    basePath: folder,
  });
  const lib = await api.createProject({
    sessionTitle: 'Fixture session',
    agent: 'copilot',
    mode: 'folder',
    basePath: sibling,
  });
  const history = join(home, '.copilot', 'session-state', 'copilot-one');
  await mkdir(history, { recursive: true });
  await writeFile(
    join(history, 'events.jsonl'),
    JSON.stringify({
      type: 'session.start',
      timestamp: '2026-09-10T08:00:00Z',
      data: { sessionId: 'copilot-one', context: { cwd: folder, gitRoot } },
    }) + '\n',
  );
  const projects = await api.listProjects();
  assert.equal(projects.length, 2);
  for (const registered of [app, lib]) {
    const found = projects.find((p) => p.id === registered.id);
    assert.equal(found.realPath, registered.realPath);
    assert.equal(found.sessionCount, 1);
    assert.equal((await api.listSessionsForProject(registered.id))[0].id, 'copilot-one');
  }
  const restarted = await backend(home);
  assert.equal((await restarted.listSessionsForProject(app.id))[0].id, 'copilot-one');
  await restarted.deleteProject(app.id);
  assert.equal((await restarted.listSessionsForProject(lib.id))[0].id, 'copilot-one');
});

test('successful worktree creation remembers only the base folder across restart', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pa-history-worktree-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const base = join(home, 'base');
  const target = join(home, 'worktree');
  await mkdir(base);
  const exec = promisify(execFile);
  await exec('git', ['init', '--initial-branch=main', base]);
  await exec('git', [
    '-C',
    base,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=' + join(home, 'no-hooks'),
    'commit',
    '--allow-empty',
    '-m',
    'Fixture',
  ]);
  const api = await backend(home);
  await api.createProject({
    sessionTitle: 'Fixture session',
    agent: 'codex',
    mode: 'worktree',
    basePath: base,
    targetPath: target,
    branch: 'feature/history',
    startPoint: 'HEAD',
  });
  const data = JSON.parse(
    await readFile(join(home, '.claude', 'parallel-agents-preferences.json'), 'utf8'),
  );
  assert.deepEqual(data.recentFolders, [base]);
  await api.deleteProject(data.projects[0].id);
  assert.deepEqual(
    JSON.parse(await readFile(join(home, '.claude', 'parallel-agents-preferences.json'), 'utf8'))
      .recentFolders,
    [base],
  );
});
