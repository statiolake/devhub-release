// How a run acts on a DevHub it started (`app.mjs`), as a person does, and
// sees what came of it: the run itself and its checks, waiting, what the
// window's document and its other pages say (CDP), and X's keyboard and
// mouse. A test of `test/app` alone, after the build, from `apps/desktop`:
//
//   ../../scripts/with-xvfb.sh node test/app/<name>.mjs
import { until as untilTrue } from "../../src/model/waiting.testKit.ts";
import { makeSocketDir } from "../../src/model/temp.testKit.ts";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { freePort, listenOnLoopback } from "../../src/main/loopback.ts";
import { isShellDocument, startApp } from "./app.mjs";
import { appDir, makeProfile } from "./profile.mjs";
import { TERMINAL_DRAWN, DOCUMENT_DRAWN } from "./onScreen.mjs";

const indented = (text) => text.replace(/^/gmu, "  ");

/**
 * What a run that failed wrote of itself: its folder goes with the run
 * (`temp.testKit.ts`), its logs stay here, in place of the last ones of `name`.
 */
export function keepLogs(root, name) {
  const kept = join(appDir, "..", "..", ".spike", "test-local", "app", name);
  rmSync(kept, { recursive: true, force: true });
  mkdirSync(kept, { recursive: true });
  for (const file of readdirSync(root))
    if (/\.(?:log|jsonl)$/u.test(file))
      cpSync(join(root, file), join(kept, file));
  return kept;
}

/**
 * One run, in a scratch directory and on a profile of its own; the body is in
 * `try`, what it throws goes to `threw`, and `end` is in `finally`. A check
 * that fails is said, and the next is taken; with `firstEnds` each starts
 * where the one before left off, so that the first that fails ends the run.
 * `seen` says what there is to see as something fails.
 */
export async function newRun({ firstEnds = false, seen } = {}) {
  // Short: the control socket's path has to fit a socket address.
  const root = makeSocketDir();
  const paths = makeProfile(root);
  const port = await freePort();
  const apps = [];
  let failures = 0;
  let said;
  const held = (name) => {
    console.log(`ok - ${name}`);
  };
  const failed = async (name, why) => {
    failures += 1;
    console.log(`not ok - ${name}\n${indented(why)}`);
    const now = await seen?.().catch(() => undefined);
    if (now !== undefined) console.log(indented(now));
  };
  return {
    root,
    paths,
    port,
    async start(options) {
      const app = await startApp(paths, {
        port,
        logPath: join(root, "app.log"),
        ...options,
      });
      apps.push(app);
      return app;
    },
    held,
    failed,
    async check(name, body) {
      try {
        await body();
        held(name);
      } catch (error) {
        await failed(name, String(error.stack ?? error));
        if (!firstEnds) return;
        said = error;
        throw error;
      }
    },
    async threw(error) {
      if (error !== said) await failed("the run", String(error.stack ?? error));
    },
    /** Ends this process too. The run's logs are kept if anything failed. */
    end() {
      for (const app of apps) app.stop();
      if (failures > 0) {
        const kept = keepLogs(root, basename(process.argv[1], ".mjs"));
        console.log(`the run's logs: ${kept}`);
        console.log(`${String(failures)} failed`);
        process.exit(1);
      }
      process.exit(0);
    },
  };
}

export const until = (what, check, withinMs = 30_000, seen) =>
  untilTrue(what, check, withinMs, { everyMs: 250, seen });

class PageThrew extends Error {}

export async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`nothing answers at ${url}`));
  });
  let id = 0;
  const waiting = new Map();
  const listeners = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.method !== undefined) listeners.get(m.method)?.(m.params);
    const asked = waiting.get(m.id);
    if (asked === undefined) return;
    waiting.delete(m.id);
    if (m.error) asked.reject(new Error(JSON.stringify(m.error)));
    else asked.resolve(m.result);
  };
  ws.onclose = () => {
    for (const { reject } of waiting.values())
      reject(new Error("the page closed"));
    waiting.clear();
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    on: (method, listener) => listeners.set(method, listener),
    async evaluate(expression) {
      const answer = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (answer.exceptionDetails)
        throw new PageThrew(JSON.stringify(answer.exceptionDetails));
      return answer.result.value;
    },
    close: () => ws.close(),
  };
}

/** `undefined` while it cannot answer. */
export async function askTarget(target, expression) {
  let session;
  const late = new AbortController();
  try {
    session = await cdp(target.webSocketDebuggerUrl);
    // A page too busy to answer is no answer, not a run that hangs.
    return await Promise.race([
      session.evaluate(expression),
      sleep(10_000, undefined, { signal: late.signal }),
    ]);
  } catch (error) {
    if (error instanceof PageThrew) throw error;
    return undefined;
  } finally {
    late.abort();
    session?.close();
  }
}

/**
 * What `look` gives once it `is` what is waited for and the look after said
 * the same: nothing of it moves. `look` may give nothing while it does.
 */
export function atRest(what, look, is = () => true, withinMs) {
  let last;
  return until(
    what,
    async () => {
      const now = await look();
      const said = JSON.stringify(now);
      const still = said === last;
      last = said;
      return still && now !== undefined && is(now) ? now : undefined;
    },
    withinMs,
    () => `last seen: ${String(last)}`,
  );
}

export function windowOf(port) {
  const asked = async (path) =>
    (await fetch(`http://127.0.0.1:${String(port)}/json/${path}`)).json();
  const targets = () => asked("list");
  const inTarget = async (is, expression) => {
    const target = (await targets()).find(is);
    return target === undefined ? undefined : askTarget(target, expression);
  };
  const inDocument = (expression) => inTarget(isShellDocument, expression);
  const does = async (call) => {
    if ((await inDocument(`${call}.then(() => true)`)) !== true)
      throw new Error("the window's document did not answer");
  };
  return {
    targets,
    inTarget,
    inDocument,
    /** Chromium itself: its processes and targets, a trace of them all. */
    browser: async () => cdp((await asked("version")).webSocketDebuggerUrl),
    async drawn() {
      const target = await until("the window's document", async () =>
        (await targets()).find(isShellDocument),
      );
      const session = await cdp(target.webSocketDebuggerUrl);
      await until("the document drawn", () => session.evaluate(DOCUMENT_DRAWN));
      return session;
    },
    workspaceNamed: (name) =>
      until(`${name}'s row`, () =>
        inDocument(`[...document.querySelectorAll(".sidebar-context-button[data-workspace-id]")]
          .find((b) => b.textContent.trim() === ${JSON.stringify(name)})?.dataset.workspaceId`),
      ),
    paneAct: (workspace, words) =>
      does(
        `window.devhub.paneAct(${JSON.stringify(workspace)}, ${JSON.stringify(words)})`,
      ),
    /**
     * As a link clicked in a page of the Workspace: one with no Workspace of
     * its own goes to Scratch (`linkRoute.ts`).
     */
    openLink: (url, workspace) =>
      does(
        `window.devhub.openLink(${JSON.stringify(url)}, ${JSON.stringify({ page: workspace })})`,
      ),
  };
}

/** A session on the document, once the terminal's first picture is drawn. */
export async function firstTerminal(app, folder) {
  app.cli([folder], folder);
  app.newTab(folder);
  const { inDocument, drawn } = windowOf(app.port);
  await until(
    "the Workspace's terminal",
    () => inDocument(TERMINAL_DRAWN),
    60_000,
    () =>
      inDocument(
        "JSON.stringify({ grids: document.querySelector('.control-grids')?.outerHTML.slice(0, 300), visibility: document.visibilityState, text: document.body.innerText.slice(0, 200) })",
      ),
  );
  return drawn();
}

export function terminalsOf(app) {
  /** Each pane's id, and the folder its shell is in. */
  const panes = () =>
    app
      .tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_current_path}")
      .trim()
      .split("\n")
      .map((line) => line.split(" "));
  return {
    panes,
    paneIn: (folder) =>
      until(
        `the terminal in ${folder}`,
        () => panes().find(([, cwd]) => cwd === folder)?.[0],
      ),
    screenOf: (pane) => app.tmux("capture-pane", "-p", "-t", pane),
  };
}

export const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString().trim();
export const type = (text) => xdotool("type", "--delay", "40", text);
export const key = (...keys) => xdotool("key", "--delay", "60", ...keys);

/** Where the content of the window with the keys is on the screen. */
export function windowPlace() {
  const said = Object.fromEntries(
    xdotool("getwindowfocus", "getwindowgeometry", "--shell")
      .split("\n")
      .map((line) => line.split("=")),
  );
  return {
    x: Number(said.X),
    y: Number(said.Y),
    width: Number(said.WIDTH),
    height: Number(said.HEIGHT),
  };
}

/** (x, y) is of the window with the keys, and `then` what is done there (`click 1`). */
export function pointAt(x, y, ...then) {
  const at = windowPlace();
  xdotool(
    "mousemove",
    "--sync",
    String(Math.round(at.x + x)),
    String(Math.round(at.y + y)),
    ...then,
  );
}

export const sendPage = (res, html) =>
  res.writeHead(200, { "content-type": "text/html" }).end(html);

export async function originOf(server) {
  return `http://127.0.0.1:${String(await listenOnLoopback(server))}`;
}
