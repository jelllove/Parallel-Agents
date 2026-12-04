import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { transform } from 'esbuild';
import { readClaudeSessionMeta } from '../src/main/session-metadata.ts';
import { SessionDeletionService } from '../src/main/session-deletion-service.ts';
import { withFreshHistory } from '../src/main/history-read-context.ts';

test('cleanup preview uses only selected history and cached checkout root; uncertain cwd cannot offer cleanup', async (t) => {
  const root = await realpath(await mkdtemp(join(process.cwd(), 'reports', 'cleanup-preview-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'subfolder');
  await mkdir(cwd);
  await writeFile(join(root, '.git'), 'gitdir: fixture\n');
  const file = join(root, 'header.jsonl');
  await writeFile(file, JSON.stringify({ type: 'system', cwd }));
  const target = {
    projectId: 'claude:target',
    agent: 'claude',
    id: 'one',
    ...(await readClaudeSessionMeta(file)),
  };
  const requests = [];
  const { code } = await transform(
    await readFile(new URL('../src/main/session-deletion-runtime.ts', import.meta.url), 'utf8'),
    { loader: 'ts', format: 'cjs' },
  );
  const require = createRequire(import.meta.url);
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(
    (id) => {
      if (id === './projects.ts')
        return {
          knownProjectWorktree: () => ({ root, branch: 'feat/test' }),
          resolveHistoryProjectPath: async () => cwd,
          listProjects: () => assert.fail('Global discovery is forbidden in deletion review'),
        };
      if (id === './sessions.ts')
        return {
          listSessionsForProject: async (projectId, fresh, wanted) => {
            requests.push([projectId, fresh, [...wanted]]);
            return [target];
          },
        };
      if (id === './worktrees.ts')
        return {
          checkoutStamp: require('../src/main/worktrees.ts').checkoutStamp,
          inspectLinkedWorktree: () => assert.fail('No Git on preview'),
        };
      if (id === './session-deletion-service.ts') return { SessionDeletionService };
      if (id === './history-read-context.ts') return { withFreshHistory };
      if (id.startsWith('./')) return {};
      return require(id);
    },
    module,
    module.exports,
  );
  const service = module.exports.sessionDeletion;
  const targets = [{ projectId: target.projectId, sessionId: target.id }];
  const preview = await service.preview(targets, true);
  assert.deepEqual(preview.worktrees, [{ key: root, path: root, branch: 'feat/test' }]);
  assert.deepEqual(requests, [['claude:target', true, ['one']]]);
  service.cancel(preview.token);
  target.cwd = null;
  const uncertain = await service.preview(targets, true);
  assert.deepEqual(uncertain.worktrees, []);
  service.cancel(uncertain.token);
});
