// The window's document crashes, and nothing the person had is lost: DevHub
// from this checkout on the harness profile (`test/harness/app.mjs`), three
// Workspaces — one with an Editor holding an unsaved change, one with a GUI
// Agent that has answered, one with its terminal — and the document's
// renderer killed (`Page.crash`), and a browser tab open in the first. Main reloads the document
// (`pageRecovery.ts`); main keeps the Editor's buffers, the conversations'
// transcripts and the terminals' sessions, so the reloaded document shows
// the Agent's answer, the Editor's unsaved change (still not on disk), and a
// terminal that keys typed as a person types them (X input through
// `xdotool`) reach, and the browser's tab in its strip with its page loaded
// again (`docs/window-and-pages.md`, "When the document's renderer goes").
//
//   scripts/with-xvfb.sh node test/app/shell-crash.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  isShellDocument,
  startApp,
  freePort,
  trustUnder,
} from "../harness/app.mjs";
import { isRunning } from "../../src/main/ownedProcess.testKit.ts";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The page the browser's tab shows, served here.
const web = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<!doctype html><title>Kept page</title><h1>kept</h1>");
});
await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
const PAGE_URL = `http://127.0.0.1:${String(web.address().port)}/kept`;
// Short: the control socket's path has to fit a socket address.
const root = mkdtempSync(join(tmpdir(), "dh-crash-"));
const paths = makeProfile(root);
const port = await freePort();
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
  // Everything under the run's root trusted, as Settings ▸ Trust would
  // have it: the Agent starts without asking (as `cli-open-focus.mjs` does).
  seed: (userData) => {
    trustUnder(userData, root);
  },
});

/** X input, as a person's keyboard gives it. */
const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString();
const type = (text) => xdotool("type", "--delay", "40", text);
const key = (...keys) => xdotool("key", "--delay", "60", ...keys);

/** A CDP session on one target. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const waiting = pending.get(m.id);
    if (waiting === undefined) return;
    pending.delete(m.id);
    if (m.error) waiting.reject(new Error(JSON.stringify(m.error)));
    else waiting.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    },
    close: () => ws.close(),
  };
}

/** The window's one document's target. */
async function documentTarget() {
  const targets = await (
    await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  ).json();
  return targets.find(isShellDocument);
}

/** What `expression` is in the window's document, or `undefined` while it cannot say. */
async function inDocument(expression) {
  const target = await documentTarget().catch(() => undefined);
  if (target === undefined) return undefined;
  const session = await cdp(target.webSocketDebuggerUrl).catch(() => undefined);
  if (session === undefined) return undefined;
  // Bounded: a document that never answers is a wait that times out by
  // name, not a run that hangs.
  const value = await Promise.race([
    session.evaluate(expression),
    sleep(20_000).then(() => undefined),
  ]).catch(() => undefined);
  session.close();
  return value;
}

/** Where the document stands, for a wait that timed out. */
async function whereNow() {
  const seen = await inDocument(`JSON.stringify({
    focused: (() => {
      const el = document.activeElement;
      return el === null ? null : [el.tagName, el.className, el.closest("[data-region]")?.dataset.of ?? el.closest("[data-region]")?.dataset.region ?? null];
    })(),
    composer: document.querySelector(${JSON.stringify(".region[data-of='agent'] textarea.conversation-composer-input")})?.value ?? null,
    conversations: (document.querySelector(".region[data-of='agent']")?.textContent ?? "").slice(-300),
    regions: [...document.querySelectorAll(".region")].map((one) => (one.dataset.of ?? one.dataset.region) + (one.dataset.hidden === undefined ? "" : " (hidden)")),
  })`);
  return seen === undefined ? "the document cannot say" : seen;
}

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`timed out: ${what} (${await whereNow()})`);
    }
    await sleep(250);
  }
}

/** Every pane on the app's tmux, with the folder its shell is in. */
const panes = () => {
  let listed = "";
  try {
    listed = app.tmux(
      "list-panes",
      "-a",
      "-F",
      "#{pane_id} #{pane_current_path}",
    );
  } catch {
    // No server yet: the Workspace's terminal is still coming up.
  }
  return listed
    .trim()
    .split("\n")
    .map((line) => line.split(" "));
};
const screenOf = (pane) => app.tmux("capture-pane", "-p", "-t", pane);
const paneIn = (folder) =>
  until(`the terminal in ${folder}`, () => {
    const found = panes().find(([, cwd]) => cwd === folder);
    return found?.[0];
  });

/** Waits for a terminal's grid; one that does not come is said with why main could not open it. */
const terminalDrawn = (what) =>
  until(what, () =>
    inDocument("!!document.querySelector('.control-grids .grid-canvas')"),
  ).catch((error) => {
    const why = readFileSync(join(root, "app.log"), "utf8")
      .split("\n")
      .findLast((line) => line.includes("could not open a terminal client"));
    throw why === undefined
      ? error
      : new Error(`${what}: ${why}`, { cause: error });
  });

/** The renderer process that draws the document, by Chromium's own account. */
async function documentProcess() {
  const browser = await (
    await fetch(`http://127.0.0.1:${String(port)}/json/version`)
  ).json();
  const session = await cdp(browser.webSocketDebuggerUrl);
  const target = await documentTarget();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const { targetInfos } = await session.send("Target.getTargets");
  session.close();
  return {
    renderers: processInfo
      .filter((one) => one.type === "renderer")
      .map((one) => one.id),
    target: targetInfos.find((one) => one.targetId === target?.id)?.targetId,
  };
}

/** Whether a tab's view shows the kept page, loaded. */
async function pageLoaded() {
  const targets = await (
    await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  ).json();
  return targets.some(
    (t) => t.type === "page" && t.url === PAGE_URL && t.title === "Kept page",
  );
}

const COMPOSER =
  ".region[data-of='agent'] textarea.conversation-composer-input";
const ANSWER_END = "Nothing else needs doing.";
const EDITOR_TEXT = `[...document.querySelectorAll(".region[data-of='editor'] .view-lines")].map((el) => el.textContent).join("\\n")`;

const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(
      `not ok - ${name}\n${String(error.stack ?? error.message).replace(/^/gm, "  ")}`,
    );
  }
};

try {
  // Before: an Editor with an unsaved change in Workspace A.
  const fileA = join(paths.workspaceA, "src/core/core0.ts");
  const onDiskBefore = readFileSync(fileA, "utf8");
  app.cli([paths.workspaceA], paths.workspaceA);
  // A Workspace starts with nothing: its terminal, as the person starts one.
  app.cli(
    ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
    paths.workspaceA,
  );
  await paneIn(paths.workspaceA);
  app.cli(["src/core/core0.ts"], paths.workspaceA);
  await until("the Editor showing core0.ts", () =>
    inDocument(
      "[...document.querySelectorAll(\".region[data-of='editor']:not([data-hidden]) .view-lines\")].some((el) => el.getBoundingClientRect().width > 0)",
    ),
  );
  await sleep(1500);
  type("O");
  type("ZZUNSAVED");
  key("Escape");
  await until("the change in the Editor", async () =>
    (await inDocument(EDITOR_TEXT))?.includes("ZZUNSAVED"),
  );
  assert.equal(readFileSync(fileA, "utf8"), onDiskBefore, "nothing written");

  // A browser tab in Workspace A, opened as a link clicked in its page.
  const workspaceA = await until("Workspace A's row", () =>
    inDocument(`[...document.querySelectorAll(".sidebar-context-button[data-workspace-id]")]
      .find((b) => b.textContent.trim() === ${JSON.stringify(basename(paths.workspaceA))})?.dataset.workspaceId`),
  );
  await inDocument(
    `window.devhub.openLink(${JSON.stringify(PAGE_URL)}, ${JSON.stringify({ page: workspaceA })}).then(() => true)`,
  );
  await until("the tab's page loaded", () => pageLoaded());

  // A third Workspace with its terminal alone, for after.
  const gamma = join(paths.home, "work", "gamma");
  mkdirSync(join(gamma, "src"), { recursive: true });
  app.cli([gamma], gamma);
  // A Workspace starts with nothing: its terminal, as the person starts one.
  app.cli(["--tell", "pane", "tab", "new", "--workspace", gamma], gamma);
  const paneC = await paneIn(gamma);
  // Drawn before the crash, or "attached again" below would blame the crash
  // for a terminal that never drew.
  await terminalDrawn("the terminal drawn, before anything crashed");

  // Workspace B: a GUI Agent that has answered, on screen.
  app.cli([paths.workspaceB], paths.workspaceB);
  // A Workspace starts with nothing: its terminal, as the person starts one.
  app.cli(
    ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceB],
    paths.workspaceB,
  );
  await paneIn(paths.workspaceB);
  app.cli(["--agent", "fake", "--"], paths.workspaceB);
  await until("the Agent's composer", () =>
    inDocument(`!!document.querySelector(${JSON.stringify(COMPOSER)})`),
  );
  await sleep(1000);
  await inDocument(
    `document.querySelector(${JSON.stringify(COMPOSER)}).focus()`,
  );
  type("ZZHELLO");
  key("ctrl+Return"); // Ctrl+Enter (`field:submit` off the Mac) sends; Enter is a new line.
  await until(
    "the Agent's answer",
    async () =>
      (
        await inDocument(
          `document.querySelector(".region[data-of='agent']").textContent`,
        )
      )?.includes(ANSWER_END),
    60_000,
  );
  const before = await documentProcess();

  // The document's renderer goes.
  {
    const target = await documentTarget();
    const session = await cdp(target.webSocketDebuggerUrl);
    await session.evaluate("window.__beforeTheCrash = true");
    session.send("Page.crash").catch(() => undefined);
    await sleep(500);
    session.close();
  }

  await check(
    "main reloads the document in a renderer of its own",
    async () => {
      await until(
        "the document drawn again",
        async () =>
          (await inDocument(
            "window.__beforeTheCrash === undefined && document.querySelectorAll('[data-region]').length > 0",
          )) === true,
        60_000,
      );
      // The browser's tab is made again in a renderer of its own, and the
      // one its page had before ends as Chromium gets to it: the count is
      // read once the renderers have settled, and must then be as before.
      let after = await documentProcess();
      const settle = Date.now() + 20_000;
      while (
        after.renderers.length !== before.renderers.length &&
        Date.now() < settle
      ) {
        await sleep(500);
        after = await documentProcess();
      }
      assert.ok(after.target !== undefined, "a window document again");
      assert.equal(
        after.renderers.length,
        before.renderers.length,
        "one renderer for the document, as before",
      );
      assert.ok(
        before.renderers.some((id) => !after.renderers.includes(id)),
        `the crashed renderer is gone (before ${String(before.renderers)}, after ${String(after.renderers)})`,
      );
      assert.ok(
        isRunning(app.main),
        "main still running, its document crashed",
      );
    },
  );
  await check("the Agent's conversation is as it was: its answer drawn", () =>
    until(
      "the answer again",
      async () =>
        (
          await inDocument(
            `document.querySelector(".region[data-of='agent']")?.textContent`,
          )
        )?.includes(ANSWER_END) &&
        (
          await inDocument(
            `document.querySelector(".region[data-of='agent']")?.textContent`,
          )
        )?.includes("ZZHELLO"),
    ),
  );
  await check(
    "a Workspace's terminal is attached again: keys typed reach its shell",
    async () => {
      app.cli([gamma], gamma);
      await terminalDrawn("the terminal drawn");
      await sleep(1500);
      type("echo ZZAFTER");
      key("Return");
      // The echo's own line, not the command typed: the shell ran it.
      await until("the shell's ZZAFTER", () =>
        screenOf(paneC)
          .split("\n")
          .some((line) => line.trim() === "ZZAFTER"),
      );
    },
  );
  await check(
    "the Editor has its unsaved change, still not on disk",
    async () => {
      app.cli([paths.workspaceA], paths.workspaceA);
      await until("the change in the Editor again", async () =>
        (await inDocument(EDITOR_TEXT))?.includes("ZZUNSAVED"),
      );
      assert.equal(readFileSync(fileA, "utf8"), onDiskBefore);
    },
  );
  await check(
    "the browser's tab has its place again, its page loaded",
    async () => {
      await until("the tab's page loaded again", () => pageLoaded());
      // The tab is a page of the Workspace's tree (its own tab row is
      // gone): its place's region is in the document again.
      await until("the tab's place", () =>
        inDocument(`!!document.querySelector(".region[data-of='browser']")`),
      );
    },
  );
} catch (error) {
  failures.push(String(error));
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  app.stop();
  web.close();
  if (failures.length === 0) {
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    } catch {
      // What the app's last processes still write: the run's own, in tmp.
    }
  } else console.log(`the run's files: ${root}`);
}
if (failures.length > 0) {
  console.log(`${String(failures.length)} failed`);
  process.exit(1);
}
