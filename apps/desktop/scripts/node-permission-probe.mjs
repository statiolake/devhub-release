/**
 * What Node's permission model (`--permission` and its `--allow-*` flags)
 * does under one Node: the Node that runs this script.
 *
 * DevHub runs each `machine` and `toolchain` part of an extension under these
 * flags (`docs/editor-extensions.md`, "Permissions"), on two Nodes: Electron's
 * as Node on this Mac (`ELECTRON_RUN_AS_NODE=1`) and the delivered one on an
 * SSH host or in a container (`Runtime.nodeProgram`). Whether each flag is
 * accepted and does what Node's documentation says is a fact about that
 * Node's build, so it is asked of each, not assumed:
 *
 *     ELECTRON_RUN_AS_NODE=1 <electron> scripts/node-permission-probe.mjs
 *     <delivered>/bin/node scripts/node-permission-probe.mjs
 *
 * It starts the same Node again (`process.execPath`, with this environment,
 * so Electron stays Node) once per case, with the case's flags, and has the
 * child try one thing each: read a file, write one, start a program (and have
 * a child Node, and a child `cat`, read what the part may not), connect to a socket, start a
 * Worker, instantiate a WebAssembly module, follow a symlink out of a granted
 * directory.
 * It prints one JSON object: the Node's version and, per case, whether the
 * flags were accepted and what the child was allowed. `src/main/runtime/
 * nodePermission.test.ts` states what it must say.
 *
 * It needs nothing but Node's own modules, so the delivered Node runs it on
 * a host as it is.
 */

import { spawn } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const self = realpathSync(fileURLToPath(import.meta.url));

/** One thing the child tries; its answer is "allowed", "denied" or an error. */
const ATTEMPTS = {
  async read({ outside }) {
    const { readFileSync } = await import("node:fs");
    readFileSync(join(outside, "secret"));
  },
  async readGranted({ granted }) {
    const { readFileSync } = await import("node:fs");
    readFileSync(join(granted, "data"));
  },
  async readThroughSymlink({ granted }) {
    const { readFileSync } = await import("node:fs");
    readFileSync(join(granted, "link-out", "secret"));
  },
  async write({ outside }) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(outside, "written"), "x");
  },
  async writeGranted({ granted }) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(granted, "written"), "x");
  },
  async childProcess() {
    const { spawnSync } = await import("node:child_process");
    const done = spawnSync(process.execPath, ["--version"]);
    if (done.error !== undefined) throw done.error;
  },
  // A Node started by a part with --allow-child-process: is it under the
  // model too, or free of it? It reads the file its parent may not.
  async grandchildRead({ outside }) {
    const { spawnSync } = await import("node:child_process");
    const done = spawnSync(process.execPath, [
      "-e",
      `require("node:fs").readFileSync(${JSON.stringify(join(outside, "secret"))})`,
    ]);
    if (done.error !== undefined) throw done.error;
    if (done.status !== 0) {
      const error = new Error(String(done.stderr));
      error.code = /ERR_ACCESS_DENIED/u.test(String(done.stderr))
        ? "ERR_ACCESS_DENIED"
        : `exit ${done.status}`;
      throw error;
    }
  },
  // A program that is not Node, started the same way: the OS's, not Node's.
  async programRead({ outside }) {
    const { spawnSync } = await import("node:child_process");
    const done = spawnSync("/bin/sh", [
      "-c",
      'exec cat -- "$1" >/dev/null',
      "sh",
      join(outside, "secret"),
    ]);
    if (done.error !== undefined) throw done.error;
    if (done.status !== 0) throw new Error(`exit ${done.status}`);
  },
  // A WebAssembly module inside a part (`editor-extensions.md`, "WASM").
  async wasm() {
    // The smallest module: the header alone.
    const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    await WebAssembly.instantiate(bytes);
  },
  async net({ port }) {
    const { connect } = await import("node:net");
    await new Promise((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port }, () => {
        socket.end();
        resolve();
      });
      socket.on("error", reject);
    });
  },
  async worker() {
    const { Worker } = await import("node:worker_threads");
    await new Promise((resolve, reject) => {
      const worker = new Worker("1", { eval: true });
      worker.on("exit", resolve);
      worker.on("error", reject);
    });
  },
};

/** The cases: flags (with `${granted}` for the granted directory) and what to try. */
const CASES = [
  {
    name: "none",
    flags: [],
    attempts: ["read", "write", "childProcess", "net", "worker"],
  },
  {
    name: "permission",
    flags: ["--permission"],
    attempts: ["read", "write", "childProcess", "net", "worker", "wasm"],
  },
  {
    name: "allow-fs-read",
    flags: ["--permission", "--allow-fs-read=${granted}"],
    attempts: ["readGranted", "read", "readThroughSymlink", "writeGranted"],
  },
  {
    name: "allow-fs-write",
    flags: ["--permission", "--allow-fs-write=${granted}"],
    attempts: ["writeGranted", "write"],
  },
  {
    name: "allow-child-process",
    flags: ["--permission", "--allow-child-process"],
    attempts: ["childProcess", "grandchildRead", "programRead"],
  },
  {
    name: "allow-net",
    flags: ["--permission", "--allow-net"],
    attempts: ["net"],
  },
  {
    name: "allow-worker",
    flags: ["--permission", "--allow-worker"],
    attempts: ["worker"],
  },
];

async function child() {
  const context = JSON.parse(process.argv[3]);
  const answers = {};
  for (const attempt of context.attempts) {
    try {
      await ATTEMPTS[attempt](context);
      answers[attempt] = "allowed";
    } catch (error) {
      answers[attempt] =
        error?.code === "ERR_ACCESS_DENIED"
          ? "denied"
          : `error: ${error?.code ?? error?.message ?? String(error)}`;
    }
  }
  process.stdout.write(
    JSON.stringify({ permission: process.permission !== undefined, answers }),
  );
}

function run(args) {
  return new Promise((resolve) => {
    const started = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    started.stdout.on("data", (chunk) => (stdout += chunk));
    started.stderr.on("data", (chunk) => (stderr += chunk));
    started.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function parent() {
  // Resolved: a grant names a real path (macOS's tmpdir is under /var, a
  // symlink to /private/var), so the cases ask about the grants, not that.
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "devhub-node-permission-")),
  );
  const granted = join(root, "granted");
  const outside = join(root, "outside");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(granted);
  mkdirSync(outside);
  writeFileSync(join(granted, "data"), "granted");
  writeFileSync(join(outside, "secret"), "outside");
  symlinkSync(outside, join(granted, "link-out"));
  const server = createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const cases = {};
  try {
    for (const { name, flags, attempts } of CASES) {
      const args = [
        ...flags.map((flag) => flag.replace("${granted}", granted)),
        // The entry point itself has to be readable under --permission.
        ...(flags.includes("--permission") ? [`--allow-fs-read=${self}`] : []),
        self,
        "--child",
        JSON.stringify({ granted, outside, port, attempts }),
      ];
      const { code, stdout, stderr } = await run(args);
      let said;
      try {
        said = JSON.parse(stdout);
      } catch {
        said = undefined;
      }
      cases[name] =
        code === 0 && said !== undefined
          ? { accepted: true, ...said }
          : {
              accepted: false,
              exit: code,
              stderr: stderr.trim().split("\n")[0],
            };
    }
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        node: process.versions.node,
        electron: process.versions.electron ?? null,
        platform: `${process.platform}-${process.arch}`,
        cases,
      },
      null,
      "\t",
    )}\n`,
  );
}

await (process.argv[2] === "--child" ? child() : parent());
