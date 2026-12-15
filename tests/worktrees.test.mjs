import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { promisify } from 'node:util';

import { addProjectWorktreeMetadata, createProjectWorktree } from '../src/main/worktrees.ts';

const execFileAsync = promisify(execFile);

async function git(path, ...args) {
  const { stdout } = await execFileAsync('git', ['-C', path, ...args]);
  return stdout.trim();
}

async function fixture(t, committed = true) {
  const root = await mkdtemp(join(process.cwd(), '.worktrees-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const basePath = join(root, 'base repo');
  await mkdir(basePath);
  await git(basePath, 'init', '-b', 'main');
  await git(basePath, 'config', 'user.name', 'Worktree Test');
  await git(basePath, 'config', 'user.email', 'worktree-test@example.invalid');
  await git(basePath, 'config', 'commit.gpgSign', 'false');
  await git(basePath, 'config', 'core.autocrlf', 'false');
  await git(basePath, 'config', 'core.hooksPath', join(root, 'no-hooks'));
  if (committed) {
    await writeFile(join(basePath, 'tracked.txt'), 'committed\n');
    await git(basePath, 'add', 'tracked.txt');
    await git(basePath, 'commit', '-m', 'Initial commit');
  }
  return {
    root,
    basePath,
    branch: 'feature/new-work',
    startPoint: '',
    targetPath: join(root, 'base repo.worktrees', 'new work'),
  };
}

test('fetch latest main creates from the remote commit without changing local branches or the dirty checkout', async (t) => {
  const f = await fixture(t);
  const remote = join(f.root, 'upstream');
  await git(f.basePath, 'clone', '--no-local', '--', f.basePath, remote);
  const oldMain = await git(f.basePath, 'rev-parse', 'refs/heads/main');
  const latest = await advanceRemote(remote);
  await git(f.basePath, 'remote', 'add', 'origin', remote);
  await git(f.basePath, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/heads/main');
  await writeFile(join(f.basePath, 'tracked.txt'), 'dirty local file\n');
  const target = await createProjectWorktree({
    ...f,
    startPoint: 'refs/heads/main',
    fetchLatestBase: true,
  });
  assert.equal(await git(target, 'rev-parse', 'HEAD'), latest);
  assert.equal(await git(f.basePath, 'rev-parse', 'refs/heads/main'), oldMain);
  assert.equal(await readFile(join(f.basePath, 'tracked.txt'), 'utf8'), 'dirty local file\n');
  assert.equal(await git(f.basePath, 'for-each-ref', 'refs/parallel-agents'), '');
});

async function advanceRemote(remote) {
  await git(
    remote,
    '-c',
    'user.name=Remote Fixture',
    '-c',
    'user.email=remote@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    `core.hooksPath=${join(remote, 'no-hooks')}`,
    'commit',
    '--allow-empty',
    '-m',
    'Remote ahead',
  );
  return git(remote, 'rev-parse', 'HEAD');
}

test('checked fetch follows the configured upstream and explicit opt-out uses the local start point', async (t) => {
  const f = await fixture(t);
  const remote = join(f.root, 'upstream');
  await git(f.basePath, 'clone', '--no-local', '--', f.basePath, remote);
  await git(remote, 'branch', '-m', 'trunk');
  const latest = await advanceRemote(remote);
  const oldMain = await git(f.basePath, 'rev-parse', 'HEAD');
  await git(f.basePath, 'remote', 'add', 'upstream', remote);
  await git(f.basePath, 'config', 'branch.main.remote', 'upstream');
  await git(f.basePath, 'config', 'branch.main.merge', 'refs/heads/trunk');
  await git(
    f.basePath,
    'config',
    'remote.upstream.fetch',
    '+refs/heads/other:refs/remotes/upstream/other',
  );
  const local = await createProjectWorktree({
    ...f,
    startPoint: 'refs/heads/main',
    fetchLatestBase: false,
  });
  const fresh = await createProjectWorktree({
    ...f,
    targetPath: join(f.root, 'fresh'),
    branch: 'fresh',
    startPoint: 'refs/heads/main',
    fetchLatestBase: true,
  });
  assert.equal(await git(local, 'rev-parse', 'HEAD'), oldMain);
  assert.equal(await git(fresh, 'rev-parse', 'HEAD'), latest);
});

test('remote integration fetch uses the server tip, never the stale tracking ref or local main', async (t) => {
  const f = await fixture(t);
  const remote = join(f.root, 'server');
  await git(f.basePath, 'clone', '--no-local', '--', f.basePath, remote);
  await git(remote, 'checkout', '-b', 'integration');
  await git(f.basePath, 'remote', 'add', 'origin', remote);
  await git(f.basePath, 'fetch', 'origin');
  const startPoint = 'refs/remotes/origin/integration';
  const cached = await git(f.basePath, 'rev-parse', startPoint);
  const fetchHead = await readFile(join(f.basePath, '.git', 'FETCH_HEAD'), 'utf8');
  const latest = await advanceRemote(remote);
  assert.notEqual(latest, cached);
  const target = await createProjectWorktree({ ...f, startPoint, fetchLatestBase: true });
  assert.equal(await git(target, 'rev-parse', 'HEAD'), latest);
  assert.equal(await git(f.basePath, 'rev-parse', startPoint), cached);
  assert.equal(await git(f.basePath, 'rev-parse', 'HEAD'), cached);
  assert.equal(await readFile(join(f.basePath, '.git', 'FETCH_HEAD'), 'utf8'), fetchHead);
  assert.equal(await git(f.basePath, 'for-each-ref', 'refs/parallel-agents'), '');
  await git(f.basePath, 'branch', 'integration', cached);
  const fallback = await createProjectWorktree({
    ...f,
    startPoint: 'refs/heads/integration',
    fetchLatestBase: true,
    targetPath: join(f.root, 'fallback'),
    branch: 'fallback',
  });
  assert.equal(await git(fallback, 'rev-parse', 'HEAD'), latest);
  assert.equal(await git(f.basePath, 'rev-parse', 'refs/heads/integration'), cached);
  const offline = await createProjectWorktree({
    ...f,
    startPoint,
    fetchLatestBase: false,
    targetPath: join(f.root, 'offline'),
    branch: 'offline',
  });
  assert.equal(await git(offline, 'rev-parse', 'HEAD'), cached);
});

test('non-main local branch follows a differently named upstream with slashes', async (t) => {
  const f = await fixture(t);
  const remote = join(f.root, 'server');
  await git(f.basePath, 'clone', '--no-local', '--', f.basePath, remote);
  await git(remote, 'checkout', '-b', 'team/release');
  await git(f.basePath, 'remote', 'add', 'upstream', remote);
  await git(f.basePath, 'fetch', 'upstream');
  await git(f.basePath, 'branch', '--track', 'dev/local', 'upstream/team/release');
  const latest = await advanceRemote(remote);
  const startPoint = 'refs/heads/dev/local';
  const target = await createProjectWorktree({ ...f, startPoint, fetchLatestBase: true });
  assert.equal(await git(target, 'rev-parse', 'HEAD'), latest);
  assert.notEqual(await git(f.basePath, 'rev-parse', startPoint), latest);
});

test('a deleted remote branch cannot silently use its cached commit', async (t) => {
  const f = await fixture(t);
  const remote = join(f.root, 'server');
  await git(f.basePath, 'clone', '--no-local', '--', f.basePath, remote);
  await git(f.basePath, 'remote', 'add', 'upstream', remote);
  await git(f.basePath, 'update-ref', 'refs/remotes/upstream/team/missing', 'HEAD');
  await assertUnchangedAfterFailure(
    { ...f, startPoint: 'refs/remotes/upstream/team/missing', fetchLatestBase: true },
    /fetch.*upstream\/team\/missing/i,
  );
  await assert.rejects(lstat(f.targetPath), { code: 'ENOENT' });
});

test('ambiguous remote names and non-branch expressions cannot select a fetch source', async (t) => {
  const f = await fixture(t);
  // New Git versions reject overlapping names at `remote add`, but existing configs may have them.
  for (const remote of ['team', 'team/fork'])
    await git(f.basePath, 'config', `remote.${remote}.url`, f.basePath);
  const startPoint = 'refs/remotes/team/fork/topic';
  await git(f.basePath, 'update-ref', startPoint, 'HEAD');
  await assertUnchangedAfterFailure(
    { ...f, startPoint, fetchLatestBase: true },
    /ambiguous configured remote/i,
  );
  await assertUnchangedAfterFailure(
    { ...f, startPoint: 'refs/heads/main~1', fetchLatestBase: true },
    /invalid base branch/i,
  );
  await assertUnchangedAfterFailure(
    { ...f, startPoint: 'refs/tags/v1', fetchLatestBase: true },
    /only.*local or remote branch/i,
  );
});

test('failed fetch never falls back to local main or creates a branch or worktree', async (t) => {
  const f = await fixture(t);
  await git(f.basePath, 'remote', 'add', 'origin', join(f.root, 'missing-remote'));
  await assertUnchangedAfterFailure(
    { ...f, startPoint: 'refs/heads/main', fetchLatestBase: true },
    /fetch.*origin\/main/i,
  );
  await assert.rejects(lstat(f.targetPath), { code: 'ENOENT' });
  await assertUnchangedAfterFailure(
    { ...f, startPoint: 'HEAD', fetchLatestBase: true },
    /only.*local or remote branch/i,
  );
  await git(f.basePath, 'remote', 'remove', 'origin');
  await assertUnchangedAfterFailure(
    { ...f, startPoint: 'refs/heads/main', fetchLatestBase: true },
    /no such configured remote/i,
  );
});

async function assertUnchangedAfterFailure(options, pattern) {
  const before = await git(options.basePath, 'for-each-ref', '--format=%(refname) %(objectname)');
  await assert.rejects(createProjectWorktree(options), pattern);
  assert.equal(
    await git(options.basePath, 'for-each-ref', '--format=%(refname) %(objectname)'),
    before,
  );
}

test('optional worktree discovery isolates invalid repositories and stale paths', async (t) => {
  const options = await fixture(t);
  const staleRoot = await mkdtemp(join(tmpdir(), 'pa-invalid-repositories-'));
  t.after(() => rm(staleRoot, { recursive: true, force: true, maxRetries: 5 }));
  const checkout = await createProjectWorktree(options);
  const parentAlias = join(options.root, 'parent alias');
  await symlink(options.basePath, parentAlias, process.platform === 'win32' ? 'junction' : 'dir');
  const invalid = join(staleRoot, 'invalid');
  await mkdir(join(invalid, '.git'), { recursive: true });
  const dangling = join(staleRoot, 'dangling');
  await mkdir(dangling);
  const pointer = 'gitdir: missing-worktree-metadata\n';
  await writeFile(join(dangling, '.git'), pointer);
  const vanished = join(staleRoot, 'vanished');
  const project = (id, realPath, agent = 'claude') => ({
    id,
    agent,
    dirName: id,
    realPath,
    displayName: id,
    exists: true,
    pinned: false,
    hidden: false,
    sessionCount: 1,
    lastActivity: null,
  });
  const projects = [
    project('invalid', invalid),
    project('duplicate', invalid, 'copilot'),
    project('dangling', dangling),
    project('vanished', vanished),
    project('parent', parentAlias),
    project('checkout', checkout),
    { ...project('missing', join(staleRoot, 'missing')), exists: false },
  ];
  const before = structuredClone(projects);
  const warning = t.mock.method(console, 'warn', () => {});

  const result = await addProjectWorktreeMetadata(projects);

  assert.deepEqual(projects, before);
  assert.deepEqual(
    result.map((item) => item.id),
    projects.map((item) => item.id),
  );
  for (const item of result.filter((item) => item.id !== 'checkout')) {
    assert.equal(item.worktree, undefined);
  }
  assert.deepEqual(result.find((item) => item.id === 'checkout').worktree, {
    root: await realpath(checkout),
    parentPath: parentAlias,
    branch: options.branch,
  });
  assert.equal(warning.mock.callCount(), 3);
  const messages = warning.mock.calls.map((call) => call.arguments.map(String).join(' '));
  for (const path of [invalid, dangling, vanished]) {
    assert.equal(messages.filter((message) => message.includes(path)).length, 1);
  }
  assert.ok(messages.some((message) => message.includes('Cannot resolve project repository')));
  assert.ok(messages.some((message) => message.includes('ENOENT')));
  assert.equal(await readFile(join(dangling, '.git'), 'utf8'), pointer);
  await assert.rejects(
    createProjectWorktree({ ...options, basePath: invalid }),
    /Git working tree.*not a git repository/i,
  );
});

test('creates a sibling worktree with spaces, defaults to HEAD, and leaves dirty base unchanged', async (t) => {
  const options = await fixture(t);
  const head = await git(options.basePath, 'rev-parse', 'HEAD');
  await writeFile(join(options.basePath, 'tracked.txt'), 'staged\n');
  await git(options.basePath, 'add', 'tracked.txt');
  await writeFile(join(options.basePath, 'tracked.txt'), 'unstaged\n');
  await writeFile(join(options.basePath, 'untracked.txt'), 'untracked\n');
  const status = await git(options.basePath, 'status', '--porcelain=v1');
  const staged = await git(options.basePath, 'diff', '--cached');
  const unstaged = await git(options.basePath, 'diff');

  const actualPath = await createProjectWorktree(options);

  assert.equal(actualPath, normalize(await realpath(options.targetPath)));
  assert.equal(await git(actualPath, 'branch', '--show-current'), options.branch);
  assert.equal(await git(actualPath, 'rev-parse', 'HEAD'), head);
  assert.equal(await readFile(join(actualPath, 'tracked.txt'), 'utf8'), 'committed\n');
  assert.equal(await git(actualPath, 'status', '--porcelain=v1'), '');
  assert.equal(await git(options.basePath, 'branch', '--show-current'), 'main');
  assert.equal(await git(options.basePath, 'rev-parse', 'HEAD'), head);
  assert.equal(await git(options.basePath, 'status', '--porcelain=v1'), status);
  assert.equal(await git(options.basePath, 'diff', '--cached'), staged);
  assert.equal(await git(options.basePath, 'diff'), unstaged);
  assert.equal(await readFile(join(options.basePath, 'untracked.txt'), 'utf8'), 'untracked\n');
});

test('clears inherited repository-local Git environment while creating a worktree', async (t) => {
  const options = await fixture(t);
  const other = join(options.root, 'other repo');
  await mkdir(other);
  await git(other, 'init', '-b', 'main');
  await git(other, 'config', 'user.name', 'Worktree Test');
  await git(other, 'config', 'user.email', 'worktree-test@example.invalid');
  await writeFile(join(other, 'other.txt'), 'other\n');
  await git(other, 'add', 'other.txt');
  await git(other, 'commit', '-m', 'Other commit');
  const original = {
    GIT_DIR: process.env.GIT_DIR,
    GIT_WORK_TREE: process.env.GIT_WORK_TREE,
    GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
  };
  process.env.GIT_DIR = join(other, '.git');
  process.env.GIT_WORK_TREE = other;
  process.env.GIT_INDEX_FILE = join(other, '.git', 'index');
  let actualPath;
  try {
    actualPath = await createProjectWorktree(options);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(await git(actualPath, 'branch', '--show-current'), options.branch);
  assert.equal(
    normalize(await git(actualPath, 'rev-parse', '--show-toplevel')),
    normalize(actualPath),
  );
});

test('uses the exact requested commit ref rather than the current HEAD', async (t) => {
  const options = await fixture(t);
  const first = await git(options.basePath, 'rev-parse', 'HEAD');
  await git(options.basePath, 'tag', 'old-start');
  await writeFile(join(options.basePath, 'tracked.txt'), 'new commit\n');
  await git(options.basePath, 'commit', '-am', 'Second commit');
  const current = await git(options.basePath, 'rev-parse', 'HEAD');

  const actualPath = await createProjectWorktree({ ...options, startPoint: 'refs/tags/old-start' });

  assert.equal(await git(actualPath, 'rev-parse', 'HEAD'), first);
  assert.equal(await git(options.basePath, 'rev-parse', 'HEAD'), current);
});

test('rejects invalid and option-like start refs without creating branches or directories', async (t) => {
  const options = await fixture(t);
  const blob = await git(options.basePath, 'rev-parse', 'HEAD:tracked.txt');
  for (const startPoint of ['missing-ref', '--help', 'HEAD --detach', blob]) {
    await assertUnchangedAfterFailure({ ...options, startPoint }, /start point/i);
    await assert.rejects(lstat(options.targetPath), { code: 'ENOENT' });
  }
});

test('rejects invalid branches, flags and previous-branch syntax without changing refs', async (t) => {
  const options = await fixture(t);
  await git(options.basePath, 'checkout', '-b', 'previous');
  await git(options.basePath, 'checkout', 'main');
  for (const branch of ['', 'bad branch', 'bad..branch', '-new', '@{-1}']) {
    await assertUnchangedAfterFailure({ ...options, branch }, /branch/i);
    await assert.rejects(lstat(options.targetPath), { code: 'ENOENT' });
  }
});

test('rejects existing targets without altering their contents or refs', async (t) => {
  const options = await fixture(t);
  await mkdir(options.targetPath, { recursive: true });
  await writeFile(join(options.targetPath, 'keep.txt'), 'keep me');
  await assertUnchangedAfterFailure(options, /already exists/i);
  assert.equal(await readFile(join(options.targetPath, 'keep.txt'), 'utf8'), 'keep me');
  const emptyPath = join(options.root, 'empty');
  await mkdir(emptyPath);
  await assertUnchangedAfterFailure({ ...options, targetPath: emptyPath }, /already exists/i);
  const filePath = join(options.root, 'existing-file');
  await writeFile(filePath, 'untouched');
  await assertUnchangedAfterFailure({ ...options, targetPath: filePath }, /already exists/i);
  assert.equal(await readFile(filePath, 'utf8'), 'untouched');
});

test('rejects relative paths and paths inside the entire base working tree', async (t) => {
  const options = await fixture(t);
  await assert.rejects(createProjectWorktree({ ...options, basePath: 'relative' }), /absolute/i);
  await assertUnchangedAfterFailure({ ...options, targetPath: 'relative' }, /absolute/i);
  const subdirectory = join(options.basePath, 'subdir');
  await mkdir(subdirectory);
  await assertUnchangedAfterFailure(
    {
      ...options,
      basePath: subdirectory,
      targetPath: join(options.basePath, 'elsewhere', 'worktree'),
    },
    /inside.*working tree/i,
  );
});

test('rejects a target reached through a symlink into the base working tree', async (t) => {
  const options = await fixture(t);
  const alias = join(options.root, 'alias');
  await symlink(options.basePath, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assertUnchangedAfterFailure(
    {
      ...options,
      targetPath: join(alias, 'nested', 'worktree'),
    },
    /inside.*working tree/i,
  );
});

test('returns the physical normalized path when the target parent is a directory alias', async (t) => {
  const options = await fixture(t);
  const destination = join(options.root, 'destination');
  await mkdir(destination);
  const alias = join(options.root, 'alias');
  await symlink(destination, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const result = await createProjectWorktree({
    ...options,
    targetPath: join(alias, 'new work'),
  });
  assert.equal(result, join(await realpath(destination), 'new work'));
  assert.equal(await git(result, 'branch', '--show-current'), options.branch);
});

test('rejects non-directory target ancestors before creating a branch', async (t) => {
  const options = await fixture(t);
  const filePath = join(options.root, 'file');
  await writeFile(filePath, 'keep me');
  await assertUnchangedAfterFailure(
    {
      ...options,
      targetPath: join(filePath, 'worktree'),
    },
    /directory|ENOTDIR/i,
  );
  assert.equal(await readFile(filePath, 'utf8'), 'keep me');
});

test('rejects non-repositories, missing directories and repositories without HEAD', async (t) => {
  const options = await fixture(t, false);
  const nonGit = join(options.root, 'non-git');
  await mkdir(nonGit);
  // Stop Git's upward discovery at the fixture, which lives in the project checkout.
  await writeFile(join(nonGit, '.git'), 'gitdir: nonexistent-git-directory\n');
  await assert.rejects(createProjectWorktree({ ...options, basePath: nonGit }), /repository|git/i);
  await assert.rejects(
    createProjectWorktree({
      ...options,
      basePath: join(options.root, 'missing'),
    }),
    /base.*directory/i,
  );
  await assertUnchangedAfterFailure(options, /HEAD.*commit/i);
  await assert.rejects(lstat(options.targetPath), { code: 'ENOENT' });
});

test('Git rejects duplicate branch names and its stderr remains visible', async (t) => {
  const options = await fixture(t);
  await git(options.basePath, 'branch', options.branch);
  await assertUnchangedAfterFailure(options, /already exists/i);
  await assert.rejects(lstat(options.targetPath), { code: 'ENOENT' });
});
