/**
 * A Claude session's transcript as the CLI writes it: where the live one
 * is, and the tail repair a resume runs first.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { claudeConfigBase, claudeProjectSlug, getClaudeJsonlPath } from './claudeProjectsPath';
import type { ClaudeSessionCore } from './claudeSessionCore';

type TranscriptCore = Pick<ClaudeSessionCore, 'options' | 'cwd' | 'ownerUserId' | 'externalSessionId'>;

/** The session's transcript as the CLI writes it (under the cwd with its symlinks resolved), or null. */
export function liveTranscript(s: TranscriptCore): string | null {
  const id = s.externalSessionId;
  if (!id) return null;
  const candidates = [getClaudeJsonlPath(s.options, s.cwd, id, s.ownerUserId)];
  try {
    candidates.push(path.join(claudeConfigBase(s.options), 'projects', claudeProjectSlug(fs.realpathSync(s.cwd)), `${id}.jsonl`));
  } catch { /* a cwd that is gone has no transcript to read */ }
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

export function checkAndRepairJsonl(s: TranscriptCore, cwd: string, claudeSessionId: string, ownerUserId?: string | null): void {
  const jsonlPath = getClaudeJsonlPath(s.options, cwd, claudeSessionId, ownerUserId);
  if (!fs.existsSync(jsonlPath)) return;

  try {
    const stat = fs.statSync(jsonlPath);
    if (stat.size === 0) return;

    const readSize = Math.min(4096, stat.size);
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(jsonlPath, 'r');
    try {
      fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
    } finally {
      fs.closeSync(fd);
    }

    const tail = buf.toString('utf8');
    const lines = tail.split('\n');
    const lastLine = lines[lines.length - 1];

    // If last line is non-empty (no trailing newline) or fails JSON.parse, truncate
    if (lastLine.trim()) {
      try {
        JSON.parse(lastLine);
        // Parses OK — file is fine
      } catch {
        // Truncate to the last complete newline
        const lastNewline = tail.lastIndexOf('\n');
        if (lastNewline >= 0) {
          const truncateAt = stat.size - readSize + lastNewline + 1;
          console.warn(
            `[ClaudeSession] JSONL tail repair: truncating ${jsonlPath} to ${truncateAt} bytes`,
          );
          fs.truncateSync(jsonlPath, truncateAt);
        }
      }
    }
  } catch (err) {
    console.warn(`[ClaudeSession] JSONL tail check failed for ${jsonlPath}:`, err);
  }
}
