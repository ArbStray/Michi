import { spawnAgentProcess, stopProcessTree } from '../../core/processTree';
import type { AcpAuthMethod } from '../acp/types';
import type { ReceiptInitialize } from './receipts';

/** How an installed agent is started: the executable and its argv. */
export interface AgentCommandLine {
    readonly bin: string;
    readonly args: readonly string[];
}

export class InitializeFailedError extends Error {
    readonly code = 'initialize_failed';
}

/**
 * The initialize request a registry agent gets: ACP protocol version 1 and
 * the client capabilities AcpSpecProfile sends at every start.
 */
export const PROBE_INITIALIZE = {
    protocolVersion: 1,
    clientCapabilities: { elicitation: { form: {} } },
    clientInfo: { name: 'michi', version: '1.0.0' },
} as const;

const MAX_LINE = 1024 * 1024;

function authMethods(value: unknown): AcpAuthMethod[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || typeof (entry as { id?: unknown }).id !== 'string') return [];
        const { id, name, description } = entry as Record<string, unknown>;
        return [{ id: id as string, ...(typeof name === 'string' ? { name } : {}), ...(typeof description === 'string' ? { description } : {}) }];
    });
}

/** What a receipt keeps of an initialize result; null when it is not one. */
export function receiptInitialize(result: unknown): ReceiptInitialize | null {
    if (!result || typeof result !== 'object') return null;
    const raw = result as Record<string, unknown>;
    if (raw.protocolVersion !== 1) return null;
    const capabilities = raw.agentCapabilities && typeof raw.agentCapabilities === 'object' && !Array.isArray(raw.agentCapabilities)
        ? raw.agentCapabilities as Record<string, unknown> : {};
    const info = raw.agentInfo && typeof raw.agentInfo === 'object' ? raw.agentInfo as Record<string, unknown> : undefined;
    return {
        protocolVersion: 1,
        agentCapabilities: JSON.parse(JSON.stringify(capabilities)) as Record<string, unknown>,
        authMethods: authMethods(raw.authMethods),
        ...(info ? { agentInfo: {
            ...(typeof info.name === 'string' ? { name: info.name } : {}),
            ...(typeof info.version === 'string' ? { version: info.version } : {}),
        } } : {}),
    };
}

/**
 * Starts the installed agent once, sends ACP `initialize` and keeps what it
 * declares; then stops it. No session is opened, so nothing reaches the
 * agent's model provider.
 */
export async function probeInitialize(command: AgentCommandLine, options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs?: number;
}): Promise<ReceiptInitialize> {
    const child = spawnAgentProcess(command.bin, [...command.args], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const exited = new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.once('error', () => resolve()); });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 4_000) stderr += chunk.toString('utf8'); });
    try {
        const result = await new Promise<unknown>((resolve, reject) => {
            const timer = setTimeout(() => reject(new InitializeFailedError(`The agent did not answer initialize within ${Math.round((options.timeoutMs ?? 30_000) / 1000)} s`)), options.timeoutMs ?? 30_000);
            let buffer = '';
            const done = (fn: () => void) => { clearTimeout(timer); fn(); };
            child.once('error', (error) => done(() => reject(new InitializeFailedError(`The agent could not start: ${error.message}`))));
            child.once('exit', (code, signal) => done(() => reject(new InitializeFailedError(
                `The agent exited before answering initialize (${signal ?? `exit ${code}`})${stderr.trim() ? `: ${stderr.trim().slice(0, 500)}` : ''}`,
            ))));
            child.stdout.on('data', (chunk: Buffer) => {
                buffer += chunk.toString('utf8');
                if (buffer.length > MAX_LINE) { done(() => reject(new InitializeFailedError('The agent wrote a line too long to be ACP'))); return; }
                let newline: number;
                while ((newline = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, newline).trim();
                    buffer = buffer.slice(newline + 1);
                    if (!line) continue;
                    let message: Record<string, unknown>;
                    try { message = JSON.parse(line); } catch { continue; }
                    if (message.id !== 1) continue;
                    if (message.error) {
                        const error = message.error as { code?: unknown; message?: unknown };
                        done(() => reject(new InitializeFailedError(`initialize failed (${String(error.code)}): ${String(error.message ?? '').slice(0, 500)}`)));
                    } else {
                        done(() => resolve(message.result));
                    }
                    return;
                }
            });
            child.stdin.on('error', () => {});
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: PROBE_INITIALIZE })}\n`);
        });
        const initialize = receiptInitialize(result);
        if (!initialize) throw new InitializeFailedError('The agent answered initialize without ACP protocol version 1');
        return initialize;
    } finally {
        child.stdout.removeAllListeners('data');
        await stopProcessTree(child, exited, {
            softSignal: 'SIGTERM', softTimeoutMs: 2_000, killTimeoutMs: 2_000,
            unconfirmedMessage: 'The probed agent did not exit',
        }).catch(() => {});
    }
}
