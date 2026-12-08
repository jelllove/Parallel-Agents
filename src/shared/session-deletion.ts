import type { AgentId } from './types.ts';

export interface DeleteTarget {
  projectId: string;
  sessionId: string;
}
export interface ReviewedSession extends DeleteTarget {
  agent: AgentId;
  title: string;
  cwd: string;
  ownershipUncertain?: boolean;
}
export interface WorktreeReview {
  key: string;
  path: string;
  branch: string | null;
}
export interface SessionDeletionPreview {
  token: string;
  sessions: ReviewedSession[];
  worktrees: WorktreeReview[];
}
export interface SessionDeletionResult {
  deleted: ReviewedSession[];
  failures: string[];
  removedWorktrees: string[];
  retainedWorktrees: string[];
}
