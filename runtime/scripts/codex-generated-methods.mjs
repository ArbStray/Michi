#!/usr/bin/env node
// Writes src/adapters/codex/generated-methods.gen.ts, the method map of the
// codex app-server protocol, from the generate-ts tree in
// src/adapters/codex/generated (ClientRequest, ServerRequest and
// ServerNotification). Run it right after a baseline refresh rewrites that
// tree (backend/scripts/codex-contract-baseline.mjs):
//   node runtime/scripts/codex-generated-methods.mjs
// `--check` exits 1 when the committed file differs; `--stdout` prints it.
// It reads only the generated files: no codex binary.
//
// A request's response type is paired by the generated naming only: params
// `XParams` from `<dir>/XParams` answers with `XResponse` from
// `<dir>/XResponse`. Any other request is listed as unpaired, its result
// `unknown`; the pairing is never guessed from the method name.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GENERATED_DIR = path.join(RUNTIME, 'src/adapters/codex/generated');
export const METHODS_FILE = path.join(RUNTIME, 'src/adapters/codex/generated-methods.gen.ts');

/** Union name, map name, whether its methods answer. */
const UNIONS = [
  ['ClientRequest', 'CodexClientRequestMap', true],
  ['ServerRequest', 'CodexServerRequestMap', true],
  ['ServerNotification', 'CodexServerNotificationMap', false],
];

function fail(file, message) {
  throw new Error(`${path.basename(file)}: ${message}; review codex-generated-methods.mjs`);
}

function propertyName(member) {
  return member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : undefined;
}

const isNull = (node) => ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword;
const isUndefined = (node) => node.kind === ts.SyntaxKind.UndefinedKeyword;

/** `{ ref, optional }` for `X`, `X | null`, `X | null | undefined`; `null` for `undefined`. */
function paramsType(file, node) {
  if (isUndefined(node)) return null;
  const parts = ts.isUnionTypeNode(node) ? node.types : [node];
  const refs = parts.filter((part) => !isNull(part) && !isUndefined(part));
  if (refs.length !== 1 || !ts.isTypeReferenceNode(refs[0]) || !ts.isIdentifier(refs[0].typeName) || refs[0].typeArguments) {
    fail(file, `unrecognized params type ${node.getText()}`);
  }
  const optional = [parts.some(isNull) ? 'null' : '', parts.some(isUndefined) ? 'undefined' : ''].filter(Boolean);
  return { ref: refs[0].typeName.text, optional };
}

function parseUnion(dir, name) {
  const file = path.join(dir, `${name}.ts`);
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const imports = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) fail(file, 'unrecognized import');
    for (const element of bindings.elements) {
      if (element.propertyName) fail(file, 'aliased import');
      imports.set(element.name.text, statement.moduleSpecifier.text);
    }
  }
  const alias = source.statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === name);
  if (!alias || !ts.isUnionTypeNode(alias.type)) fail(file, `missing union ${name}`);
  return alias.type.types.map((branch) => {
    if (!ts.isTypeLiteralNode(branch)) fail(file, `unrecognized branch ${branch.getText()}`);
    const members = new Map(branch.members.filter(ts.isPropertySignature).map((member) => [propertyName(member), member.type]));
    const method = members.get('method');
    if (!method || !ts.isLiteralTypeNode(method) || !ts.isStringLiteral(method.literal)) fail(file, 'branch without a method literal');
    if (!members.has('params')) fail(file, `${method.literal.text} has no params`);
    const params = paramsType(file, members.get('params'));
    if (params && !imports.has(params.ref)) fail(file, `${params.ref} is not imported`);
    return { method: method.literal.text, params: params && { ...params, from: imports.get(params.ref) } };
  });
}

/** `XResponse` beside `XParams` in the generated tree, or undefined. */
function pairedResponse(dir, params) {
  if (!params || !params.ref.endsWith('Params')) return undefined;
  const ref = `${params.ref.slice(0, -'Params'.length)}Response`;
  const from = path.posix.join(path.posix.dirname(params.from), ref);
  const file = path.join(dir, `${from}.ts`);
  if (!fs.existsSync(file)) return undefined;
  if (!new RegExp(`^export type ${ref}\\b`, 'm').test(fs.readFileSync(file, 'utf8'))) return undefined;
  return { ref, from: from.startsWith('.') ? from : `./${from}` };
}

/** The methods file and the requests without a paired response. */
export function renderCodexMethods(dir = GENERATED_DIR) {
  const tables = UNIONS.map(([union, map, answers]) => ({
    union, map, answers,
    entries: parseUnion(dir, union).map((entry) => ({ ...entry, result: answers ? pairedResponse(dir, entry.params) : undefined })),
  }));
  // Five names exist both at the root and in v2/: a name imported from two
  // places is aliased by its folder.
  const sources = new Map();
  for (const { entries } of tables) {
    for (const { params, result } of entries) {
      for (const type of [params, result]) {
        if (!type) continue;
        const from = new Set(sources.get(type.ref) ?? []);
        sources.set(type.ref, from.add(type.from));
      }
    }
  }
  const local = (type) => {
    if (sources.get(type.ref).size === 1) return type.ref;
    const folder = path.posix.dirname(type.from).replace(/^\.\/?/, '');
    return folder ? `${folder.replace(/\W/g, '_')}_${type.ref}` : type.ref;
  };
  const imports = [...sources].flatMap(([ref, from]) => [...from].map((spec) => ({ ref, from: spec })))
    .map((type) => ({ ...type, as: local(type), path: `./generated/${type.from.replace(/^\.\//, '')}` }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const lines = [
    '// GENERATED by runtime/scripts/codex-generated-methods.mjs from',
    '// generated/{ClientRequest,ServerRequest,ServerNotification}.ts. Do not edit:',
    '// rerun the script after generate-ts rewrites ./generated.',
    '',
    ...imports.map((type) => `import type { ${type.ref === type.as ? type.ref : `${type.ref} as ${type.as}`} } from '${type.path}';`),
  ];
  const unpaired = {};
  for (const { union, map, answers, entries } of tables) {
    lines.push('', answers
      ? `/** ${union} methods: params and the paired response (\`unknown\` when unpaired). */`
      : `/** ${union} methods and their params. */`);
    lines.push(`export interface ${map} {`);
    for (const { method, params, result } of entries) {
      const paramsText = params ? [local(params), ...params.optional].join(' | ') : 'undefined';
      lines.push(answers
        ? `  '${method}': { params: ${paramsText}; result: ${result ? local(result) : 'unknown'} };`
        : `  '${method}': { params: ${paramsText} };`);
    }
    lines.push('}');
    if (answers) {
      const names = entries.filter((entry) => !entry.result).map((entry) => entry.method);
      unpaired[union] = names;
      lines.push('', `/** ${union} methods without a generated XParams/XResponse pair. */`);
      lines.push(`export type Codex${union}Unpaired = ${names.length ? names.map((name) => `'${name}'`).join(' | ') : 'never'};`);
    }
  }
  return { text: `${lines.join('\n')}\n`, unpaired };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { text, unpaired } = renderCodexMethods();
  if (process.argv.includes('--stdout')) {
    process.stdout.write(text);
  } else if (process.argv.includes('--check')) {
    const committed = fs.existsSync(METHODS_FILE) ? fs.readFileSync(METHODS_FILE, 'utf8') : '';
    if (committed !== text) {
      console.error(`${path.relative(process.cwd(), METHODS_FILE)} is stale: run node runtime/scripts/codex-generated-methods.mjs`);
      process.exit(1);
    }
  } else {
    fs.writeFileSync(METHODS_FILE, text);
    console.log(`Wrote ${path.relative(process.cwd(), METHODS_FILE)}`);
    for (const [union, names] of Object.entries(unpaired)) {
      if (names.length) console.log(`${union} without a paired response: ${names.join(', ')}`);
    }
  }
}
