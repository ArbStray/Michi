import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { build, context } from "esbuild";
import { michiBuildInfo } from "../../scripts/build-info.mjs";
import { BuildReadiness } from "./buildReadiness.mjs";
import { asciiSource } from "./asciiBundle.mjs";
import { describeNativeProviders } from "../src/agents/pi/piNativeAi.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
// dist/server.js is the entry every launcher starts; it runs the bundle
// (serverBundle.js) through dist/serverEntry.cjs.
const outfile = resolve(dist, "server.js");
const bundleFile = resolve(dist, "serverBundle.js");
const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));

// esbuild's native writer STATUS_STACK_BUFFER_OVERRUN-crashes on some Windows
// OneDrive / non-ASCII checkout paths. Stage the bundle on a short TEMP path
// and copy it into dist/ afterwards.
function stagingOutfile() {
  if (process.platform !== "win32") return bundleFile;
  return join(tmpdir(), `michi-backend-${process.pid}-${randomBytes(4).toString("hex")}.js`);
}

/** Recursive copy that avoids `fs.cpSync`, which STATUS_STACK_BUFFER_OVERRUN-crashes
 *  on some Windows OneDrive / non-ASCII checkout paths (Node 24). */
function copyTree(src, dest) {
  const st = statSync(src);
  if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) {
      copyTree(join(src, name), join(dest, name));
    }
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

// `--watch` (dev): rebuild the bundle on source change and (re)start the server
// child on each successful rebuild. This is the fast dev loop — cold boot from
// the bundle is ~0.5s vs ~10s for ts-node's per-start type-check + transpile.
const WATCH = process.argv.includes("--watch");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// Copy SQL migration files + the codex stop-hook. The runtime resolves them via
// path.join(__dirname, 'db/{migrations,auditMigrations}') in bundled mode;
// after esbuild flattens to dist/server.js, __dirname is dist/, so these must
// live at dist/db/... . Without this, runMigrations' readdirSync hits ENOENT
// and (per its catch) silently no-ops — every schema change stays unapplied.
function copyAssets() {
  copyTree(createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm"), join(dist, "quickjs.wasm"));
  // Photon reads its WASM beside the bundle that inlines it (dist/imageFitWorker.js).
  const photonRequire = createRequire(createRequire(import.meta.url).resolve("michi-runtime/package.json"));
  copyTree(join(dirname(photonRequire.resolve("@silvia-odwyer/photon-node")), "photon_rs_bg.wasm"), join(dist, "photon_rs_bg.wasm"));
  // The script workflow sandbox reads it beside the bundle (services/workflows/runner/vmPool.ts).
  copyTree(resolve(root, "src/services/workflows/runner/prelude.js"), join(dist, "workflowPrelude.js"));
  const piRoot = dirname(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))));
  copyTree(join(piRoot, 'package.json'), join(dist, 'pi-sdk/package.json'));
  copyTree(resolve(root, 'src/agents/pi/PI-LICENSE.txt'), join(dist, 'pi-sdk/LICENSE.txt'));

  // Keep the SDK's native ESM entry and sibling modules beside the CJS bundle.
  // Claude itself remains the user's installed CLI, selected by the runtime.
  const sdkRoot = dirname(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
  for (const name of readdirSync(sdkRoot)) {
    if (/\.(mjs|js|json)$/.test(name) || name === 'LICENSE.md' || name === 'README.md') {
      copyTree(join(sdkRoot, name), join(dist, 'claude-sdk', name));
    }
  }
  // Keep Agent help available offline in source installs and packaged Electron.
  const docs = JSON.parse(readFileSync(resolve(root, "src/docs/catalog.json"), "utf8"));
  for (const doc of docs) {
    const source = resolve(root, "src", doc.source);
    if (!existsSync(source)) {
      throw new Error(`Help doc "${doc.id}" in src/docs/catalog.json has no source file: ${source} (in Docker builds, check .dockerignore)`);
    }
    copyTree(source, resolve(dist, "docs", `${doc.id}.md`));
  }
  // The official Crew launcher uses the same Node that built this installation.
  writeFileSync(resolve(dist, "crew-node.json"), JSON.stringify({ schemaVersion: 1, node: process.execPath, nodeVersion: process.versions.node }) + "\n");
  copyTree(resolve(root, "src/db/migrations"), resolve(dist, "db/migrations"));
  copyTree(resolve(root, "src/db/auditMigrations"), resolve(dist, "db/auditMigrations"));
}
copyAssets();

// The bundle runs from a code cache taken after boot (scripts/serverEntry.cjs).
copyFileSync(resolve(root, "scripts/serverEntry.cjs"), resolve(dist, "serverEntry.cjs"));
writeFileSync(outfile, `"use strict";
require("./serverEntry.cjs").runBundle(require("node:path").join(__dirname, "serverBundle.js"));
`);

const stagedOutfile = stagingOutfile();

// Options every bundle shares; bundleOptions() adds each entry's own fields.
const baseOptions = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: process.env.SOURCEMAP === "1" || WATCH,
  legalComments: "none",
  // Bundle the linked shared package from source, as the frontend does. Its
  // CommonJS dist made every importer copy all ~970 exports at boot.
  alias: { "michi-shared": resolve(root, "../shared/src/index.ts") },
  define: {
    __MICHIBUNDLE__: "true",
    __MICHI_PI_NATIVE_PROVIDERS__: JSON.stringify(describeNativeProviders()),
  },
  external: [
    "node:*",
    // Native and optional: terminalHost.ts loads it at run time.
    "node-pty",
  ],
};

/** Writes a temporary file and renames it into place, so a reader never sees half a file. */
function replaceFile(path, contents) {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, contents);
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

// crewMcpHost.js reloads crewMcp.js while it runs, so that bundle is written
// to a temporary file and renamed into place instead of being written in place.
const atomicCrewRelay = { name: "atomic-crew-relay", setup(pluginBuild) {
  pluginBuild.onEnd((result) => {
    if (result.errors.length) return;
    for (const file of result.outputFiles ?? []) replaceFile(file.path, file.contents);
  });
} };

/**
 * Rewrites a built bundle as pure ASCII when that provably changes nothing it
 * does (scripts/asciiBundle.mjs). V8 holds a script that has any character
 * past U+00FF as two bytes per character for as long as it runs: the 14 MB Pi
 * SDK took 28 MB of the server's heap, and each worker thread its own copy.
 */
async function asciiBundle(file, { atomic = false } = {}) {
  const ascii = await asciiSource(readFileSync(file, "utf8"));
  if (ascii.changed) { if (atomic) replaceFile(file, ascii.source); else writeFileSync(file, ascii.source); }
  else if (ascii.reason) console.warn(`[backend] ${file.slice(dist.length + 1)} stays UTF-8: ${ascii.reason}`);
}

// One row per bundle, in build order. Output file names are loaded by name
// elsewhere, so do not rename them. Fields: entry (relative to backend/),
// outfile, extra define/external, atomicWrite (write through atomicCrewRelay),
// restartKey (--watch waits for server + SDK, then restarts the child).
const bundles = [
  // Native ESM preserves SDK/provider import.meta-based resource loading.
  { entry: "src/agents/pi/piSdkBundle.ts", outfile: resolve(dist, "pi-sdk/sdk.mjs"),
    restartKey: "sdk", format: "esm", banner: { js: 'import { createRequire as michiCreateRequire } from "node:module"; const require = michiCreateRequire(import.meta.url);' } },
  // Meta agent metrics worker thread, loaded by name like the database worker.
  { entry: "src/services/metaAgentMetricsWorker.ts", outfile: resolve(dist, "metaAgentMetricsWorker.js") },
  // Background discovery worker thread (services/backgroundReader.ts), loaded by name.
  { entry: "src/services/backgroundReadWorker.ts", outfile: resolve(dist, "backgroundReadWorker.js") },
  // Backup sizes and streamed exports (services/backupArchiveRunner.ts), loaded by name.
  { entry: "src/services/backupArchiveWorker.ts", outfile: resolve(dist, "backupArchiveWorker.js") },
  // Message search worker thread (services/searchReader.ts), loaded by name.
  { entry: "src/services/searchWorker.ts", outfile: resolve(dist, "searchWorker.js") },
  // Script workflow sandbox worker thread (services/workflows/runner/vmPool.ts), loaded by name.
  { entry: "src/services/workflows/runner/worker.ts", outfile: resolve(dist, "workflowRunnerWorker.js") },
  // Database worker thread, loaded by `new Worker('dist/dbWorkerThread.js')`.
  { entry: "src/services/dbWorkerThread.ts", outfile: resolve(dist, "dbWorkerThread.js") },
  // Crew ACP adapter — its own process, launched by the `crew` runtime as
  // `node dist/crewAcp.js acp ...` (see runtime/src/adapters/crew/crewLaunch.ts).
  { entry: "../runtime/src/adapters/crew/acp/main.ts", outfile: resolve(dist, "crewAcp.js") },
  { entry: "../runtime/src/adapters/crew/crewMcpMain.ts", outfile: resolve(dist, "crewMcp.js"), atomicWrite: true },
  { entry: "../runtime/src/adapters/crew/crewMcpHost.ts", outfile: resolve(dist, "crewMcpHost.js") },
  // Image fitting worker thread (runtime/src/core/imageFit.ts), loaded by name.
  { entry: "../runtime/src/core/imageFitWorker.ts", outfile: resolve(dist, "imageFitWorker.js") },
  {
    entry: "src/server.ts",
    outfile: stagedOutfile,
    define: WATCH ? {} : { __MICHI_BUILD_INFO__: JSON.stringify(michiBuildInfo(resolve(root, '..'))) },
    external: [
      "@anthropic-ai/claude-agent-sdk", // source execution; bundles load dist/claude-sdk
    ],
    restartKey: "server",
  },
];

function bundleOptions(entry, extraPlugins = []) {
  const plugins = [...(entry.atomicWrite ? [atomicCrewRelay] : []), ...extraPlugins];
  return {
    ...baseOptions,
    ...(entry.format ? { format: entry.format } : {}),
    ...(entry.banner ? { banner: entry.banner } : {}),
    entryPoints: [resolve(root, entry.entry)],
    outfile: entry.outfile,
    define: { ...baseOptions.define, ...entry.define },
    external: [...baseOptions.external, ...(entry.external ?? [])],
    ...(entry.atomicWrite ? { write: false } : {}),
    ...(plugins.length ? { plugins } : {}),
  };
}

if (WATCH) {
  // Dev: watch + run in one process. esbuild rebuilds dist/server.js on each
  // source change (incremental, fast); after every successful rebuild we
  // (re)start the bundled server. Cold boot from the bundle is ~0.5s vs ~10s
  // for ts-node's per-start type-check + transpile. The bundle is byte-
  // identical to prod (`define`, `external`, asset layout all shared), so dev
  // and prod can't drift.
  //
  // Child lifecycle follows the repo's own acpClient pattern: spawn the server
  // `detached` so it leads its OWN process group, then signal the whole group
  // with kill(-pid). That reliably takes down the server AND any subprocesses
  // it spawned (ACP/kiro/claude), which a bare child.kill() would orphan.
  try {
    checkRuntimeBoundary({ watch: true });
  } catch (err) {
    console.warn("[backend] runtime boundary check could not run:", err);
  }

  const readiness = new BuildReadiness(['sdk', 'server']);
  let child = null;
  let shuttingDown = false;

  const killGroup = (proc, signal) => {
    if (!proc?.pid) return;
    if (process.platform === "win32") {
      const force = signal === "SIGKILL";
      try {
        execFileSync("taskkill", force ? ["/F", "/T", "/PID", String(proc.pid)] : ["/T", "/PID", String(proc.pid)], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        try { proc.kill(signal); } catch { /* already gone */ }
      }
      return;
    }
    try { process.kill(-proc.pid, signal); }
    catch { try { proc.kill(signal); } catch { /* already gone */ } }
  };

  // Resolve once the current server has fully exited. The backend's own
  // SIGTERM handler drains ACP sessions + closes the HTTP listener (≤5s
  // watchdog), so we MUST await its exit before spawning the next one, or the
  // restart races it for the port → EADDRINUSE. No-op if nothing is running.
  const stopChild = () => new Promise((res) => {
    const c = child;
    child = null;
    if (!c || c.exitCode !== null || c.signalCode !== null) return res();
    c.once("exit", () => res());
    killGroup(c, "SIGTERM");
    // Backstop: force-kill the group if it outlives the backend's own watchdog.
    setTimeout(() => { if (c.exitCode === null && c.signalCode === null) killGroup(c, "SIGKILL"); }, 6000).unref();
  });

  const startServer = async () => {
    if (shuttingDown || !readiness.ready) return;
    await stopChild();
    if (shuttingDown || !readiness.ready) return;
    const c = spawn(process.execPath, [outfile], {
      stdio: "inherit",
      // MICHI_DEV_RENDERER: trust `npm run dev`'s Vite renderer on loopback
      // :3001 (services/localOrigins.ts). Only this watch build sets it.
      env: { ...process.env, NODE_ENV: 'development', MICHI_DEV_RENDERER: '1' },
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    child = c;
    c.on("exit", (code, signal) => {
      if (!shuttingDown && child === c && signal == null && code !== 0) {
        console.error(`[backend] exited with code ${code}`);
      }
    });
  };

  // Serialize restarts so two fast saves can't spawn two servers racing the port.
  let chain = Promise.resolve();
  const runOnRebuild = (key) => ({
    name: "run-on-rebuild",
    setup(pluginBuild) {
      pluginBuild.onStart(() => { readiness.started(key); });
      pluginBuild.onEnd((result) => {
        if (result.errors.length > 0) {
          console.error(`[backend] build failed (${result.errors.length} error(s)); keeping previous server`);
          return;
        }
        readiness.succeeded(key);
        copyAssets();
        if (key === 'server' && stagedOutfile !== bundleFile) copyTree(stagedOutfile, bundleFile);
        chain = chain.then(startServer).catch((err) => console.error("[backend] restart failed:", err));
      });
    },
  });
  // SDK changes require a process restart because native ESM imports are cached.
  // Remaining bundles are picked up when next loaded: the server's Worker
  // constructor, the next Crew adapter spawn, crewMcpHost's relay reload.
  const contexts = [];
  for (const entry of bundles) {
    const ctx = await context(bundleOptions(entry, entry.restartKey ? [runOnRebuild(entry.restartKey)] : []));
    await ctx.watch();
    contexts.push(ctx);
  }
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void stopChild()
      .then(() => Promise.all(contexts.map((ctx) => ctx.dispose())))
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} else {
  for (const entry of bundles) await build(bundleOptions(entry));
  // The server bundle is escaped below, once it is copied into dist/ and checked.
  for (const entry of bundles) if (entry.restartKey !== "server") await asciiBundle(entry.outfile, { atomic: entry.atomicWrite });
  if (stagedOutfile !== bundleFile) {
    copyTree(stagedOutfile, bundleFile);
    rmSync(stagedOutfile, { force: true });
  }

  const bundled = readFileSync(bundleFile, "utf8");
  const runtimeDeps = Object.keys(packageJson.dependencies ?? {});
  const unresolvedRuntimeImport = runtimeDeps.length
    ? new RegExp(
        String.raw`\b(?:require|import)\s*\(\s*["'](?:${runtimeDeps.map(escapeRegExp).join("|")})(?:/[^"']*)?["']\s*\)`,
      )
    : null;

  if (unresolvedRuntimeImport?.test(bundled)) {
    throw new Error("Backend bundle still contains unresolved runtime dependency imports");
  }
  // One byte per character, so each start reads it without decoding UTF-8 (serverEntry.cjs).
  await asciiBundle(bundleFile);

  checkRuntimeBoundary({ watch: false });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Runtime package boundary ratchet (scripts/runtimeBoundary.cjs; see AGENTS.md).
// New runtime-layer imports of app code, process.env reads in runtime files, or
// runtime-id comparisons outside adapter directories fail a normal build; stale
// baseline entries never do. The --watch dev loop only warns. buildGate owns the
// decision so backend/test/runtimeBoundary.test.ts can pin it.
function checkRuntimeBoundary({ watch }) {
  const { runCheck, buildGate } = createRequire(import.meta.url)("./runtimeBoundary.cjs");
  const gate = buildGate(runCheck(), { watch });
  console[gate.level](gate.message);
  if (gate.exitCode !== 0) process.exit(gate.exitCode);
}
