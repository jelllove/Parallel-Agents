import { execFile } from 'child_process';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, stat } from 'fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'path';
import { promisify } from 'util';
import type { Project } from '../shared/types.ts';

const execFileAsync = promisify(execFile);
const repositoryGitEnvironmentKeys = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
];

export function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of repositoryGitEnvironmentKeys) delete env[key];
  return env;
}

async function git(
  basePath: string,
  args: string[],
  context: string,
  timeout?: number,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', basePath, ...args], {
      env: timeout ? { ...gitEnvironment(), GIT_TERMINAL_PROMPT: '0' } : gitEnvironment(),
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      `${context}: ${stderr || (error instanceof Error ? error.message : String(error))}`,
      { cause: error },
    );
  }
}

function validateAbsolutePath(value: string, name: string): void {
  if (
    typeof value !== 'string' ||
    !isAbsolute(value) ||
    (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value))
  ) {
    throw new Error(`${name} must be an absolute path.`);
  }
}

async function requireMissingTarget(targetPath: string): Promise<void> {
  try {
    await lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Target path already exists: ${targetPath}`);
}

async function resolveTargetPath(targetPath: string): Promise<string> {
  const missingParts = [basename(targetPath)];
  let parent = dirname(targetPath);
  while (true) {
    try {
      await lstat(parent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      missingParts.unshift(basename(parent));
      const nextParent = dirname(parent);
      if (nextParent === parent) {
        throw new Error(`Cannot access target parent: ${parent}`, { cause: error });
      }
      parent = nextParent;
      continue;
    }
    if (!(await stat(parent)).isDirectory()) {
      throw new Error(`Target parent is not a directory: ${parent}`);
    }
    // Resolve existing ancestors so symlinks/junctions cannot hide a nested target.
    return join(await realpath(parent), ...missingParts);
  }
}

function requireOutsideWorkingTree(targetPath: string, workingTree: string): void {
  const subpath = relative(workingTree, targetPath);
  if (
    subpath === '' ||
    (!isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`))
  ) {
    throw new Error(`Target path must not be inside the base working tree: ${workingTree}`);
  }
}

export async function findProjectRepositoryRoot(basePath: string): Promise<string | null> {
  let directory = await realpath(basePath);
  while (true) {
    try {
      await lstat(join(directory, '.git'));
      return normalize(
        await git(directory, ['rev-parse', '--show-toplevel'], 'Cannot resolve project repository'),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

// Pin the directory and its .git pointer without starting Git or inspecting other checkouts.
export async function checkoutStamp(root: string): Promise<string | null> {
  try {
    const [directory, pointer] = await Promise.all([
      lstat(root, { bigint: true }),
      lstat(join(root, '.git'), { bigint: true }),
    ]);
    if (!directory.isDirectory() || !pointer.isFile()) return null;
    return [
      directory.dev,
      directory.ino,
      directory.birthtimeNs,
      pointer.dev,
      pointer.ino,
      pointer.ctimeNs,
    ].join(':');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

export interface LinkedWorktree {
  root: string;
  parentPath: string;
  gitDir: string;
  branch: string | null;
  locked: boolean;
  identity: string;
}

/** Git metadata, not folder naming, establishes linked-checkout identity. */
export async function inspectLinkedWorktree(path: string): Promise<LinkedWorktree | null> {
  const root = await findProjectRepositoryRoot(path);
  if (!root) return null;
  const key = (value: string) =>
    process.platform === 'win32' ? normalize(value).toLowerCase() : normalize(value);
  const records = (
    await git(root, ['worktree', 'list', '--porcelain', '-z'], 'Cannot inspect worktrees')
  )
    .split('\0\0')
    .map((record) => record.split('\0'));
  const parent = records[0]?.find((field) => field.startsWith('worktree '))?.slice(9);
  const current = records.find((fields) =>
    fields.some((field) => field.startsWith('worktree ') && key(field.slice(9)) === key(root)),
  );
  if (!parent || !current) throw new Error('Git did not identify this checkout.');
  if (key(parent) === key(root)) return null;
  const canonicalRoot = await realpath(root);
  const parentPath = await realpath(parent);
  const gitDir = await realpath(
    await git(root, ['rev-parse', '--absolute-git-dir'], 'Cannot inspect checkout metadata'),
  );
  const [info, parentInfo, gitInfo] = await Promise.all([
    stat(canonicalRoot),
    stat(parentPath),
    stat(gitDir),
  ]);
  return {
    root: canonicalRoot,
    parentPath,
    gitDir,
    branch: current.find((field) => field.startsWith('branch refs/heads/'))?.slice(18) ?? null,
    locked: current.some((field) => field === 'locked' || field.startsWith('locked ')),
    identity: JSON.stringify([
      key(canonicalRoot),
      key(parentPath),
      key(gitDir),
      info.dev,
      info.ino,
      parentInfo.dev,
      parentInfo.ino,
      gitInfo.dev,
      gitInfo.ino,
    ]),
  };
}

export async function removeLinkedWorktree(expected: LinkedWorktree): Promise<void> {
  if ((await lstat(expected.root)).isSymbolicLink())
    throw new Error('Worktree path was replaced by a link.');
  const current = await inspectLinkedWorktree(expected.root);
  if (!current || current.identity !== expected.identity || current.branch !== expected.branch)
    throw new Error('Worktree identity changed; review again.');
  if (current.locked) throw new Error('Worktree is locked.');
  const dirty = await git(
    current.root,
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=no'],
    'Cannot inspect worktree changes',
  );
  if (dirty) throw new Error('Worktree has uncommitted or untracked files.');
  // The explicitly reviewed whole-folder removal includes ignored files. Git still checks for
  // tracked/untracked changes and locks itself; never add --force or delete the directory directly.
  await git(
    current.parentPath,
    ['worktree', 'remove', '--', current.root],
    'Cannot remove worktree',
  );
}

export async function addProjectWorktreeMetadata(projects: Project[]): Promise<Project[]> {
  const metadata = new Map<string, Promise<Project['worktree']>>();
  const canonicalPaths = new Map<string, string>();
  const pathKey = (path: string) =>
    process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path);

  async function inspect(path: string): Promise<Project['worktree']> {
    const canonicalPath = await realpath(path);
    canonicalPaths.set(pathKey(path), canonicalPath);
    const root = await findProjectRepositoryRoot(canonicalPath);
    if (!root || !(await lstat(join(root, '.git'))).isFile()) return undefined;
    const records = (
      await git(root, ['worktree', 'list', '--porcelain', '-z'], 'Cannot resolve project worktrees')
    )
      .split('\0\0')
      .map((record) => record.split('\0'));
    const parent = records[0]?.find((field) => field.startsWith('worktree '))?.slice(9);
    if (!parent) throw new Error(`Git did not return a primary worktree for ${path}`);
    if (pathKey(parent) === pathKey(root)) return undefined;
    const current = records.find((fields) =>
      fields.some(
        (field) => field.startsWith('worktree ') && pathKey(field.slice(9)) === pathKey(root),
      ),
    );
    if (!current) throw new Error(`Git did not return worktree metadata for ${path}`);
    return {
      root: await realpath(root),
      parentPath: normalize(parent),
      branch: current.find((field) => field.startsWith('branch refs/heads/'))?.slice(18) ?? null,
    };
  }

  // Bound subprocess concurrency; duplicate provider paths share the same lookup.
  const result: Project[] = [];
  for (const project of projects) {
    if (!project.exists) {
      result.push(project);
      continue;
    }
    const key = pathKey(project.realPath);
    let lookup = metadata.get(key);
    if (!lookup) {
      lookup = inspect(project.realPath).catch((error: unknown) => {
        console.warn(`Skipping worktree metadata for "${project.realPath}":`, error);
        return undefined;
      });
      metadata.set(key, lookup);
    }
    const worktree = await lookup;
    result.push(worktree ? { ...project, worktree } : project);
  }
  if (!result.some((project) => project.worktree)) return result;
  const parents = new Map<string, string>();
  for (const project of result) {
    const canonicalPath = canonicalPaths.get(pathKey(project.realPath));
    if (project.exists && !project.worktree && canonicalPath) {
      parents.set(`${project.agent}:${pathKey(canonicalPath)}`, project.realPath);
    }
  }
  return result.map((project) => {
    if (!project.worktree) return project;
    const parentPath = parents.get(`${project.agent}:${pathKey(project.worktree.parentPath)}`);
    return parentPath ? { ...project, worktree: { ...project.worktree, parentPath } } : project;
  });
}

async function resolveFetchSource(basePath: string, startPoint: string) {
  await git(basePath, ['check-ref-format', startPoint], 'Invalid base branch');
  await git(
    basePath,
    ['show-ref', '--verify', '--hash', '--', startPoint],
    'Base branch no longer exists',
  );
  if (startPoint.startsWith('refs/remotes/')) {
    const tracking = startPoint.slice('refs/remotes/'.length);
    // Remote names and branch names can both contain slashes. Never guess between two remotes.
    const remotes = (await git(basePath, ['remote'], 'Cannot list configured remotes'))
      .split(/\r?\n/)
      .filter((name) => name && tracking.startsWith(`${name}/`));
    if (remotes.length !== 1)
      throw new Error(
        `Cannot fetch latest ${tracking}: missing or ambiguous configured remote. Uncheck Fetch latest to use the cached commit.`,
      );
    const remote = remotes[0];
    return { remote, source: `refs/heads/${tracking.slice(remote.length + 1)}` };
  }
  const local = startPoint.slice('refs/heads/'.length);
  const readUpstream = (field: string) =>
    git(
      basePath,
      ['config', '--get-all', `branch.${local}.${field}`],
      'Cannot read base branch upstream',
    ).catch((error: unknown) => {
      if (error instanceof Error && (error.cause as { code?: number })?.code === 1)
        return undefined;
      throw error;
    });
  const [remote, source] = await Promise.all([readUpstream('remote'), readUpstream('merge')]);
  if (remote === undefined && source === undefined) return { remote: 'origin', source: startPoint };
  if (!remote || remote === '.' || /[\r\n]/.test(remote) || !source?.startsWith('refs/heads/'))
    throw new Error(
      `Local ${local} has no unique remote upstream. Uncheck Fetch latest to use the local commit.`,
    );
  return { remote, source };
}

async function withFetchedBase<T>(
  basePath: string,
  startPoint: string,
  run: (commit: string) => Promise<T>,
): Promise<T> {
  const { remote, source } = await resolveFetchSource(basePath, startPoint);
  const label = `${remote}/${source.slice('refs/heads/'.length)}`;
  await git(
    basePath,
    ['remote', 'get-url', '--', remote],
    `Cannot fetch latest ${label}: no such configured remote. Uncheck Fetch latest to use the local commit`,
  );
  await git(basePath, ['check-ref-format', source], 'Invalid upstream branch');
  const temporaryRef = `refs/parallel-agents/worktree-start/${randomUUID()}`;
  try {
    // An empty refmap ignores configured fetch destinations, including local branches.
    await git(
      basePath,
      [
        'fetch',
        '--no-tags',
        '--no-prune',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        '--no-auto-maintenance',
        '--refmap=',
        '--',
        remote,
        `${source}:${temporaryRef}`,
      ],
      `Cannot fetch latest ${label}. Retry or uncheck Fetch latest to use the local commit`,
      60_000,
    );
    const commit = await git(
      basePath,
      ['rev-parse', '--verify', '--end-of-options', `${temporaryRef}^{commit}`],
      'Cannot verify the fetched base commit',
    );
    return await run(commit);
  } finally {
    // A cleanup error must not mask a fetch failure or report a created worktree as failed.
    await git(
      basePath,
      ['update-ref', '-d', temporaryRef],
      'Cannot clean up temporary fetch ref',
    ).catch((error: unknown) => console.warn(error));
  }
}

export async function createProjectWorktree(options: {
  basePath: string;
  branch: string;
  startPoint: string;
  targetPath: string;
  fetchLatestBase?: boolean;
}): Promise<string> {
  if (options.fetchLatestBase && !/^refs\/(heads|remotes)\/.+/.test(options.startPoint))
    throw new Error('Fetching is only available for a local or remote branch.');
  validateAbsolutePath(options.basePath, 'Base path');
  validateAbsolutePath(options.targetPath, 'Target path');
  const targetPath = resolve(options.targetPath);
  let basePath: string;
  try {
    basePath = await realpath(options.basePath);
    if (!(await stat(basePath)).isDirectory()) throw new Error('Not a directory');
  } catch (error) {
    throw new Error(
      `Cannot access base directory: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const workingTree = normalize(
    await realpath(
      await git(
        basePath,
        ['rev-parse', '--show-toplevel'],
        'Base directory must be a Git working tree',
      ),
    ),
  );
  await git(
    basePath,
    ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'],
    'Base repository must have a HEAD commit',
  );
  const { branch } = options;
  if (typeof branch !== 'string' || !branch || branch.startsWith('-') || branch.includes('@{-')) {
    throw new Error('Invalid branch name: specify a new literal branch name.');
  }
  await git(basePath, ['check-ref-format', '--branch', branch], 'Invalid branch name');
  const startPoint = options.startPoint || 'HEAD';

  await requireMissingTarget(targetPath);
  requireOutsideWorkingTree(targetPath, workingTree);
  const actualTargetPath = await resolveTargetPath(targetPath);
  requireOutsideWorkingTree(actualTargetPath, workingTree);
  await requireMissingTarget(actualTargetPath);
  const add = async (start: string) => {
    // A fetch can take time. Recheck the destination before asking Git to create anything.
    await requireMissingTarget(actualTargetPath);
    if ((await resolveTargetPath(targetPath)) !== actualTargetPath)
      throw new Error(
        'Worktree destination changed while preparing it. Review the path and retry.',
      );
    await git(
      basePath,
      ['worktree', 'add', '-b', branch, actualTargetPath, start],
      'Failed to create Git worktree',
    );
  };
  if (options.fetchLatestBase) await withFetchedBase(basePath, startPoint, add);
  else {
    const commit = await git(
      basePath,
      ['rev-parse', '--verify', '--end-of-options', `${startPoint}^{commit}`],
      `Invalid start point "${startPoint}"; expected a commit`,
    );
    await add(commit);
  }
  return normalize(await realpath(actualTargetPath));
}
