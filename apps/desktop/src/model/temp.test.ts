import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { makeSocketDir, makeTempDir, removeTempDirs } from "./temp.testKit.js";

const KIT = fileURLToPath(new URL("./temp.testKit.ts", import.meta.url));

/** `script`, in a process no run was opened for, with the kit as `kit`. */
const alone = (script: string) =>
  spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const kit = await import(${JSON.stringify(KIT)});\n${script}`,
    ],
    { encoding: "utf8", env: { PATH: process.env.PATH, TMPDIR: "/" } },
  );

it("makes them in the run's folder, one for sockets as short as can be", () => {
  expect(tmpdir()).toMatch(/^\/tmp\/dh\w{6}$/u);
  expect(dirname(makeSocketDir())).toBe(tmpdir());
  expect(makeSocketDir().length).toBeLessThanOrEqual(21);
  expect(makeTempDir("a-")).toMatch(/\/a-\w{6}$/u);
});

it("removes a tree its test made unreadable", () => {
  const directory = makeTempDir("shut-");
  mkdirSync(join(directory, "a", "b"), { recursive: true });
  writeFileSync(join(directory, "a", "b", "file"), "");
  chmodSync(join(directory, "a", "b"), 0);
  chmodSync(join(directory, "a"), 0);
  removeTempDirs();
  expect(existsSync(directory)).toBe(false);
});

it("ends a run with its process, however that fails", () => {
  const ran = alone(
    `process.stdout.write(kit.makeTempDir("x-")); throw new Error("a failure");`,
  );
  expect(ran.stderr).toContain("a failure");
  expect(ran.stdout).toMatch(/\/dh\w{6}\/x-\w{6}$/u);
  expect(existsSync(dirname(ran.stdout))).toBe(false);
});

it("removes what a killed run left as the next one starts, and no other folder", () => {
  const killed = alone(
    `const at = kit.makeTempDir("x-"); (await import("node:fs")).writeSync(1, at); process.kill(process.pid, "SIGKILL");`,
  );
  const left = dirname(killed.stdout);
  expect(existsSync(left)).toBe(true);
  // Of a machine that shares this `/tmp`: whether it still runs is not known.
  const elsewhere = alone(
    `const at = kit.makeTempDir("x-"); const fs = await import("node:fs"); fs.writeSync(1, at);
     fs.writeFileSync(at + "/../.devhub-test-run", ${JSON.stringify(`not-${hostname()}\n1\n`)}); process.kill(process.pid, "SIGKILL");`,
  );
  expect(alone(`kit.makeTempDir("x-");`).status).toBe(0);
  expect(existsSync(left)).toBe(false);
  expect(existsSync(dirname(elsewhere.stdout))).toBe(true);
  expect(existsSync(tmpdir())).toBe(true);
  rmSync(dirname(elsewhere.stdout), { recursive: true });
});
