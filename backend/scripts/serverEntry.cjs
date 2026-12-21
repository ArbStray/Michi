"use strict";
// dist/serverEntry.cjs (build.mjs copies this file). dist/server.js, the entry
// every launcher starts, runs the server bundle through it from a V8 code
// cache taken once the server has booted, so the functions a boot runs come
// compiled. Node's own compile cache keeps only what compiles before the
// bundle runs: compiling the ~18 MB bundle and its boot functions took about a
// fifth of each start. The cache is keyed by the bundle's bytes (CRC-32 and
// length), Node version and CPU, and lives in the user's own ~/.michi; a new
// build writes its own and removes the previous one. Anything unsupported
// loads the bundle as before.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const Module = require("node:module");
const { isAscii } = require("node:buffer");

/** How long after the bundle starts its code cache is taken: past boot and the first window's requests. */
const WRITE_AFTER_MS = 20_000;
const WRAPPER = ["(function (exports, require, module, __filename, __dirname) { ", "\n});"];

function defaultCacheDir() {
  return path.join(os.homedir(), ".michi", "code-cache");
}

/** A cache folder this user alone can write, created if missing; null otherwise. */
function privateDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.statSync(dir);
    if (!st.isDirectory()) return null;
    if (typeof process.getuid === "function" && (st.uid !== process.getuid() || (st.mode & 0o022) !== 0)) return null;
    return dir;
  } catch {
    return null;
  }
}

function saveCache(script, dir, file, prefix) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix) && path.join(dir, name) !== file) fs.rmSync(path.join(dir, name), { force: true });
    }
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, script.createCachedData(), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch {
    // A cache that cannot be written only costs the next start its compile.
  }
}

/**
 * Runs `bundle` as a CommonJS module and returns its exports.
 * options.cacheDir, options.writeAfterMs: tests.
 */
function runBundle(bundle, options = {}) {
  // Node's compile cache still serves what the bundle loads itself: the ES
  // modules it imports (the agent SDKs) and the packages it leaves external.
  try { Module.enableCompileCache?.(); } catch { /* Node before 22.1 */ }
  let script = null;
  let save = null;
  try {
    if (typeof zlib.crc32 !== "function" || !vm.constants || !vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER) throw new Error("unsupported");
    const bytes = fs.readFileSync(bundle);
    const dir = privateDir(options.cacheDir || defaultCacheDir());
    const prefix = `server-${zlib.crc32(bundle).toString(16)}-`;
    const file = dir && path.join(dir, `${prefix}${process.version}-${process.arch}-${zlib.crc32(bytes).toString(16)}-${bytes.length}.v8`);
    let cachedData;
    try { if (file) cachedData = fs.readFileSync(file); } catch { cachedData = undefined; }
    // An ASCII bundle (scripts/asciiBundle.mjs) reads as Latin-1, without decoding UTF-8.
    const text = bytes.toString(typeof isAscii === "function" && isAscii(bytes) ? "latin1" : "utf8");
    script = new vm.Script(WRAPPER[0] + text + WRAPPER[1], {
      filename: bundle,
      cachedData,
      importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    });
    if (file && (!cachedData || script.cachedDataRejected)) save = { dir, file, prefix };
  } catch {
    script = null;
  }
  if (!script) return require(bundle);
  const mod = new Module(bundle, module);
  mod.filename = bundle;
  require.cache[bundle] = mod;
  if (save) setTimeout(() => saveCache(script, save.dir, save.file, save.prefix), options.writeAfterMs ?? WRITE_AFTER_MS).unref();
  script.runInThisContext().call(mod.exports, mod.exports, Module.createRequire(bundle), mod, bundle, path.dirname(bundle));
  mod.loaded = true;
  return mod.exports;
}

module.exports = { runBundle };
