/** Browser-safe contracts and bounded validators for native page components. */
export const PAGE_COMPONENT_LIMITS = {
  name: 40, description: 500, codeBytes: 200_000, jsonBytes: 64_000, schemaDepth: 8,
  schemaProperties: 64, refsPerComponent: 2_000, propsBytes: 64_000, heightMin: 80, heightMax: 1_600, draftChars: 8_000,
} as const;

export interface PageComponentSource { kind: 'chat' | 'helper'; nodeId: string; turnId: string; assistantId: string }
/** A user actor is created only by authenticated native UI handlers, never accepted from agent tool input. */
export type PageComponentActor = PageComponentSource | { kind:'user' };
/** Strictly validated attribution persisted on an immutable component version. */
export type PageComponentVersionSource = PageComponentActor;
export interface PageComponentVersion {
  componentId: string; version: number; code: string; propsSchema: JsonSchema | null;
  source: PageComponentVersionSource; createdAt: number;
}
export interface PageComponent {
  id: string; ownerUserId: string; workspaceId: string; name: string; description: string;
  enabled: boolean; activeVersion: number; libraryRevision: number; revocationEpoch: number;
  deletedAt: number | null; versions: number; createdAt: number; updatedAt: number;
}
export interface PageComponentInput { name: string; description: string; code: string; propsSchema?: unknown }
export interface PageComponentReference {
  componentId: string; workspaceId: string; kind: 'page_block' | 'database_view';
  pageId?: string; blockId?: string; databaseId?: string; viewId?: string;
  pinnedVersion: number | null; protected: boolean; hostRevision: number;
}
export interface PageComponentHostConfig { componentId: string; pinnedVersion?: number; props: Record<string, unknown>; height?: number }
/** Where a component is shown: what a component capability is minted for. */
export type ComponentHost =
  | { kind: 'page_block'; pageId: string; blockId: string }
  | { kind: 'database_view'; databaseId: string; viewId: string };
export type JsonSchema = {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  properties?: Record<string, JsonSchema>; required?: string[]; additionalProperties?: boolean;
  items?: JsonSchema; enum?: unknown[]; const?: unknown;
  minLength?: number; maxLength?: number; minimum?: number; maximum?: number;
  minItems?: number; maxItems?: number;
};

export const isComponentRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
type Validation<T> = { ok: true; value: T } | { ok: false; message: string };
const jsonType = (v: unknown) => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
function jsonBytes(v: unknown): number | null {
  try { return new TextEncoder().encode(JSON.stringify(v)).length; } catch { return null; }
}
function jsonProblem(value: unknown, path: string, depth = 0): string | undefined {
  if (depth > 20) return `${path} exceeds 20 levels of nesting (got ${depth}). Fix: flatten the value`;
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    const length = [...value].length;
    if (length > PAGE_COMPONENT_LIMITS.propsBytes) return `${path} has ${length} characters. Fix: use at most ${PAGE_COMPONENT_LIMITS.propsBytes}`;
    return;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    if (value.length > 2_000) return `${path} has ${value.length} items. Fix: use at most 2000`;
    for (const [i, item] of value.entries()) {
      const problem = jsonProblem(item, `${path}[${i}]`, depth + 1);
      if (problem) return problem;
    }
    return;
  }
  if (!isComponentRecord(value)) return `${path} must be JSON (got ${jsonType(value)}). Fix: pass null, a boolean, a finite number, a string, an array or an object`;
  const entries = Object.entries(value);
  if (entries.length > PAGE_COMPONENT_LIMITS.schemaProperties) return `${path} has ${entries.length} keys. Fix: use at most ${PAGE_COMPONENT_LIMITS.schemaProperties}`;
  for (const [key, item] of entries) {
    if (key.length > 200) return `${path} has a ${key.length}-character key. Fix: shorten it to at most 200 characters`;
    const problem = jsonProblem(item, `${path}.${key}`, depth + 1);
    if (problem) return problem;
  }
}
const schemaKeys = ['type','properties','required','additionalProperties','items','enum','const','minLength','maxLength','minimum','maximum','minItems','maxItems'];
const schemaTypes = ['object','array','string','number','integer','boolean','null'];
function schemaProblem(v: unknown, path: string, depth = 0): string | undefined {
  if (!isComponentRecord(v)) return `${path} must be an object (got ${jsonType(v)}). Fix: pass a schema object`;
  if (depth > PAGE_COMPONENT_LIMITS.schemaDepth) return `${path} has schema depth ${depth}. Fix: nest schemas at most ${PAGE_COMPONENT_LIMITS.schemaDepth} levels deep`;
  const extra = Object.keys(v).find(k => !schemaKeys.includes(k));
  if (extra !== undefined) return `${path}.${extra} is an unexpected key. Fix: use only ${schemaKeys.join(', ')}`;
  if (v.type !== undefined && !schemaTypes.includes(String(v.type))) return `${path}.type ${JSON.stringify(v.type)} is unsupported. Fix: use one of ${schemaTypes.join(', ')}`;
  for (const k of ['minLength','maxLength','minItems','maxItems']) {
    if (v[k] !== undefined && (!Number.isSafeInteger(v[k]) || (v[k] as number) < 0 || (v[k] as number) > 10_000)) return `${path}.${k} received ${JSON.stringify(v[k])}. Fix: pass an integer from 0 to 10000`;
  }
  for (const k of ['minimum','maximum']) {
    if (v[k] !== undefined && (typeof v[k] !== 'number' || !Number.isFinite(v[k]))) return `${path}.${k} received ${jsonType(v[k])}. Fix: pass a finite number`;
  }
  if (v.additionalProperties !== undefined && typeof v.additionalProperties !== 'boolean') return `${path}.additionalProperties received ${jsonType(v.additionalProperties)}. Fix: pass true or false`;
  if (v.required !== undefined) {
    if (!Array.isArray(v.required)) return `${path}.required received ${jsonType(v.required)}. Fix: pass an array of property names`;
    if (v.required.length > PAGE_COMPONENT_LIMITS.schemaProperties) return `${path}.required has ${v.required.length} names. Fix: use at most ${PAGE_COMPONENT_LIMITS.schemaProperties}`;
    for (const [i, key] of v.required.entries()) {
      if (!id(key)) return `${path}.required[${i}] received ${JSON.stringify(key)}. Fix: use a property name of 1–200 characters`;
      if (v.required.indexOf(key) !== i) return `${path}.required[${i}] repeats ${JSON.stringify(key)}. Fix: list each required name once`;
    }
  }
  if (v.properties !== undefined) {
    if (!isComponentRecord(v.properties)) return `${path}.properties received ${jsonType(v.properties)}. Fix: pass an object of named schemas`;
    const entries = Object.entries(v.properties);
    if (entries.length > PAGE_COMPONENT_LIMITS.schemaProperties) return `${path}.properties has ${entries.length} keys. Fix: use at most ${PAGE_COMPONENT_LIMITS.schemaProperties}`;
    for (const [key, schema] of entries) {
      const length = key.length;
      if (!id(key)) return `${path}.properties has a key of length ${length}. Fix: use a name of 1–200 characters`;
      const problem = schemaProblem(schema, `${path}.properties.${key}`, depth + 1);
      if (problem) return problem;
    }
  }
  if (v.items !== undefined) {
    const problem = schemaProblem(v.items, `${path}.items`, depth + 1);
    if (problem) return problem;
  }
  if (v.enum !== undefined) {
    if (!Array.isArray(v.enum)) return `${path}.enum received ${jsonType(v.enum)}. Fix: pass an array of JSON values`;
    if (v.enum.length > 100) return `${path}.enum has ${v.enum.length} items. Fix: use at most 100`;
    // Preserve the per-value depth budget used by component definitions.
    for (const [i, item] of v.enum.entries()) {
      const problem = jsonProblem(item, `${path}.enum[${i}]`, i);
      if (problem) return problem;
    }
  }
  if (Object.prototype.hasOwnProperty.call(v, 'const')) return jsonProblem(v.const, `${path}.const`);
}
export function parsePageComponentPropsSchema(value: unknown): Validation<JsonSchema | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  const bytes = jsonBytes(value);
  if (bytes === null) return { ok: false, message: 'component.propsSchema cannot be serialized as JSON. Fix: pass a JSON object' };
  if (bytes > PAGE_COMPONENT_LIMITS.jsonBytes) return { ok: false, message: `component.propsSchema has ${bytes} UTF-8 bytes. Fix: use at most ${PAGE_COMPONENT_LIMITS.jsonBytes}` };
  const problem = schemaProblem(value, 'component.propsSchema');
  if (problem) return { ok: false, message: problem };
  const schema = value as JsonSchema;
  if (schema.type !== undefined && schema.type !== 'object') return { ok: false, message: `component.propsSchema.type is ${JSON.stringify(schema.type)}. Fix: use "object" for the root schema` };
  return { ok: true, value: JSON.parse(JSON.stringify(schema)) as JsonSchema };
}
function propsProblem(v: unknown, s: JsonSchema, path: string, depth = 0): string | undefined {
  if (depth > PAGE_COMPONENT_LIMITS.schemaDepth) return `${path} has schema depth ${depth}. Fix: use at most ${PAGE_COMPONENT_LIMITS.schemaDepth} levels`;
  if (s.const !== undefined && JSON.stringify(v) !== JSON.stringify(s.const)) return `${path} received ${JSON.stringify(v)}. Fix: pass the schema constant ${JSON.stringify(s.const)}`;
  if (s.enum && !s.enum.some(x => JSON.stringify(x) === JSON.stringify(v))) return `${path} received ${JSON.stringify(v)}. Fix: choose a value from ${JSON.stringify(s.enum)}`;
  const actual = jsonType(v);
  if (s.type === 'integer' && !Number.isSafeInteger(v)) return `${path} received ${JSON.stringify(v)}. Fix: pass a safe integer`;
  if (s.type && s.type !== 'integer' && schemaTypes.includes(s.type) && actual !== s.type) {
    const expected = s.type === 'null' ? 'null' : `${['array','object'].includes(s.type) ? 'an' : 'a'} ${s.type}`;
    return `${path} must be ${expected} (got ${actual}). Fix: pass ${expected}`;
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) return `${path} is ${v}, below minimum ${s.minimum}. Fix: pass a number at least ${s.minimum}`;
    if (s.maximum !== undefined && v > s.maximum) return `${path} is ${v}, above maximum ${s.maximum}. Fix: pass a number at most ${s.maximum}`;
  }
  if (typeof v === 'string') {
    const length = [...v].length;
    if (s.minLength !== undefined && length < s.minLength) return `${path} has ${length} characters. Fix: use at least ${s.minLength}`;
    if (s.maxLength !== undefined && length > s.maxLength) return `${path} has ${length} characters. Fix: use at most ${s.maxLength}`;
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) return `${path} has ${v.length} items. Fix: pass at least ${s.minItems}`;
    if (s.maxItems !== undefined && v.length > s.maxItems) return `${path} has ${v.length} items. Fix: pass at most ${s.maxItems}`;
    if (s.items) for (const [i, item] of v.entries()) {
      const problem = propsProblem(item, s.items, `${path}[${i}]`, depth + 1);
      if (problem) return problem;
    }
  }
  if (isComponentRecord(v)) {
    const missing = s.required?.find(k => !Object.prototype.hasOwnProperty.call(v, k));
    if (missing !== undefined) return `${path}.${missing} is missing. Fix: pass the required property`;
    const properties = s.properties ?? {};
    if (s.additionalProperties === false) {
      const extra = Object.keys(v).find(k => !Object.prototype.hasOwnProperty.call(properties, k));
      if (extra !== undefined) return `${path}.${extra} is an unexpected key. Fix: ${Object.keys(properties).length ? `use only ${Object.keys(properties).join(', ')}` : 'pass an empty object'}`;
    }
    for (const [k, sub] of Object.entries(properties)) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
      const problem = propsProblem(v[k], sub, `${path}.${k}`, depth + 1);
      if (problem) return problem;
    }
  }
}
export function checkPageComponentProps(schema: JsonSchema | null, value: unknown): Validation<Record<string, unknown>> {
  if (!isComponentRecord(value)) return { ok: false, message: `props must be an object (got ${jsonType(value)}). Fix: pass an object` };
  const jsonError = jsonProblem(value, 'props');
  if (jsonError) return { ok: false, message: jsonError };
  const bytes = jsonBytes(value);
  if (bytes === null) return { ok: false, message: 'props cannot be serialized as JSON. Fix: pass a JSON object' };
  if (bytes > PAGE_COMPONENT_LIMITS.propsBytes) return { ok: false, message: `props has ${bytes} UTF-8 bytes. Fix: use at most ${PAGE_COMPONENT_LIMITS.propsBytes}` };
  const problem = schema && propsProblem(value, schema, 'props');
  if (problem) return { ok: false, message: problem };
  return { ok: true, value: JSON.parse(JSON.stringify(value)) as Record<string, unknown> };
}
export function validatePageComponentProps(schema: JsonSchema | null, value: unknown): Record<string, unknown> | null {
  const result = checkPageComponentProps(schema, value);
  return result.ok ? result.value : null;
}
/** Parse component identity, optional immutable version pin, and bounded JSON props. */
export function parsePageComponentHostConfig(value: unknown): PageComponentHostConfig | null {
  if (!isComponentRecord(value) || Object.keys(value).some(k => !['componentId','pinnedVersion','props','height'].includes(k)) || !id(value.componentId) ||
    (value.pinnedVersion !== undefined && (!Number.isSafeInteger(value.pinnedVersion) || (value.pinnedVersion as number) < 1)) ||
    (value.height !== undefined && (!Number.isSafeInteger(value.height) || (value.height as number) < PAGE_COMPONENT_LIMITS.heightMin || (value.height as number) > PAGE_COMPONENT_LIMITS.heightMax))) return null;
  const props = validatePageComponentProps(null, value.props);
  return props === null ? null : { componentId: value.componentId as string,
    ...(value.pinnedVersion === undefined ? {} : { pinnedVersion: value.pinnedVersion as number }), props,
    ...(value.height === undefined ? {} : { height: value.height as number }) };
}
export function parsePageComponentInput(value: unknown): Validation<PageComponentInput> {
  if (!isComponentRecord(value)) return { ok: false, message: `component must be an object (got ${jsonType(value)}). Fix: pass a component definition` };
  const allowed = ['name','description','code','propsSchema'];
  const extra = Object.keys(value).find(k => !allowed.includes(k));
  if (extra !== undefined) return { ok: false, message: `component.${extra} is an unexpected key. Fix: use only ${allowed.join(', ')}` };
  const { name, description, code } = value;
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{1,39}$/.test(name)) {
    const received = typeof name === 'string' ? JSON.stringify(name.slice(0, 80)) : jsonType(name);
    return { ok: false, message: `component.name ${received} must be 2–${PAGE_COMPONENT_LIMITS.name} characters of lowercase a–z, digits and -, starting with a letter. Fix: e.g. team-progress-board` };
  }
  if (typeof description !== 'string' || !description.trim()) return { ok: false, message: `component.description must contain text (got ${typeof description === 'string' ? 'blank text' : jsonType(description)}). Fix: describe the component` };
  const chars = [...description].length;
  if (chars > PAGE_COMPONENT_LIMITS.description) return { ok: false, message: `component.description has ${chars} characters. Fix: use at most ${PAGE_COMPONENT_LIMITS.description}` };
  if (typeof code !== 'string' || !code.trim()) return { ok: false, message: `component.code must contain text (got ${typeof code === 'string' ? 'blank text' : jsonType(code)}). Fix: pass component source code` };
  const bytes = new TextEncoder().encode(code).length;
  if (bytes > PAGE_COMPONENT_LIMITS.codeBytes) return { ok: false, message: `component.code has ${bytes} UTF-8 bytes. Fix: use at most ${PAGE_COMPONENT_LIMITS.codeBytes}` };
  const schema = parsePageComponentPropsSchema(value.propsSchema);
  if (!schema.ok) return schema;
  return { ok: true, value: { name, description: description.trim(), code, ...(value.propsSchema === undefined ? {} : { propsSchema: schema.value }) } };
}
export function parsePageComponentSource(value: unknown): PageComponentSource | null {
  if (!isComponentRecord(value) || Object.keys(value).some(k => !['kind','nodeId','turnId','assistantId'].includes(k)) ||
    (value.kind !== 'chat' && value.kind !== 'helper') || ![value.nodeId,value.turnId,value.assistantId].every(id)) return null;
  return value as unknown as PageComponentSource;
}
/** Tool source parsing deliberately excludes user actors; this parser is for stored version attribution. */
export function parsePageComponentVersionSource(value: unknown): PageComponentVersionSource | null {
  if (isComponentRecord(value) && value.kind === 'user' && Object.keys(value).length === 1) return { kind: 'user' };
  return parsePageComponentSource(value);
}
