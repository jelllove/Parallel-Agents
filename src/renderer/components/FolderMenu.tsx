import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useBackgroundOperations } from '../store/background-operations';

interface Props {
  x: number;
  y: number;
  folder: string;
  exists: boolean;
  file?: string;
  onClose: () => void;
  children: ReactNode;
}

export function FolderMenu({ x, y, folder, exists, file, onClose, children }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const name = folder.split(/[\\/]/).filter(Boolean).at(-1) || folder;
  useLayoutEffect(() => {
    const el = menu.current!;
    const place = () => {
      const { width, height } = el.getBoundingClientRect();
      el.style.left = `${Math.max(6, Math.min(x, window.innerWidth - width - 6))}px`;
      el.style.top = `${Math.max(6, Math.min(y, window.innerHeight - height - 6))}px`;
    };
    const outside = (event: Event) => {
      if (!el.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('contextmenu', outside, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('contextmenu', outside, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('keydown', key);
    };
  }, [x, y, onClose]);

  async function run(label: string, action: () => Promise<void>) {
    onClose();
    try {
      await action();
    } catch (error) {
      useBackgroundOperations
        .getState()
        .notifyError(label, error instanceof Error ? error.message : String(error));
    }
  }
  function copy(label: string, value: string) {
    return (
      <button
        type="button"
        className="ctx-menu-item"
        title={value}
        onClick={() =>
          void run('Could not copy to clipboard', () => navigator.clipboard.writeText(value))
        }
      >
        {label}
      </button>
    );
  }
  return (
    <div ref={menu} className="ctx-menu folder-menu" onClick={(event) => event.stopPropagation()}>
      <div className="folder-menu-path" title={folder} dir="auto">
        {folder}
      </div>
      <button
        type="button"
        className="ctx-menu-item"
        disabled={!exists}
        title={exists ? folder : `Folder not found: ${folder}`}
        onClick={() => void run('Could not open folder', () => window.api.fs.openFolder(folder))}
      >
        {file ? 'Open Containing Folder' : 'Open Folder'}
      </button>
      {copy('Copy Folder Path', folder)}
      {copy('Copy Folder Name', name)}
      {file && copy('Copy File Path', file)}
      <div className="ctx-menu-divider" />
      {children}
    </div>
  );
}
