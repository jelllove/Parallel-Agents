import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { transform } from 'esbuild';
import test from 'node:test';

const require = createRequire(import.meta.url);
const nodes = (tree) =>
  !tree || typeof tree !== 'object'
    ? []
    : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)];

async function fixture() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [
        slots[i].value,
        (next) => {
          slots[i].value = typeof next === 'function' ? next(slots[i].value) : next;
        },
      ];
    },
    useRef(initial) {
      const i = cursor++;
      slots[i] ??= { current: initial };
      return slots[i];
    },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((value, n) => value !== slots[i].deps[n])) {
        effects.push(() => {
          slots[i]?.cleanup?.();
          slots[i] = { deps, cleanup: effect() };
        });
      }
    },
  };
  const requests = [];
  const cancelled = [];
  const queued = [];
  const { code } = await transform(
    await readFile(
      new URL('../src/renderer/components/SessionDeleteDialog.tsx', import.meta.url),
      'utf8',
    ),
    { loader: 'tsx', jsx: 'automatic', format: 'cjs' },
  );
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'window', code)(
    (id) => {
      if (id === 'react') return react;
      if (id === './ConfirmDialog') return { ConfirmDialog: 'ConfirmDialog' };
      if (id === '../../shared/project-tree') return require('../src/shared/project-tree.ts');
      if (id === '../store/session-deletion')
        return {
          queueReviewedSessionDeletion(preview, selected) {
            queued.push({ preview, selected });
            return 1;
          },
        };
      return require(id);
    },
    module,
    module.exports,
    {
      api: {
        sessions: {
          previewDeletion(...args) {
            const pending = Promise.withResolvers();
            requests.push({ args, ...pending });
            return pending.promise;
          },
          async cancelDeletion(token) {
            cancelled.push(token);
          },
        },
      },
    },
  );
  const target = {
    project: {
      id: 'claude:wt',
      realPath: '/wt',
      worktree: { parentPath: '/base', branch: 'feat/test' },
    },
    session: { id: 'a', agent: 'claude', title: 'A', cwd: '/wt' },
  };
  const session = {
    projectId: 'claude:wt',
    sessionId: 'a',
    agent: 'claude',
    title: 'A',
    cwd: '/wt',
  };
  const targets = [target];
  let accepted = 0;
  const render = () => {
    cursor = 0;
    effects = [];
    const tree = module.exports.SessionDeleteDialog({
      targets,
      onAccepted: () => accepted++,
      onCancel() {},
    });
    effects.forEach((effect) => effect());
    return tree;
  };
  const checkbox = () => nodes(render().props.message).find((node) => node.type === 'input');
  return {
    render,
    checkbox,
    requests,
    cancelled,
    queued,
    session,
    accepted: () => accepted,
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('checkbox toggles locally without a second request or expanding the deletion scope', async () => {
  const f = await fixture();
  assert.ok(nodes(f.render().props.message).some((node) => node.type === 'li'));
  f.requests[0].resolve({
    token: 'review',
    sessions: [f.session],
    worktrees: [{ key: '/wt', path: '/wt', branch: 'feat/test' }],
  });
  await settle();
  assert.equal(f.checkbox().props.disabled, true);
  f.render().props.onArmedChange(true);
  f.checkbox().props.onChange({ currentTarget: { checked: true } });
  assert.equal(f.checkbox().props.checked, true);
  assert.equal(f.render().props.confirmDisabled, false);
  f.checkbox().props.onChange({ currentTarget: { checked: false } });
  assert.equal(f.checkbox().props.checked, false);
  f.checkbox().props.onChange({ currentTarget: { checked: true } });
  f.render().props.onArmedChange(false);
  assert.equal(f.checkbox().props.disabled, true);
  assert.equal(f.checkbox().props.checked, true);
  assert.equal(f.requests.length, 1);
  f.render().props.onArmedChange(true);
  f.render().props.onConfirm();
  assert.deepEqual(f.queued[0].selected, ['/wt']);
  assert.deepEqual(f.queued[0].preview.sessions, [f.session]);
  f.unmount();
  assert.deepEqual(f.cancelled, []);
});

test('late review is cancelled after dismissal and nothing is queued', async () => {
  const f = await fixture();
  f.render();
  f.unmount();
  f.requests[0].resolve({ token: 'late', sessions: [f.session], worktrees: [] });
  await settle();
  assert.deepEqual(f.cancelled, ['late']);
  assert.deepEqual(f.queued, []);
});
