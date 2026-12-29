/**
 * A `machine` part's use of `std/exec` and `std/watch`, bundled and run by
 * `stdPlace.test.ts` under a part's Node flags, here and over the fake ssh.
 * It prints what it saw as one JSON line.
 *
 * argv: `{ work, linked, outside, host? }`: a folder it may read, a linked
 * worktree whose git directory it may not, a file it may not, and the SSH
 * host it stands on.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "../../../../packages/extension-api/devhub.js";
import {
  exec,
  lines,
} from "../../../../packages/extension-api/std/exec/index.js";
import {
  watchFolder,
  watchGit,
} from "../../../../packages/extension-api/std/watch/index.js";

const { work, linked, outside, host } = JSON.parse(process.argv[2] ?? "{}") as {
  work: string;
  linked: string;
  outside: string;
  host?: string;
};
// eslint-disable-next-line no-restricted-syntax -- run by Electron as Node, where no test runner is for `fakeOf`
const ctx = {
  place: { role: "machine", root: work },
  workspace: {
    info: {
      machine: host === undefined ? { kind: "local" } : { kind: "ssh", host },
    },
  },
} as unknown as ExtensionContext;

const said: Record<string, unknown> = {
  node: process.version,
  permission: (process as { permission?: unknown }).permission !== undefined,
};

const failure = (error: unknown) =>
  error instanceof Error
    ? { name: error.name, message: error.message }
    : { thrown: String(error) };

said["missing"] = await exec(ctx, ["devhub-no-such-program"]).then(
  () => "ran",
  failure,
);
said["path"] = process.env["PATH"];
said["environment"] = (
  await exec(ctx, ["/bin/sh", "-c", 'printf %s "$DEVHUB_STD_PROBE"'])
).stdout;

// A program written in Node reads what the part may not, and has the
// NODE_OPTIONS of the place (or of the call), never the part's flags.
const nodeSays = [
  process.execPath,
  "-e",
  `require("node:fs").readFileSync(${JSON.stringify(outside)}); process.stdout.write(process.env.NODE_OPTIONS ?? "none")`,
];
said["nodeProgram"] = [
  (await exec(ctx, nodeSays, { env: { NODE_OPTIONS: undefined } })).stdout,
  (await exec(ctx, nodeSays, { env: { NODE_OPTIONS: "--no-warnings" } }))
    .stdout,
];
said["part"] = (() => {
  try {
    readFileSync(outside);
    return "read";
  } catch (error: unknown) {
    return (error as { code?: string }).code;
  }
})();
said["equals"] = (await exec(ctx, [join(work, "a=b"), "one"])).stdout;
said["noInterpreter"] = await exec(ctx, [join(work, "lost")]).then(
  () => "ran",
  failure,
);
said["notItself"] = await exec(ctx, ["/bin/sh", "-c", "env no-such"]).then(
  () => "ran",
  failure,
);

const controller = new AbortController();
const started = Date.now();
const stream = lines(ctx, ["/bin/sh", "-c", "echo started; sleep 30"], {
  signal: controller.signal,
});
const seen: string[] = [];
for await (const line of stream) {
  seen.push(line);
  controller.abort();
}
said["cancelled"] = {
  lines: seen,
  ended: await stream.ended.then(() => "ok", failure),
  quickly: Date.now() - started < 5000,
};

let settled = 0;
const watch = await watchFolder(ctx, work, () => {
  settled++;
});
await exec(ctx, [
  "/bin/sh",
  "-c",
  'for i in 1 2 3 4 5; do echo "$i" > "$1/f$i"; sleep 0.1; done',
  "sh",
  work,
]);
await new Promise((resolve) => setTimeout(resolve, 1500));
watch.close();
said["burst"] = { mode: watch.mode, settled };

said["denied"] = await watchGit(ctx, linked, () => undefined).then((denied) => {
  denied.close();
  return "watched";
}, failure);

console.log(JSON.stringify(said));
