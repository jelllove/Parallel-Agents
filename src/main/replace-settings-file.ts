import { rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// Keep the original file in place: retry only the final atomic swap, never the mutation.
export async function replaceSettingsFile(
  staged: string,
  target: string,
  platform = process.platform,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(staged, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (platform !== 'win32' || attempt >= 4 || (code !== 'EPERM' && code !== 'EBUSY'))
        throw error;
      await delay(25 * 2 ** attempt);
    }
  }
}
