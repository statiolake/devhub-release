// A file opened with the `devhub` command takes the keyboard, end to end
// (statiolake/project-items#184): DevHub from this checkout on the harness
// profile (`test/harness/app.mjs`), a terminal holding the keys — the
// Workspace's own, and then one beside an Agent; last an Agent's composer
// — `devhub FILE`
// (and `-g FILE:LINE`) from its folder, and then keys typed as a person types
// them: X input through `xdotool`, which goes wherever the window and
// Chromium have put the focus, not to a page the test names. The keys must
// land in the Editor at the file, and none in the terminal: written with
// `:w`, the file on disk says so.
//
//   scripts/with-xvfb.sh node test/app/cli-open-focus.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Short: the control socket's path has to fit a socket address.
const root = mkdtempSync(join(tmpdir(), "dh-open-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
  // Everything under the run's root trusted, as Settings ▸ Trust would
  // have it: the Agent starts without asking (as `quit-fuzz.mjs` does).
  seed: (userData) => {
    const dir = join(userData, "devhub");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "folder-trust.json"),
      JSON.stringify({
        version: 3,
        salt: randomBytes(32).toString("hex"),
        units: [
          {
            unit: { kind: "parent", machine: "local", path: root },
            grantedAt: new Date().toISOString(),
          },
        ],
        servers: [],
        legacyConfigs: [],
      }),
    );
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

/**
 * Whether the window's one document answers `test` truthily: it draws the
 * Agents, the terminals and the Editor, each in its region
 * (`[data-region]`).
 */
async function inDocument(test) {
  return Boolean(await fromDocument(test));
}

/** What the window's one document answers to `expression`. */
async function fromDocument(expression) {
  const targets = await (
    await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  ).json();
  const document = targets.find(
    (t) => t.type === "page" && t.url.includes("index.html"),
  );
  if (document === undefined) return undefined;
  const session = await cdp(document.webSocketDebuggerUrl).catch(
    () => undefined,
  );
  if (session === undefined) return undefined;
  const value = await session.evaluate(expression).catch(() => undefined);
  session.close();
  return value;
}

/**
 * A composer is an Agent's place's: the Editor's own input is a textarea
 * too. The one on screen: every Workspace's Agents are mounted, the hidden
 * ones' regions with them.
 */
const COMPOSER =
  ".region[data-of='agent']:not([data-hidden]) textarea.conversation-composer-input";

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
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

const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(
      `not ok - ${name}\n${String(error.message).replace(/^/gm, "  ")}`,
    );
  }
};

try {
  /** The pane of the Workspace's terminal at `folder`, once it is up. */
  const paneIn = (folder) =>
    until(`the terminal in ${folder}`, () => {
      const found = panes().find(([, cwd]) => cwd === folder);
      return found?.[0];
    });
  /** `echo marker` typed: it lands in `pane`'s shell. */
  const inTerminal = async (pane, marker) => {
    type(`echo ${marker}`);
    key("Return");
    await until(`${marker} in the terminal`, () =>
      screenOf(pane).includes(marker),
    );
  };

  /**
   * `devhub args`, from `folder`; then a line typed as the Editor's normal
   * mode takes it (`O`, the text, Escape) and `:w`. The file must have it,
   * and the terminal that had the keys must not have seen it.
   */
  const openAndType = async (name, folder, pane, args, file, marker) => {
    await check(name, async () => {
      app.cli(args, folder);
      await until(`the Editor showing ${file}`, () =>
        inDocument(
          "[...document.querySelectorAll(\".region[data-of='editor']:not([data-hidden]) .view-lines\")].some((el) => el.getBoundingClientRect().width > 0)",
        ),
      );
      await sleep(1500);
      type("O");
      type(marker);
      key("Escape");
      type(":w");
      key("Return");
      const path = join(folder, file);
      await until(
        `${marker} written to ${file}`,
        () => readFileSync(path, "utf8").includes(marker),
        10_000,
      ).catch((error) => {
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

  // An Agent in a Workspace, a terminal of the Workspace beside it (a
  // place split off the Agent's, by the person's `pane split`), and the
  // keys in that terminal: the Editor, made for the open, is not there
  // while the keys are moved to it, and the terminal holds them meanwhile
  // (statiolake/project-items#184).
  app.cli([paths.workspaceB], paths.workspaceB);
  // A Workspace starts with nothing: its terminal, as the person starts one.
  app.cli(
    ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceB],
    paths.workspaceB,
  );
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
        // The person, from a terminal of DevHub's (its scratch's origin).
        env: { ...app.cliEnv, DEVHUB_ORIGIN: "local\tscratch\tnone" },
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
  const geometry = Object.fromEntries(
    xdotool("getwindowfocus", "getwindowgeometry", "--shell")
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
  const [x, y, width, height] = ["X", "Y", "WIDTH", "HEIGHT"].map((name) =>
    Number(geometry[name]),
  );
  const click = (left, top) =>
    xdotool(
      "mousemove",
      String(Math.round(left)),
      String(Math.round(top)),
      "click",
      "1",
    );
  // A click into it, the right half of the window, as the person does.
  click(x + width * 0.85, y + height * 0.5);
  await sleep(800);
  await check(
    "the terminal beside the Agent has the keys before the open",
    () =>
      inTerminal(beside, "ZZPANEB").catch(async (error) => {
        const where = await fromDocument(
          `JSON.stringify({ focus: document.activeElement?.closest(".region")?.dataset.of ?? document.activeElement?.className, regions: [...document.querySelectorAll(".region[data-region='page']:not([data-hidden])")].map((one) => [one.dataset.of, one.style.left, one.style.width]) })`,
        );
        throw new Error(
          `${error.message}; ${String(where)}; clicked at ${String(x + width * 0.85)},${String(y + height * 0.5)} of ${JSON.stringify(geometry)}; paneB shows ${screenOf(paneB).trimEnd().split("\n").slice(-2).join(" / ")}`,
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

  // The other Workspace in its own view, its terminal holding the keys.
  app.cli([paths.workspaceA], paths.workspaceA);
  // A Workspace starts with nothing: its terminal, as the person starts one.
  app.cli(
    ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
    paths.workspaceA,
  );
  const paneA = await paneIn(paths.workspaceA);
  await until("the terminal drawn", () =>
    inDocument("!!document.querySelector('.control-grids .grid-canvas')"),
  );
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
  // The Editor exists now; `-g FILE:LINE` to another file.
  await openAndType(
    "devhub -g FILE:LINE: the keys land in the Editor",
    paths.workspaceA,
    paneA,
    ["-g", "src/ui/ui1.ts:3"],
    "src/ui/ui1.ts",
    "ZZSECOND",
  );
  // `devhub --wait FILE`, as an EDITOR: its own tab page, the keys in it,
  // and `:wq` ends the wait.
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
      await until(
        "ZZWAITED written",
        () => readFileSync(path, "utf8").includes("ZZWAITED"),
        10_000,
      );
      const code = await Promise.race([ended, sleep(10_000).then(() => "")]);
      if (code === "") waiting.kill();
      assert.equal(code, 0, "the wait did not end");
      assert.ok(
        !screenOf(paneA).includes("ZZWAITED"),
        "the terminal got the keys",
      );
    },
  );

  // A third Workspace with an Agent filling the screen, the keys in the
  // Agent's composer, and no Editor yet.
  const gamma = join(paths.home, "work", "gamma");
  mkdirSync(join(gamma, "src"), { recursive: true });
  writeFileSync(join(gamma, "src", "main.ts"), "export const one = 1;\n");
  app.cli([gamma], gamma);
  // A Workspace starts with nothing: its terminal, as the person starts one.
  app.cli(["--tell", "pane", "tab", "new", "--workspace", gamma], gamma);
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
    const [left, top] = JSON.parse(
      await fromDocument(
        `(() => { const r = document.querySelector(${JSON.stringify(COMPOSER)}).getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height / 2]); })()`,
      ),
    );
    click(x + left, y + top);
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
      await until(
        "ZZAGENT written to src/main.ts",
        () => readFileSync(path, "utf8").includes("ZZAGENT"),
        10_000,
      );
      assert.ok(!(await composerHas("ZZAGENT")), "the composer got the keys");
    },
  );
} catch (error) {
  failures.push(String(error));
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  app.stop();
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
