import assert from 'node:assert/strict';
import test from 'node:test';

import { resumeCommandFor, startCommandFor } from '../src/shared/agent-commands.ts';
import { getProvider, listAgents } from '../src/main/agent-providers.ts';

test('Antigravity CLI uses agy for detection, new sessions and conversation resume', () => {
  const agent = listAgents().find(({ id }) => id === 'antigravity');
  assert.equal(agent?.displayName, 'Antigravity CLI');
  assert.equal(agent.iconAsset, 'antigravity.png');
  assert.equal(new URL(agent.installUrl).hostname, 'antigravity.google');
  assert.equal(getProvider(agent.id).binary, 'agy');
  assert.equal(getProvider(agent.id).resumeLast, 'agy --continue');
  assert.equal(startCommandFor(agent.id), 'agy');
  assert.equal(resumeCommandFor(agent.id, 'session-123'), 'agy --conversation session-123');
});

test('starts a new Copilot session without resume arguments', () => {
  assert.equal(startCommandFor('copilot'), 'copilot');
});

test('resumes the exact Copilot session ID', () => {
  assert.equal(
    resumeCommandFor('copilot', '0cb916db-26aa-40f2-86b5-1ba81b225fd2'),
    'copilot --resume=0cb916db-26aa-40f2-86b5-1ba81b225fd2',
  );
});
