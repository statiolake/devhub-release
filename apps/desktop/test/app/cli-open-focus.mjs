// A file opened with the `devhub` command takes the keyboard from whatever
// holds it, a terminal or an Agent's composer. The keys are X input
// (`xdotool`), which goes wherever the window and Chromium have put the focus,
// not to a page the test names; written with `:w`, the file on disk says where
// they landed.
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { terminalOrigin, trustUnder } from "../harness/app.mjs";
import {
  key,
  newRun,
  pointAt,
  type,
  terminalsOf,
  until,
  windowOf,
  windowPlace,
} from "../harness/drive.mjs";
import {
  EDITOR_DRAWN,
  TERMINAL_DRAWN,
  middleOf,
  COMPOSER_FIELD,
} from "../harness/onScreen.mjs";

const run = await newRun();
const { root, paths, port } = run;
const { check } = run;
const { inDocument } = windowOf(port);
const app = await run.start({
  size: [1200, 800],
  seed: (userData) => {
    trustUnder(userData, root);
  },
});
const { panes, paneIn, screenOf } = terminalsOf(app);

/**
 * A composer is an Agent's place's: the Editor's own input is a textarea
 * too. The one on screen: every Workspace's Agents are mounted, the hidden
 * ones' regions with them.
 */
const COMPOSER = `.region[data-of='agent']:not([data-hidden]) ${COMPOSER_FIELD}`;

try {
  const inTerminal = async (pane, marker) => {
    type(`echo ${marker}`);
    key("Return");
    await until(`${marker} in the terminal`, () =>
      screenOf(pane).includes(marker),
    );
  };

  const written = (marker, path) =>
    until(
      `${marker} written to ${path}`,
      () => readFileSync(path, "utf8").includes(marker),
      10_000,
    );

  /**
   * A line is typed as the Editor's normal mode takes it (`O`, the text,
   * Escape), then `:w`.
   */
  const openAndType = async (name, folder, pane, args, file, marker) => {
    await check(name, async () => {
      app.cli(args, folder);
      await until(`the Editor showing ${file}`, () => inDocument(EDITOR_DRAWN));
      await sleep(1500);
      type("O");
      type(marker);
      key("Escape");
      type(":w");
      key("Return");
      const path = join(folder, file);
      await written(marker, path).catch((error) => {
        const screen = screenOf(pane);
        throw new Error(
          `${error.message}; the terminal shows:\n${screen.trimEnd().split("\n").slice(-4).join("\n")}`,
        );
      });
      assert.ok(
        !screenOf(pane).includes(marker),
        "the terminal got the keys as well",
      );
    });
  };

  // A terminal of the Workspace split off beside its Agent, the keys in that
  // terminal: the Editor, made for the open, is not there while the keys are
  // moved to it, and the terminal holds them meanwhile.
  app.cli([paths.workspaceB], paths.workspaceB);
  app.newTab(paths.workspaceB);
  const paneB = await paneIn(paths.workspaceB);
  app.cli(["--agent", "fake", "--"], paths.workspaceB);
  await until("the Agent's composer", () =>
    inDocument(`!!document.querySelector(${JSON.stringify(COMPOSER)})`),
  );
  await sleep(1500);
  // Every pane before the split: the Agent's own is in the folder too.
  const before = new Set(panes().map(([id]) => id));
  const split = await new Promise((resolve) => {
    const child = spawn(
      app.cliPath,
      [
        "--tell",
        "pane",
        "split",
        "right",
        "--workspace",
        paths.workspaceB,
        "--focus",
      ],
      {
        cwd: paths.workspaceB,
        // The person, from a terminal of DevHub's (its origin).
        env: { ...app.cliEnv, ...terminalOrigin() },
      },
    );
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, err }));
  });
  assert.equal(split.code, 0, `pane split: ${split.err}`);
  const beside = await until("the terminal beside the Agent", () => {
    const found = panes().find(
      ([id, cwd]) => cwd === paths.workspaceB && !before.has(id),
    );
    return found?.[0];
  });
  await sleep(1500);
  const place = windowPlace();
  const { x, y, width, height } = place;
  pointAt(width * 0.85, height * 0.5, "click", "1");
  await sleep(800);
  await check(
    "the terminal beside the Agent has the keys before the open",
    () =>
      inTerminal(beside, "ZZPANEB").catch(async (error) => {
        const where = await inDocument(
          `JSON.stringify({ focus: document.activeElement?.closest(".region")?.dataset.of ?? document.activeElement?.className, regions: [...document.querySelectorAll(".region[data-region='page']:not([data-hidden])")].map((one) => [one.dataset.of, one.style.left, one.style.width]) })`,
        );
        throw new Error(
          `${error.message}; ${String(where)}; clicked at ${String(x + width * 0.85)},${String(y + height * 0.5)} of ${JSON.stringify(place)}; paneB shows ${screenOf(paneB).trimEnd().split("\n").slice(-2).join(" / ")}`,
        );
      }),
  );
  await openAndType(
    "devhub FILE from a terminal beside an Agent: the keys land in the new Editor",
    paths.workspaceB,
    beside,
    ["src/util/util2.ts"],
    "src/util/util2.ts",
    "ZZBESIDE",
  );

  app.cli([paths.workspaceA], paths.workspaceA);
  app.newTab(paths.workspaceA);
  const paneA = await paneIn(paths.workspaceA);
  await until("the terminal drawn", () => inDocument(TERMINAL_DRAWN));
  await sleep(1500);
  await check("the Workspace's terminal has the keys before the open", () =>
    inTerminal(paneA, "ZZPANEA"),
  );
  // The first open there: the Editor is made for it.
  await openAndType(
    "devhub FILE from the Workspace's terminal: the keys land in the new Editor",
    paths.workspaceA,
    paneA,
    ["src/core/core0.ts"],
    "src/core/core0.ts",
    "ZZFIRST",
  );
  // The Editor exists now.
  await openAndType(
    "devhub -g FILE:LINE: the keys land in the Editor",
    paths.workspaceA,
    paneA,
    ["-g", "src/ui/ui1.ts:3"],
    "src/ui/ui1.ts",
    "ZZSECOND",
  );
  // As an `EDITOR` is run.
  await check(
    "devhub --wait FILE: the keys land in the Editor, and :wq returns",
    async () => {
      const waiting = spawn(app.cliPath, ["--wait", "src/util/util0.ts"], {
        cwd: paths.workspaceA,
        env: app.cliEnv,
        stdio: "ignore",
      });
      const ended = new Promise((resolve) => waiting.on("exit", resolve));
      await sleep(3000);
      type("O");
      type("ZZWAITED");
      key("Escape");
      type(":wq");
      key("Return");
      const path = join(paths.workspaceA, "src/util/util0.ts");
      await written("ZZWAITED", path);
      const code = await Promise.race([ended, sleep(10_000).then(() => "")]);
      if (code === "") waiting.kill();
      assert.equal(code, 0, "the wait did not end");
      assert.ok(
        !screenOf(paneA).includes("ZZWAITED"),
        "the terminal got the keys",
      );
    },
  );

  // The keys in an Agent's composer, and no Editor yet.
  const gamma = join(paths.home, "work", "gamma");
  mkdirSync(join(gamma, "src"), { recursive: true });
  writeFileSync(join(gamma, "src", "main.ts"), "export const one = 1;\n");
  app.cli([gamma], gamma);
  app.newTab(gamma);
  await paneIn(gamma);
  app.cli(["--agent", "fake", "--"], gamma);
  const composerHas = (marker) =>
    inDocument(
      `[...document.querySelectorAll(${JSON.stringify(COMPOSER)})].some((el) => el.value.includes(${JSON.stringify(marker)}))`,
    );
  await check("the Agent's composer has the keys before the open", async () => {
    await until("the Agent's composer", () =>
      inDocument(`!!document.querySelector(${JSON.stringify(COMPOSER)})`),
    );
    await sleep(1500);
    // A press in the composer's field itself, wherever the pane ends (the
    // status bar is under the cards).
    const at = await inDocument(middleOf(COMPOSER));
    pointAt(at.x, at.y, "click", "1");
    await sleep(500);
    type("ZZCOMPOSER");
    await until("ZZCOMPOSER in the composer", () => composerHas("ZZCOMPOSER"));
  });
  await check(
    "devhub FILE with the keys in an Agent: the keys land in the new Editor",
    async () => {
      app.cli(["src/main.ts"], gamma);
      await sleep(4000);
      type("O");
      type("ZZAGENT");
      key("Escape");
      type(":w");
      key("Return");
      const path = join(gamma, "src", "main.ts");
      await written("ZZAGENT", path);
      assert.ok(!(await composerHas("ZZAGENT")), "the composer got the keys");
    },
  );
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
