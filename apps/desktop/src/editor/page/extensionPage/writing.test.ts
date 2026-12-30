/**
 * What the person writes in a page (a form's text, a diff's comment) gets
 * to the page's part whatever they do next, and is still on the page when
 * it could not be sent.
 */

import { anExtension } from "../../../model/ids.testKit";
import { beforeEach, describe, expect, it } from "vitest";
import type { PageNode } from "../../../../../../packages/extension-api/devhub";
import type { RpcPeer } from "../../../ipc/extensionHost";
import { fakeOf } from "../../../model/fake.testKit";
import type { Wording } from "../../../model/notice";
import { PageSurface, type ExtensionPage } from "./surface";

const FORM: PageNode = {
  type: "form",
  id: "opts",
  change: "set",
  fields: [
    { kind: "text", id: "name", label: "Name", value: "x" },
    { kind: "text", id: "note", label: "Note", value: "" },
    { kind: "checkbox", id: "on", label: "On", value: false },
    { kind: "button", action: "run", label: "Run" },
  ],
};
const BAR: PageNode = {
  type: "toolbar",
  id: "bar",
  items: [{ kind: "button", action: "send", label: "Send" }],
};
const ROWS: PageNode = {
  type: "list",
  id: "files",
  rows: [{ id: "a", label: "a" }],
};
const TABLE: PageNode = {
  type: "table",
  id: "runs",
  columns: [{ id: "n", label: "N", sortable: true }],
  rows: [{ id: "r", cells: { n: 1 } }],
};
const CODE: PageNode = {
  type: "codeView",
  id: "code",
  source: { text: "a" },
};
const diff = (value = "", id = "c1"): PageNode => ({
  type: "diffView",
  id: "diff",
  layout: "inline",
  old: { text: "a" },
  new: { text: "b" },
  composer: {
    id,
    line: 1,
    side: "new",
    value,
    change: "wrote",
    submit: { name: "submit", label: "Submit" },
    cancel: { name: "cancel", label: "Cancel" },
  },
});

/** One run of the UI host: what it is told, and its part's renders. */
function aHost() {
  const heard = new Map<string, (params: unknown) => void>();
  const told: string[] = [];
  const state = { closed: false };
  const rpc = fakeOf<RpcPeer>("RpcPeer", {
    get closed() {
      return state.closed;
    },
    on: (method: string, listener: (params: unknown) => void) => {
      heard.set(method, listener);
    },
    notify: (_method: string, params: unknown) => {
      const said = params as {
        event: string;
        name?: string;
        item?: { field?: { id: string; value: unknown } };
      };
      const field = said.item?.field;
      told.push(
        said.event !== "action"
          ? said.event
          : field === undefined
            ? String(said.name)
            : `${String(said.name)} ${field.id}=${String(field.value)}`,
      );
    },
    request: () => new Promise(() => undefined),
  });
  return {
    rpc,
    told,
    render: (regions: readonly PageNode[]) =>
      heard.get("page/render")?.({ surfacePage: "p", regions }),
    end: () => {
      state.closed = true;
    },
  };
}

let surface: PageSurface;
let page: ExtensionPage;
let host: ReturnType<typeof aHost>;
let said: Wording[];
beforeEach(() => {
  said = [];
  surface = new PageSurface();
  surface.say = (words) => {
    said.push(words);
  };
  host = aHost();
  surface.connect(host.rpc);
  page = surface.open("p", anExtension("owner/ext"));
  host.render([FORM, BAR, ROWS, TABLE, CODE, diff()]);
});

/** The field named, entered and typed in. */
const write = (text: string) => {
  page.pressField("opts", 0);
  page.typeField(text);
};

describe("a form's text left by", () => {
  it.each<readonly [string, () => void, readonly string[]]>([
    ["its own button", () => page.pressField("opts", 3), ["run"]],
    ["another field", () => page.pressField("opts", 1), []],
    ["a checkbox", () => page.pressField("opts", 2), ["set on=true"]],
    ["a toolbar's button", () => page.pressStrip("bar", 0), ["send"]],
    ["a row", () => page.click("files", "a"), []],
    ["a table's row", () => page.clickTableRow("runs", "r"), []],
    ["a table's heading", () => page.sortTable("runs", 0), []],
    ["a code view", () => page.clickView("code"), []],
    [
      "an action of its own (a double click)",
      () => page.act("activate", {}),
      ["activate"],
    ],
    ["a key", () => page.key("j"), []],
    [
      "the part's own reveal",
      () => page.reveal({ node: "files", row: "a" }),
      [],
    ],
    ["<Esc>", () => page.leaveField(), []],
    ["the page going out of sight", () => page.setShown(false), ["hide"]],
    ["the page closing", () => surface.close("p"), ["close"]],
    ["a render without it", () => host.render([BAR]), []],
  ])("%s is told first", (_by, leave, then) => {
    page.setShown(true);
    host.told.length = 0;
    write("xyz");
    leave();
    expect(host.told).toEqual(["set name=xyz", ...then]);
    expect(said).toEqual([]);
  });

  it("pressed again where it is typed in goes on", () => {
    write("xyz");
    page.pressField("opts", 0);
    expect(host.told).toEqual([]);
    expect(page.state.forms.get("opts")?.draft?.text).toBe("xyz");
  });

  it("goes on in its field when the part puts another before it", () => {
    write("xyz");
    if (FORM.type !== "form") return;
    const more = { kind: "text", id: "new", label: "New", value: "" } as const;
    host.render([{ ...FORM, fields: [more, ...FORM.fields] }]);
    page.leaveField();
    expect(host.told).toEqual(["set name=xyz"]);
  });
});

describe("a comment being written", () => {
  it("is told before a button elsewhere in the page is pressed", () => {
    page.writeComment("diff", "why");
    page.pressStrip("bar", 0);
    expect(host.told).toEqual(["wrote c1=why", "send"]);
  });

  it("is told before its submit, and not at all by its cancel", () => {
    page.writeComment("diff", "why");
    page.endComment("diff", "submit");
    expect(host.told).toEqual(["wrote c1=why", "submit c1=why"]);
    host.told.length = 0;
    page.writeComment("diff", "why not");
    page.endComment("diff", "cancel");
    page.leaveField();
    expect(host.told).toEqual(["cancel c1=why not"]);
  });

  it("is not taken back by the part's echo of what it was", () => {
    page.writeComment("diff", "why");
    page.leaveField();
    page.writeComment("diff", "why not");
    host.render([diff("why")]);
    expect(page.state.composers.get("diff")?.draft.text).toBe("why not");
    page.leaveField();
    // The part's word is taken when nothing is being written.
    host.render([diff("")]);
    expect(page.state.composers.get("diff")?.draft.text).toBe("");
  });

  it("is told when another takes its place", () => {
    page.writeComment("diff", "why");
    host.render([diff("", "c2")]);
    expect(host.told).toEqual(["wrote c1=why"]);
    expect(page.state.composers.get("diff")?.draft.text).toBe("");
  });
});

describe("with no UI host to tell", () => {
  it("a form's text stays in its field, said so, and is told to the next host", () => {
    write("xyz");
    host.end();
    page.pressField("opts", 3);
    expect(said).toHaveLength(1);
    expect(page.state.forms.get("opts")?.draft?.text).toBe("xyz");

    surface.hostDown("it ended");
    const next = aHost();
    surface.connect(next.rpc);
    // Its part has drawn nothing yet: it hears nothing.
    page.pressField("opts", 3);
    expect(said).toHaveLength(2);
    next.render([FORM]);
    page.pressField("opts", 3);
    expect(next.told).toEqual(["set name=xyz", "run"]);
  });

  it("a comment stays, submitted or left, and is told to a next host that has no place for it", () => {
    page.writeComment("diff", "why");
    host.end();
    page.endComment("diff", "submit");
    page.leaveField();
    expect(said).toHaveLength(2);
    surface.hostDown("it ended");
    expect(page.state.composers.get("diff")?.draft.text).toBe("why");
    const next = aHost();
    surface.connect(next.rpc);
    next.render([BAR]);
    expect(next.told).toEqual(["wrote c1=why"]);
  });

  it("a button says it was not pressed; a page closed gives what was written in it", () => {
    host.end();
    page.pressStrip("bar", 0);
    expect(said).toHaveLength(1);
    page.writeComment("diff", "why");
    surface.close("p");
    expect(said).toHaveLength(2);
    expect(said[1]?.technical).toBe("why");
  });
});
