// The sample's `machine` part: Node in the Workspace's machine, under its
// seat belt. It answers the ui part and follows the active editor.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionContext } from "@devhub/api";

const run = promisify(execFile);

export async function activate(ctx: ExtensionContext): Promise<void> {
  const root = ctx.place.root ?? "/";
  ctx.handle("changedFiles", async () => {
    const { stdout } = await run("git", ["diff", "--name-only"], { cwd: root });
    return stdout.split("\n").filter((line) => line !== "");
  });
  const workspace = ctx.workspace;
  if (!workspace) throw new Error("a machine part always has its Workspace");
  ctx.ui.onDidChangeActive(async (active) => {
    if (!active) return;
    const { text, version } = await workspace.editor.read(active.file);
    if (version !== undefined && text.startsWith("TODO")) {
      await workspace.editor.edit(
        active.file,
        [
          {
            range: {
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: 1,
              endColumn: 5,
            },
            text: "DONE",
          },
        ],
        { version },
      );
    }
    workspace.editor
      .decorations("todo")
      .set(active.file, [
        { range: active.selections[0]!, role: "accent", after: "here" },
      ]);
    workspace.editor.diagnostics("sample").set(active.file, []);
  });
  const docs = await workspace.editor.documents();
  ctx.log.info(`${docs.length} buffers`);
  await workspace.terminal.run(["git", "log"], { title: "log", in: "machine" });
  await workspace.storage.set("seen", { at: Date.now() });
  const list = await workspace.editor.listBuffer("Log", "", { follow: true });
  list.append("one\n");
  list.close();
}

export function deactivate(): void {}
