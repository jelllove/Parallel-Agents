import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import type {
  DeleteTarget,
  ReviewedSession,
  SessionDeletionPreview,
  SessionDeletionResult,
  WorktreeReview,
} from '../shared/session-deletion.ts';
import type { LinkedWorktree } from './worktrees.ts';

interface Dependencies {
  resolve(targets: DeleteTarget[]): Promise<ReviewedSession[]>;
  knownWorktree(projectId: string): { root: string; branch: string | null } | undefined;
  stamp(root: string): Promise<string | null>;
  inspect(path: string): Promise<LinkedWorktree | null>;
  delete(target: ReviewedSession): Promise<void | string[]>;
  remove(worktree: LinkedWorktree): Promise<void>;
  idle(worktree: LinkedWorktree): Promise<void>;
  guard<T>(path: string, run: () => Promise<T>): Promise<T>;
  forget(path: string): Promise<void>;
}
interface Review {
  preview: SessionDeletionPreview;
  created: number;
  phase: 'review' | 'deleting' | 'deleted' | 'finishing';
  stamps: Map<string, string>;
  verified: LinkedWorktree[];
  result: SessionDeletionResult;
}
const identity = (target: ReviewedSession) => `${target.agent}:${target.sessionId}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
export function withinCheckout(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
}

/** A token binds the listed sessions and optional checkout paths; selecting a folder never adds histories. */
export class SessionDeletionService {
  private reviews = new Map<string, Review>();
  private dependencies: Dependencies;
  constructor(dependencies: Dependencies) {
    this.dependencies = dependencies;
  }

  async preview(targets: DeleteTarget[], offerCleanup = false): Promise<SessionDeletionPreview> {
    if (
      typeof offerCleanup !== 'boolean' ||
      !Array.isArray(targets) ||
      !targets.length ||
      targets.length > 1000 ||
      targets.some(
        (target) =>
          !target ||
          typeof target.projectId !== 'string' ||
          typeof target.sessionId !== 'string' ||
          target.projectId.length > 4096 ||
          target.sessionId.length > 2000,
      )
    )
      throw new Error('Invalid session deletion request.');
    const resolved = await this.dependencies.resolve(targets);
    const unique = new Map<string, ReviewedSession>();
    const worktrees = new Map<string, WorktreeReview>();
    for (const target of targets) {
      const found = resolved.find(
        (item) => item.projectId === target.projectId && item.sessionId === target.sessionId,
      );
      if (!found)
        throw new Error('A selected session is no longer available. Refresh before deleting.');
      if (unique.has(identity(found))) continue;
      unique.set(identity(found), found);
      const hint =
        offerCleanup &&
        !found.ownershipUncertain &&
        this.dependencies.knownWorktree(found.projectId);
      if (hint && withinCheckout(hint.root, found.cwd))
        worktrees.set(hint.root, { key: hint.root, path: hint.root, branch: hint.branch });
    }
    const stamps = new Map<string, string>();
    for (const root of worktrees.keys()) {
      const stamp = await this.dependencies.stamp(root);
      if (stamp) stamps.set(root, stamp);
      else worktrees.delete(root);
    }
    const token = randomUUID();
    const preview = { token, sessions: [...unique.values()], worktrees: [...worktrees.values()] };
    const now = Date.now();
    for (const [key, review] of this.reviews)
      if (review.phase === 'review' && now - review.created > 15 * 60_000) this.reviews.delete(key);
    if (this.reviews.size >= 64)
      throw new Error('Too many pending deletion reviews. Finish the current operations first.');
    this.reviews.set(token, {
      preview,
      created: now,
      phase: 'review',
      stamps,
      verified: [],
      result: { deleted: [], failures: [], removedWorktrees: [], retainedWorktrees: [] },
    });
    return preview;
  }
  cancel(token: string): void {
    if (this.reviews.get(token)?.phase === 'review') this.reviews.delete(token);
  }
  async deleteReviewed(token: string, worktreeKeys: string[]): Promise<SessionDeletionResult> {
    const review = this.reviews.get(token);
    if (!review || review.phase !== 'review' || Date.now() - review.created > 15 * 60_000)
      throw new Error('Deletion review expired; review again.');
    const offered = review.preview.worktrees;
    if (
      !Array.isArray(worktreeKeys) ||
      worktreeKeys.length > offered.length ||
      new Set(worktreeKeys).size !== worktreeKeys.length ||
      worktreeKeys.some((key) => !offered.some((item) => item.key === key))
    )
      throw new Error('Invalid worktree cleanup selection.');
    review.phase = 'deleting';
    const targets = review.preview.sessions;
    try {
      const current = await this.dependencies.resolve(targets);
      const matches = (target: ReviewedSession) =>
        current.find(
          (item) =>
            item.projectId === target.projectId &&
            identity(item) === identity(target) &&
            item.cwd === target.cwd,
        );
      // Verify only requested roots, from a freshly resolved selected session, not a renderer path.
      for (const key of worktreeKeys) {
        const candidate = offered.find((item) => item.key === key)!;
        try {
          const owner = targets.find((target) => {
            const fresh = matches(target);
            return (
              !target.ownershipUncertain &&
              fresh &&
              !fresh.ownershipUncertain &&
              withinCheckout(key, target.cwd)
            );
          });
          const actual = owner && (await this.dependencies.inspect(owner.cwd));
          if (
            !actual ||
            relative(key, actual.root) !== '' ||
            candidate.branch !== actual.branch ||
            (await this.dependencies.stamp(actual.root)) !== review.stamps.get(key)
          )
            throw new Error('Worktree identity changed or could not be verified.');
          if (actual.locked) throw new Error('This worktree is locked.');
          review.verified.push(actual);
        } catch (error) {
          review.result.retainedWorktrees.push(`${key}: ${message(error)}`);
        }
      }
      for (const target of targets) {
        try {
          if (!matches(target))
            throw new Error('Session identity or checkout changed; review again.');
          const warnings = await this.dependencies.delete(target);
          review.result.deleted.push(target);
          if (warnings) review.result.failures.push(...warnings);
        } catch (error) {
          review.result.failures.push(`${target.title}: ${message(error)}`);
        }
      }
    } catch (error) {
      review.result.failures.push(message(error));
    }
    review.phase = 'deleted';
    return structuredClone(review.result);
  }
  async finish(token: string): Promise<SessionDeletionResult> {
    const review = this.reviews.get(token);
    if (!review || review.phase !== 'deleted')
      throw new Error('Deletion is not ready for worktree cleanup.');
    review.phase = 'finishing';
    try {
      for (const worktree of review.verified) {
        try {
          await this.dependencies.guard(worktree.root, async () => {
            if (
              review.preview.sessions.some(
                (target) =>
                  withinCheckout(worktree.root, target.cwd) &&
                  !review.result.deleted.some((item) => identity(item) === identity(target)),
              )
            )
              throw new Error('Some reviewed histories could not be deleted.');
            await this.dependencies.idle(worktree);
            await this.dependencies.remove(worktree);
            review.result.removedWorktrees.push(worktree.root);
            try {
              await this.dependencies.forget(worktree.root);
            } catch (error) {
              review.result.failures.push(
                `Worktree removed, but local metadata cleanup failed: ${message(error)}`,
              );
            }
          });
        } catch (error) {
          review.result.retainedWorktrees.push(`${worktree.root}: ${message(error)}`);
        }
      }
      return structuredClone(review.result);
    } finally {
      this.reviews.delete(token);
    }
  }
}
