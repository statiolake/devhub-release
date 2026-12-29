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
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isShellDocument, trustUnder } from "../harness/app.mjs";
import { isRunning } from "../../src/main/ownedProcess.testKit.ts";
import {
  cdp,
  key,
  newRun,
  terminalsOf,
  type,
  until,
  windowOf,
  originOf,
  sendPage,
} from "../harness/drive.mjs";
import {
  EDITOR_DRAWN,
  TERMINAL_DRAWN,
  COMPOSER_FIELD,
} from "../harness/onScreen.mjs";

const run = await newRun("dh-crash-", { seen: whereNow });
const { root, paths, port } = run;
const { check } = run;
const { targets, inDocument, workspaceNamed, openLink } = windowOf(port);
// The page the browser's tab shows, served here.
const web = createServer((_req, res) => {
  sendPage(res, "<!doctype html><title>Kept page</title><h1>kept</h1>");
});
const PAGE_URL = `${await originOf(web)}/kept`;
const app = await run.start({
  size: [1200, 800],
  // Everything under the run's root trusted, as Settings ▸ Trust would
  // have it: the Agent starts without asking (as `cli-open-focus.mjs` does).
  seed: (userData) => {
    trustUnder(userData, root);
  },
});
const { paneIn, screenOf } = terminalsOf(app);

const COMPOSER = `.region[data-of='agent'] ${COMPOSER_FIELD}`;

/** Where the document stands, for what fails. */
async function whereNow() {
  const seen = await inDocument(`JSON.stringify({
    focused: (() => {
      const el = document.activeElement;
      return el === null ? null : [el.tagName, el.className, el.closest("[data-region]")?.dataset.of ?? el.closest("[data-region]")?.dataset.region ?? null];
    })(),
    composer: document.querySelector(${JSON.stringify(COMPOSER)})?.value ?? null,
    conversations: (document.querySelector(".region[data-of='agent']")?.textContent ?? "").slice(-300),
    regions: [...document.querySelectorAll(".region")].map((one) => (one.dataset.of ?? one.dataset.region) + (one.dataset.hidden === undefined ? "" : " (hidden)")),
  })`);
  return seen === undefined ? "the document cannot say" : seen;
}

/** Waits for a terminal's grid; one that does not come is said with why main could not open it. */
const terminalDrawn = (what) =>
  until(what, () => inDocument(TERMINAL_DRAWN)).catch((error) => {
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
  const target = (await targets()).find(isShellDocument);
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
  return (await targets()).some(
    (t) => t.type === "page" && t.url === PAGE_URL && t.title === "Kept page",
  );
}

const ANSWER_END = "Nothing else needs doing.";
const EDITOR_TEXT = `[...document.querySelectorAll(".region[data-of='editor'] .view-lines")].map((el) => el.textContent).join("\\n")`;

try {
  // Before: an Editor with an unsaved change in Workspace A.
  const fileA = join(paths.workspaceA, "src/core/core0.ts");
  const onDiskBefore = readFileSync(fileA, "utf8");
  app.cli([paths.workspaceA], paths.workspaceA);
  app.newTab(paths.workspaceA);
  await paneIn(paths.workspaceA);
  app.cli(["src/core/core0.ts"], paths.workspaceA);
  await until("the Editor showing core0.ts", () => inDocument(EDITOR_DRAWN));
  await sleep(1500);
  type("O");
  type("ZZUNSAVED");
  key("Escape");
  await until("the change in the Editor", async () =>
    (await inDocument(EDITOR_TEXT))?.includes("ZZUNSAVED"),
  );
  assert.equal(readFileSync(fileA, "utf8"), onDiskBefore, "nothing written");

  // A browser tab in Workspace A, opened as a link clicked in its page.
  await openLink(PAGE_URL, await workspaceNamed(basename(paths.workspaceA)));
  await until("the tab's page loaded", () => pageLoaded());

  // A third Workspace with its terminal alone, for after.
  const gamma = join(paths.home, "work", "gamma");
  mkdirSync(join(gamma, "src"), { recursive: true });
  app.cli([gamma], gamma);
  app.newTab(gamma);
  const paneC = await paneIn(gamma);
  // Drawn before the crash, or "attached again" below would blame the crash
  // for a terminal that never drew.
  await terminalDrawn("the terminal drawn, before anything crashed");

  // Workspace B: a GUI Agent that has answered, on screen.
  app.cli([paths.workspaceB], paths.workspaceB);
  app.newTab(paths.workspaceB);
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
    const target = (await targets()).find(isShellDocument);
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
  await run.threw(error);
} finally {
  run.end();
}
