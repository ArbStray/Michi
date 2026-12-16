# ACP flavor inventory

Inventory of the starting tree (before extraction). Line numbers below refer
to that tree. This is a structural change: wire messages, events, errors,
descriptors and persisted resume identities must retain their existing values.

## Boundaries

`acp/client.ts` already owns process launch, NDJSON framing, JSON-RPC
correlation, deadlines, prompt queues, cancellation, permission replies and
session state. `kiro/acpClient.ts` extends it; it is not a second transport.
The duplication is in session/config/catalog adaptation and in treating
standard agents as Kiro launch overrides.

| Location | Agent-specific behavior | Owner |
| --- | --- | --- |
| `acp/client.ts:447–459` | `_michi/permission_resolved` extension, matched by agent RPC ID and session ID before other dispatch | First-party extension |
| `acp/client.ts:857–865,941–950` | Buffered context percentages and `meteringUsage` fallback | Kiro/Crew metering |
| `kiro/kiroAcpProfile.ts:94–127` | Default Kiro binary identity/logs; engine argv; host environment vs launch env; mandatory MCP tools and trust classifier; telemetry opt-out; standard launch elicitation | Launch / initialize flavor |
| `kiro/kiroAcpProfile.ts:131–162` | Additional directories on v3; `_meta.kiro` model/mode/workflow/policy presets; config catalog normalization; token vs credits summary; consent persistence scoped to session and exact resource | Session / permission flavor; standard catalog and token helpers |
| `kiro/acpClient.ts:166–210,338–371` | Sign-in matching from stderr/RPC/exit, KIRO_HOME process tracking, engine construction, skill/catalog setup, agent-initiated turn ownership | Kiro lifecycle |
| `kiro/acpClient.ts:377–420` | v2 assumes extension support, v3 advertised methods plus compatibility exceptions and method-not-found ratchet; standard launch supports none; engine/command state presentation | Kiro extension negotiation |
| `kiro/acpClient.ts:460–794` | Workflow routing and approvals, background wakes, parent/child permission forwarding, subagent ownership/attribution, v3 info/usage/error/fallback updates | Kiro extra updates |
| `kiro/acpClient.ts:797–983` | `_kiro.dev/mcp/server_initialized`, `_kiro/mcp/status`, `_kiro/tools/didChange`, `_kiro.dev/session/update`, `_kiro.dev/subagent/list_update`, `_kiro.dev/mcp/server_init_failure`, `_kiro.dev/session/inbox_notification`, `_kiro.dev/compaction/status`, `_kiro.dev/clear/status`, `_kiro.dev/metadata`; per-session activity/deadline routing | Kiro/Crew extension notifications |
| `kiro/acpClient.ts:1026–1079` | v3 policy preset bookkeeping and verified close/load/config restoration; quarantines on ambiguous failure | Kiro session extensions |
| `kiro/acpClient.ts:1082–1120` | v3 requires model config; standard launch prefers model config if exposed; v2 set_model; verified v3 mode selection; generic config RPC and applied-value validation | Standard config core, with Kiro selection policy |
| `kiro/acpClient.ts:1122–1151` | `_session/steer`, `_session/steer/clear`, pending steering drain and quarantine | Kiro steering |
| `kiro/acpClient.ts:1153–1190` | Crew standard fork plus message ID; v2 rewind catalog and logIndex validation; v3 advertised fork plus message ID and createdReason | Dedicated fork flavors |
| `kiro/acpClient.ts:1194–1293` | v2 compaction command acknowledgement plus later notification; v3 compact RPC; standard launch unsupported; close vs `_kiro.dev/session/terminate` | Dedicated command/lifecycle flavors |
| `kiro/acpClient.ts:1365–1405` | v3 command translation/config effort; v2 `_kiro.dev/commands/execute`; standard launch unsupported | Dedicated command flavors |
| `kiro/acpClient.ts:1413–1471` | Session state prelude; prompt intent/wake ownership, steering cleanup after prompt settlement | Session presentation / Kiro background turns |
| `kiro/acpClient.ts:1480–1579` | v3 mandatory native catalog proof; standard optional catalog proof with canonical cwd; Kiro workspace/source metadata; standard close-on-release; Kiro session/delete and process-running bookkeeping | Catalog/lifecycle flavors |
| `kiro/sessionSnapshots.ts` | `_meta.kiro` command kind and skill origin; library skill filtering; bounded state/version/listeners; model/mode/reasoning and MCP errors | Kiro command annotations over shared session state |
| `kiro/kiroModels.ts` | v2 auto has no effort; v3 `_meta.kiro` effort fields; standard `thought_level`; legacy effortLevel preference | Model catalog flavor |
| `kiro/kiroProtocol.ts` | Engine argv/env, Kiro MCP metadata, `_meta.kiro` session metadata, rewind parsing, v3 extra updates | Kiro protocol |
| `kiro/v3Commands.ts` | Host command catalogs, v3 extension methods/compatibility exceptions, effort config/selection | Kiro command flavor |
| `kiro/nativeSessionLookup.ts` | Paginated catalog deadline/validation; default Kiro local/workspace scope and source rejection; optional standard canonical-cwd/no-meta path | Catalog lookup policy |
| `kiro/AcpAgentSession.ts:270,315–316,341,367–390,1083–1089` | Legacy engine/resume identity/default runtime ID; standard tool output and declined-call projection | Compatibility presentation / permission flavor |
| `kiro/AcpAgentSession.ts` | Kiro tool-name metadata, sentinel stripping, retryAmbiguousV2Prompt, guarded agent and policy reconciliation; flavor prompt/image/metadata/cancel/memory hooks | Host presentation plus Kiro permission policy |
| `kiro/AcpAgentRuntime.ts:393–466,652–740` | Engine host ports, approve-for-me, Kiro descriptor/capability defaults, ephemeral support, worker/group topology, cache keys/effort, sidecar titles, client construction, host commands, MCP definitions | Runtime flavor and Kiro compatibility facade |
| `kiro/AcpAgentRuntime.ts:826–855,1085,1247–1250,1441–1484,1521,1602,1768–1794` | Isolated/shared restricted workers, binding engine, guarded fallback, restricted client config, MCP shape, engine isolation on resume | Kiro runtime/host integration |
| `kiro/AcpAgentRuntime.ts:1919,2343–2400,2773–2923,2956–3104` | Model source, workflows/wakes, restricted agent selection/catalog verification, ephemeral homes, engine resume validation, v2 effort vs config, fork anchors | Kiro runtime/host integration |
| `kiro/acpPreset.ts:61` | Non-Kiro agents pinned to Kiro engine v2 to select multiplexed lifecycle | Legacy compatibility |
| `kiro/kiroDescriptor.ts` | v2 static harness; v3 negotiated compact/fork/steer, workflow/background/clear topology; flavor cancel/metering and overrides | Kiro descriptor |
| `crew/crewRuntime.ts`, `crew/crewFlavor.ts`, `crew/crewDescriptor.ts`, `crew/crewLaunch.ts` | Gateway adapter launch, 15s cancel deadline, standard fork, private memory identity, workspace metadata, relay tool mapping, cancel_status stop record, rewind message-ID anchor, own commands/capabilities/descriptor | Crew flavor |
| `antigravity/antigravityRuntime.ts`, `antigravity/antigravityFlavor.ts`, `antigravity/antigravityDescriptor.ts`, `antigravity/antigravityLaunch.ts` | `agy acp`, standard config/elicitation/token usage, sign-in match, appended system prompt, native titles, MCP tool naming, skills, resource-link images, no warm sessions, own capabilities/descriptor | Antigravity flavor |

## Identity checks and compatibility limits

The generic ACP client contains no runtime-ID comparisons. The runtime uses
`flavor === KIRO_FLAVOR` for Kiro structured output and ephemeral workers;
engine comparisons, `standardAcp` and `standardFork` select the paths above.
Other runtime IDs are data (cache keys, logs, binding ownership), not switches.
The runtime-boundary runtime-ID baseline must not gain entries.

Public KiroRuntime/AcpAgentRuntime identity, the old flavor type/value names,
Crew's `nativeEngine: "v2"` resume tokens, `kiro` startup/log labels, and Kiro
wording in legacy errors are observable compatibility values. Removing them
would change the pinned behavior; do not rename their serialized values.

No registry, new runtime, agent capability, protocol feature or golden update
is part of this work.

## Moved

| From | To | What |
| --- | --- | --- |
| `acp/client.ts` dispatch | `kiro/acpClient.ts` interceptMessage | `_michi/permission_resolved` (sent by Crew's adapter; production builds only the Kiro client) |
| `acp/client.ts` prompt | `kiro/acpClient.ts` promptPrelude, promptUsageSummary | Buffered `context_usage` before a turn; `meteringUsage` usage_summary fallback |
| `kiro/acpClient.ts` setConfigOption | `acp/client.ts` setConfigOption | Spec `session/set_config_option` and applied-value check; the Kiro client keeps its v2 refusal |
| `kiro/kiroProtocol.ts` | `acp/sessionInfo.ts` | Config options as the mode/model catalog |
| `kiro/kiroAcpProfile.ts` | `acp/content.ts` | Form elicitation answer, prompt-result token usage |
| `acp/types.ts` AcpProfile hooks | `acp/flavor.ts` AcpFlavor | auth, preflight, session params, session info, permission meta/options, usage, extra requests/notifications/updates |

## Not movable without a behavior change

- `kiro/acpClient.ts` still branches on `launch.standardAcp` (supportsExtension,
  model/config selection, steer clear, compact, commands, native-session
  check, release via session/close or session/delete) and on `engine`. A
  separate spec client would need its own session state, sign-in, agent turns
  and snapshots, which AcpAgentRuntime reads through the Kiro client type.
- `kiro/sessionSnapshots.ts` takes `{ engine, standardAcp }`.
- `AcpAgentRuntime` pins presets to engine v2 and reads `standardAcp` for
  sessions, MCP shape and descriptors. Other work is editing it at the same
  time (sessionLifecycle), so it stays as it is.
- Agy keep `logLabel: 'kiro'`, the default name `Kiro` and
  `nativeEngine: 'v2'` in session state; Crew keeps `nativeEngine: 'v2'`
  resume tokens. Goldens and persisted identities pin these values.
- `*_KIRO_FLAVOR` export names and `KiroDescriptorOverride` are public names.
