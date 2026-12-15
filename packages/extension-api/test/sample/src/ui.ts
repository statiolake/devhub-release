// The sample's `ui` part: a Worker with no Node. It draws the page, asks the
// machine part for files and sends a line to the Agent beside the Workspace.
import {
  PermissionError,
  apiVersion,
  type ExtensionContext,
  type Page,
  type PageNode,
  type PartModule,
} from "@devhub/api";
import { exec } from "@devhub/api/std/exec";
import { logger } from "@devhub/api/std/log";

const version: 4 = apiVersion;

function tree(files: readonly string[], interval: number): PageNode[] {
  return [
    {
      type: "toolbar",
      items: [
        {
          kind: "button",
          action: "refresh",
          label: "Refresh",
          key: "r",
          icon: "refresh",
        },
        {
          kind: "text",
          text: `every ${interval} ms (API ${version})`,
          tone: "info",
        },
      ],
    },
    files.length === 0
      ? {
          type: "empty",
          message: "No files",
          buttons: [{ action: "refresh", label: "Look again" }],
        }
      : {
          type: "list",
          id: "files",
          sections: [
            {
              id: "changed",
              title: "Changed",
              rows: files.map((file) => ({
                id: file,
                label: file,
                tone: "changed",
                actions: [{ name: "open", label: "Open", key: "e" }],
                menu: [{ action: "copy", label: "Copy path" }],
              })),
            },
          ],
        },
    {
      type: "diffView",
      id: "diff",
      layout: "inline",
      old: { text: "a\n" },
      new: { file: "/src/a.rs" },
      marks: [{ line: 1, side: "new", glyph: "•", tone: "accent" }],
      actions: [
        { name: "comment", label: "Comment", key: "c" },
        {
          name: "edit",
          label: "Open in the Editor",
          key: "e",
          overrides: ["e"],
        },
      ],
    },
  ];
}

const part: PartModule = {
  async activate(ctx: ExtensionContext) {
    const interval = ctx.settings.get<number>("interval");
    ctx.pages.onOpen((page: Page, workspace) => {
      const draw = async () => {
        const files = await ctx.part("machine").call<string[]>("changedFiles");
        page.render(tree(files, interval));
        page.setBadge(files.length);
      };
      page.onDidShow(() => void draw());
      page.onAction(async (name, item) => {
        if (name === "copy" && item.row) await ctx.clipboard.write(item.row);
        if (name === "open" && item.row) {
          const target = await ctx.workspaces.get(workspace.id);
          await target.editor.open(item.row, {
            at: { lineNumber: 1, column: 1 },
            reveal: true,
          });
        }
        if (name === "comment" && item.view) {
          const agent = await ctx.agents.beside(workspace.id);
          if (agent)
            await ctx.agents.send(
              agent.id,
              `line ${item.view.cursor.new ?? item.view.cursor.line}`,
            );
        }
      });
    });
    ctx.commands.register(
      "open",
      async (args) => {
        const answer = await ctx.ui.ask("Open?", [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ]);
        if (answer === "yes") ctx.log.info(`open ${args.join(" ")}`);
      },
      { title: "Open it", complete: () => ["now", "later"] },
    );
    const log = logger(ctx).child("ui");
    log.info((await exec(ctx, ["gh", "--version"])).stdout);
    try {
      const token = await ctx.secrets.get("token");
      ctx.log.info(token === undefined ? "no token" : "a token");
    } catch (error) {
      if (error instanceof PermissionError)
        ctx.log.error(`${error.capability}: ${error.hostsLine ?? ""}`);
    }
  },
};

export const { activate } = part;
