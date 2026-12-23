/**
 * `std/exec` and `std/watch` where a `machine` part runs them: bundled with
 * a part (`stdProbe.ts`) and run by DevHub's Electron as Node, Node 24, under
 * the flags a part with `exec` and `fs.read` gets (`--permission
 * --allow-child-process --allow-fs-read=…`), on this machine and over the
 * runtime contract's fake ssh (`runtime/fakeSsh.fixture.ts`: an `ssh` that
 * runs the command here, in the login environment it reads there).
 *
 * What it holds: a missing program's sentence, the place's environment,
 * cancellation, a settled burst, and a path the part may not read refused
 * by name rather than polled into nothing. (A poll where the watch gives
 * nothing is `stdWatch.test.ts`'s: no file system here misbehaves on cue.)
 */

import { FAKE_TMUX } from "../../src/main/runtime/sshRuntime.testKit";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeUnavailable } from "../../src/model/runtimeMissing";
import type { MachineNames } from "../../src/model/machineName";
import { makeSocketDir } from "../../src/model/scratch.testKit";
import {
  FAKE_SSH,
  FAKE_SSH_VERSION,
} from "../../src/main/runtime/fakeSsh.fixture";
import { SshRuntime } from "../../src/main/runtime/ssh";
import { APP_ROOT } from "../../src/main/shell/appRoot";
import { OperationDeadline } from "../../src/main/terminal/command";
import { CancellationToken } from "../../src/main/terminal/ports";

const HOST = "build-box.example.com";

let scratch: string;
let probe: string;
let electron: string;
let sockets: string;

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
}

beforeAll(async () => {
  // Canonical: on a Mac tmpdir() is under /var, a symlink to /private/var.
  scratch = await realpath(await mkdtemp(join(tmpdir(), "devhub-std-place-")));
  sockets = makeSocketDir("stdp");
  await mkdir(join(scratch, "bin"));
  await writeFile(join(scratch, "bin", "ssh"), FAKE_SSH);
  await chmod(join(scratch, "bin", "ssh"), 0o700);
  probe = join(scratch, "part", "probe.mjs");
  await build({
    entryPoints: [join(APP_ROOT, "test", "extensionApi", "stdProbe.ts")],
    outfile: probe,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    logLevel: "silent",
  });
  electron = execFileSync(join(APP_ROOT, "scripts", "electron-path.sh"), {
    encoding: "utf8",
  }).trim();
}, 120_000);

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
  await rm(sockets, { recursive: true, force: true });
});

/** A folder the part may read, a linked worktree whose git directory is outside it, and a file there. */
async function place(
  name: string,
): Promise<{ work: string; linked: string; secret: string }> {
  const work = join(scratch, name, "work");
  const outside = join(scratch, name, "outside");
  await mkdir(work, { recursive: true });
  await mkdir(outside, { recursive: true });
  git(outside, "init", "-q", "-b", "main");
  git(outside, "commit", "-q", "--allow-empty", "-m", "one");
  const linked = join(work, "linked");
  git(outside, "worktree", "add", "-q", "-b", "feature", linked);
  const secret = join(outside, "secret");
  await writeFile(secret, "x");
  await writeFile(join(work, "a=b"), '#!/bin/sh\nprintf %s "$1"\n');
  await writeFile(join(work, "lost"), "#!/no/such/interpreter\n");
  await chmod(join(work, "a=b"), 0o700);
  await chmod(join(work, "lost"), 0o700);
  return { work, linked, secret };
}

/** A machine part's Node: Electron's, with the flags `exec` and `fs.read: [work]` give. */
function partArgv(work: string, config: object): string[] {
  return [
    electron,
    "--permission",
    "--allow-child-process",
    `--allow-fs-read=${join(scratch, "part")}`,
    `--allow-fs-read=${work}`,
    probe,
    JSON.stringify(config),
  ];
}

interface Said {
  readonly node: string;
  readonly permission: boolean;
  readonly missing: { readonly name: string; readonly message: string };
  readonly path: string;
  readonly environment: string;
  readonly nodeProgram: readonly string[];
  readonly part: string;
  readonly equals: string;
  readonly noInterpreter: { readonly name: string; readonly message: string };
  readonly notItself: { readonly name: string };
  readonly cancelled: unknown;
  readonly burst: { readonly mode: string; readonly settled: number };
  readonly denied: { readonly name: string; readonly message: string };
}

function expectPart(said: Said, linked: string, machine: MachineNames): void {
  expect(said.node.startsWith("v24.")).toBe(true);
  expect(said.permission).toBe(true);
  expect(said.missing).toEqual({
    name: "ProgramUnavailable",
    message: runtimeUnavailable({
      kind: "unavailable",
      configured: "devhub-no-such-program",
      lookup: {
        kind: "path",
        directories: said.path.split(":").filter((d) => d !== ""),
      },
      machine,
    }).message,
  });
  expect(said.environment).toBe("the place's");
  // A program written in Node is not held to the part's flags; the part is.
  expect(said.nodeProgram).toEqual(["none", "--no-warnings"]);
  expect(said.part).toBe("ERR_ACCESS_DENIED");
  expect(said.equals).toBe("one");
  expect(said.noInterpreter.message).toMatch(
    /the interpreter its first line names is not there$/u,
  );
  expect(said.notItself.name).toBe("ExecError");
  expect(said.cancelled).toEqual({
    lines: ["started"],
    ended: { name: "ExecCancelled", message: "/bin/sh was cancelled" },
    quickly: true,
  });
  expect(said.burst).toEqual({ mode: "events", settled: 1 });
  // The linked worktree's own git directory, in the main checkout's `.git`.
  expect(said.denied).toEqual({
    name: "Error",
    message: `std/watch: ${join(linked, "..", "..", "outside", ".git", "worktrees", "linked")} cannot be read by this part: its manifest's node fs.read does not grant it`,
  });
}

describe("std in a machine part's Node", () => {
  it("on this machine", async () => {
    const { work, linked, secret } = await place("local");
    const [program = "", ...args] = partArgv(work, {
      work,
      linked,
      outside: secret,
    });
    const out = execFileSync(program, args, {
      encoding: "utf8",
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        DEVHUB_STD_PROBE: "the place's",
      },
      timeout: 60_000,
    });
    expectPart(JSON.parse(out) as Said, linked, {});
  }, 90_000);

  it("over the fake ssh, in the login environment read there", async () => {
    const { work, linked, secret } = await place("ssh");
    const runtime = new SshRuntime({
      host: HOST,
      controlDirectory: join(sockets, "c"),
      sshPath: join(scratch, "bin", "ssh"),
      sshVersion: FAKE_SSH_VERSION,
      // The "host" is this machine: its login shell gives what it is given here.
      localEnvironment: {
        ...process.env,
        SHELL: "/bin/sh",
        DEVHUB_STD_PROBE: "the place's",
      },
      tmux: FAKE_TMUX,
    });
    try {
      const result = await runtime.exec({
        argv: partArgv(work, { work, linked, outside: secret, host: HOST }),
        env: { ELECTRON_RUN_AS_NODE: "1" },
        deadline: OperationDeadline.in(60_000),
        cancel: new CancellationToken(),
        limits: {
          stdoutBytes: 64 * 1024,
          stderrBytes: 64 * 1024,
          overflow: { kind: "truncate" },
        },
      });
      expect(result.code, result.stderr.toString("utf8")).toBe(0);
      expectPart(JSON.parse(result.stdout.toString("utf8")) as Said, linked, {
        host: HOST,
      });
    } finally {
      await runtime.dispose();
    }
  }, 90_000);
});
