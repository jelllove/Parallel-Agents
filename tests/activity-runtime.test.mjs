import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdtemp, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActivityRuntime } from '../src/main/activity-runtime.ts';
import { createShellDiscovery } from '../src/main/shell-profiles.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('managed Claude shell preserves quoted paths and forwards only status even if submission arrives last', async (t) => {
  const windows = process.platform === 'win32';
  const bash = windows
    ? (await createShellDiscovery().discoverShells('bash'))[0]?.command
    : '/bin/sh';
  const directory = await realpath(await mkdtemp(join(tmpdir(), "activity observer's ")));
  const reporter = join(directory, 'reporter fixture.cjs');
  const runtime = new ActivityRuntime({
    directory,
    executable: process.execPath,
    reporter,
    codexHooksPath: join(directory, 'unused.json'),
    platform: process.platform,
    supports: async () => true,
  });
  t.after(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  await copyFile(join(process.cwd(), 'resources/activity-reporter.cjs'), reporter);
  const launch = await runtime.prepare('claude', 'terminal', 'one', 'claude --resume one');
  const { hooks } = JSON.parse(await readFile(launch.configPath, 'utf8'));
  const submit = hooks.UserPromptSubmit[0].hooks[0];
  assert.equal(submit.async === true, windows);
  assert.equal(submit.shell === 'bash', windows && Boolean(bash));
  const execute = async (event, prompt_id) => {
    const { command } = hooks[event][0].hooks[0];
    const run = promisify(execFile)(
      bash || process.env.ComSpec,
      bash ? ['-c', command] : ['/d', '/s', '/c', command],
      { env: { ...process.env, ...launch.environment }, windowsHide: true, timeout: 10000 },
    );
    run.child.stdin.end(JSON.stringify({ session_id: 'one', prompt_id, prompt: 'private 中文' }));
    const { stdout, stderr } = await run;
    assert.equal(stdout + stderr, '');
    assert.doesNotMatch(JSON.stringify(runtime.snapshot()), /private|fixture-prompt/);
    return runtime.snapshot().records[0].state;
  };
  assert.equal(await execute('UserPromptSubmit', 'fixture-prompt-1'), 'running');
  assert.equal(await execute('Stop', 'fixture-prompt-1'), 'completed');
  assert.equal(await execute('UserPromptSubmit', 'fixture-prompt-1'), 'completed');
  assert.equal(await execute('UserPromptSubmit', 'fixture-prompt-2'), 'running');
});

test('managed launch hooks are temporary, preserve existing config and expose only private environment', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'activity-runtime-')));
  const runtime = new ActivityRuntime({
    directory,
    executable: process.execPath,
    reporter: join(process.cwd(), 'resources/activity-reporter.cjs'),
    codexHooksPath: join(directory, 'codex/hooks.json'),
    platform: process.platform,
    supports: async () => true,
  });
  t.after(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  const launch = await runtime.prepare('claude', 'tab::agent', 'one', 'claude --resume one');
  assert.match(launch.command, /--settings/);
  assert.ok(launch.environment.PA_ACTIVITY_TOKEN);
  assert.equal(launch.environment.ELECTRON_RUN_AS_NODE, undefined);
  assert.doesNotMatch(launch.command, /bypass|setting-sources/);
  assert.ok(JSON.parse(await readFile(launch.configPath, 'utf8')).hooks.Stop);
  launch.end('unknown');
  assert.equal(runtime.snapshot().records[0].state, 'unknown');
  const copilot = await runtime.prepare('copilot', 'other::agent', 'two', 'copilot --resume=two');
  assert.match(copilot.command, /--plugin-dir/);
  assert.equal(JSON.parse(await readFile(copilot.configPath, 'utf8')).version, 1);
  const codex = await runtime.prepare('codex', 'codex::agent', 'three', 'codex resume three');
  assert.equal(codex.command, 'codex resume three');
  assert.deepEqual(codex.environment, {});
});
