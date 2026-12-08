import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionDeletionService } from '../src/main/session-deletion-service.ts';

function fixture(overrides = {}) {
  const a = { projectId: 'claude:wt', sessionId: 'a', agent: 'claude', title: 'A', cwd: '/wt' };
  const b = { ...a, sessionId: 'b', agent: 'codex', projectId: 'codex:wt', title: 'B' };
  let sessions = [a, b];
  const calls = [];
  const worktree = {
    root: '/wt',
    parentPath: '/base',
    gitDir: '/base/.git/worktrees/wt',
    branch: 'feat/test',
    identity: 'same',
    locked: false,
  };
  const service = new SessionDeletionService({
    knownWorktree: () => worktree,
    stamp: async () => 'original',
    inventory: () => assert.fail('Deletion must not enumerate unrelated sessions'),
    resolve: async (targets) =>
      sessions.filter((item) =>
        targets.some(
          (target) => item.projectId === target.projectId && item.sessionId === target.sessionId,
        ),
      ),
    inspect: async (path) => (path === '/wt' ? worktree : null),
    remove: async (wt) => calls.push(['remove', wt.root]),
    delete: async (target) => {
      calls.push(['delete', target.sessionId]);
      sessions = sessions.filter((item) => item.sessionId !== target.sessionId);
    },
    idle: async () => {},
    guard: async (_path, fn) => fn(),
    forget: async (path) => calls.push(['forget', path]),
    ...overrides,
  });
  return {
    service,
    a,
    b,
    calls,
    setSessions(value) {
      sessions = value;
    },
  };
}

test('cleanup never inventories other histories and only deletes explicitly selected sessions', async () => {
  const f = fixture({ inventory: () => assert.fail('Full inventory on deletion path') });
  const review = await f.service.preview([f.a], true);
  const removed = await f.service.deleteReviewed(review.token, [review.worktrees[0].key]);
  assert.deepEqual(removed.deleted, [f.a]);
  assert.deepEqual((await f.service.finish(review.token)).removedWorktrees, ['/wt']);
  assert.ok(!f.calls.some(([op, id]) => op === 'delete' && id === f.b.sessionId));
});

test('history-only preview and deletion resolve selected identities without global inventory or Git', async () => {
  const resolutions = [];
  const f = fixture({
    inventory: async () => {
      throw new Error('Unrelated inventory must not be read');
    },
    inspect: async () => {
      throw new Error('Git must not be queried');
    },
    resolve: async (targets) => {
      resolutions.push(targets);
      return [f.a];
    },
  });
  const preview = await f.service.preview([f.a]);
  assert.deepEqual(preview.sessions, [f.a]);
  assert.deepEqual(preview.worktrees, []);
  assert.equal(preview.cleanupWarning, undefined);
  await f.service.deleteReviewed(preview.token, []);
  await f.service.finish(preview.token);
  assert.equal(resolutions.length, 2, 'fresh target validation still occurs before deletion');
  assert.deepEqual(f.calls, [['delete', 'a']]);
});

test('multiple selected sessions in one checkout use one candidate and one inspection on confirm', async () => {
  const paths = [];
  const f = fixture({
    inspect: async (path) => {
      paths.push(path);
      return null;
    },
  });
  const preview = await f.service.preview([f.a, f.b], true);
  assert.deepEqual(paths, []);
  assert.equal(preview.worktrees.length, 1);
  const result = await f.service.deleteReviewed(preview.token, ['/wt']);
  assert.deepEqual(paths, ['/wt']);
  assert.equal(result.deleted.length, 2);
  assert.match((await f.service.finish(preview.token)).retainedWorktrees.join(' '), /identity/);
  assert.ok(!f.calls.some(([op]) => op === 'remove'));
});

test('declining cleanup deletes only the original session and keeps the checkout', async () => {
  const f = fixture();
  const preview = await f.service.preview([f.a], true);
  const result = await f.service.deleteReviewed(preview.token, []);
  assert.deepEqual(result.deleted, [f.a]);
  await f.service.finish(preview.token);
  assert.deepEqual(f.calls, [['delete', 'a']]);
});

test('partial history failure and active terminals prevent checkout removal without rollback', async () => {
  const failed = fixture({
    delete: async (target) => {
      if (target.sessionId === 'b') throw new Error('Denied');
    },
  });
  const p = await failed.service.preview([failed.a, failed.b], true);
  const result = await failed.service.deleteReviewed(p.token, [p.worktrees[0].key]);
  assert.deepEqual(result.deleted, [failed.a]);
  assert.match(result.failures.join(' '), /Denied/);
  assert.match(
    (await failed.service.finish(p.token)).retainedWorktrees.join(' '),
    /could not be deleted/,
  );
  assert.ok(!failed.calls.some((call) => call[0] === 'remove'));
  const active = fixture({
    idle: async () => {
      throw new Error('open terminal');
    },
  });
  const preview = await active.service.preview([active.a], true);
  await active.service.deleteReviewed(preview.token, [preview.worktrees[0].key]);
  assert.match(
    (await active.service.finish(preview.token)).retainedWorktrees.join(' '),
    /open terminal/,
  );
});

test('locked, replaced and unverifiable checkouts are retained; history-only deletion still succeeds', async () => {
  for (const inspect of [
    async () => ({ root: '/wt', branch: 'feat/test', locked: true }),
    async () => ({ root: '/other', branch: 'feat/test' }),
    async () => {
      throw Error('unavailable');
    },
  ]) {
    const f = fixture({ inspect });
    const preview = await f.service.preview([f.a], true);
    await assert.rejects(f.service.deleteReviewed(preview.token, ['/other']), /Invalid/);
    await f.service.deleteReviewed(preview.token, ['/wt']);
    const result = await f.service.finish(preview.token);
    assert.deepEqual(result.deleted, [f.a]);
    assert.equal(result.retainedWorktrees.length, 1);
    assert.deepEqual(f.calls, [['delete', 'a']]);
  }
});

test('same-path same-branch checkout replaced after review is retained', async () => {
  let stamp = 'original';
  const f = fixture({ stamp: async () => stamp });
  const p = await f.service.preview([f.a], true);
  stamp = 'replacement';
  await f.service.deleteReviewed(p.token, ['/wt']);
  const result = await f.service.finish(p.token);
  assert.match(result.retainedWorktrees.join(' '), /identity changed/);
  assert.deepEqual(f.calls, [['delete', 'a']]);
});

test('uncertain or moved selected history cannot authorize a checkout', async () => {
  const f = fixture();
  f.setSessions([{ ...f.a, ownershipUncertain: true }]);
  const missing = await f.service.preview([f.a], true);
  assert.deepEqual(missing.worktrees, []);
  f.service.cancel(missing.token);
  await assert.rejects(f.service.deleteReviewed(missing.token, []), /expired/);
  f.setSessions([f.a]);
  const p = await f.service.preview([f.a], true);
  f.setSessions([{ ...f.a, cwd: '/another' }]);
  const result = await f.service.deleteReviewed(p.token, ['/wt']);
  assert.match(result.failures.join(' '), /identity or checkout changed/);
  assert.deepEqual((await f.service.finish(p.token)).removedWorktrees, []);
  assert.deepEqual(f.calls, []);
});
