// The page of every UI part: one web frame that links DevHub's parts
// (`docs/extensions.md`, "The UI parts"). What the page shows is all in
// `page/`; this part only opens it.
import type { ExtensionContext, PartModule } from "@devhub/api";

const part: PartModule = {
  activate(ctx: ExtensionContext) {
    ctx.pages.onOpen((page) => {
      page.render([
        { type: "frame", id: "parts", source: { page: "index.html" } },
      ]);
    });
    ctx.commands.register("show", () => undefined, { title: "Show the parts" });
  },
};

export const { activate } = part;
