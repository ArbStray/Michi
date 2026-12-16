/**
 * A Claude session's skills as the CLI runs them: its command table, which
 * of its rows are the host's skill library (mounted with --add-dir), the
 * skills the chat's menu offers, the command line a skill turn runs, and
 * reloading the CLI's skills when the library changes.
 */
import type { AgentCommand } from 'michi-shared';
import type { SkillTurnInvocation } from '../../contract/types';
import { abortable, withDeadline } from '../../core/runtimeLifecycle';
import type { ClaudeSdkTransport } from './claudeSdkTransport';
import {
  claudeLibraryCommand, claudeLibraryRow, claudeRunsOwnCommand, claudeSkillCommands, NO_CLAUDE_SKILL_LIBRARY,
  parseClaudeSlashCommands, readClaudeSkillLibrary, withoutClaudeLibraryRows, type ClaudeSkillLibrary, type ClaudeSlashCommand,
} from './claudeSkills';
import { SDK_CONTROL_TIMEOUT_MS } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';

type SkillsCore = Pick<ClaudeSessionCore, 'host' | 'options' | 'nodeId' | 'toolProfile' | 'transport' | 'state' | 'publishSessionState'>;

export class ClaudeNativeSkills {
  /**
   * The CLI's command table (its initialize answer, then each
   * commands_changed push) and the transport it describes. A skill turn
   * runs the skill as a command only when that transport is the live one
   * and the table has it.
   */
  nativeCommands: readonly ClaudeSlashCommand[] = [];
  nativeCommandsOf: ClaudeSdkTransport | null = null;
  /** The library folder the live process was given (ClaudeAdapterOptions.skillLibraryDir). */
  spawnedSkillDir: string | null = null;
  /** The library as the CLI had it when it sent nativeCommands: which of its rows are the library's. */
  nativeLibrary: ClaudeSkillLibrary = NO_CLAUDE_SKILL_LIBRARY;
  /** The library as the CLI loaded it at its start or a reload, for the next table it sends. */
  nextLibrary: ClaudeSkillLibrary | null = null;
  /** Tables observed: whether a reload's own push came before its answer. */
  nativeTables = 0;
  /** Stops the live process's reloads on library changes. */
  stopSkillLibraryUpdates: (() => void) | null = null;
  /** The library changed during a turn: reload once it ends. */
  skillReloadPending = false;

  constructor(private readonly s: SkillsCore) {}

  /**
   * A restricted session (the Michi assistant) takes no skill turns, so its
   * menu offers none; nor does a host that shows no host skills.
   */
  advertised(): AgentCommand[] {
    if (this.s.host.profile.isRestricted(this.s.toolProfile) || this.s.options.advertiseSkills?.() === false) return [];
    // The host lists its library itself.
    return claudeSkillCommands(withoutClaudeLibraryRows(this.nativeCommands, this.nativeLibrary));
  }

  /** The CLI's command table for `transport`: its initialize answer, or a later push, which replaces it. */
  observeCommands(transport: ClaudeSdkTransport, value: unknown, pushed: boolean): void {
    if (this.s.transport !== transport || (!pushed && this.nativeCommandsOf === transport)) return;
    const commands = parseClaudeSlashCommands(value);
    if (!commands) return;
    const before = JSON.stringify(this.advertised());
    this.nativeCommands = commands;
    this.nativeCommandsOf = transport;
    this.nativeTables += 1;
    if (this.nextLibrary) {
      this.nativeLibrary = this.nextLibrary;
      this.nextLibrary = null;
    }
    if (JSON.stringify(this.advertised()) !== before) this.s.publishSessionState();
  }

  /** The library a reload loaded, with the table its push has already brought. */
  private applyReloadedLibrary(library: ClaudeSkillLibrary): void {
    const before = JSON.stringify(this.advertised());
    this.nativeLibrary = library;
    this.nextLibrary = null;
    if (JSON.stringify(this.advertised()) !== before) this.s.publishSessionState();
  }

  /**
   * The command line that runs a skill as the CLI's own command, or null
   * when the live process does not list it under that name: the CLI would
   * send an unknown command to the model as text, a turn spent on nothing.
   * A library skill is `<folder>:<name>` where a personal or project skill
   * has its name, else `<name>` (claudeLibraryCommand). A runtime skill
   * whose row is the library skill's (a project command it hides) is sent
   * as its text.
   */
  async commandFor(skill: SkillTurnInvocation, signal: AbortSignal): Promise<string | null> {
    // The host's built-in skills are never mounted: a CLI command of their name is another one.
    if (skill.origin === 'builtin') return null;
    const library = skill.origin === 'library' && !skill.nativeName;
    if (library && !this.spawnedSkillDir) return null;
    const transport = this.s.transport;
    if (!transport) return null;
    if (this.nativeCommandsOf !== transport) {
      // A process that has just started may not have answered initialize yet.
      // Without an answer the skill is expanded instead.
      const answered = Promise.resolve(transport.initialized).then(() => undefined, () => undefined);
      await abortable(withDeadline(answered, SDK_CONTROL_TIMEOUT_MS, 'Claude did not list its commands').catch(() => undefined), signal);
    }
    if (this.s.transport !== transport || this.nativeCommandsOf !== transport) return null;
    const own = skill.nativeName ?? skill.name;
    const name = library ? claudeLibraryCommand(this.nativeCommands, this.nativeLibrary, skill.name)
      : claudeRunsOwnCommand(this.nativeCommands, own) && !claudeLibraryRow(this.nativeCommands, this.nativeLibrary, own) ? own : null;
    if (!name) return null;
    return `/${name}${skill.args ? ` ${skill.args}` : ''}`;
  }

  /**
   * The library changed. The CLI does not notice its links change: reload
   * the skills of an idle process now and of a busy one once its turn ends,
   * so a running turn keeps the listing it started with.
   */
  onLibraryChanged(transport: ClaudeSdkTransport): void {
    if (this.s.transport !== transport) return;
    if (this.s.state === 'in_turn') this.skillReloadPending = true;
    else this.reload(transport);
  }

  /**
   * Its commands_changed push updates the command table. The library is
   * read just before, as the CLI is about to load it, and goes with the
   * reloaded table: CLI 2.1.319 pushes that just before it answers; from a
   * CLI that answers first, the next push brings it. Until then the old
   * names stand, so a skill added meanwhile is sent as its text. Failures
   * leave the old skills.
   */
  reload(transport: ClaudeSdkTransport): void {
    this.skillReloadPending = false;
    if (this.s.transport !== transport || this.s.state === 'crashed' || this.s.state === 'disposed') return;
    const query = transport.query as Partial<Pick<typeof transport.query, 'reloadSkills'>>;
    const reloadSkills = query.reloadSkills;
    if (typeof reloadSkills !== 'function') return;
    const dir = this.spawnedSkillDir;
    void (async () => {
      const library = dir ? await readClaudeSkillLibrary(dir) : NO_CLAUDE_SKILL_LIBRARY;
      if (this.s.transport !== transport) return;
      const tables = this.nativeTables;
      await withDeadline(reloadSkills.call(transport.query), SDK_CONTROL_TIMEOUT_MS, 'Claude skill reload timed out');
      if (this.s.transport !== transport) return;
      if (this.nativeTables !== tables) this.applyReloadedLibrary(library);
      else this.nextLibrary = library;
    })()
      .catch((error) => {
        if (this.s.transport !== transport) return;
        this.s.host.observability.log('warn', 'chat', 'claude skills could not be reloaded', {
          nodeId: this.s.nodeId, error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /** The host's library folder for a new process; a failure only leaves the library out. */
  libraryDir(): string | null {
    try {
      return this.s.options.skillLibraryDir?.() ?? null;
    } catch (error) {
      this.s.host.observability.log('warn', 'chat', 'claude skill library is unavailable for this process', {
        nodeId: this.s.nodeId, error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * A new process is up: the library it was given, the command table it
   * answers initialize with, and its reloads on library changes.
   */
  follow(spawned: ClaudeSdkTransport, skillDir: string | null, skillLibrary: ClaudeSkillLibrary): void {
    this.spawnedSkillDir = skillDir;
    this.nextLibrary = skillLibrary;
    // The skills the chat's menu offers, and which a skill turn runs as a command.
    void Promise.resolve(spawned.initialized).then(
      (answer) => this.observeCommands(spawned, (answer as { commands?: unknown } | undefined)?.commands, false), () => {});
    try {
      this.stopSkillLibraryUpdates?.();
      this.stopSkillLibraryUpdates = this.s.options.subscribeSkillLibraryChanges?.(() => this.onLibraryChanged(spawned)) ?? null;
    } catch (error) {
      this.stopSkillLibraryUpdates = null;
      this.s.host.observability.log('warn', 'chat', 'claude session cannot follow skill library changes', {
        nodeId: this.s.nodeId, error: error instanceof Error ? error.message : String(error),
      });
    }
    // A change while the process started came before the subscription: reload for it.
    if (skillDir) {
      const names = (library: ClaudeSkillLibrary) => [...library.names].sort().join('\n');
      void readClaudeSkillLibrary(skillDir).then((now) => {
        if (this.s.transport === spawned && names(now) !== names(skillLibrary)) this.onLibraryChanged(spawned);
      }, () => {});
    }
  }

  /** The process is gone: its reloads stop with it. */
  stopFollowing(): void {
    this.stopSkillLibraryUpdates?.();
    this.stopSkillLibraryUpdates = null;
    this.skillReloadPending = false;
  }
}
