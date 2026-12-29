/**
 * `@devhub/api/std/exec` in a `machine` part's Node (this process standing
 * in for it) and in a `ui` part over `host.exec`. The same module under the
 * real part flags, and over the fake ssh, is `stdPlace.test.ts`.
 */

import { spawnSync } from "node:child_process";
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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../../../../packages/extension-api/devhub.js";
import {
  exec,
  ExecCancelled,
  ExecError,
  lines,
  ProgramUnavailable,
  resolveProgram,
} from "../../../../packages/extension-api/std/exec/index.js";
import { runtimeUnavailable } from "../../src/model/runtimeMissing";
import { pidRunning } from "../../src/main/ownedProcess.testKit.js";

function part(
  role: "machine" | "toolchain" | "ui",
  machine: { kind: "local" } | { kind: "ssh"; host: string } = {
    kind: "local",
  },
  hostExec?: ExtensionContext["host"]["exec"],
): ExtensionContext {
  return {
    place: { role },
    workspace:
      role === "ui"
        ? undefined
        : { info: { id: "w", label: "w", folder: "/", machine } },
    host: { exec: hostExec },
  } as unknown as ExtensionContext;
}

const machine = part("machine");
let dir: string;

/** The group `pid` is in (else its id as a group): each process, as ps lists it. */
function groupOf(pid: number): string {
  const rows = spawnSync(
    "ps",
    ["-A", "-o", "pid=,ppid=,pgid=,stat=,command="],
    {
      encoding: "utf8",
    },
  )
    .stdout.split("\n")
    .map((row) => row.trim())
    .filter((row) => row !== "");
  const fields = (row: string) => row.split(/\s+/u);
  const own = rows.find((row) => fields(row)[0] === String(pid));
  const pgid = own === undefined ? String(pid) : fields(own)[2];
  const members = rows.filter((row) => {
    const [id, parent, group] = fields(row);
    return group === pgid || id === String(pid) || parent === String(pid);
  });
  return members.length === 0
    ? `no process of group ${String(pgid)} is left`
    : members.join("\n");
}

/**
 * How a cancelled run ended, within `ms`: a run still going then fails
 * with what is left of the group `pid` is in, which says whether the
 * group was signalled at all, a process of it outlived the signal, or
 * something outside it holds the pipes.
 */
async function endedWithin(
  ended: Promise<unknown>,
  ms: number,
  pid: () => number,
): Promise<unknown> {
  const slow = Symbol("slow");
  const outcome = await Promise.race([
    ended.then(
      () => "resolved",
      (failure: unknown) => failure,
    ),
    new Promise((resolve) => setTimeout(() => resolve(slow), ms)),
  ]);
  if (outcome === slow) {
    expect.fail(
      `not ended ${String(ms)} ms after the cancel:\n${groupOf(pid())}`,
    );
  }
  expect(outcome).toBeInstanceOf(ExecCancelled);
  const cause = (outcome as ExecCancelled).cause;
  expect(cause, `the group's kill failed: ${String(cause)}`).toBeUndefined();
  return outcome;
}

beforeAll(async () => {
  // Canonical: on a Mac tmpdir() is under /var, a symlink to /private/var.
  dir = await realpath(await mkdtemp(join(tmpdir(), "devhub-std-exec-")));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("std/exec in a machine part", () => {
  it("answers what a program wrote, in the part's environment with env laid over it", async () => {
    process.env["DEVHUB_STD_EXEC_BASE"] = "login";
    try {
      const { stdout } = await exec(
        machine,
        [
          "/bin/sh",
          "-c",
          'printf "%s %s %s" "$DEVHUB_STD_EXEC_BASE" "$EXTRA" "$(pwd)"',
        ],
        { cwd: dir, env: { EXTRA: "laid" } },
      );
      expect(stdout).toBe(`login laid ${dir}`);
      const removed = await exec(
        machine,
        ["/bin/sh", "-c", 'printf "%s" "${DEVHUB_STD_EXEC_BASE-none}"'],
        { env: { DEVHUB_STD_EXEC_BASE: undefined } },
      );
      expect(removed.stdout).toBe("none");
    } finally {
      delete process.env["DEVHUB_STD_EXEC_BASE"];
    }
  });

  it("passes argv as words, never through a shell", async () => {
    const { stdout } = await exec(machine, [
      "printf",
      "%s|",
      "a b",
      "$HOME",
      ";ls",
    ]);
    expect(stdout).toBe("a b|$HOME|;ls|");
  });

  it("writes stdin when given, and gives none otherwise", async () => {
    expect((await exec(machine, ["cat"], { stdin: "fed\n" })).stdout).toBe(
      "fed\n",
    );
    // Without stdin a program that reads it ends at once rather than hanging.
    expect((await exec(machine, ["cat"])).stdout).toBe("");
  });

  it("makes a non-zero exit an ExecError with its stderr", async () => {
    const failed = exec(machine, [
      "/bin/sh",
      "-c",
      "echo partial; echo first >&2; echo 'fatal: the reason' >&2; exit 3",
    ]);
    await expect(failed).rejects.toBeInstanceOf(ExecError);
    await expect(failed).rejects.toMatchObject({
      code: 3,
      signal: null,
      stdout: "partial\n",
      stderr: "first\nfatal: the reason\n",
      message: "/bin/sh exited with 3: fatal: the reason",
    });
  });

  it("says a missing program in DevHub's sentence, naming the search", async () => {
    const env = { PATH: `/nowhere/one:${dir}:/nowhere/two` };
    const missing = exec(machine, ["devhub-no-such-program"], { env });
    await expect(missing).rejects.toBeInstanceOf(ProgramUnavailable);
    const sentence = runtimeUnavailable({
      kind: "unavailable",
      configured: "devhub-no-such-program",
      lookup: { kind: "path", directories: env.PATH.split(":") },
    }).message;
    expect(sentence).toBe(
      `DevHub could not find 'devhub-no-such-program' on PATH (looked in: /nowhere/one, ${dir}, /nowhere/two).`,
    );
    await expect(missing).rejects.toThrow(sentence);
  });

  it("says a program is missing when a PATH directory cannot be searched", async () => {
    // As another user's home on PATH: execvp then answers EACCES, not
    // ENOENT (for root, who may search it, ENOENT).
    const closed = join(dir, "closed");
    await mkdir(closed, { mode: 0o000 });
    const env = { PATH: `${closed}:/usr/bin:/bin` };
    await expect(
      exec(machine, ["devhub-no-such-program"], { env }),
    ).rejects.toThrow(
      runtimeUnavailable({
        kind: "unavailable",
        configured: "devhub-no-such-program",
        lookup: { kind: "path", directories: env.PATH.split(":") },
      }).message,
    );
  });

  it("says it as DevHub does for a host, an explicit path, an empty PATH and a long one", async () => {
    const remote = part("machine", { kind: "ssh", host: "build-box" });
    const directories = Array.from({ length: 14 }, (_, i) => `/d${String(i)}`);
    const cases: [
      ExtensionContext,
      string,
      Record<string, string>,
      string | undefined,
    ][] = [
      [remote, "nope-xyz", { PATH: directories.join(":") }, "build-box"],
      [machine, "nope-xyz", { PATH: "" }, undefined],
      [machine, "./bin/nope", { PATH: "/usr/bin:/bin" }, undefined],
      [machine, "/abs/nope", { PATH: "/usr/bin:/bin" }, undefined],
    ];
    for (const [ctx, program, env, host] of cases) {
      const error = await exec(ctx, [program], { env, cwd: dir }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ProgramUnavailable);
      const lookup = program.includes("/")
        ? {
            kind: "explicit" as const,
            path: program.startsWith("/")
              ? program
              : `${dir}/${program.slice(2)}`,
          }
        : {
            kind: "path" as const,
            directories: env["PATH"]?.split(":").filter((d) => d !== "") ?? [],
          };
      expect((error as Error).message).toBe(
        runtimeUnavailable({
          kind: "unavailable",
          configured: program,
          lookup,
          machine: host === undefined ? {} : { host },
        }).message,
      );
    }
  });

  it("names a toolchain part's container, as its Runtime does", async () => {
    const toolchain = {
      place: { role: "toolchain" },
      workspace: {
        info: {
          machine: { kind: "ssh", host: "build-box" },
          container: { by: "name", name: "api" },
        },
      },
    } as unknown as ExtensionContext;
    await expect(
      exec(toolchain, ["nope-xyz"], { env: { PATH: "/a" } }),
    ).rejects.toThrow(
      "DevHub could not find 'nope-xyz' on PATH in the container api on build-box (looked in: /a).",
    );
  });

  it("tells a missing folder or interpreter from a missing program", async () => {
    await expect(
      exec(machine, ["true"], { cwd: join(dir, "gone") }),
    ).rejects.toThrow(
      `std/exec: true could not be started: ${join(dir, "gone")} is not a folder`,
    );
    const script = join(dir, "script");
    await writeFile(script, "#!/nowhere/interpreter\n");
    await chmod(script, 0o755);
    const error = await exec(machine, [script]).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ProgramUnavailable);
    expect((error as Error).message).toBe(
      `std/exec: ${script} could not be started: the interpreter its first line names is not there`,
    );
  });

  it("resolves a program as the place's search does", async () => {
    expect(await resolveProgram(machine, "sh")).toEqual({
      kind: "absolute_path",
      value: expect.stringMatching(/^\/.*\/sh$/u) as unknown,
    });
    expect(
      await resolveProgram(machine, "nope-xyz", { env: { PATH: "/a:/b" } }),
    ).toEqual({
      kind: "unavailable",
      configured: "nope-xyz",
      lookup: { kind: "path", directories: ["/a", "/b"] },
      place: { kind: "machine" },
    });
    const script = join(dir, "here");
    await writeFile(script, "#!/bin/sh\n");
    await chmod(script, 0o755);
    expect(await resolveProgram(machine, "./here", { cwd: dir })).toEqual({
      kind: "absolute_path",
      value: `${dir}/here`,
    });
  });

  it("streams lines as they are written, the last without a newline too", async () => {
    const stream = lines(machine, [
      "/bin/sh",
      "-c",
      "printf 'one\\r\\ntwo\\n'; sleep 0.2; printf 'three\\nfour'",
    ]);
    const seen: string[] = [];
    for await (const line of stream) seen.push(line);
    await stream.ended;
    expect(seen).toEqual(["one", "two", "three", "four"]);
  });

  it("reads a long stream while holding few lines for a slow reader", async () => {
    const stream = lines(machine, ["seq", "1", "20000"]);
    let count = 0;
    let last = "";
    for await (const line of stream) {
      count++;
      last = line;
      if (count % 5000 === 0) await new Promise((r) => setTimeout(r, 10));
    }
    await stream.ended;
    expect([count, last]).toEqual([20000, "20000"]);
  });

  it("ends a stream's failure in `ended`, not in its lines", async () => {
    const stream = lines(machine, ["/bin/sh", "-c", "echo a; exit 2"]);
    const seen: string[] = [];
    for await (const line of stream) seen.push(line);
    expect(seen).toEqual(["a"]);
    await expect(stream.ended).rejects.toBeInstanceOf(ExecError);
  });

  it("cancels: the program and its process group are killed", async () => {
    const marker = join(dir, "grandchild");
    const controller = new AbortController();
    const started = Date.now();
    const stream = lines(
      machine,
      ["/bin/sh", "-c", `(sleep 30; touch ${marker}) & echo $$ $!; sleep 30`],
      { signal: controller.signal },
    );
    // The first line alone: the lines end only once the program has.
    const line = await stream[Symbol.asyncIterator]().next();
    const [shell, grandchild] = String(line.value).split(" ").map(Number) as [
      number,
      number,
    ];
    controller.abort();
    await endedWithin(stream.ended, 3000, () => shell);
    expect(Date.now() - started).toBeLessThan(5000);
    await new Promise((r) => setTimeout(r, 100));
    expect(pidRunning(grandchild)).toBe(false);
  });

  it("kills what the program was starting as its group was signalled", async () => {
    const controller = new AbortController();
    const stream = lines(
      machine,
      ["/bin/sh", "-c", "sleep 30 & echo $$; wait"],
      { signal: controller.signal },
    );
    const line = await stream[Symbol.asyncIterator]().next();
    const shell = Number(line.value);
    // As macOS does to one that is not in the group yet: the shell alone.
    const real = process.kill.bind(process);
    const kill = vi
      .spyOn(process, "kill")
      .mockImplementationOnce((pid, signal) => real(-pid, signal));
    try {
      controller.abort();
      await endedWithin(stream.ended, 3000, () => shell);
      expect(kill.mock.calls[0]).toEqual([-shell, "SIGKILL"]);
    } finally {
      kill.mockRestore();
    }
  });

  it("cancels before it starts, and when a reader stops early", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      exec(machine, ["sleep", "30"], { signal: controller.signal }),
    ).rejects.toBeInstanceOf(ExecCancelled);
    const stream = lines(machine, ["/bin/sh", "-c", "echo $$; sleep 30"]);
    let shell = 0;
    for await (const line of stream) {
      shell = Number(line);
      break;
    }
    expect(shell).toBeGreaterThan(0);
    await endedWithin(stream.ended, 3000, () => shell);
  });
});

describe("std/exec in a ui part", () => {
  it("runs over host.exec, a non-zero exit an ExecError", async () => {
    const calls: (readonly string[])[] = [];
    const ui = part("ui", undefined, (argv) => {
      calls.push(argv);
      return Promise.resolve(
        argv[1] === "fail"
          ? { code: 1, stdout: "", stderr: "no\n" }
          : { code: 0, stdout: "ok\n", stderr: "" },
      );
    });
    expect(await exec(ui, ["gh", "status"])).toEqual({
      stdout: "ok\n",
      stderr: "",
    });
    await expect(exec(ui, ["gh", "fail"])).rejects.toMatchObject({
      name: "ExecError",
      code: 1,
      message: "gh exited with 1: no",
    });
    expect(calls).toEqual([
      ["gh", "status"],
      ["gh", "fail"],
    ]);
  });

  it("refuses what host.exec cannot honour, rather than imitating it", async () => {
    const ui = part("ui", undefined, () => {
      throw new Error("not to be called");
    });
    await expect(exec(ui, ["gh"], { cwd: "/x", stdin: "y" })).rejects.toThrow(
      "std/exec: a ui part runs programs through host.exec, which takes argv alone: cwd, stdin cannot be honoured there",
    );
    expect(() => lines(ui, ["gh"])).toThrow(
      /lines\(\) needs a machine or toolchain part/u,
    );
    await expect(resolveProgram(ui, "gh")).rejects.toThrow(
      /resolveProgram\(\) needs a machine or toolchain part/u,
    );
  });
});
