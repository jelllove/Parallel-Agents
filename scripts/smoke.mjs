import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { withoutRepositoryGitEnvironment } from './git-environment.mjs';
import { desktopTarget, providerShim } from './desktop-targets.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const smokeProcessTimeoutMs = 150_000;
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--packaged')) {
  throw new Error('Usage: node scripts/smoke.mjs [--packaged]');
}
const packaged = args.includes('--packaged');

const target = desktopTarget();
const asar = join(root, 'release', ...target.asarSegments);
const mainEntry = packaged
  ? join(asar, 'out', 'main', 'index.js')
  : join(root, 'out', 'main', 'index.js');
await access(packaged ? asar : mainEntry);

const home = await mkdtemp(join(tmpdir(), 'parallel-agents-smoke-'));
const gitEnvironment = withoutRepositoryGitEnvironment(process.env);
try {
  const project = join(home, 'project');
  const reports = join(root, 'reports');
  const agentBin = join(home, 'bin');
  const provider = join(home, '.claude', 'projects', 'C--smoke-project');
  await mkdir(project);
  await mkdir(agentBin);
  await mkdir(provider, { recursive: true });
  await mkdir(reports, { recursive: true });
  for (const agent of ['claude', 'copilot', 'codex', 'gemini', 'aider', 'agy']) {
    const shim = providerShim(agent, process.platform);
    await writeFile(join(agentBin, shim.name), shim.content, { mode: shim.mode });
  }
  await writeFile(
    join(provider, 'smoke-session.jsonl'),
    JSON.stringify({
      type: 'user',
      cwd: project,
      timestamp: '2026-01-01T00:00:00Z',
      message: { content: 'Isolated smoke fixture' },
    }) + '\n',
  );
  // Launch a synthetic hook-aware provider using Electron's Node mode, never an actual account.
  const runtime = require('electron');
  const fixture = join(root, 'tests', 'helpers', 'activity-shim.cjs');
  const hookShim =
    process.platform === 'win32'
      ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${runtime}" "${fixture}" %*\r\n`
      : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 '${runtime.replace(/'/g, "'\\''")}' '${fixture.replace(/'/g, "'\\''")}' "$@"\n`;
  await writeFile(
    join(agentBin, process.platform === 'win32' ? 'claude.cmd' : 'claude'),
    hookShim,
    { mode: 0o755 },
  );
  const git = (...args) =>
    execFileAsync(
      'git',
      [
        '--no-pager',
        '-c',
        'user.name=Smoke Test',
        '-c',
        'user.email=smoke@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-C',
        project,
        ...args,
      ],
      { windowsHide: true, env: gitEnvironment },
    );
  await git('init', '--initial-branch=main');
  await git('config', 'core.autocrlf', 'false');
  await git('config', 'core.hooksPath', join(project, '.git', 'disabled-hooks'));
  await writeFile(join(project, 'notes.txt'), 'committed\n');
  await git('add', '--', 'notes.txt');
  await git('commit', '-m', 'Initial smoke fixture');
  const upstream = join(home, 'upstream');
  await git('clone', '--no-local', '--', project, upstream);
  await git('-C', upstream, 'commit', '--allow-empty', '-m', 'Newer upstream main');
  await git('remote', 'add', 'origin', upstream);
  const worktree = join(home, 'feature-checkout');
  await git('worktree', 'add', '-b', 'feature/sidebar', worktree);
  const worktreeProvider = join(home, '.claude', 'projects', 'C--smoke-worktree');
  await mkdir(worktreeProvider);
  await writeFile(
    join(worktreeProvider, 'worktree-session.jsonl'),
    JSON.stringify({
      type: 'user',
      cwd: worktree,
      gitBranch: 'feature/sidebar',
      timestamp: '2026-01-02T00:00:00Z',
      message: { content: 'Isolated worktree session' },
    }) + '\n',
  );
  const invalidRepository = join(home, 'old-project');
  await mkdir(join(invalidRepository, '.git'), { recursive: true });
  const invalidProvider = join(home, '.claude', 'projects', 'C--smoke-invalid-repository');
  await mkdir(invalidProvider);
  await writeFile(
    join(invalidProvider, 'legacy-session.jsonl'),
    JSON.stringify({
      type: 'user',
      cwd: invalidRepository,
      timestamp: '2025-01-01T00:00:00Z',
      message: { content: 'Isolated legacy session with invalid Git metadata' },
    }) + '\n',
  );
  await writeFile(
    join(home, '.claude', 'parallel-agents.json'),
    JSON.stringify({ hidden: ['C--smoke-invalid-repository'] }) + '\n',
  );
  await writeFile(join(project, 'notes.txt'), 'staged\n');
  await git('add', '--', 'notes.txt');
  await writeFile(join(project, 'notes.txt'), 'working\n');

  const env = { ...gitEnvironment, HOME: home, USERPROFILE: home };
  env.PA_ACTIVITY_REPORTER_DIR = join(home, 'userData', 'agent-status');
  env.XDG_CONFIG_HOME = join(home, 'config');
  env.XDG_DATA_HOME = join(home, 'data');
  env.XDG_CACHE_HOME = join(home, 'cache');
  if (process.platform !== 'win32') {
    env.SHELL = '/bin/sh';
    env.ZDOTDIR = home;
    delete env.ENV;
    delete env.BASH_ENV;
  }
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  env[pathKey] = `${agentBin}${delimiter}${env[pathKey] ?? ''}`;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const result = await execFileAsync(
    require('electron'),
    [
      join(root, 'tests', 'e2e', 'electron.e2e.cjs'),
      home,
      project,
      reports,
      mainEntry,
      packaged ? 'packaged-smoke' : 'smoke',
    ],
    {
      cwd: root,
      env,
      windowsHide: true,
      timeout: smokeProcessTimeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
} catch (error) {
  if (error && typeof error === 'object') {
    if ('stdout' in error && typeof error.stdout === 'string') process.stdout.write(error.stdout);
    if ('stderr' in error && typeof error.stderr === 'string') process.stderr.write(error.stderr);
  }
  throw error;
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
