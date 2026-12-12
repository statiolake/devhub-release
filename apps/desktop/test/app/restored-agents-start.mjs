// A launch that restores an Agent and has something to say before its
// runtimes are up starts, and stays up: DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`).
//
// The first run opens a Workspace and starts a GUI Agent in it, and is ended
// once the state file has the Agent. The second run restores that Agent, with
// a colour theme in the settings that nobody has: `bootstrapShell` raises
// that notice before `startRuntimes`, and a notice changes the projection.
// A projection change follows the machines' loops; a loop for the restored
// Agent's machine that existed then would ask for a reconcile round before
// the Agent adapter was wired, which ends the process
// (`AppController.reconcile`'s invariant). The loops are made from the wiring
// (`AppController.startLoops`), so the second run comes up and its rounds
// run.
//
//   scripts/with-xvfb.sh node test/app/restored-agents-start.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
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
const root = mkdtempSync(join(tmpdir(), "dh-restore-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);

async function until(what, check, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await Promise.resolve()
      .then(check)
      .catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

// Everything under the run's root trusted, so the Agent starts without asking.
const seed = (userData) => {
  const dir = join(userData, "devhub");
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, "folder-trust.json"))) return;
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
};

/** The restored model's Agents' names, from the state file. */
function agentsInState(userData) {
  const file = join(userData, "devhub", "state.json");
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/"temporary_name":\s*"(restored-[a-z]+)"/gu)].map(
    (match) => match[1],
  );
}

let failed = false;
let second;
try {
  // The first run: a Workspace, and a GUI Agent in it, written down.
  const first = await startApp(paths, {
    port,
    logPath: join(root, "first.log"),
    size: [1200, 800],
    seed,
  });
  try {
    first.cli([paths.workspaceA], paths.workspaceA);
    execFileSync(
      first.cliPath,
      [
        "--tell",
        "agent",
        "new",
        "--workspace",
        paths.workspaceA,
        "--profile",
        "fake",
        "--gui",
        "--unmanaged",
        "--name",
        "restored-one",
        "--prompt",
        "hello",
      ],
      { cwd: paths.workspaceA, env: first.cliEnv, timeout: 60_000 },
    );
    await until(
      "the Agent in the state file",
      () => agentsInState(first.userData).includes("restored-one"),
      30_000,
    );
  } finally {
    first.stop();
  }

  // The second run: the same state, and a theme nobody has.
  const settings = readFileSync(paths.settings, "utf8");
  const broken = settings.replace(
    /^theme = .*$/mu,
    'theme = "light:No Such Theme,dark:No Such Theme"',
  );
  assert.notEqual(broken, settings, "the settings name a theme to replace");
  writeFileSync(paths.settings, broken);

  second = await startApp(paths, {
    port: port + 1,
    logPath: join(root, "second.log"),
    size: [1200, 800],
    seed: (userData) => {
      seed(userData);
      assert.deepEqual(
        agentsInState(userData),
        ["restored-one"],
        "the second run starts on the state with the Agent",
      );
    },
  });
  // Long enough for several of the restored Agent's rounds.
  await sleep(8_000);
  const log = readFileSync(join(root, "second.log"), "utf8");
  assert.equal(
    second.child.exitCode,
    null,
    `the second run is still up; its log ends:\n${log.slice(-3000)}`,
  );
  assert.doesNotMatch(
    log,
    /InvariantViolation|before the Agent adapter was wired/u,
    "no round was asked before its adapter",
  );
  console.log("ok - a launch with a restored Agent and an early notice");
} catch (error) {
  failed = true;
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  second?.stop();
  if (!failed) rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  else console.log(`the run's files: ${root}`);
}
if (failed) process.exit(1);
