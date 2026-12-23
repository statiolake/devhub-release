/**
 * The extension hosts in DevHub's own Electron: what vitest cannot hold,
 * because it needs a utility process and `MessageChannelMain`.
 *
 * - The order of a port's last messages and its close (`docs/extensions.md`, "The duplex stream"): the
 *   messages posted on a `MessagePortMain` just before its `close()` reach
 *   the other end before its `close` event — with both ends in main, with
 *   the far end in a utility process that starts it late, and with the far
 *   end transferred only after its peer closed.
 * - The mesh of a Workspace on this machine with the real UI host
 *   (`electronUiHost`, the bundle `--ui` as a utility process) and a real
 *   machine+toolchain host (`LocalRuntime`'s Node and `spawnStream`): a
 *   message through every pair; the UI host killed and started again, with
 *   the Workspace's host and the page's ends made again.
 * - A part in that host: forked by the host on Electron's Node with
 *   `ELECTRON_RUN_AS_NODE` for itself alone, under `--permission`, given
 *   `@devhub/api` by the resolve hook, its log reaching the broker.
 * - The UI part runner (`main/extensions/uiRunner.ts`): a `ui` part in
 *   a Worker of the sandboxed renderer answering a call on its port;
 *   `fetch` (its own origin and the network) and `require` failing in it;
 *   WebAssembly from bytes; a hung Worker and a throwing one terminated
 *   alone and said to the broker before the port closes; a stopped one;
 *   the runner's renderer crashed and made again; and through the real UI
 *   host, a `ui` part activated by the page's event, and again after the
 *   UI host was made again.
 * - an extension's page alone in a document (`page.html`, drawn as the
 *   window's document draws a page page, built by
 *   `build-page-host-page.mjs`), its `ui` part in the runner through the real
 *   UI host drawing a side-by-side `diffView` with the Editor's Monaco, in
 *   the Editor's theme, its thread in a view zone in the UI font; and, on a
 *   broker of the test's own, a `codeView` and an inline `diffView`: the
 *   composer, a copy without numbers, the view's read-only keys and its
 *   `/` line.
 * - a web frame in that page, served by a machine part from its
 *   folder (`frames.serve`) through main's `devhub-frame:` handler: the
 *   theme's variables, messages both ways, `<CR>` into it and `<Esc><Esc>`
 *   out of it, and no network (a local server never reached by
 *   its fetch, image, beacon or navigation), no other frame's files, no
 *   parent document, no WebRTC.
 */

import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  identify,
  signalProcess,
} from "../../src/main/ownedProcess.testKit.ts";
import { join } from "node:path";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { channelsOf } from "../harness/channels.mjs";

const require = createRequire(import.meta.url);
const {
  app,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  protocol,
  utilityProcess,
  webContents,
} = require("electron");

// Else Electron says it in a dialog, which stops this process until someone
// presses it.
process.on("uncaughtException", (error) => {
  console.log(`not ok - uncaught in main\n  ${String(error?.stack ?? error)}`);
  app.exit(1);
});

// `main.ts` registers DevHub's page scheme; this test is its own main.
protocol.registerSchemesAsPrivileged([
  // the frames (`main.ts` registers both).
  {
    scheme: "devhub-frame",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
  {
    scheme: "devhub-app",
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
      corsEnabled: true,
      codeCache: true,
    },
  },
]);

const OUT = new URL("../../out/test-extension-host/app/out/", import.meta.url);
const { ExtensionHosts } = await import(
  new URL("main/extensionHosts/hosts.js", OUT).href
);
const {
  appHostScript,
  electronChannel,
  electronUiHost,
  hostProgramOn,
  HOST_DIRECTORY,
} = await import(new URL("main/extensionHosts/electron.js", OUT).href);
const { LocalRuntime } = await import(
  new URL("main/runtime/local.js", OUT).href
);
const { establishChildEnvironment } = await import(
  new URL("main/shell/loginEnvironment.js", OUT).href
);
// As the app's start does, before anything starts a program: this process's own.
establishChildEnvironment({ kind: "disabled" });
const { RpcPeer, channelOfPort } = await import(
  new URL("ipc/extensionHost.js", OUT).href
);
const { buildExtensionHost } = await import(
  new URL("../../scripts/build-extension-host.mjs", import.meta.url).href
);
const { buildUiRunner } = await import(
  new URL("../../scripts/build-sandboxed-pages.mjs", import.meta.url).href
);
const { buildFrameParts } = await import(
  new URL("../../scripts/build-frame-parts.mjs", import.meta.url).href
);
const { UiRunner, electronRunnerPage, uiPartStart } = await import(
  new URL("main/extensions/uiRunner.js", OUT).href
);
const { installExtensionHostIpc } = await import(
  new URL("main/extensionHosts/electron.js", OUT).href
);
const { registerShellPageProtocol, SHELL_ORIGIN } = await import(
  new URL("main/shell/shellPageProtocol.js", OUT).href
);
const { EDITOR_HOST_CALLS, EXTENSION_HOST_PORT_CHANNEL, PAGE_HOST_HOST_CALLS } =
  await import(new URL("ipc/extensionHostPages.js", OUT).href);
const { EDITORS_CALLS } = await import(new URL("ipc/editor.js", OUT).href);
const { WEB_FRAME_CALLS } = await import(new URL("ipc/webFrames.js", OUT).href);
const { RegionInstance } = await import(
  new URL("main/shell/regionInstances.js", OUT).href
);

/**
 * The window's regions, as main keeps them (`RegionInstances`): each
 * instance the page names is w1's, made once and kept while the page lives.
 */
function regionsIn(win) {
  const made = new Map();
  return (id, kind) => {
    const key = `${kind}:${String(id)}`;
    let one = made.get(key);
    if (one === undefined) {
      if (typeof id !== "number") throw new Error(`no instance ${String(id)}`);
      one = new RegionInstance(id, kind, "w1", () => win.webContents);
      made.set(key, one);
    }
    return one;
  };
}
const { installWebFrames } = await import(
  new URL("main/shell/framesProtocol.js", OUT).href
);
const { sendLinksToTheBrowser } = await import(
  new URL("main/shell/externalLinks.js", OUT).href
);
const { EXTENSION_HOST_PORT_MESSAGE } = await import(
  new URL("ipc/extensionHost.js", OUT).href
);
const { editorTheme } = await import(
  new URL("model/themes/monacoTheme.js", OUT).href
);
const { DEVHUB_THEMES } = await import(
  new URL("model/themes/devhubThemes.js", OUT).href
);

// Made, and removed once Electron has gone, by run-under-electron.sh: it
// holds Electron's own profile, which Chromium still writes while it quits,
// so removing it from in here raced those writes (ENOTEMPTY).
const scratch = process.env.DEVHUB_TEST_SCRATCH;
if (!scratch) {
  throw new Error(
    "DEVHUB_TEST_SCRATCH is unset: run this through run-under-electron.sh",
  );
}
app.setPath("userData", join(scratch, "profile"));
app.on("window-all-closed", () => undefined);

let failed = 0;
async function test(name, run) {
  let timer;
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timed out after 60s")),
          60_000,
        );
      }),
    ]);
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.log(
      `not ok - ${name}\n  ${String(error?.stack ?? error).replaceAll("\n", "\n  ")}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waited for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** What the far end saw, in order: its messages, then "close". */
function heard(port) {
  const seen = [];
  port.on("message", ({ data }) => seen.push(data));
  port.on("close", () => seen.push("close"));
  return seen;
}

/** A utility process that is handed a port, starts it after `delayMs`, and posts back what it saw. */
function lateStarter(delayMs) {
  const script = join(scratch, `late-${delayMs}.cjs`);
  writeFileSync(
    script,
    `process.parentPort.once("message", ({ ports }) => {
       const port = ports[0];
       const seen = [];
       setTimeout(() => {
         port.on("message", ({ data }) => seen.push(data));
         port.on("close", () => {
           seen.push("close");
           process.parentPort.postMessage(seen);
         });
         port.start();
       }, ${delayMs});
     });`,
  );
  const child = utilityProcess.fork(script, [], { serviceName: "late" });
  const answer = new Promise((resolve) =>
    child.once("message", (seen) => {
      child.kill();
      resolve(seen);
    }),
  );
  return { child, answer };
}

async function main() {
  await test("messages posted before close() come before the close, both ends in main", async () => {
    const { port1, port2 } = new MessageChannelMain();
    const seen = heard(port2);
    port1.postMessage(1);
    port1.postMessage({ two: 2 });
    port1.postMessage("three");
    port1.close();
    // Started only now, after the close: the queue is still in order.
    await new Promise((resolve) => setTimeout(resolve, 100));
    port2.start();
    await until("the close", () => seen.includes("close"));
    assert.deepEqual(seen, [1, { two: 2 }, "three", "close"]);
  });

  await test("the same with the far end in a utility process that starts it late", async () => {
    const { child, answer } = lateStarter(300);
    const { port1, port2 } = new MessageChannelMain();
    child.postMessage(null, [port2]);
    for (let n = 0; n < 50; n += 1) port1.postMessage(n);
    port1.close();
    assert.deepEqual(await answer, [...Array(50).keys(), "close"]);
  });

  await test("the same with the far end transferred only after its peer closed", async () => {
    const { child, answer } = lateStarter(100);
    const { port1, port2 } = new MessageChannelMain();
    port1.postMessage("before");
    port1.postMessage("the close");
    port1.close();
    child.postMessage(null, [port2]);
    assert.deepEqual(await answer, ["before", "the close", "close"]);
  });

  // --- the UI part runner ------------------------------------------

  const runnerDirectory = await buildUiRunner(join(scratch, "ui-runner"));
  // `add(i32, i32) -> i32`, as a bundle carries it (esbuild's `binary` loader).
  const WASM = Buffer.from(
    "0061736d0100000001070160027f7f017f030201000707010361646400000a09010700200020016a0b",
    "hex",
  ).toString("base64");
  const uiExtension = join(scratch, "ui-extension");
  mkdirSync(join(uiExtension, "dist"), { recursive: true });
  writeFileSync(
    join(uiExtension, "dist", "ui.js"),
    `import { apiVersion, PermissionError } from "@devhub/api";
import { logger } from "@devhub/api/std/log";
const WASM = ${JSON.stringify(WASM)};
let saved;
let stays = false;
export async function activate(ctx) {
  saved = ctx;
  logger(ctx).info("ui part up, api " + apiVersion + ", " + typeof PermissionError);
  ctx.handle("add", (a, b) => a + b);
  ctx.handle("fetch", async (url) => {
    try { await fetch(url); return "fetched"; } catch (e) { return String(e); }
  });
  ctx.handle("globals", () => [typeof require, typeof process, typeof module]);
  ctx.handle("wasm", async (a, b) => {
    const bytes = Uint8Array.from(atob(WASM), (c) => c.charCodeAt(0));
    const { instance } = await WebAssembly.instantiate(bytes);
    return instance.exports.add(a, b);
  });
  ctx.handle("hang", () => { for (;;) {} });
  ctx.handle("throw", () => { setTimeout(() => { throw new Error("thrown later"); }, 0); return null; });
  ctx.handle("stay", () => { stays = true; return null; });
}
export function deactivate() {
  saved.log.info("deactivated");
  return stays ? new Promise(() => undefined) : undefined;
}
`,
  );
  const uiConfig = {
    repository: "me/ui",
    manifest: {
      name: "ui",
      title: "UI",
      version: "1.0.0",
      apiVersion: 5,
      activation: [],
      command: { ex: "Ui", part: "ui", palette: [] },
      parts: { ui: { main: "dist/ui.js", capabilities: [], servers: [] } },
      secrets: [],
      settings: {},
    },
    tag: "v1",
    approved: { ui: [] },
    grants: [],
    directory: uiExtension,
  };
  const init = {
    extension: {
      repository: "me/ui",
      name: "ui",
      version: "1.0.0",
      directory: uiExtension,
    },
    role: "ui",
    main: join(uiExtension, "dist", "ui.js"),
    settings: {},
  };

  /** The broker's end of a part's port, here in main. */
  function fakeBroker(port) {
    const rpc = new RpcPeer(channelOfPort(port), {
      name: "the ui part",
      anomaly: (text) => {
        throw new Error(text);
      },
    });
    const seen = [];
    rpc.on("ext/notify", ({ member, args }) =>
      seen.push(`${member} ${args[0]}`),
    );
    rpc.on("part/exited", ({ stderr }) => seen.push(`exited: ${stderr}`));
    rpc.onClose(() => seen.push("close"));
    const call = (method, ...args) =>
      rpc.request("part/call", {
        extension: "me/ui",
        from: "machine",
        to: "ui",
        method,
        args,
      });
    return { rpc, seen, call };
  }

  const runner = new UiRunner({
    open: () => electronRunnerPage(runnerDirectory),
    now: () => Date.now(),
    log: (line) => console.log(`# ${line}`),
  });
  async function startPart(hangMs = 10_000) {
    const { port1, port2 } = new MessageChannelMain();
    const broker = fakeBroker(port1);
    await runner.run(await uiPartStart(uiConfig, hangMs), port2);
    await broker.rpc.request("part/activate", init);
    return broker;
  }

  await test("a ui part in a Worker of the sandboxed runner answers a call", async () => {
    const part = await startPart();
    assert.equal(await part.call("add", 2, 3), 5);
    await until("its log", () =>
      part.seen.some((line) => line.includes("ui part up, api 5, function")),
    ).catch((failure) => {
      throw new Error(`${failure.message}: ${JSON.stringify(part.seen)}`);
    });
    const contents = webContents
      .getAllWebContents()
      .find((one) => one.getURL() === "devhub-app://ui-runner/index.html");
    assert.ok(contents, "the runner's page");
    const prefs = contents.getLastWebPreferences();
    assert.equal(prefs.sandbox, true);
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.nodeIntegrationInWorker, false);
    part.rpc.close();
  });

  await test("fetch and require fail in a ui part; WebAssembly from bytes runs", async () => {
    let reached = 0;
    const server = createServer((_request, response) => {
      reached += 1;
      response.end("reached");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const part = await startPart();
      // Its own origin: only `connect-src 'none'` refuses this one.
      assert.match(
        await part.call("fetch", "devhub-app://ui-runner/index.html"),
        /TypeError/u,
      );
      assert.match(
        await part.call("fetch", `http://127.0.0.1:${server.address().port}/`),
        /TypeError/u,
      );
      assert.equal(reached, 0);
      assert.deepEqual(await part.call("globals"), [
        "undefined",
        "undefined",
        "undefined",
      ]);
      assert.equal(await part.call("wasm", 20, 22), 42);
      part.rpc.close();
    } finally {
      server.close();
    }
  });

  await test("a hung Worker and a throwing one are terminated alone, the broker told first", async () => {
    const hung = await startPart(1_000);
    const other = await startPart(1_000);
    hung.call("hang").catch(() => undefined);
    await until("the hung part's port closed", () =>
      hung.seen.includes("close"),
    );
    assert.deepEqual(hung.seen.slice(-2), [
      "exited: was terminated: it did not answer for 1 s",
      "close",
    ]);
    // The other part, in the same runner, still answers.
    assert.equal(await other.call("add", 1, 1), 2);
    await other.call("throw");
    await until("the throwing part's port closed", () =>
      other.seen.includes("close"),
    );
    assert.match(
      other.seen.at(-2),
      /^exited: was terminated: it threw .*thrown later/u,
    );
  });

  await test("a stopped part deactivates and its port closes, with no exit said", async () => {
    const part = await startPart();
    await part.rpc.request("part/stop", { extension: "me/ui", role: "ui" });
    await until("the port closed", () => part.seen.includes("close"));
    assert.deepEqual(part.seen.slice(-2), ["log.info deactivated", "close"]);
  });

  await test("a stopped part whose deactivate never ends is ended after 5 s, with no exit said", async () => {
    const part = await startPart();
    await part.call("stay");
    const asked = Date.now();
    // By its port closing, not for want of an answer.
    await assert.rejects(
      part.rpc.request("part/stop", { extension: "me/ui", role: "ui" }),
      /went away/u,
    );
    assert.ok(Date.now() - asked >= 4_900, "deactivate had its 5 s");
    await until("the port closed", () => part.seen.includes("close"));
    assert.deepEqual(part.seen.slice(-2), ["log.info deactivated", "close"]);
  });

  await test("every Worker ends when the UI host went; a crashed runner is made again", async () => {
    const part = await startPart();
    const said = [];
    webContents
      .getAllWebContents()
      .find((one) => one.getURL() === "devhub-app://ui-runner/index.html")
      .on("console-message", (event) => said.push(event.message));
    runner.endAll("the UI host exited with code 1");
    await until("the port closed", () => part.seen.includes("close"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    // One Worker ended: those of the parts whose broker end the tests above
    // closed had ended already (Chromium's `close` on the page's port).
    assert.equal(
      said.filter((line) => line.includes("ended with the UI host")).length,
      1,
    );
    assert.equal(
      part.seen.at(-2),
      "exited: ended with the UI host: the UI host exited with code 1",
    );

    const doomed = await startPart();
    webContents
      .getAllWebContents()
      .find((one) => one.getURL() === "devhub-app://ui-runner/index.html")
      .forcefullyCrashRenderer();
    await until("the port closed with the runner", () =>
      doomed.seen.includes("close"),
    );
    await until("the runner gone", () => runner.state.state === "stopped");
    const again = await startPart();
    assert.equal(await again.call("add", 4, 4), 8);
    runner.dispose();
  });

  /** The Editor page: an `RpcPeer` on each end, answering `host/ping`. */
  function testPage() {
    const peers = new Map();
    const states = [];
    return {
      peers,
      states,
      deliver(end, port) {
        const key = end.peer.kind === "ui" ? "ui" : end.peer.roles.join("+");
        const rpc = new RpcPeer(channelOfPort(port), {
          name: key,
          anomaly: (text) => {
            throw new Error(text);
          },
        });
        rpc.handle("host/ping", () => ({
          roles: [],
          pid: 0,
          node: "the page",
          digest: "",
        }));
        rpc.on("lsp/serversChanged", () => undefined);
        peers.get(key)?.rpc.close();
        peers.set(key, { generation: end.generation, rpc });
      },
      state(state) {
        states.push(state);
      },
      stateOf(roles) {
        return states.filter((s) => s.roles.join("+") === roles).at(-1)?.state;
      },
    };
  }

  function kinds(status) {
    return status.peers
      .map(
        (p) =>
          `${p.peer.kind}${p.peer.kind === "host" ? `:${p.peer.roles.join("+")}` : ""}=${p.answered ? "answered" : p.error}`,
      )
      .sort();
  }

  const meshRunner = new UiRunner({
    open: () => electronRunnerPage(runnerDirectory),
    now: () => Date.now(),
    log: (line) => console.log(`# ${line}`),
  });
  /** The page's `ext/activate` of the ui part, through the real UI host. */
  async function uiPartThroughUiHost(page) {
    const ui = page.peers.get("ui").rpc;
    const { activated } = await ui.request(
      "ext/activate",
      { event: "command" },
      60_000,
    );
    assert.deepEqual(activated, [{ extension: "me/ui", role: "ui" }]);
    const info = await ui.request("ext/info", { name: "ui" });
    assert.deepEqual(info.parts[0].instances, [
      { workspace: null, place: "local", state: "running" },
    ]);
    await until("the ui part's log line", async () => {
      const { lines } = await ui.request("ext/log", { name: "ui" });
      return lines.some((line) => line.includes("ui part up, api 5"));
    });
  }

  await test("the mesh, with the UI host a utility process: every pair, then the UI host killed and made again", async () => {
    // The bundle where the app looks for it from this build of the modules.
    await buildExtensionHost(HOST_DIRECTORY);
    const local = new LocalRuntime();
    const extension = join(scratch, "extension");
    mkdirSync(join(extension, "dist"), { recursive: true });
    writeFileSync(
      join(extension, "dist", "machine.js"),
      `const { apiVersion } = require("@devhub/api");
exports.activate = (ctx) => ctx.log.info(
  "activated on Electron " + process.versions.electron +
  ", ELECTRON_RUN_AS_NODE " + (process.env.ELECTRON_RUN_AS_NODE ?? "unset") +
  ", permission " + (process.permission !== undefined) + ", api " + apiVersion);
`,
    );
    const hosts = new ExtensionHosts({
      channel: electronChannel,
      launchUiHost: electronUiHost,
      agents: () => "",
      extensions: {
        config: () => ({
          extensions: [
            {
              repository: "me/sample",
              manifest: {
                name: "sample",
                title: "Sample",
                version: "1.0.0",
                apiVersion: 5,
                activation: ["startup"],
                parts: {
                  machine: {
                    main: "dist/machine.js",
                    capabilities: [],
                    node: {
                      fs: { read: [], write: [] },
                      exec: [],
                      worker: false,
                      net: false,
                    },
                    servers: [],
                  },
                },
                secrets: [],
                settings: {},
              },
              tag: "v1",
              approved: { machine: [] },
              grants: [],
              directory: extension,
            },
            uiConfig,
          ],
        }),
        deliver: () => Promise.resolve(extension),
        runUi: async (_repository, port) =>
          meshRunner.run(await uiPartStart(uiConfig), port),
        uiHostGone: (reason) => meshRunner.endAll(reason),
      },
      places: () =>
        Promise.resolve({
          info: {
            id: "w1",
            label: "w1",
            folder: scratch,
            machine: { kind: "local" },
          },
          machine: local,
          toolchain: local,
        }),
      hostProgram: hostProgramOn(local.id),
      hostDigest: () => appHostScript().then((script) => script.sha256),
      languageServers: () => Promise.resolve([]),
      // Every program trusted here: what is judged is `hosts.test.ts`'s.
      programsCovered: (_workspace, targets) =>
        Promise.resolve(targets.map(() => undefined)),
      whyUntrusted: () => Promise.resolve(undefined),
      waitsForTrust: () => undefined,
      serverProblems: () => undefined,
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    hosts.start();
    try {
      const page = testPage();
      hosts.attachPage("w1", page);
      await until("the UI host", () => page.stateOf("ui") === "running");
      await until(
        "the host",
        () => page.stateOf("machine+toolchain") === "running",
      );

      const ui = await page.peers.get("ui").rpc.request("host/ping", null);
      // Named while it answers: by the kill below its pid may be another's.
      const uiHost = identify(ui.pid);
      assert.deepEqual(ui.roles, ["ui"]);
      assert.equal(ui.node, `v${process.versions.node}`);
      const host = await page.peers
        .get("machine+toolchain")
        .rpc.request("host/ping", null);
      assert.deepEqual(host.roles, ["machine", "toolchain"]);
      const [status] = await hosts.workspaceStatus("w1");
      assert.deepEqual(kinds(status), ["page=answered", "ui=answered"]);
      assert.deepEqual(kinds(await hosts.uiStatus()), [
        "host:machine+toolchain=answered",
        "page=answered",
      ]);

      // The part, started by its host's `startup`.
      await until("the part's log line", async () => {
        const { lines } = await page.peers
          .get("ui")
          .rpc.request("ext/log", { name: "sample" })
          // Before main's configuration reaches the broker, it knows no "sample".
          .catch(() => ({ lines: [] }));
        return lines.some((line) =>
          line.includes(
            `activated on Electron ${process.versions.electron}, ELECTRON_RUN_AS_NODE unset, permission true, api 5`,
          ),
        );
      });

      // A ui part, activated by the page's event, in the runner.
      await uiPartThroughUiHost(page);

      // The UI host dies: it is started again, and with it the Workspace's
      // host (a link's ports are fixed) and the page's ends.
      const before = page.peers.get("machine+toolchain").generation;
      assert.ok(
        signalProcess(uiHost, "SIGKILL"),
        "the UI host was gone before its kill",
      );
      await until(
        "a new UI host",
        async () =>
          page.stateOf("ui") === "running" &&
          (await page.peers
            .get("ui")
            .rpc.request("host/ping", null)
            .then(
              (again) => again.pid !== ui.pid,
              () => false,
            )),
      );
      await until(
        "the host made again",
        () =>
          page.peers.get("machine+toolchain").generation > before &&
          page.stateOf("machine+toolchain") === "running",
      );
      assert.deepEqual(kinds(await hosts.uiStatus()), [
        "host:machine+toolchain=answered",
        "page=answered",
      ]);
      // The ui part in the runner, through the UI host made again.
      await uiPartThroughUiHost(page);
    } finally {
      hosts.dispose();
      meshRunner.dispose();
    }
  });

  await test("a ui part's server in the real UI host, on Electron as Node by ${node}, fed by two Workspaces' pages; the page that wants its trace hears it, redacted", async () => {
    await buildExtensionHost(HOST_DIRECTORY);
    const local = new LocalRuntime();
    const record = join(scratch, "ghost.jsonl");
    const fake = new URL(
      "../../src/extensionHost/lsp/fixtures/fakeServer.mjs",
      import.meta.url,
    ).pathname;
    const folders = { w1: join(scratch, "one"), w2: "/home/someone/on-ssh" };
    const judged = [];
    mkdirSync(folders.w1, { recursive: true });
    const hosts = new ExtensionHosts({
      channel: electronChannel,
      launchUiHost: electronUiHost,
      agents: () => "",
      extensions: {
        config: () => ({
          extensions: [
            {
              repository: "me/ghost",
              manifest: {
                name: "ghost",
                title: "Ghost",
                version: "1.0.0",
                apiVersion: 5,
                activation: [],
                parts: {
                  ui: {
                    main: "dist/ui.js",
                    capabilities: [],
                    servers: [
                      {
                        id: "ghost",
                        command: ["${node}", fake, record],
                        languages: ["*"],
                        // Secrets the trace must not keep (its redaction rule).
                        initializationOptions: {
                          apiKey: "s3cret-api-key",
                          proxy: "https://me:pw-in-url@proxy:8080",
                        },
                        settings: {},
                      },
                    ],
                  },
                },
                secrets: [],
                settings: {},
              },
              tag: "v1",
              approved: { ui: [] },
              grants: [],
              directory: scratch,
            },
          ],
        }),
        deliver: () => Promise.reject(new Error("not delivered here")),
        runUi: () => Promise.reject(new Error("no ui part runs here")),
        uiHostGone: () => undefined,
      },
      places: (workspace) =>
        Promise.resolve({
          info: {
            id: workspace,
            label: workspace,
            folder: folders[workspace],
            machine: { kind: "local" },
          },
          machine: local,
          toolchain: local,
        }),
      hostProgram: hostProgramOn(local.id),
      hostDigest: () => appHostScript().then((script) => script.sha256),
      uiNode: () => local.nodeProgram(),
      languageServers: () => Promise.resolve([]),
      // What the UI host's spawn asks, judged for real: `${node}` is
      // DevHub's own (delivered), the extension's file and the record are
      // the person's, judged in full; anything else is refused.
      programsCovered: (workspace, targets, where, delivered = []) => {
        judged.push({ workspace, targets, where, delivered });
        return Promise.resolve(
          targets.map((target, at) => {
            const own = delivered[at] === true;
            if (target === process.execPath)
              return own ? undefined : "DevHub's Node not marked its own";
            if (target === fake || target === record)
              return own ? "the person's word marked DevHub's own" : undefined;
            return `${target} is no word of the ghost server`;
          }),
        );
      },
      whyUntrusted: () => Promise.resolve(undefined),
      waitsForTrust: () => undefined,
      serverProblems: () => undefined,
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    hosts.start();
    /** A page that hears what its UI host end says, and complains of nothing. */
    const ghostPage = (trace = false) => {
      const page = testPage();
      page.heard = [];
      page.deliver = (end, port) => {
        if (end.peer.kind !== "ui") return;
        const rpc = new RpcPeer(channelOfPort(port), {
          name: "ui",
          anomaly: () => undefined,
        });
        // The trace's level first, as `PageHosts.connect` sends it.
        if (trace) rpc.notify("lsp/trace/level", { on: true, full: [] });
        for (const method of [
          "lsp/serversChanged",
          "lsp/provides",
          "lsp/message",
          "lsp/trace/entries",
        ])
          rpc.on(method, (params) => page.heard.push({ method, params }));
        page.peers.set("ui", { generation: end.generation, rpc });
      };
      return page;
    };
    const read = () =>
      (existsSync(record) ? readFileSync(record, "utf8") : "")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line));
    try {
      hosts.sync(["w1", "w2"], new Set(["w1", "w2"]));
      const one = ghostPage(true);
      const two = ghostPage();
      hosts.attachPage("w1", one);
      hosts.attachPage("w2", two);
      await until(
        "both pages' UI host ends",
        () => one.peers.has("ui") && two.peers.has("ui"),
      );
      const { servers } = await one.peers
        .get("ui")
        .rpc.request("lsp/servers", null, 30_000);
      assert.deepEqual(servers, [
        { name: "ghost", languages: ["*"], from: "me/ghost", state: "idle" },
      ]);
      const open = (page, path) =>
        page.peers.get("ui").rpc.notify("doc/open", {
          doc: 1,
          file: { on: "machine", path },
          language: "python",
          version: 1,
          text: "x = 1\n",
          eol: "\n",
        });
      open(one, join(folders.w1, "a.py"));
      await until("the server running", () =>
        one.heard.some(
          (h) => h.method === "lsp/provides" && h.params.servers.length > 0,
        ),
      );
      open(two, "/home/someone/on-ssh/b.py");
      await until(
        "both documents opened in one server",
        () =>
          read().filter((m) => m.method === "textDocument/didOpen").length ===
          2,
      );
      const messages = read().filter((m) => m.method !== undefined);
      assert.equal(messages.filter((m) => m.method === "initialize").length, 1);
      assert.deepEqual(
        messages
          .filter((m) => m.method === "textDocument/didOpen")
          .map((m) => m.params.textDocument.uri),
        [
          `file://${join(folders.w1, "a.py")}`,
          "file:///home/someone/on-ssh/b.py",
        ],
      );
      // Its workspace folder is the first Workspace's; the fake server does
      // not take changes, so the second is its next start's.
      assert.deepEqual(
        messages.find((m) => m.method === "initialize").params.workspaceFolders,
        [{ uri: `file://${folders.w1}`, name: "one" }],
      );
      const { instances } = await two.peers
        .get("ui")
        .rpc.request("lsp/info", null, 30_000);
      assert.equal(instances.length, 1);
      assert.equal(instances[0].command[0], process.execPath);
      // The trace: the page that wants it hears the conversation from the
      // server's start, paired and summarized, with its secrets redacted;
      // the page that does not hears nothing of it.
      const traced = () =>
        one.heard
          .filter((h) => h.method === "lsp/trace/entries")
          .flatMap((h) => h.params.streams)
          .filter((stream) => stream.server === "ghost")
          .flatMap((stream) => stream.entries);
      await until(
        "both didOpens in the trace",
        () =>
          traced().filter((e) => e.method === "textDocument/didOpen").length ===
          2,
      );
      const entries = traced();
      const asked = entries.find(
        (e) => e.kind === "request" && e.method === "initialize",
      );
      assert.equal(asked.dir, "out");
      const answer = entries.find((e) => e.answers === asked.seq);
      assert.equal(answer.kind, "response");
      assert.equal(answer.dir, "in");
      assert.equal(typeof answer.elapsedMs, "number");
      assert.deepEqual(asked.payload.initializationOptions, {
        apiKey: "[redacted]",
        proxy: "https://[redacted]@proxy:8080",
      });
      assert.match(
        entries.find((e) => e.method === "textDocument/didOpen").summary,
        /^a\.py v1 python, 6 chars, fnv1a [0-9a-f]+$/u,
      );
      const said = JSON.stringify(entries);
      assert.doesNotMatch(said, /s3cret-api-key|pw-in-url/u);
      assert.ok(
        entries.some(
          (e) =>
            e.kind === "system" &&
            e.source === "devhub" &&
            /started/u.test(e.text ?? ""),
        ),
        "the process's start is in the trace",
      );
      assert.equal(
        two.heard.filter((h) => h.method === "lsp/trace/entries").length,
        0,
      );
      // What the record holds is what a page reads, the same redacted.
      const { streams: kept } = await two.peers
        .get("ui")
        .rpc.request("lsp/trace/read", null, 30_000);
      assert.doesNotMatch(JSON.stringify(kept), /s3cret-api-key|pw-in-url/u);
      assert.ok(
        kept
          .find((stream) => stream.server === "ghost")
          .entries.some((e) => e.seq === asked.seq),
      );
      // Its spawn was judged, as the UI host runs it, with no folder.
      assert.deepEqual(
        judged.filter((one) => one.targets[0] === process.execPath),
        [
          {
            workspace: undefined,
            targets: [process.execPath, fake, record],
            where: "machine",
            delivered: [true, false, false],
          },
        ],
      );
    } finally {
      hosts.dispose();
    }
  });

  await test("LSP info: the real Workspace host says how each server stands for a document, and why: no program on PATH, no root, a folder not trusted; and the refused settings beside them", async () => {
    await buildExtensionHost(HOST_DIRECTORY);
    const local = new LocalRuntime();
    const fake = new URL(
      "../../src/extensionHost/lsp/fixtures/fakeServer.mjs",
      import.meta.url,
    ).pathname;
    const folder = join(scratch, "standing");
    mkdirSync(folder, { recursive: true });
    const untrusted = join(scratch, "untrusted.jsonl");
    const server = (name, extra) => ({
      name,
      source: { kind: "settings" },
      languages: ["go"],
      rootMarkers: [],
      rootRequired: false,
      disable: [],
      settings: {},
      initOptions: {},
      env: { ELECTRON_RUN_AS_NODE: "1" },
      ...extra,
    });
    let folderUntrusted;
    const waits = [];
    const refusal =
      "settings.toml: editor.language_servers.gopls.root_markers は拒否されました（3 行目、1 列目）: invalid_type。DevHub は最後に受け付けた設定で動作し続けています。";
    const hosts = new ExtensionHosts({
      channel: electronChannel,
      launchUiHost: electronUiHost,
      agents: () => "",
      extensions: {
        config: () => ({ extensions: [] }),
        deliver: () => Promise.reject(new Error("not delivered here")),
        runUi: () => Promise.reject(new Error("no ui part runs here")),
        uiHostGone: () => undefined,
      },
      places: (workspace) =>
        Promise.resolve({
          info: {
            id: workspace,
            label: workspace,
            folder,
            machine: { kind: "local" },
          },
          machine: local,
          toolchain: local,
        }),
      hostProgram: hostProgramOn(local.id),
      hostDigest: () => appHostScript().then((script) => script.sha256),
      uiNode: () => local.nodeProgram(),
      languageServers: (_workspace, roles) =>
        Promise.resolve(
          roles.includes("toolchain")
            ? [
                server("missing", { command: ["no-such-language-server-xyz"] }),
                server("rooted", {
                  command: [
                    process.execPath,
                    fake,
                    join(scratch, "rooted.jsonl"),
                  ],
                  rootMarkers: ["go.mod"],
                  rootRequired: true,
                }),
                server("untrusted", {
                  command: [process.execPath, fake, untrusted],
                }),
              ]
            : [],
        ),
      settingsRefusal: () => refusal,
      // The untrusted server's words are in another folder, which is not trusted.
      programsCovered: (_workspace, targets) =>
        Promise.resolve(
          targets.map((target) =>
            target === untrusted
              ? `${folder} is not trusted: DevHub runs no program of it until it is`
              : undefined,
          ),
        ),
      whyUntrusted: () =>
        Promise.resolve(
          folderUntrusted === undefined
            ? undefined
            : { reason: folderUntrusted },
        ),
      waitsForTrust: (_workspace, { servers }) => waits.push(...servers),
      serverProblems: () => undefined,
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    hosts.start();
    const page = testPage();
    const heard = [];
    const deliver = page.deliver;
    page.deliver = (end, port) => {
      if (end.peer.kind === "ui") {
        deliver(end, port);
        return;
      }
      const rpc = new RpcPeer(channelOfPort(port), {
        name: "host",
        anomaly: () => undefined,
      });
      rpc.on("lsp/standing", (params) => heard.push(params));
      page.peers.set(end.peer.roles.join("+"), {
        generation: end.generation,
        rpc,
      });
    };
    try {
      hosts.sync(["w1"], new Set(["w1"]));
      hosts.attachPage("w1", page);
      await until("the Workspace's host end", () =>
        page.peers.has("machine+toolchain"),
      );
      const host = page.peers.get("machine+toolchain").rpc;
      const { servers, problems } = await host.request(
        "lsp/servers",
        null,
        30_000,
      );
      assert.deepEqual(
        servers.map((one) => one.name),
        ["missing", "rooted", "untrusted"],
      );
      assert.deepEqual(problems, [refusal]);
      host.notify("doc/open", {
        doc: 1,
        file: { on: "machine", path: join(folder, "main.go") },
        language: "go",
        version: 1,
        text: "package main\n",
        eol: "\n",
      });
      const now = () =>
        new Map(
          (heard.filter((one) => one.doc === 1).at(-1)?.servers ?? []).map(
            (one) => [one.name, one],
          ),
        );
      await until(
        "every server's standing settled",
        () =>
          now().get("missing")?.state === "failed" &&
          now().get("untrusted")?.state === "failed",
      );
      const stood = now();
      assert.match(
        stood.get("missing").reason,
        /no-such-language-server-xyz が PATH にありません（探した場所: /u,
      );
      assert.deepEqual(stood.get("rooted"), {
        name: "rooted",
        state: "none",
        reason: `root_required: go.mod のどれも ${folder} とその上のフォルダにありません`,
      });
      assert.match(stood.get("untrusted").reason, /is not trusted/u);
      // Nothing was spawned for the untrusted server.
      assert.equal(existsSync(untrusted), false);
      // The Workspace's folder not trusted: no server of it runs, or is
      // looked for, and each that would serve the document says it waits.
      folderUntrusted = "フォルダを信頼していないため";
      await hosts.trustChanged();
      await until("the servers wait", () =>
        ["missing", "untrusted"].every(
          (name) => now().get(name)?.state === "untrusted",
        ),
      );
      assert.equal(now().get("missing").reason, folderUntrusted);
      assert.equal(now().get("rooted").state, "none");
      await until("main is told which", () =>
        ["missing", "untrusted"].every((name) => waits.includes(name)),
      );
      // Trusted: each starts for the open document by itself.
      folderUntrusted = undefined;
      await hosts.trustChanged();
      await until(
        "the servers are started",
        () => now().get("missing")?.state === "failed",
      );
    } finally {
      hosts.dispose();
    }
  });

  await test("a page page's ui part draws a side-by-side diffView with the Editor's Monaco, in its theme", async () => {
    const review = join(scratch, "review-extension");
    mkdirSync(join(review, "dist"), { recursive: true });
    writeFileSync(
      join(review, "dist", "ui.js"),
      `export function activate(ctx) {
  ctx.pages.onOpen((page) => {
    page.render([{
      type: "split",
      direction: "vertical",
      panes: [
        {
          type: "codeView",
          id: "code",
          language: "typescript",
          source: { text: "one\\ntwo\\nthree\\nfour\\n" },
          lines: { from: 2, to: 4 },
          marks: [{ line: 3, glyph: "\u2022" }],
        },
        {
          type: "diffView",
          id: "file",
          layout: "sideBySide",
          language: "typescript",
          old: { text: "const a = 1;\\nconst b = 2;\\nconst c = 3;\\n" },
          new: { text: "const a = 1;\\nconst b = 20;\\nconst c = 3;\\nconst d = 4;\\n" },
          marks: [{ line: 2, side: "new", glyph: "\u2022", tone: "accent" }],
          threads: [{ id: "t1", line: 2, side: "new", comments: [{ author: "me", markdown: "Why **20**?" }] }],
          composer: {
            id: "c1", line: 4, side: "new", value: "", placeholder: "Comment",
            change: "draft", submit: { name: "send", label: "Send" }, cancel: { name: "drop", label: "Cancel" },
          },
        },
      ],
    }]);
  });
}
`,
    );
    const reviewConfig = {
      repository: "me/review",
      manifest: {
        name: "review",
        title: "Review",
        version: "1.0.0",
        apiVersion: 5,
        activation: [],
        page: { title: "Review" },
        parts: {
          ui: { main: "dist/ui.js", capabilities: ["page"], servers: [] },
        },
        secrets: [],
        settings: {},
      },
      tag: "v1",
      approved: { ui: ["page"] },
      grants: [],
      directory: review,
    };
    const theme = editorTheme(
      DEVHUB_THEMES.find((one) => one.name === "DevHub Dark"),
    );
    const sideRunner = new UiRunner({
      open: () => electronRunnerPage(runnerDirectory),
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    const local = new LocalRuntime();
    const hosts = new ExtensionHosts({
      channel: electronChannel,
      launchUiHost: electronUiHost,
      agents: () => "",
      extensions: {
        config: () => ({ extensions: [reviewConfig] }),
        deliver: () => Promise.resolve(review),
        runUi: async (_repository, port) =>
          sideRunner.run(await uiPartStart(reviewConfig), port),
        uiHostGone: (reason) => sideRunner.endAll(reason),
      },
      places: () =>
        Promise.resolve({
          info: {
            id: "w1",
            label: "w1",
            folder: scratch,
            machine: { kind: "local" },
          },
          machine: local,
          toolchain: local,
        }),
      hostProgram: hostProgramOn(local.id),
      hostDigest: () => appHostScript().then((script) => script.sha256),
      languageServers: () => Promise.resolve([]),
      // Every program trusted here: what is judged is `hosts.test.ts`'s.
      programsCovered: (_workspace, targets) =>
        Promise.resolve(targets.map(() => undefined)),
      whyUntrusted: () => Promise.resolve(undefined),
      waitsForTrust: () => undefined,
      serverProblems: () => undefined,
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    hosts.start();
    const failures = [];
    const copied = [];
    ipcMain.handle("side-test:clipboard", (_event, text) => {
      copied.push(text);
    });
    registerShellPageProtocol(
      new URL("../../page-host-page/", OUT).pathname,
      () => undefined,
    );
    ipcMain.on("side-test:channels", (event) => {
      event.returnValue = {
        channels: channelsOf(
          EDITORS_CALLS,
          PAGE_HOST_HOST_CALLS,
          WEB_FRAME_CALLS,
        ),
        port: EXTENSION_HOST_PORT_CHANNEL,
        portMessage: EXTENSION_HOST_PORT_MESSAGE,
      };
    });
    ipcMain.on("side-test:failure", (_event, error) => failures.push(error));
    ipcMain.on(EDITORS_CALLS.onEditorTheme.channel, (event) => {
      event.sender.send(EDITORS_CALLS.onEditorTheme.channel, {
        theme,
        fontFamily: "monospace",
        fontSize: 13,
      });
    });
    const win = new BrowserWindow({
      width: 1000,
      height: 700,
      show: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: new URL("page-host-preload.cjs", import.meta.url).pathname,
      },
    });
    // The area's instance in the window (`RegionInstance`): one, for w1.
    installExtensionHostIpc(hosts, ipcMain, regionsIn(win));
    win.webContents.on("console-message", (event) => {
      if (event.level === "error") failures.push(event.message);
    });
    const page = (js) => win.webContents.executeJavaScript(js);
    try {
      await win.loadURL(
        `${SHELL_ORIGIN}/test/extensionHost/page.html?page=me/review&title=Review`,
      );
      await until(
        "the diff editor and its thread",
        () =>
          page(
            `document.querySelectorAll(".page-host-page [data-layout='sideBySide'] .monaco-editor").length >= 2 && !!document.querySelector("[data-thread='t1']")`,
          ),
        40_000,
      ).catch(async (error) => {
        // What the tab shows instead says why.
        throw new Error(
          `${String(error)}: ${await page("document.body.innerText")} ${failures.join(" ")}`,
        );
      });
      const sameColor = (selector, hex) =>
        page(`(() => {
          const probe = document.createElement("div");
          probe.style.background = ${JSON.stringify(hex)};
          document.body.append(probe);
          const want = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const node = document.querySelector(${JSON.stringify(selector)});
          if (node === null) return "none: " + ${JSON.stringify(selector)};
          const got = getComputedStyle(node).backgroundColor;
          return got === want ? true : got + " != " + want;
        })()`);
      for (const view of ["[data-view='code']", "[data-layout='sideBySide']"]) {
        assert.equal(
          await sameColor(
            `.page-host-page ${view} .monaco-editor-background`,
            theme.monaco.colors["editor.background"],
          ),
          true,
        );
      }
      // The code's numbers from its range's first line, its mark in its column.
      assert.deepEqual(
        await page(
          `[...document.querySelectorAll("[data-view='code'] .line-numbers")].map((n) => n.textContent.trim()).sort()`,
        ),
        ["2", "3", "4"],
      );
      assert.equal(
        await page(
          `document.querySelectorAll("[data-view='code'] .devhub-view-mark").length`,
        ),
        1,
      );
      await until("the diff computed", () =>
        page(`!!document.querySelector(".page-host-page .line-insert")`),
      );
      assert.equal(
        await sameColor(
          ".page-host-page .modified-in-monaco-diff-editor .line-insert",
          theme.monaco.colors["diffEditor.insertedLineBackground"],
        ),
        true,
      );
      // The thread in the new side, in the UI font; the mark in its column.
      assert.equal(
        await page(
          `!!document.querySelector(".modified-in-monaco-diff-editor [data-thread='t1']") && !!document.querySelector(".modified-in-monaco-diff-editor .devhub-view-mark")`,
        ),
        true,
      );
      assert.equal(
        await page(
          `getComputedStyle(document.querySelector("[data-thread='t1']")).fontFamily !== getComputedStyle(document.querySelector(".page-host-page .view-line")).fontFamily`,
        ),
        true,
      );
      // The sides stay aligned under the thread's zone: old line 3 and new
      // line 3 at one height.
      const topOf = (side, line) =>
        page(
          `[...document.querySelectorAll(".${side}-in-monaco-diff-editor .line-numbers")].find((n) => n.textContent.trim() === "${line}")?.getBoundingClientRect().top`,
        );
      const oldTop = await topOf("original", 3);
      assert.equal(typeof oldTop, "number");
      assert.equal(oldTop, await topOf("modified", 3));
      // The composer in the new side, given the keys as it came.
      await until("the composer focused", () =>
        page(
          `!!document.querySelector(".modified-in-monaco-diff-editor [data-composer='c1']") && document.activeElement?.classList.contains("devhub-view-composer-input")`,
        ),
      );
      // A drag over the code's first two lines, then Cmd+C: the keys are the
      // page's (taken before Monaco), the text the bridge's, no number in it.
      const at = await page(`(() => {
        const lines = document.querySelector("[data-view='code'] .view-lines").getBoundingClientRect();
        const row = document.querySelector("[data-view='code'] .view-line").getBoundingClientRect().height;
        return { x: lines.left + 1, y: lines.top + row / 2, right: lines.left + 300, row };
      })()`);
      const mouse = (type, x, y, modifiers = []) =>
        win.webContents.sendInputEvent({
          type,
          x: Math.round(x),
          y: Math.round(y),
          button: "left",
          clickCount: 1,
          modifiers,
        });
      mouse("mouseDown", at.x, at.y);
      await new Promise((resolve) => setTimeout(resolve, 50));
      mouse("mouseMove", at.x + 40, at.y, ["leftButtonDown"]);
      mouse("mouseMove", at.right, at.y + at.row, ["leftButtonDown"]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      mouse("mouseUp", at.right, at.y + at.row);
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The Mac's <D-c>; off it the copy has no chord (Control's `c` is
      // Vim's), and a yank is the view's copy (`viewKeys.ts`).
      if (process.platform === "darwin") {
        win.webContents.sendInputEvent({
          type: "keyDown",
          keyCode: "c",
          modifiers: ["meta"],
        });
        win.webContents.sendInputEvent({
          type: "keyUp",
          keyCode: "c",
          modifiers: ["meta"],
        });
      } else {
        win.webContents.sendInputEvent({ type: "keyDown", keyCode: "y" });
        win.webContents.sendInputEvent({ type: "char", keyCode: "y" });
        win.webContents.sendInputEvent({ type: "keyUp", keyCode: "y" });
      }
      await until("copied", () => copied.length > 0, 5_000);
      assert.deepEqual(copied, ["two\nthree"]);
      assert.deepEqual(failures, []);
    } finally {
      win.destroy();
      hosts.dispose();
      sideRunner.dispose();
    }
  });

  await test("a machine part's served directory in a page page's web frame: keys in and out, no network", async () => {
    let reached = 0;
    const server = createServer((_request, response) => {
      reached += 1;
      response.end("reached");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const folder = join(scratch, "frame-folder");
    mkdirSync(join(folder, "vis"), { recursive: true });
    writeFileSync(join(folder, "secret.txt"), "not served");
    writeFileSync(
      join(folder, "vis", "index.html"),
      `<!doctype html><html><body><p>visualizer</p><script src="app.js"></script></body></html>`,
    );
    writeFileSync(join(folder, "vis", "data.bin"), Buffer.alloc(1000, 7));
    writeFileSync(join(folder, "vis", "add.wasm"), Buffer.from(WASM, "base64"));
    writeFileSync(
      join(folder, "vis", "app.js"),
      `const net = "http://127.0.0.1:${port}";
let typed = [];
const outcome = (promise) => promise.then((r) => "status " + r.status, () => "refused");
window.addEventListener("keydown", (event) => {
  typed.push(event.key);
  devhub.post({ typed });
});
// What the frame handles itself is its own (\`preventDefault\`); what it
// does not, thrown in its listener or rejected, DevHub says over the frame.
window.addEventListener("error", (event) => {
  if (event.error?.message === "handled by the frame") event.preventDefault();
});
devhub.onMessage((message) => {
  devhub.post({ got: message });
  if (message?.seed !== 7) return;
  setTimeout(() => { throw new Error("handled by the frame"); }, 0);
  setTimeout(() => { Promise.reject(new Error("rejected by the frame")); }, 0);
  throw new Error("drawn wrong by the frame");
});
window.addEventListener("load", async () => {
  let parentDocument;
  try { parentDocument = typeof parent.document; } catch { parentDocument = "refused"; }
  const img = new Image();
  img.src = net + "/image";
  if (navigator.sendBeacon) navigator.sendBeacon(net + "/beacon", "x");
  devhub.post({
    hello: true,
    accent: getComputedStyle(document.documentElement).getPropertyValue("--dh-accent").trim(),
    devhub: Object.keys(devhub).sort(),
    parentDocument,
    rtc: typeof RTCPeerConnection,
    wasm: await WebAssembly.instantiateStreaming(fetch("add.wasm")).then((m) => m.instance.exports.add(2, 3), (e) => String(e)),
    own: await fetch("data.bin").then((r) => r.arrayBuffer()).then((b) => b.byteLength, (e) => String(e)),
    parts: await fetch("/.devhub/parts.css").then((r) => r.headers.get("content-type"), (e) => String(e)),
    noPart: await outcome(fetch("/.devhub/nothing.css")),
    outside: await outcome(fetch("../secret.txt")),
    otherFrame: await outcome(fetch("devhub-frame://00000000-0000-0000-0000-000000000000/index.html")),
    network: await outcome(fetch(net + "/fetch")),
  });
  setTimeout(() => { location.href = net + "/navigation"; }, 200);
});
`,
    );
    const vis = join(scratch, "vis-extension");
    mkdirSync(join(vis, "dist"), { recursive: true });
    writeFileSync(
      join(vis, "dist", "machine.js"),
      `exports.activate = (ctx) => {
  ctx.handle("serve", () => ctx.frames.serve("vis"));
};
`,
    );
    writeFileSync(
      join(vis, "dist", "ui.js"),
      `export function activate(ctx) {
  ctx.pages.onOpen(async (page) => {
    const source = await ctx.part("machine").call("serve");
    const frame = page.frame("vis");
    frame.onMessage((message) => {
      ctx.log.info("frame said " + JSON.stringify(message));
      if (message && message.hello) frame.post({ seed: 7 });
    });
    page.render([{ type: "frame", id: "vis", source }]);
  });
}
`,
    );
    const visConfig = {
      repository: "me/vis",
      manifest: {
        name: "vis",
        title: "Visualizer",
        version: "1.0.0",
        apiVersion: 5,
        activation: [],
        page: { title: "Visualizer" },
        parts: {
          ui: { main: "dist/ui.js", capabilities: ["page"], servers: [] },
          machine: {
            main: "dist/machine.js",
            capabilities: [],
            node: {
              fs: { read: ["${root}/vis"], write: [] },
              exec: [],
              worker: false,
              net: false,
            },
            servers: [],
          },
        },
        secrets: [],
        settings: {},
      },
      tag: "v1",
      approved: { ui: ["page"], machine: [] },
      grants: [],
      directory: vis,
    };
    const visRunner = new UiRunner({
      open: () => electronRunnerPage(runnerDirectory),
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    const local = new LocalRuntime();
    // The Workspace's host does not start until it is let.
    let starts = false;
    const program = hostProgramOn(local.id);
    const hosts = new ExtensionHosts({
      channel: electronChannel,
      launchUiHost: electronUiHost,
      agents: () => "",
      extensions: {
        config: () => ({ extensions: [visConfig] }),
        deliver: () => Promise.resolve(vis),
        runUi: async (_repository, port) =>
          visRunner.run(await uiPartStart(visConfig), port),
        uiHostGone: (reason) => visRunner.endAll(reason),
      },
      places: () =>
        Promise.resolve({
          info: {
            id: "w1",
            label: "w1",
            folder,
            machine: { kind: "local" },
          },
          machine: local,
          toolchain: local,
        }),
      hostProgram: (place) =>
        starts
          ? program(place)
          : Promise.reject(new Error("the host is held back")),
      hostDigest: () => appHostScript().then((script) => script.sha256),
      languageServers: () => Promise.resolve([]),
      // Every program trusted here: what is judged is `hosts.test.ts`'s.
      programsCovered: (_workspace, targets) =>
        Promise.resolve(targets.map(() => undefined)),
      whyUntrusted: () => Promise.resolve(undefined),
      waitsForTrust: () => undefined,
      serverProblems: () => undefined,
      now: () => Date.now(),
      log: (line) => console.log(`# ${line}`),
    });
    hosts.start();
    // The code view test's main is replaced by this one's.
    for (const channel of [
      PAGE_HOST_HOST_CALLS.startPageHostPages.channel,
      EDITOR_HOST_CALLS.startExtensionHosts.channel,
      "side-test:failure",
    ]) {
      ipcMain.removeAllListeners(channel);
    }
    const failures = [];
    ipcMain.on("side-test:failure", (_event, error) => failures.push(error));
    await buildFrameParts(fileURLToPath(new URL("frame-parts", OUT)));
    installWebFrames();
    // The Workspace's host, as its Editor page would start it.
    const editor = testPage();
    hosts.attachPage("w1", editor);
    const win = new BrowserWindow({
      width: 1000,
      height: 700,
      show: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: new URL("page-host-preload.cjs", import.meta.url).pathname,
      },
    });
    // The area's instance in the window (`RegionInstance`): one, for w1.
    installExtensionHostIpc(hosts, ipcMain, regionsIn(win));
    // DevHub's pages' own guard: a frame loads its registered token alone.
    sendLinksToTheBrowser(win.webContents);
    win.webContents.on("console-message", (event) => {
      if (event.level === "error") failures.push(event.message);
    });
    const page = (js) => win.webContents.executeJavaScript(js);
    const said = async () => {
      const ui = editor.peers.get("ui")?.rpc;
      if (ui === undefined) return [];
      const { lines } = await ui
        .request("ext/log", { name: "vis" })
        .catch(() => ({ lines: [] }));
      return lines
        .filter((line) => line.includes("frame said "))
        .map((line) =>
          JSON.parse(line.slice(line.indexOf("frame said ") + 11)),
        );
    };
    // Keys as the keyboard gives them: through DevTools' input, which goes
    // to the focused frame's widget (a web frame is a frame of its own
    // process; `sendInputEvent` reaches the page's main frame alone).
    win.webContents.debugger.attach("1.3");
    const KEYS = {
      Return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
      Escape: { key: "Escape", code: "Escape", keyCode: 27 },
    };
    const key = async (name, modifiers = []) => {
      const known = KEYS[name] ?? {
        key: name,
        code: `Key${name.toUpperCase()}`,
        keyCode: name.toUpperCase().charCodeAt(0),
        ...(modifiers.length === 0 ? { text: name } : {}),
      };
      const flags = modifiers.includes("control") ? 2 : 0;
      const event = {
        key: known.key,
        code: known.code,
        windowsVirtualKeyCode: known.keyCode,
        modifiers: flags,
      };
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: known.text === undefined ? "rawKeyDown" : "keyDown",
        ...event,
        ...(known.text === undefined ? {} : { text: known.text }),
      });
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyUp",
        ...event,
      });
    };
    const lastTyped = async () =>
      (await said()).filter((m) => m.typed !== undefined).at(-1)?.typed ?? [];
    try {
      await win.loadURL(
        `${SHELL_ORIGIN}/test/extensionHost/page.html?page=me/vis&title=Visualizer`,
      );
      // Its machine part has no host: the page says why, and its 再試行
      // opens it once there can be one.
      await until("the page saying why it did not open", async () => {
        const text = await page("document.body.innerText");
        return (
          text.includes("Visualizer を開けませんでした") &&
          text.includes("machine+toolchain ホストを起動できませんでした")
        );
      });
      starts = true;
      await page(
        `[...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "再試行").click()`,
      );
      const hello = await until(
        "the frame's first message",
        async () => (await said()).find((m) => m.hello),
        40_000,
      ).catch(async (error) => {
        throw new Error(
          `${String(error)}: ${await page("document.body.innerText")} ${failures.join(" ")}`,
        );
      });
      assert.deepEqual(hello, {
        hello: true,
        accent: "#3399ff",
        devhub: ["onMessage", "post"],
        parentDocument: "refused",
        rtc: "undefined",
        wasm: 5,
        own: 1000,
        parts: "text/css; charset=utf-8",
        noPart: "status 404",
        outside: "status 404",
        otherFrame: "refused",
        network: "refused",
      });
      // The part's `frame.post`, answered by the frame.
      await until("the seed back", async () =>
        (await said()).some((m) => m.got?.seed === 7),
      );
      // What the frame threw and did not handle is said as the page's
      // notice, in its own words and with its stack, not as "Script
      // error."; what it handled is not.
      const notice = `[data-page-notice^="frame-thrown:"]`;
      const thrown = () =>
        page(
          `document.querySelector('${notice} .toast-detail')?.textContent ?? null`,
        );
      const shown = await until(
        "the frame's errors in the page's notices",
        async () => {
          const now = await thrown();
          return now !== null &&
            now.includes("drawn wrong by the frame") &&
            now.includes("rejected by the frame")
            ? now
            : undefined;
        },
        10_000,
      ).catch(async (error) => {
        throw new Error(`${String(error)}: ${JSON.stringify(await thrown())}`);
      });
      assert.equal(
        await page(
          `document.querySelector('${notice} .toast-summary')?.textContent`,
        ),
        "このフレームのスクリプトが失敗し、処理されませんでした。",
      );
      assert.match(
        shown,
        /^Error: drawn wrong by the frame\n\s+at .*devhub-frame:\/\/[0-9a-f-]+\/app\.js:\d+:\d+/u,
      );
      assert.match(
        shown,
        /\n処理されない Promise の拒否: Error: rejected by the frame\n\s+at .*app\.js:\d+:\d+/u,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await thrown(), shown);
      await page(
        `document.querySelector('${notice} button[aria-label="閉じる"]').click()`,
      );
      await until("the notice closed", async () =>
        (await thrown()) === null ? true : undefined,
      );
      // The navigation (after 200 ms) was refused: the frame is still there.
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(
        await page(
          `document.querySelector(".page-host-page iframe")?.src.startsWith("devhub-frame://")`,
        ),
        true,
      );

      // `<CR>` on the frame's region gives it the keys.
      await until("the tab has the keys", () =>
        page(`document.activeElement?.classList.contains("page-host-page")`),
      );
      await key("Return");
      await until("the frame has the keys", () =>
        page(`document.activeElement?.tagName === "IFRAME"`),
      );
      await key("a");
      await key("b");
      await until(
        "typed in the frame",
        async () => (await lastTyped()).join(",") === "a,b",
        5_000,
      ).catch(async (error) => {
        throw new Error(
          `${String(error)}: ${JSON.stringify(await said())} ${failures.join(" ")}`,
        );
      });
      // `<Esc><Esc>`: the first is the frame's, the second gives the keys back.
      await key("Escape");
      await key("Escape");
      await until("the tab has the keys again", () =>
        page(`document.activeElement?.classList.contains("page-host-page")`),
      );
      await key("c");
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(await lastTyped(), ["a", "b", "Escape"]);
      // In again: `<C-w>` is the frame's, as every key but the second
      // `<Esc>` is. It does not give the keys back.
      await key("Return");
      await until("the frame has the keys again", () =>
        page(`document.activeElement?.tagName === "IFRAME"`),
      );
      await key("d");
      await key("w", ["control"]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        await page(`document.activeElement?.tagName`),
        "IFRAME",
        "the frame keeps the keys after <C-w>",
      );
      assert.deepEqual(await lastTyped(), ["a", "b", "Escape", "d", "w"]);

      assert.equal(reached, 0, "the frame reached the network");
      assert.deepEqual(
        failures.filter(
          (one) =>
            !/Content Security Policy|ERR_|Failed to load|Not allowed to load|drawn wrong by the frame|rejected by the frame/u.test(
              one,
            ),
        ),
        [],
      );
    } finally {
      win.destroy();
      hosts.dispose();
      visRunner.dispose();
      server.close();
    }
  });

  await test("a page page's codeView and inline diffView: the theme, a thread and the composer placed, a copy without numbers, the view's keys and its / line", async () => {
    // A broker of the test's own on the Workspace's port: it opens the page,
    // hears its events and draws what the test renders.
    for (const channel of [
      PAGE_HOST_HOST_CALLS.startPageHostPages.channel,
      EDITORS_CALLS.onEditorTheme.channel,
      "side-test:failure",
    ])
      ipcMain.removeAllListeners(channel);
    for (const channel of ["side-test:clipboard", "side-test:said"])
      ipcMain.removeHandler(channel);
    // What the page tells the person: the window's notices, in the app.
    const told = [];
    ipcMain.handle("side-test:said", (_event, said) => {
      told.push(said);
    });
    const failures = [];
    ipcMain.on("side-test:failure", (_event, error) => failures.push(error));
    const copied = [];
    ipcMain.handle("side-test:clipboard", (_event, text) => {
      copied.push(text);
    });
    const theme = editorTheme(
      DEVHUB_THEMES.find((one) => one.name === "DevHub Dark"),
    );
    ipcMain.on(EDITORS_CALLS.onEditorTheme.channel, (event) => {
      event.sender.send(EDITORS_CALLS.onEditorTheme.channel, {
        theme,
        fontFamily: "monospace",
        fontSize: 13,
      });
    });
    const opened = [];
    const events = [];
    let broker;
    const win = new BrowserWindow({
      width: 1000,
      height: 700,
      show: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: new URL("page-host-preload.cjs", import.meta.url).pathname,
      },
    });
    ipcMain.on(
      PAGE_HOST_HOST_CALLS.startPageHostPages.channel,
      (_event, instance) => {
        const { port1, port2 } = new MessageChannelMain();
        broker = new RpcPeer(channelOfPort(port2), {
          name: "the page",
          anomaly: (text) => failures.push(`fake broker: ${text}`),
        });
        broker.handle("page/open", (params) => {
          opened.push(params);
          return null;
        });
        broker.on("page/event", (params) => events.push(params));
        win.webContents.postMessage(
          EXTENSION_HOST_PORT_CHANNEL,
          [instance, { generation: 1, peer: { kind: "ui" } }],
          [port1],
        );
      },
    );
    win.webContents.on("console-message", (event) => {
      if (event.level === "error") failures.push(event.message);
    });
    const page = (js) => win.webContents.executeJavaScript(js);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const key = async (keyCode, modifiers = []) => {
      win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      if ([...keyCode].length === 1 && !modifiers.some((m) => m !== "shift"))
        win.webContents.sendInputEvent({ type: "char", keyCode, modifiers });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
      await sleep(40);
    };
    const type = async (text) => {
      for (const ch of text)
        await key(ch, /[A-Z:?"]/u.test(ch) ? ["shift"] : []);
    };
    const mouse = (type, at, modifiers = []) =>
      win.webContents.sendInputEvent({
        type,
        x: Math.round(at.x),
        y: Math.round(at.y),
        button: "left",
        clickCount: 1,
        modifiers,
      });
    /** The one command line's state, as the window's document draws it. */
    const line = () =>
      page(`(() => {
        const field = document.querySelector(".devhub-command-line-layer .devhub-line-editor");
        return {
          drawn: !!document.querySelector(".devhub-editor-cmdline"),
          focused: !!field && field.contains(document.activeElement),
          count: document.querySelector(".devhub-editor-cmdline-count")?.textContent ?? null,
        };
      })()`);
    try {
      await win.loadURL(
        `${SHELL_ORIGIN}/test/extensionHost/page.html?page=me/pager&title=Pager`,
      );
      await until("opened", () => opened.length > 0, 20_000).catch(
        async (error) => {
          throw new Error(
            `${String(error)}: ${await page("document.body.innerText")} ${failures.join(" ")}`,
          );
        },
      );
      const { pageId } = opened[0];
      assert.deepEqual(opened, [{ extension: "me/pager", pageId }]);
      await until("shown", () =>
        events.some((e) => e.pageId === pageId && e.event === "show"),
      );
      const colors = theme.monaco.colors;
      broker.notify("page/render", {
        pageId,
        regions: [
          {
            type: "split",
            direction: "vertical",
            panes: [
              {
                type: "codeView",
                id: "code",
                source: { text: "one\ntwo\nthree\nfour\n" },
                language: "typescript",
                lines: { from: 2, to: 4 },
                marks: [{ line: 3, glyph: "•", tone: "accent" }],
              },
              {
                type: "diffView",
                id: "diff",
                layout: "inline",
                old: { text: "alpha\nbeta\ngamma\n" },
                new: { text: "alpha\nBETA\ngamma\ndelta\n" },
                marks: [{ line: 2, side: "new", glyph: "•" }],
                actions: [{ name: "comment", label: "Comment", key: "c" }],
                threads: [
                  {
                    id: "t1",
                    line: 2,
                    side: "old",
                    comments: [{ author: "me", markdown: "Why **beta**?" }],
                  },
                ],
                composer: {
                  id: "c1",
                  line: 4,
                  side: "new",
                  value: "",
                  placeholder: "Comment",
                  change: "draft",
                  submit: { name: "send", label: "Send" },
                  cancel: { name: "drop", label: "Cancel" },
                },
              },
            ],
          },
        ],
      });
      await until(
        "both views drawn",
        () =>
          page(
            `document.querySelectorAll(".devhub-view-editor .monaco-editor").length === 2 && !!document.querySelector("[data-thread='t1']") && !!document.querySelector(".devhub-view-composer-input")`,
          ),
        40_000,
      );
      const sameColor = (selector, hex) =>
        page(`(() => {
          const probe = document.createElement("div");
          probe.style.background = ${JSON.stringify(hex)};
          document.body.append(probe);
          const want = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const got = getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor;
          return got === want ? true : got + " != " + want;
        })()`);
      // The theme: the Editor's ground, and the diff's grounds its roles.
      assert.equal(
        await sameColor(
          "[data-view='code'] .monaco-editor-background",
          colors["editor.background"],
        ),
        true,
      );
      assert.equal(
        await sameColor(
          "[data-layout='inline'] .view-overlays .devhub-view-removed",
          colors["diffEditor.removedLineBackground"],
        ),
        true,
      );
      assert.equal(
        await sameColor(
          "[data-layout='inline'] .view-overlays .devhub-view-added",
          colors["diffEditor.insertedLineBackground"],
        ),
        true,
      );
      // The numbers: a range's from its first line; a diff's both, each side's.
      const numbers = (layout) =>
        page(
          `[...document.querySelectorAll("[data-${layout}] .line-numbers")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((n) => n.textContent.trim().replace(/\\s+/g, " "))`,
        );
      assert.deepEqual(await numbers("view='code'"), ["2", "3", "4"]);
      assert.deepEqual(await numbers("layout='inline'"), [
        "1 1",
        "2",
        "2",
        "3 3",
        "4",
      ]);
      assert.equal(
        await page(
          `document.querySelectorAll("[data-view='code'] .devhub-view-mark").length + document.querySelectorAll("[data-layout='inline'] .devhub-view-mark").length`,
        ),
        2,
      );
      // The thread under the removed line (the merged model's line 2), the
      // composer under the last, both in the UI font.
      const under = (zone, n) =>
        page(`(() => {
          const zone = document.querySelector(${JSON.stringify(zone)}).getBoundingClientRect();
          const rows = [...document.querySelectorAll("[data-layout='inline'] .line-numbers")]
            .map((n) => n.getBoundingClientRect())
            .sort((a, b) => a.top - b.top);
          return Math.abs(zone.top - rows[${String(n - 1)}].bottom) <= 8 ? true : [zone.top, rows.map((r) => r.bottom)];
        })()`);
      assert.equal(await under("[data-thread='t1']", 2), true);
      assert.equal(await under("[data-composer='c1']", 5), true);
      assert.equal(
        await page(
          `getComputedStyle(document.querySelector("[data-thread='t1']")).fontFamily === getComputedStyle(document.querySelector(".devhub-extension-page")).fontFamily && getComputedStyle(document.querySelector("[data-thread='t1']")).fontFamily !== getComputedStyle(document.querySelector("[data-layout='inline'] .view-line")).fontFamily`,
        ),
        true,
      );
      // The new composer has the keys; leaving it reports its text.
      await until("the composer focused", () =>
        page(
          `document.activeElement?.classList.contains("devhub-view-composer-input")`,
        ),
      );
      await win.webContents.insertText("looks fine");
      await key("Escape");
      await until("the draft reported", () =>
        events.some(
          (e) =>
            e.event === "action" &&
            e.name === "draft" &&
            e.item.field?.value === "looks fine",
        ),
      );
      // A drag over the diff's first two lines, then the copy: their text,
      // never the gutter's numbers.
      await key("Tab");
      const at = await page(`(() => {
        const lines = document.querySelector("[data-layout='inline'] .view-lines").getBoundingClientRect();
        const row = document.querySelector("[data-layout='inline'] .view-line").getBoundingClientRect().height;
        return { x: lines.left + 1, y: lines.top + row / 2, right: lines.left + 300, row };
      })()`);
      mouse("mouseDown", { x: at.x, y: at.y });
      await sleep(50);
      mouse("mouseMove", { x: at.x + 40, y: at.y }, ["leftButtonDown"]);
      mouse("mouseMove", { x: at.right, y: at.y + at.row }, ["leftButtonDown"]);
      await sleep(50);
      mouse("mouseUp", { x: at.right, y: at.y + at.row });
      await sleep(100);
      // The Mac's <D-c>, the selection kept; off it the copy has no
      // chord, and a yank is the view's copy (`viewKeys.ts`): `gv` gives
      // the selection back.
      if (process.platform === "darwin") await key("c", ["meta"]);
      else await type("y");
      await until("copied", () => copied.length > 0, 5_000);
      assert.deepEqual(copied, ["alpha\nbeta"]);
      if (process.platform !== "darwin") await type("gv");
      // The drag is the diff's engine's visual selection and gives the
      // diff the keys; `c` hands it over in the view's lines with both
      // numbers, and `x` says under the view that it is read-only.
      const current = () =>
        page(
          `document.querySelector(".devhub-extension-page-region[data-current]")?.dataset.type ?? ""`,
        );
      assert.equal(await current(), "diffView");
      await type("c");
      await until("the comment action", () =>
        events.some((e) => e.event === "action" && e.name === "comment"),
      );
      const comment = events.find(
        (e) => e.event === "action" && e.name === "comment",
      );
      assert.equal(comment.item.node, "diff");
      assert.deepEqual(
        {
          start: { ...comment.item.view.range.start, column: 0 },
          end: { ...comment.item.view.range.end, column: 0 },
        },
        {
          start: { line: 1, column: 0, old: 1, new: 1 },
          end: { line: 2, column: 0, old: 2 },
        },
      );
      await type("x");
      await until("read-only, said as a notice", () =>
        told.some(
          (said) =>
            said.level === "error" &&
            said.summary === "読み取り専用のため変更できません",
        ),
      );
      assert.equal(
        await page(`document.querySelector(".devhub-view-message")`),
        null,
      );
      // `/` in the view: the one command line (`CommandLine.tsx`) in the
      // window's layer, in the Editor's font, its keys, what it finds
      // counted as it is typed; <CR> moves the view's cursor there, <Esc>
      // leaves it where it was. Either gives the page its keys.
      const cursorLine = async (n) => {
        const before = events.length;
        await type("c");
        await until(`c, the ${String(n)}th`, () =>
          events
            .slice(before)
            .some((e) => e.event === "action" && e.name === "comment"),
        );
        return events
          .slice(before)
          .find((e) => e.event === "action" && e.name === "comment").item.view
          .cursor.line;
      };
      await key("Escape");
      await type("/");
      await until("the view's / line", () =>
        page(
          `!!document.querySelector(".devhub-command-line-layer > .devhub-editor-cmdline[data-kind='search'] .devhub-editor-cmdline-field .devhub-line-editor")`,
        ),
      );
      await until("the line has the keys", async () => (await line()).focused);
      assert.equal(
        await page(
          `getComputedStyle(document.querySelector(".devhub-command-line-layer .devhub-line-editor .view-lines")).fontFamily === getComputedStyle(document.querySelector("[data-layout='inline'] .view-lines")).fontFamily`,
        ),
        true,
      );
      await type("gamma");
      await until(
        "what it finds, counted as typed",
        async () => (await line()).count === "1/1",
      );
      await key("Enter");
      await until("closed", async () => !(await line()).drawn);
      // gamma is the merged model's 4th line
      assert.equal(await cursorLine(1), 4);
      await type("/");
      await until("the line again", async () => (await line()).focused);
      await type("delta");
      await until("delta found", async () => (await line()).count === "1/1");
      // <Esc> is the line's normal mode, as in the Editor's; again, it cancels.
      await key("Escape");
      await key("Escape");
      await until("cancelled", async () => !(await line()).drawn);
      assert.equal(await cursorLine(2), 4);
      assert.deepEqual(failures, []);
    } finally {
      win.destroy();
    }
  });

  console.log(failed === 0 ? "# all passed" : `# ${failed} failed`);
  app.exit(failed === 0 ? 0 : 1);
}

// Not `await app.whenReady()` at the top: Electron emits `ready` only once
// the main module has finished evaluating.
// A throw outside a test ends the run, failed: never a process left waiting.
app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
