/**
 * Work modes (Default / Plan) of a Claude session and the SDK permission
 * mode its CLI runs under: the mode the approval policy maps to, changing
 * the live process's mode, and following the mode the CLI reports.
 */
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { ownerMode } from '../../contract/host';
import { withDeadline } from '../../core/runtimeLifecycle';
import { claudeSpawnPolicy } from './claudeRestrictedProfile';
import { isClaudeWorkMode, type ClaudeWorkMode } from './claudeModes';
import { SDK_CONTROL_TIMEOUT_MS } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';

type ModesCore = Pick<ClaudeSessionCore, 'host' | 'owner' | 'ownerUserId' | 'nodeId' | 'toolProfile' | 'permissionBroker' | 'turnAbort'
  | 'turnPermissionMode' | 'transport' | 'state' | 'publishSessionState'>;

export class ClaudeWorkModes {
  /** The SDK permission mode the CLI runs under, as last set or reported. */
  nativePermissionMode: PermissionMode = 'default';
  /**
   * Default or Plan. Plan sets the SDK mode to 'plan'; Default uses the mode
   * the approval policy maps to (policyNativeMode). The CLI leaves plan mode
   * on its own when the user approves a plan, and enters it when the model
   * calls EnterPlanMode: its reported mode keeps this in step.
   */
  workMode: ClaudeWorkMode = 'default';
  /** SDK permission-mode changes, one at a time. */
  private nativeModeOp: Promise<void> = Promise.resolve();

  constructor(private readonly s: ModesCore) {}

  /** Chats have modes; Agent Runs, Run brokers and restricted sessions do not. */
  supported(): boolean {
    return ownerMode(this.s.owner) === 'interactive' && !this.s.host.profile.isRestricted(this.s.toolProfile) && !this.s.permissionBroker;
  }

  /** The SDK mode the approval policy maps to (Default work mode). */
  policyNativeMode(): 'default' | 'bypassPermissions' {
    const permissionMode = (this.s.turnAbort ? this.s.turnPermissionMode : undefined) ?? this.s.host.permissions.mode(this.s.owner, this.s.ownerUserId);
    return claudeSpawnPolicy(this.s.host.profile.isRestricted(this.s.toolProfile), {
      ownerMode: ownerMode(this.s.owner), permissionMode, toolProfile: this.s.toolProfile,
    }).permissionMode;
  }

  desiredNativeMode(): PermissionMode {
    return this.supported() && this.workMode === 'plan' ? 'plan' : this.policyNativeMode();
  }

  /** Set the SDK permission mode of the live process, after any earlier change. */
  applyNativeMode(target: PermissionMode): Promise<void> {
    const run = this.nativeModeOp.catch(() => {}).then(async () => {
      const transport = this.s.transport;
      if (!transport || this.nativePermissionMode === target) return;
      await withDeadline(transport.query.setPermissionMode(target), SDK_CONTROL_TIMEOUT_MS, 'Claude permission mode change timed out');
      if (this.s.transport === transport) this.nativePermissionMode = target;
    });
    this.nativeModeOp = run;
    return run;
  }

  /**
   * The CLI reported its permission mode. It leaves plan mode itself when
   * the user approves a plan (restoring the mode it had before planning)
   * and enters it when the model calls EnterPlanMode. The work mode follows;
   * on leaving plan mode the approval policy's mode is restored, so a
   * change of policy during planning, or a respawn in plan, still applies.
   */
  observe(mode: PermissionMode): void {
    this.nativePermissionMode = mode;
    if (!this.supported()) return;
    const next: ClaudeWorkMode = mode === 'plan' ? 'plan' : 'default';
    if (next === this.workMode) return;
    this.workMode = next;
    this.s.publishSessionState();
    if (next === 'default') {
      const policy = this.policyNativeMode();
      // If this fails the next turn applies it (send compares the modes).
      if (mode !== policy) void this.applyNativeMode(policy).catch((error) => {
        this.s.host.observability.log('warn', 'chat', 'claude permission mode could not be restored after planning', {
          nodeId: this.s.nodeId, mode, policy, error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  /**
   * Switch the work mode. Plan is a chat feature: an Agent Run (or a
   * restricted session) accepts only Default. With a live process the SDK
   * mode changes at once, also during a turn; otherwise the next spawn uses it.
   */
  async set(modeId: string): Promise<void> {
    if (!isClaudeWorkMode(modeId)) throw new Error(`Unknown Claude mode: ${modeId}`);
    if (!this.supported()) {
      if (modeId === 'default') return;
      throw new Error('Plan mode is available only in Claude chats, not in Agent Runs or restricted sessions');
    }
    if (this.s.state === 'disposed') throw new Error('Cannot switch mode on a disposed session');
    if (modeId === this.workMode) return;
    const previous = this.workMode;
    this.workMode = modeId;
    try {
      if (this.s.transport && this.s.state !== 'crashed') await this.applyNativeMode(this.desiredNativeMode());
    } catch (error) {
      this.workMode = previous;
      throw error;
    }
    this.s.publishSessionState();
  }
}
