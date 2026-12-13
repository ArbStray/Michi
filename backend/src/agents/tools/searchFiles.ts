import { promises as fs } from "node:fs";
import path from "node:path";
import ignoreLib from "ignore";

const ALWAYS_SKIP = new Set([".git", "node_modules", ".next", ".turbo", "dist", "build"]);

export interface SearchSkips {
    unreadable: number;
    defaults: number;
    ignoredFiles: number;
    ignoredDirectories: number;
}

/**
 * Walk a directory tree depth-first. visitor receives the path relative
 * to `root` (POSIX-style for glob matching) plus the absolute path.
 * visitor returns false to abort the walk early.
 */
export async function walkSearchFiles(
    dir: string,
    root: string,
    cwd: string,
    ig: ReturnType<typeof ignoreLib> | null,
    skipped: SearchSkips,
    visitor: (relFromRoot: string, abs: string) => boolean,
): Promise<boolean> {
    let entries: import("node:fs").Dirent[];
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        skipped.unreadable++;
        return true;
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
        const name = entry.name;
        if (ALWAYS_SKIP.has(name)) {
            skipped.defaults++;
            continue;
        }
        const abs = path.join(dir, name);
        const relFromCwd = toPosix(path.relative(cwd, abs));
        if (ig && relFromCwd && ig.ignores(entry.isDirectory() ? `${relFromCwd}/` : relFromCwd)) {
            if (entry.isDirectory()) skipped.ignoredDirectories++;
            else skipped.ignoredFiles++;
            continue;
        }
        let entryStat;
        try {
            entryStat = await fs.stat(abs);
        } catch {
            skipped.unreadable++;
            continue;
        }
        const relFromRoot = toPosix(path.relative(root, abs));
        if (entryStat.isDirectory()) {
            const cont = await walkSearchFiles(abs, root, cwd, ig, skipped, visitor);
            if (!cont) return false;
        } else if (entryStat.isFile()) {
            const cont = visitor(relFromRoot, abs);
            if (!cont) return false;
        }
    }
    return true;
}

/**
 * Load and compile a workspace's .gitignore. Returns null when the
 * workspace has no .gitignore (still applies ALWAYS_SKIP).
 */
export async function loadGitignore(cwd: string): Promise<ReturnType<typeof ignoreLib> | null> {
    try {
        const raw = await fs.readFile(path.join(cwd, ".gitignore"), "utf-8");
        return ignoreLib().add(raw);
    } catch {
        return null;
    }
}

function toPosix(p: string): string {
    return p.split(path.sep).join("/");
}
