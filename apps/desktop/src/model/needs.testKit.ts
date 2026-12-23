/**
 * What a test needs that a machine or a tree may not have: said once, and
 * said by the run where it is missing. A test skipped any other way is one
 * nobody hears was not checked (`eslint.config.js` refuses it).
 *
 * The reason is the test's `meta.notChecked`: `scripts/test-local.sh` ends
 * with each reason and how many tests it kept from running.
 */

import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { TestContext, TestOptions } from "vitest";

declare module "vitest" {
  interface TaskMeta {
    /** Why this test was skipped: what is missing, and what brings it. */
    notChecked?: string;
  }
}

/** What is missing and what brings it; undefined where it is there. */
export type Lack = string | undefined;

/**
 * The options of a test, or of a suite, that runs only where nothing of
 * `lacks` is missing: `it(name, needs(lacksGo()), …)`. A suite's hooks do not
 * run either.
 */
export function needs(...lacks: readonly Lack[]): TestOptions {
  const missing = lacks.filter((one) => one !== undefined);
  return missing.length === 0
    ? {}
    : { skip: true, meta: { notChecked: missing.join(" ") } };
}

/** Skip the running test where `lack` is one: for what only the test itself can see. */
export function skipFor(
  context: Pick<TestContext, "skip" | "task">,
  lack: Lack,
): void {
  if (lack === undefined) return;
  context.task.meta.notChecked = lack;
  context.skip(lack);
}

/** `program` is not on PATH, and what brings it. */
export function lacksProgram(program: string, brings: string): Lack {
  const found = (process.env["PATH"] ?? "").split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, program), constants.X_OK);
      return folder !== "";
    } catch {
      return false;
    }
  });
  return found ? undefined : `There is no ${program} on PATH: ${brings}.`;
}

/** Go, which builds the `devhub` command the test runs. */
export const lacksGo = (): Lack =>
  lacksProgram("go", "install Go (https://go.dev/dl/)");

/** The machine's own OpenSSH. */
export const lacksOpenSsh = (program: "ssh" | "ssh-keygen"): Lack =>
  lacksProgram(program, "`apt-get install openssh-client`");

export const lacksLinux = (): Lack =>
  process.platform === "linux"
    ? undefined
    : "This is not Linux: run the tests on a Linux machine.";

/** A C compiler, for the helpers DevHub builds. */
export const lacksCompiler = (): Lack =>
  lacksProgram(
    "cc",
    "`apt-get install gcc`, or `xcode-select --install` on a Mac",
  );
