/**
 * find — locate files by glob pattern, respecting .gitignore.
 *
 * Walks the directory tree from `path` (or cwd by default), tests each
 * file against `pattern` with minimatch, skips entries matched by any
 * .gitignore in the workspace root.
 *
 * Output format: relative-to-search-root POSIX paths, one per line.
 * Caps at 1000 results OR 150 KB output, whichever fires first.
 *
 * cwd sandbox enforced; `path` arg cannot escape cwd.
 */

import { promises as fs } from "node:fs";
import { minimatch } from "minimatch";
import { loadGitignore, walkSearchFiles } from "./searchFiles";
import { resolveWithinCwd, PathSandboxError } from "./pathSandbox";
import { truncateHead, formatSize, type TruncationDetails } from "./truncate";
import { errorResult, type ToolResult } from "./types";

const DEFAULT_LIMIT = 1000;


export interface FindArgs {
    pattern: string;
    path?: string;
    limit?: number;
}

export interface FindDetails {
    resultLimitReached?: number;
    truncation?: TruncationDetails;
}

export async function executeFind(args: FindArgs, cwd: string): Promise<ToolResult<FindDetails>> {
    if (!args.pattern || typeof args.pattern !== "string") {
        return errorResult("pattern is required");
    }

    let searchRoot: string;
    try {
        searchRoot = resolveWithinCwd(args.path ?? ".", cwd);
    } catch (e) {
        if (e instanceof PathSandboxError) return errorResult(e.message);
        throw e;
    }

    let stat;
    try {
        stat = await fs.stat(searchRoot);
    } catch {
        return errorResult(`path not found: ${args.path ?? "."}`);
    }
    if (!stat.isDirectory()) return errorResult(`not a directory: ${args.path ?? "."}`);

    const ig = await loadGitignore(cwd);
    const limit = Math.max(1, args.limit ?? DEFAULT_LIMIT);

    const matches: string[] = [];
    let limitReached = false;
    const skipped = { unreadable: 0, defaults: 0, ignoredFiles: 0, ignoredDirectories: 0 };
    await walkSearchFiles(searchRoot, searchRoot, cwd, ig, skipped, (relFromRoot) => {
        if (matches.length >= limit) {
            limitReached = true;
            return false;
        }
        if (minimatch(relFromRoot, args.pattern, { dot: true, matchBase: false })) {
            matches.push(relFromRoot);
        }
        return true;
    });

    matches.sort();
    const raw = matches.join("\n");
    const { content, details } = truncateHead(raw);
    const out: FindDetails = {};
    if (limitReached) out.resultLimitReached = limit;
    if (details.truncated) out.truncation = details;

    let text = content || `(no files match "${args.pattern}")`;
    const trailing: string[] = [];
    if (limitReached) trailing.push(`[hit ${limit}-result limit; refine pattern or pass higher limit]`);
    if (details.truncated && details.truncatedBy === "bytes") {
        trailing.push(`[output truncated at ${formatSize(details.outputBytes)}]`);
    }
    if (skipped.unreadable) trailing.push(`[skipped unreadable entries: ${skipped.unreadable}]`);
    if (trailing.length > 0) text = `${text}\n\n${trailing.join("\n")}`;

    return { content: [{ type: "text", text }], details: out };
}
