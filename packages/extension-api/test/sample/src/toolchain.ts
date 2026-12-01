// The sample's `toolchain` part: Node in the Workspace's container, talking
// to its own declared server and to the machine part through the broker,
// and running and following its place's files with the standard library.
import type { ExtensionContext, Json } from "@devhub/api";
import { exec, lines, ProgramUnavailable } from "@devhub/api/std/exec";
import { logger } from "@devhub/api/std/log";
import { watchGit } from "@devhub/api/std/watch";

export async function activate(ctx: ExtensionContext): Promise<void> {
  const status = await ctx.languages.sendRequest<Json>(
    "rust-analyzer",
    "rust-analyzer/analyzerStatus",
    {},
  );
  ctx.languages.onNotification(
    "rust-analyzer",
    "experimental/serverStatus",
    (params) => {
      ctx.log.info(JSON.stringify(params));
    },
  );
  ctx.ui.notify("info", typeof status === "string" ? status : "status");
  const files = await ctx.part("machine").call<string[]>("changedFiles");
  ctx.log.info(`${files.length} changed`);
  const log = logger(ctx, { scope: "sample", level: "debug" });
  const root = ctx.place.root ?? "/";
  try {
    const { stdout } = await exec(ctx, ["cargo", "--version"], { cwd: root });
    log.info(stdout.trim());
  } catch (error) {
    if (error instanceof ProgramUnavailable) log.warn(error.message);
    else throw error;
  }
  const build = lines(ctx, ["cargo", "build", "--message-format=short"], {
    cwd: root,
  });
  for await (const line of build) log.debug(line);
  await build.ended;
  const watch = await watchGit(ctx, root, async () => {
    log.info((await exec(ctx, ["git", "rev-parse", "HEAD"])).stdout);
  });
  log.info(`following HEAD by ${watch.mode}`);
}
