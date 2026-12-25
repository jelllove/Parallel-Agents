import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { isLaunchAgent } from '../shared/agent-launch.ts';
import { validateSessionName } from '../shared/session-presentation.ts';
import type { StartupTab } from '../shared/types.ts';
import { replaceSettingsFile } from './replace-settings-file.ts';

// The quit prompt also contains display labels. Never persist those, commands or shell arguments.
function startupTabs(value: unknown): StartupTab[] {
  if (!Array.isArray(value)) throw new Error('Invalid startup tab list.');
  return value.map((entry: Partial<StartupTab>) => {
    const { projectId, agent, sessionId, active, draftTitle, shell } = entry;
    if (
      !isLaunchAgent(agent) ||
      typeof projectId !== 'string' ||
      !projectId.startsWith(`${agent}:`) ||
      typeof active !== 'boolean' ||
      (sessionId !== null &&
        (typeof sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(sessionId)))
    )
      throw new Error('Invalid startup session identity.');
    const tab: StartupTab = { projectId, agent, sessionId, active };
    if (sessionId === null && draftTitle !== undefined)
      tab.draftTitle = validateSessionName(draftTitle);
    if (shell !== undefined) {
      if (
        !shell ||
        typeof shell.profile !== 'string' ||
        !shell.profile ||
        typeof shell.visible !== 'boolean'
      )
        throw new Error('Invalid startup shell.');
      tab.shell = { profile: shell.profile, visible: shell.visible };
    }
    return tab;
  });
}

export async function saveStartupTabs(path: string, tabs: StartupTab[]) {
  if (!tabs.length) {
    try {
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return;
  }
  const data = JSON.stringify({ version: 1, tabs: startupTabs(tabs) });
  const staged = `${path}.${randomUUID()}.tmp`;
  await writeFile(staged, data, { flag: 'wx', mode: 0o600 });
  try {
    await replaceSettingsFile(staged, path);
  } catch (error) {
    await unlink(staged);
    throw error;
  }
}

export async function takeStartupTabs(path: string): Promise<StartupTab[]> {
  // Windows may allow two concurrent unlinks to succeed. Claim by rename instead.
  const claimed = `${path}.${randomUUID()}.pending`;
  try {
    await rename(path, claimed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  try {
    const data = JSON.parse(await readFile(claimed, 'utf8'));
    if (data?.version !== 1) throw new Error('Unsupported startup tab format.');
    const tabs = startupTabs(data.tabs);
    await unlink(claimed);
    return tabs;
  } catch (error) {
    // Two Windows rename calls can open the same source before either moves it.
    // Only the claimant that still owns (and removes) its unique path may launch.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    // Preserve malformed input for inspection without replacing a newer quit choice.
    throw new Error(
      `Startup tabs preserved at ${claimed}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
