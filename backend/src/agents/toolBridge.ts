import fs from "fs";
import { ARTIFACT_NAME_MAX_BYTES, artifactNameFromText, artifactNameProblem, ellipsize, normalizeArtifactName } from "michi-shared";
import { assertWorkspaceRealpath, resolveHttpWorkspacePath } from "../services/workspaceFiles";
import { isWithinRoot, PathSandboxError } from "./tools/pathSandbox";
import { CodedToolError, codedErrorResult } from "./tools/types";
import path from "path";
import { log } from "../services/logger";
import type {
    AgentRunToolInvoker,
    AgentRunToolInvokerFactory,
    AgentToolBridge,
    BridgeSaveContextArgs,
    BridgeSaveContextResult,
    BridgeSpawnBranchesArgs,
    BridgeUpdateContextArgs,
    BridgeUpdateContextResult,
    BranchResult,
    BranchRefusal,
    BridgeFailure,
    SpawnedBranch,
} from "michi-runtime/internal/contract/tools";

// The tool bridge contract lives in michi-runtime (runtime/src/contract/tools.ts);
// re-exported so existing imports of this module keep working. The implementation stays here.
export type {
    BranchResult,
    AgentRunToolSessionBinding,
    AgentRunToolInvokerFactory,
    SpawnedBranch,
    BridgeSpawnBranchesArgs,
    BridgeSaveContextArgs,
    BridgeContextResult,
    BridgeSaveContextResult,
    BridgeUpdateContextResult,
    BridgeUpdateContextArgs,
    AgentToolBridge,
} from "michi-runtime/internal/contract/tools";
export { resolveAgentRunToolsForSession } from "michi-runtime/internal/contract/tools";

/**
 * Default implementation. The `createChild` callback is provided at
 * construction time so the bridge stays decoupled from ChatManager
 * implementation details — the wiring of "create a new chat with
 * parent X, cwd Y" is provided by the caller.
 */
export interface AgentToolBridgeDeps {
    createChild: (args: {
        parentChatId: string;
        cwd: string;
        enableFollowUps: boolean;
        ownerUserId?: string | null;
        /** Durable node title — survives an expired parent replay frame. */
        title: string;
        /** The child's first turn, which the backend starts. */
        prompt: string;
        /** A delegation policy taskClass or profile whose runtime and model the child runs on. */
        role?: { taskClass?: string; profile?: string };
    }) => Promise<{ chatId: string; nodeId: string }>;
    /**
     * Why a topic's taskClass or profile cannot pick the child's runtime
     * under the spawning chat's delegation policy (services/spawnChild.ts
     * branchRoleRefusal), or null. Checked for every topic before any child
     * is made, so a bad name refuses the whole call with its fix.
     */
    branchRoleRefusal?: (args: { parentChatId: string; ownerUserId?: string | null; role: { taskClass?: string; profile?: string } }) => BridgeFailure["error"] | null;
    /**
     * Why the spawning chat may not have `requested` more children now
     * (services/spawnChild.ts spawnRefusal), or null. Every runtime's
     * spawn_branches, and spawn_agent with surface "thread", reaches this
     * bridge, so a tool list a runtime cached before the chat was too deep
     * cannot get past it. Absent in isolated tests: only the five per call apply.
     */
    spawnRefusal?: (args: { parentChatId: string; ownerUserId?: string | null; requested: number }) => string | null;
    /**
     * Records agent-owned context metadata immediately after the file write:
     * the row's id, with the Artifact's page when it has one (unified pages).
     * Optional so isolated runtime/unit tests can use the filesystem-only bridge.
     */
    persistContext?: (context: {
        chatId: string;
        ownerUserId?: string | null;
        name: string;
        filePath: string;
        size: number;
    }) => string | { id: string; pageId?: string } | false | null | void;
    /**
     * The folder an artifact's file is written in, for the session that asks
     * (services/workspaceSandbox.ts artifactWriteCwd). Absent: the session's own.
     */
    artifactCwd?: (session: { chatId?: string; ownerUserId?: string | null; cwd: string }) => string;
    agentRuns?: AgentRunToolInvoker;
    agentRunToolsForSession?: AgentRunToolInvokerFactory;
    agentRunToolsEnabled?: () => boolean;
}

/** Why `name` cannot name an artifact, as the agent reads it. The rule is shared/src/artifactType.ts. */
function artifactNameError(name: unknown): BridgeFailure | undefined {
    const text = typeof name === "string" ? name : undefined;
    const problem = text === undefined ? "invalid_name" : artifactNameProblem(text);
    if (problem === null) return undefined;
    if (problem === "name_too_long") return { error: { code: "INVALID_ARGUMENT", message: `name ${JSON.stringify(ellipsize(text!, 40))} is `
        + `${Buffer.byteLength(text!, "utf8")} bytes; a name may be at most ${ARTIFACT_NAME_MAX_BYTES} bytes of UTF-8 (a CJK character takes 3). Fix: shorten it` } };
    const example = text === undefined ? "" : artifactNameFromText(text);
    return { error: { code: "INVALID_ARGUMENT", message: `name ${JSON.stringify(name)} may contain only letters of any language, digits, _ and -, `
        + `with no spaces or other punctuation. Fix: ${example ? `rename it, for example to ${JSON.stringify(example)}` : "rename it using only those characters"}` } };
}

/** The name an artifact is checked and stored under; anything else is left for artifactNameError to refuse. */
function normalizedName<T extends { name: string }>(args: T): T {
    return typeof args.name === "string" ? { ...args, name: normalizeArtifactName(args.name) } : args;
}

function contextFilePath(name: string): string {
    return `.contexts/${name}.md`;
}

export function artifactArgumentError(tool: "save_artifact" | "update_artifact", { name, body, path: input }: Pick<BridgeSaveContextArgs, "name" | "body" | "path">): BridgeFailure | undefined {
    const invalidName = artifactNameError(name);
    if (invalidName) return invalidName;
    if (tool === "save_artifact" && (body === undefined) === (input === undefined)) {
        const received = body === undefined ? "neither body nor path" : "both body and path";
        return { error: { code: "INVALID_ARGUMENT", message: `artifact @${name} received ${received}. Fix: pass exactly one of body or path` } };
    }
    if (tool === "save_artifact" && input !== undefined) {
        if (typeof input !== "string") return { error: { code: "INVALID_ARGUMENT", message: `artifact @${name} received ${typeof input} for path. Fix: pass the file path as a string` } };
    } else if (typeof body !== "string") {
        return { error: { code: "INVALID_ARGUMENT", message: `artifact @${name} received ${typeof body} for body. Fix: pass the replacement text as body` } };
    }
}

function writeContextFile(cwd: string, name: string, body: string, create: boolean): BridgeSaveContextResult {
    const filePath = contextFilePath(name);
    const dir = path.join(cwd, ".contexts");
    const target = path.join(cwd, filePath);
    const symlink: BridgeFailure = { error: { code: "NOT_ALLOWED", message: `artifact @${name} has a symbolic link in its destination. Fix: use a regular .contexts directory and artifact file` } };
    try {
        // Only .contexts itself: a workspace folder that is gone is not made again.
        if (create && !fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir);
        if (fs.lstatSync(dir).isSymbolicLink() || fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return symlink;
        const { O_WRONLY, O_TRUNC, O_CREAT, O_NOFOLLOW } = fs.constants;
        const fd = fs.openSync(target, O_WRONLY | O_TRUNC | (create ? O_CREAT : 0) | (O_NOFOLLOW ?? 0), 0o666);
        try { fs.writeFileSync(fd, body, "utf-8"); } finally { fs.closeSync(fd); }
        return { name, filePath, size: body.length };
    } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ELOOP") return symlink;
        if (code === "ENOENT" && !create) return { error: { code: "NOT_FOUND", message: `artifact @${name} does not exist. Fix: create it with save_artifact` } };
        return { error: { code: "UNAVAILABLE", message: `could not write artifact @${name} in ${cwd}. Fix: check that .contexts is writable and retry` } };
    }
}

function workspaceArtifact(cwd: string, name: string, input: string): BridgeSaveContextResult {
    const supplied = `path ${JSON.stringify(input)}`;
    const candidate = path.resolve(cwd, input);
    try {
        const root = fs.realpathSync(cwd);
        const source = assertWorkspaceRealpath(candidate, root);
        const relative = path.relative(root, source);
        if (relative) {
            try { resolveHttpWorkspacePath(relative, root); }
            catch (err) {
                if (!(err instanceof PathSandboxError)) throw err;
                return { error: { code: "INVALID_ARGUMENT", message: `${supplied} cannot be registered as a workspace path. Fix: rename the file and use its workspace-relative path` } };
            }
        }
        const stat = fs.statSync(source);
        if (!stat.isFile()) return { error: { code: "INVALID_ARGUMENT", message: `${supplied} is not a regular file. Fix: pass the path of a regular workspace file` } };
        return { name, filePath: relative.split(path.sep).join('/'), size: stat.size };
    } catch (err) {
        if (err instanceof PathSandboxError) {
            if (isWithinRoot(candidate, path.resolve(cwd))) return { error: { code: "NOT_ALLOWED", message: `${supplied} resolves through a disallowed symbolic link. Fix: use a regular file inside the workspace` } };
            return { error: { code: "INVALID_ARGUMENT", message: `${supplied} is outside this workspace (${cwd}). Fix: copy the file into the workspace and pass that path` } };
        }
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { error: { code: "NOT_FOUND", message: `${supplied} does not exist. Fix: pass the path of an existing workspace file` } };
        return { error: { code: "UNAVAILABLE", message: `${supplied} cannot be read in ${cwd}. Fix: check the path and file permissions and retry` } };
    }
}

/** Logs a refused artifact write with its code, as the agent reads it. */
function logRejection(effect: "saveContext" | "updateContext", name: unknown, result: BridgeSaveContextResult): BridgeSaveContextResult {
    if ("error" in result) log.warn("bridge", `${effect} rejected`, { name: String(name), code: result.error.code });
    return result;
}

/** Branches one spawn_branches call (or spawn_agent with surface "thread") opens at most; later topics are left out. */
export const MAX_BRANCHES_PER_CALL = 5;

export function branchesOverCallLimit(topics: BridgeSpawnBranchesArgs["topics"]): BranchRefusal[] {
    return topics.slice(MAX_BRANCHES_PER_CALL).map(topic => ({ title: topic?.title ?? "", error: {
        code: "UNAVAILABLE", message: `only ${MAX_BRANCHES_PER_CALL} branches can be opened per call. Fix: submit this topic in a separate call`,
    } }));
}

export function isSpawnedBranch(branch: BranchResult): branch is SpawnedBranch {
    return !("error" in branch);
}

export function spawnBranchesToolResult(results: BranchResult[]) {
    const created = results.filter(isSpawnedBranch);
    const failed = results.filter((branch): branch is BranchRefusal => !isSpawnedBranch(branch));
    if (!results.length) return codedErrorResult("INVALID_ARGUMENT", "received no topics. Fix: supply a topic with a title and prompt");
    const lines = [failed.length ? `Spawned ${created.length} of ${results.length} branch${results.length === 1 ? "" : "es"}:`
        : `Spawned ${created.length} branch${created.length === 1 ? "" : "es"}:`];
    lines.push(...created.map(branch => `- ${branch.title} (chatId: ${branch.chatId})`));
    if (failed.length) lines.push("Not created:", ...failed.map(({ title, error }) =>
        `- ${JSON.stringify(title)} — ${codedErrorResult(error.code, error.message).content[0].text}`));
    const text = lines.join("\n");
    if (!created.length) return codedErrorResult(failed[0].error.code, text);
    return { content: [{ type: "text" as const, text }], details: { created } };
}

/** Michi's bridge has every business effect, so every adapter offers all of their tools. */
export type MichiAgentToolBridge = AgentToolBridge
    & Required<Pick<AgentToolBridge, "spawnBranches" | "saveContext" | "updateContext">>;

export function createAgentToolBridge(deps: AgentToolBridgeDeps): MichiAgentToolBridge {
    const persistContext = (args: BridgeSaveContextArgs | BridgeUpdateContextArgs, result: BridgeSaveContextResult): BridgeSaveContextResult => {
        if ("error" in result || !args.chatId || !deps.persistContext) return result;
        const failed: BridgeFailure = { error: { code: "UNAVAILABLE", message: `could not register artifact @${args.name}. Fix: retry when workspace storage is available` } };
        try {
            const persisted = deps.persistContext({
                chatId: args.chatId,
                ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
                ...result,
            });
            if (persisted === false || persisted === null) return failed;
            if (typeof persisted === "string") return { ...result, id: persisted };
            return persisted ? { ...result, id: persisted.id, ...(persisted.pageId ? { pageId: persisted.pageId } : {}) } : result;
        } catch (err) {
            log.error("bridge", "context metadata persistence failed", { chatId: args.chatId, name: args.name, err: err instanceof Error ? err.message : String(err) });
            return failed;
        }
    };
    return {
        ...(deps.agentRuns ? { agentRuns: deps.agentRuns } : {}),
        ...(deps.agentRunToolsForSession ? { agentRunToolsForSession: deps.agentRunToolsForSession } : {}),
        ...(deps.agentRunToolsEnabled ? { agentRunToolsEnabled: deps.agentRunToolsEnabled } : {}),
        // The one implementation of branch chats: spawn_branches, and spawn_agent with
        // surface "thread", whose session hands this to the Agent Run tools (runToolBridge.ts).
        async spawnBranches(args: BridgeSpawnBranchesArgs): Promise<BranchResult[]> {
            const capped = args.topics.slice(0, MAX_BRANCHES_PER_CALL);
            const overflow = branchesOverCallLimit(args.topics);
            const refuseBatch = (error: BridgeFailure["error"]) => [...capped.map(t => ({ title: t?.title ?? "", error })), ...overflow];
            const refusal = (requested: number) => deps.spawnRefusal?.({
                parentChatId: args.parentChatId,
                ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
                requested,
            }) ?? null;
            const refused = refusal(capped.filter((t) => t?.title && t?.prompt).length);
            if (refused) return refuseBatch({ code: "UNAVAILABLE", message: refused });
            const roleOf = (t: (typeof capped)[number]) => {
                const taskClass = typeof t?.taskClass === "string" && t.taskClass.trim() ? t.taskClass.trim() : undefined;
                const profile = typeof t?.profile === "string" && t.profile.trim() ? t.profile.trim() : undefined;
                return taskClass || profile ? { ...(taskClass ? { taskClass } : {}), ...(profile ? { profile } : {}) } : undefined;
            };
            for (const t of capped) {
                const role = t?.title && t?.prompt ? roleOf(t) : undefined;
                if (!role) continue;
                const roleRefused = deps.branchRoleRefusal
                    ? deps.branchRoleRefusal({ parentChatId: args.parentChatId, ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}), role })
                    : { code: "UNAVAILABLE" as const, message: "spawn_branches: taskClass and profile are unavailable here. Fix: leave them out" };
                if (roleRefused) return refuseBatch(roleRefused);
            }
            const result: BranchResult[] = [];
            let attempted = 0;
            let limit: string | null = null;
            for (const t of capped) {
                const title = t?.title ?? "";
                if (!title || !t?.prompt) {
                    result.push({ title, error: { code: "INVALID_ARGUMENT", message: "the topic needs a title and prompt. Fix: supply both as non-empty strings" } });
                    continue;
                }
                if (attempted++ > 0) limit ??= refusal(1);
                if (limit) {
                    result.push({ title, error: { code: "UNAVAILABLE", message: limit } });
                    continue;
                }
                try {
                    const child = await deps.createChild({
                        parentChatId: args.parentChatId,
                        cwd: args.cwd,
                        enableFollowUps: args.enableFollowUps,
                        ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
                        title: t.title,
                        prompt: t.prompt,
                        ...(roleOf(t) ? { role: roleOf(t) } : {}),
                    });
                    result.push({ title: t.title, prompt: t.prompt, chatId: child.chatId, nodeId: child.nodeId });
                    log.info("bridge", "branch child created", { parentChatId: args.parentChatId, childChatId: child.chatId, nodeId: child.nodeId, title: t.title });
                } catch (err) {
                    result.push({ title, error: err instanceof CodedToolError && (err.code === "NOT_FOUND" || err.code === "INVALID_ARGUMENT" || err.code === "UNAVAILABLE")
                        ? { code: err.code, message: err.message }
                        : { code: "UNAVAILABLE", message: "child creation failed. Fix: retry this topic" } });
                    log.error("bridge", "branch child create failed", { parentChatId: args.parentChatId, title: t.title, err: err instanceof Error ? err.message : String(err) });
                }
            }
            return [...result, ...overflow];
        },
        saveContext(received: BridgeSaveContextArgs): BridgeSaveContextResult {
            const args = normalizedName(received);
            const invalid = artifactArgumentError("save_artifact", args);
            if (invalid) return logRejection("saveContext", args.name, invalid);
            const cwd = deps.artifactCwd?.(args) ?? args.cwd;
            const result = args.path === undefined ? writeContextFile(cwd, args.name, args.body!, true)
                : workspaceArtifact(cwd, args.name, args.path);
            return logRejection("saveContext", args.name, persistContext(args, result));
        },
        updateContext(received: BridgeUpdateContextArgs): BridgeUpdateContextResult {
            const args = normalizedName(received);
            const invalid = artifactArgumentError("update_artifact", args);
            if (invalid) return logRejection("updateContext", args.name, invalid);
            const cwd = deps.artifactCwd?.(args) ?? args.cwd;
            return logRejection("updateContext", args.name, persistContext(args, writeContextFile(cwd, args.name, args.body, false)));
        },
    };
}
