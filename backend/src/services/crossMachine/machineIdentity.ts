import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getMichiDataDir } from '../dataDir';

const FILE = 'machine-id';
const ID_PATTERN = /^[0-9a-f-]{36}$/;
const cache = new Map<string, string>();

/**
 * This machine's id for cross-machine reads: a random id kept in the data
 * directory, so it holds across restarts, renames and moves of the folder.
 * The health check's serverId (remoteAccess.remoteServerId) hashes the data
 * directory's path, which two machines with the same home path share; a
 * caller records this id instead, and stops routing when a connection
 * answers with another (services/crossMachine/peerClient.ts).
 */
export function localMachineId(): string {
  const dir = getMichiDataDir();
  const cached = cache.get(dir);
  if (cached) return cached;
  const file = path.join(dir, FILE);
  let id = readId(file);
  if (!id) {
    try {
      fs.writeFileSync(file, `${randomUUID()}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      // Another process wrote it first: read theirs.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    id = readId(file);
    if (!id) throw new Error(`${file} does not hold a machine id`);
  }
  cache.set(dir, id);
  return id;
}

function readId(file: string): string | null {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    return ID_PATTERN.test(value) ? value : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The name another machine shows for this one when it has no label of its own. */
export function localMachineName(): string {
  return os.hostname().slice(0, 80) || 'Michi';
}
