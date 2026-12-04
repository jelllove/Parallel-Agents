import { useEffect, useRef, useState } from 'react';
import type { ProjectSession } from '../../shared/project-tree';
import type { SessionDeletionPreview } from '../../shared/session-deletion';
import { ConfirmDialog } from './ConfirmDialog';
import { queueReviewedSessionDeletion } from '../store/session-deletion';

export function SessionDeleteDialog({
  targets,
  onAccepted,
  onCancel,
}: {
  targets: ProjectSession[];
  onAccepted: () => void;
  onCancel: () => void;
}) {
  const [snapshot] = useState(targets);
  const [preview, setPreview] = useState<SessionDeletionPreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState('');
  const accepted = useRef(false);
  useEffect(() => {
    let active = true;
    let token: string | undefined;
    void window.api.sessions
      .previewDeletion(
        snapshot.map(({ project, session }) => ({ projectId: project.id, sessionId: session.id })),
        snapshot.some(({ project }) => Boolean(project.worktree)),
      )
      .then((result) => {
        token = result.token;
        if (active) setPreview(result);
        else void window.api.sessions.cancelDeletion(token).catch(() => {});
      })
      .catch((error) => {
        if (active) setError(String(error));
      });
    return () => {
      active = false;
      if (token && !accepted.current)
        void window.api.sessions.cancelDeletion(token).catch(() => {});
    };
  }, [snapshot]);
  const sessions =
    preview?.sessions ??
    snapshot.map(({ project, session }) => ({
      sessionId: session.id,
      agent: session.agent,
      title: session.title,
      cwd: session.cwd ?? project.realPath,
    }));
  return (
    <ConfirmDialog
      title={sessions.length === 1 ? 'Delete session?' : `Delete ${sessions.length} sessions?`}
      armed={armed}
      onArmedChange={setArmed}
      message={
        <>
          <p>
            This permanently deletes only the selected session histories and closes their open tabs
            and terminals. Working folders are kept by default.
          </p>
          <ul className="session-delete-review" aria-label="Sessions to delete">
            {sessions.map((item) => (
              <li key={`${item.agent}:${item.sessionId}`}>
                <strong>{item.title || '(empty)'}</strong>
                <div>
                  {item.agent} · {item.cwd}
                </div>
              </li>
            ))}
          </ul>
          {!preview && !error && <p role="status">Verifying selected sessions…</p>}
          {preview?.worktrees.map((worktree) => (
            <section key={worktree.key}>
              <label className="modal-check">
                <input
                  type="checkbox"
                  checked={selected.includes(worktree.key)}
                  disabled={!armed || Boolean(error)}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelected((keys) =>
                      checked
                        ? [...keys, worktree.key]
                        : keys.filter((key) => key !== worktree.key),
                    );
                  }}
                />
                <span>
                  Also remove Git worktree and all ignored files: {worktree.path} (
                  {worktree.branch ?? 'detached HEAD'})
                </span>
              </label>
            </section>
          ))}
          {Boolean(preview?.worktrees.length) && (
            <p>
              {!armed && <>Check “I understand” below to enable optional worktree removal. </>}
              Other sessions keep their chat histories, but cannot resume from this folder once it
              is removed. Branches are retained. Git-ignored files, including local secrets or
              configuration, will be permanently deleted. Uncommitted tracked changes, untracked
              files, locks or other app terminals prevent folder removal. Close external terminals
              first.
            </p>
          )}
        </>
      }
      confirmText="Delete forever"
      destructive
      confirmDisabled={!preview || Boolean(error)}
      warning={error}
      onConfirm={() => {
        if (!armed || !preview || error || accepted.current) return;
        if (queueReviewedSessionDeletion(preview, selected) === null) {
          setError('A selected session or worktree already has a pending deletion.');
          return;
        }
        accepted.current = true;
        onAccepted();
      }}
      onCancel={onCancel}
    />
  );
}
