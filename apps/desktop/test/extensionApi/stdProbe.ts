/**
 * A `machine` part's use of `std/exec` and `std/watch`, bundled and run by
 * `stdPlace.test.ts` under a part's Node flags, here and over the fake ssh.
 * It prints what it saw as one JSON line.
 *
 * argv: `{ work, linked, host? }`: a folder it may read, a linked worktree
 * whose git directory it may not, and the SSH host it stands on.
 */

import type { ExtensionContext } from "../../../../packages/extension-api/devhub.js";
import {
  exec,
  lines,
} from "../../../../packages/extension-api/std/exec/index.js";
import {
  watchFolder,
  watchGit,
} from "../../../../packages/extension-api/std/watch/index.js";

const { work, linked, host } = JSON.parse(process.argv[2] ?? "{}") as {
  work: string;
  linked: string;
  host?: string;
};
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
