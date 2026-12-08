import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import test from 'node:test';

const require = createRequire(import.meta.url);
const fromBuilder = createRequire(require.resolve('app-builder-lib/package.json'));
const fromGyp = createRequire(require.resolve('node-gyp/package.json'));

test('builder archives round-trip through both node-gyp header extraction paths', async (t) => {
  const builderTar = fromBuilder('tar');
  const gypTar = fromGyp('tar');
  assert.equal(fromBuilder('tar/package.json').version.split('.')[0], '8');
  const root = await mkdtemp(join(tmpdir(), 'pa-build-archive-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await mkdir(join(root, 'headers'));
  await writeFile(join(root, 'headers', 'node.h'), 'header fixture');
  await writeFile(join(root, 'headers', 'skip.txt'), 'not a header');
  const file = join(root, 'headers.tgz');
  await builderTar.create({ cwd: root, file, portable: true, gzip: true }, ['headers']);
  const bytes = await readFile(file);
  for (const mode of ['file', 'stream']) {
    const cwd = join(root, mode);
    await mkdir(cwd);
    const options = { cwd, strip: 1, filter: (name) => name.endsWith('.h'), strict: true };
    if (mode === 'file') await gypTar.extract({ ...options, file });
    else await pipeline(Readable.from([bytes]), gypTar.extract(options));
    assert.equal(await readFile(join(cwd, 'node.h'), 'utf8'), 'header fixture');
    await assert.rejects(readFile(join(cwd, 'skip.txt')), { code: 'ENOENT' });
  }
  await assert.rejects(
    pipeline(
      Readable.from([Buffer.from('not an archive')]),
      gypTar.extract({ cwd: root, strict: true }),
    ),
  );
});
