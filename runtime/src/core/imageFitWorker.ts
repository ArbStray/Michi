// Worker thread for fitImagesForModel (imageFit.ts). Photon's WASM decode and
// resize of one Retina screenshot takes over a second, so it runs here instead
// of on the host's event loop. Michi bundles it as dist/imageFitWorker.js.
import * as fs from "node:fs";
import * as path from "node:path";
import { parentPort, threadId } from "node:worker_threads";
import type { FitImageJob, FitImageReply } from "./imageFit";
import { fitImageBytes } from "./imageFitEncode";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const photon = require("@silvia-odwyer/photon-node") as typeof import("@silvia-odwyer/photon-node");

parentPort?.on("message", (job: FitImageJob) => {
  let reply: FitImageReply;
  try {
    const fitted = fitImageBytes(photon, fs.readFileSync(job.source), job.limits);
    const file = job.destination + fitted.ext;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Written whole and renamed, so a cancelled fit never leaves a partial copy a later turn would reuse.
    const temporary = `${file}.${process.pid}.${threadId}.tmp`;
    fs.writeFileSync(temporary, fitted.bytes);
    fs.renameSync(temporary, file);
    reply = { path: file };
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  parentPort?.postMessage(reply);
});
