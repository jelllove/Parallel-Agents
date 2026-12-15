import assert from 'node:assert/strict';
import test from 'node:test';
import { hookConfiguration, reporterCommand } from '../src/main/activity-hook-config.ts';

test('Windows Claude submits in the background without an extra PowerShell when Git Bash is available', () => {
  const exe = 'C:\\Program Files\\Parallel Agents.exe';
  const script = "C:\\User's Files\\reporter.cjs";
  const config = hookConfiguration('claude', exe, script, 'win32', true);
  const submit = config.hooks.UserPromptSubmit[0].hooks[0];
  assert.equal(submit.async, true);
  assert.equal(submit.timeout, 10);
  assert.equal(submit.onFailure, 'continue');
  assert.equal(submit.shell, 'bash');
  assert.match(submit.command, /'C:\/Program Files\/Parallel Agents.exe'/);
  for (const [event, groups] of Object.entries(config.hooks)) {
    const hook = groups[0].hooks[0];
    assert.doesNotMatch(hook.command, /powershell|EncodedCommand/i);
    assert.equal(hook.async === true, event === 'UserPromptSubmit');
  }
  const fallback = hookConfiguration('claude', exe, script, 'win32', false).hooks
    .UserPromptSubmit[0].hooks[0];
  assert.match(fallback.command, /^powershell.exe /);
  assert.equal(fallback.async, true);
  for (const agent of ['codex', 'copilot']) {
    assert.deepEqual(
      hookConfiguration(agent, exe, script, 'win32', true),
      hookConfiguration(agent, exe, script, 'win32'),
    );
  }
});

test('hook builders observe events without approvals and safely quote platform paths', () => {
  const windows = reporterCommand(
    'C:\\Program Files\\App.exe',
    'C:\\App\\reporter.cjs',
    'Stop',
    'win32',
  );
  assert.match(windows, /^powershell.exe -NoProfile -EncodedCommand [a-zA-Z0-9+/=]+$/);
  const claude = hookConfiguration('claude', '/opt/App', '/opt/reporter.cjs', 'linux');
  assert.ok(claude.hooks.Stop);
  assert.ok(claude.hooks.PermissionRequest);
  assert.doesNotMatch(
    JSON.stringify(claude),
    /permissionDecision|behavior|additionalContext|bypass/,
  );
  const copilot = hookConfiguration('copilot', '/opt/App', '/opt/reporter.cjs', 'linux');
  assert.equal(copilot.version, 1);
  assert.ok(copilot.hooks.agentStop);
  assert.ok(copilot.hooks.permissionRequest);
  assert.ok(
    hookConfiguration('codex', '/opt/App', '/opt/reporter.cjs', 'linux').hooks.PostModelRequest,
  );
});
