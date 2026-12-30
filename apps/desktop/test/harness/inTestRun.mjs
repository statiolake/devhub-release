// A command as a run of tests of its own: its temporary place is the run's
// folder (`model/temp.testKit.ts`), also named DEVHUB_TEST_SCRATCH, and goes
// once the command and what it started have ended.
//
//     node test/harness/inTestRun.mjs <command> [argument]...
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { openTestRun } from "../../src/model/temp.testKit.ts";

const run = openTestRun();
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, {
  stdio: "inherit",
  env: { ...process.env, DEVHUB_TEST_SCRATCH: run.folder },
});
// This one stays to clear up: the command ends by the signal.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  process.exitCode = code ?? 128 + constants.signals[signal];
});
