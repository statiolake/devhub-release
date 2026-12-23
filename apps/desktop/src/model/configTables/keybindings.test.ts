import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../config.js";
import {
  fileOf,
  codeOf,
  refusalOf,
  settings,
  VERSION,
} from "../config.testKit.js";
import { configOntoDocument } from "../configWriting.js";

describe("the keyboard, as the file spells it", () => {
  it("has no bindings of the person's by default", () => {
    // The person's entries over DevHub's defaults, not the whole table: a
    // file that stated every binding would delete whatever DevHub adds next.
    expect(defaultConfig().keybindings).toEqual([]);
    expect(fileOf(defaultConfig())).not.toContain("keybindings");
  });

  it("reads [[keybindings]] entries: keys, in (one place or a list), command, args", () => {
    const config = parseConfig(`
${VERSION}

[[keybindings]]
keys = "<D-q>N"
in = "global"
command = "previous_workspace"

[[keybindings]]
keys = ">"
in = ["visual"]
command = "keys"
args = [">gv"]

[[keybindings]]
keys = "<D-q>g"
in = "global"
command = ""
`);
    // Stored exactly as the file spells it.
    expect(config.keybindings).toEqual([
      {
        keys: "<D-q>N",
        in: ["global"],
        command: "previous_workspace",
        args: [],
      },
      { keys: ">", in: ["visual"], command: "keys", args: [">gv"] },
      { keys: "<D-q>g", in: ["global"], command: "", args: [] },
    ]);
  });

  it("survives a round trip through the document", () => {
    const config = parseConfig(`
${VERSION}

[[keybindings]]
keys = "Y"
in = ["normal", "visual"]
command = "user:copyPath"
args = ["line"]
`);
    expect(parseConfig(fileOf(config)).keybindings).toEqual(config.keybindings);
  });

  it("keeps the file the person wrote when only a binding changed", () => {
    const source = `# mine
${VERSION}

[[keybindings]]
keys = "<D-q><D-j>"
in = "global"
command = "next_tab"
`;
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      keybindings: [{ ...config.keybindings[0], command: "previous_tab" }],
    });
    expect(written).toContain("# mine");
    expect(written).toContain("previous_tab");
  });

  it("says where show_review went: the Review extension's page command", () => {
    expect(
      refusalOf(
        settings(
          `[[keybindings]]\nkeys = "<D-q><D-r>"\nin = "global"\ncommand = "show_review"\n`,
        ),
      ),
    ).toMatchObject({
      code: "unknown_command",
      hint: expect.stringMatching(
        /show_review は DevHub のレビュータブとともになくなりました。.*show_page:statiolake\/review-relay/u,
      ) as unknown,
    });
  });

  it("says where the Review tab's texts went: the extension's settings", () => {
    for (const name of [
      "review_comment",
      "review_submitted",
      "review_question",
    ]) {
      expect(
        refusalOf(settings(`[orchestrator.texts]\n${name} = "x"\n`)),
      ).toMatchObject({
        code: "invalid_orchestrator_text",
        path: `orchestrator.texts.${name}`,
        hint: expect.stringMatching(
          new RegExp(
            `^${name} は Review 拡張機能の設定になりました \\(statiolake/review-relay\\): editor-settings.toml に \\[review\\] ${name}`,
            "u",
          ),
        ) as unknown,
      });
    }
  });

  const entry = (keys: string, place: string, command: string) =>
    settings(
      `[[keybindings]]\nkeys = ${JSON.stringify(keys)}\nin = ${JSON.stringify(place)}\ncommand = ${JSON.stringify(command)}\n`,
    );

  it("refuses a command id nobody has, naming it", () => {
    expect(refusalOf(entry("<D-q>g", "global", "teleport"))).toMatchObject({
      code: "unknown_command",
      path: "keybindings[0].command",
      hint: expect.stringContaining(
        "teleport というコマンドはありません",
      ) as unknown,
    });
  });

  it("refuses a key that is not one, and a place that is not one", () => {
    expect(refusalOf(entry("<D-q><Ecs>", "global", "next_tab"))).toMatchObject({
      code: "invalid_keybinding",
      path: "keybindings[0].keys",
    });
    expect(refusalOf(entry("<D-q>g", "everywhere", "next_tab"))).toMatchObject({
      code: "invalid_keybinding",
      path: "keybindings[0].in",
    });
  });

  it("refuses an Editor command bound outside the Editor's modes", () => {
    expect(
      refusalOf(entry("<D-q>g", "global", "action:diagnosticFloat")),
    ).toMatchObject({ code: "invalid_keybinding", path: "keybindings[0].in" });
  });

  it("refuses two of the person's own on the same keys in one place: a key does one thing", () => {
    expect(
      codeOf(() =>
        parseConfig(
          settings(
            `[[keybindings]]\nkeys = "<D-q><lt>"\nin = "global"\ncommand = "previous_tab"\n[[keybindings]]\nkeys = "<D-q><lt>"\nin = "global"\ncommand = "next_tab"\n`,
          ),
        ),
      ),
    ).toBe("invalid_keybinding");
  });

  it("refuses a binding that is a prefix of another, so one could never run", () => {
    expect(refusalOf(entry("<D-q>", "global", "next_tab"))).toMatchObject({
      code: "invalid_keybinding",
      hint: expect.stringContaining("もう一方の始まり") as unknown,
    });
  });

  it("refuses a value of the wrong type", () => {
    expect(
      codeOf(() =>
        parseConfig(
          settings(
            `[[keybindings]]\nkeys = 3\nin = "global"\ncommand = "next_tab"\n`,
          ),
        ),
      ),
    ).toBe("invalid_type");
  });

  it("refuses an unknown key in an entry, like everywhere else", () => {
    expect(
      codeOf(() =>
        parseConfig(
          settings(
            `[[keybindings]]\nkeys = "<D-q>g"\nin = "global"\ncommand = "next_tab"\nwhen = "x"\n`,
          ),
        ),
      ),
    ).toBe("unknown_key");
  });

  it("refuses the old [keybindings] prefix and chords, saying how to write them now", () => {
    for (const text of [
      settings(`[keybindings]\nprefix = "Cmd+q"\n`),
      settings(`[keybindings.chords]\ng = "next_tab"\n`),
    ]) {
      expect(refusalOf(text)?.hint, text).toMatch(/\[\[keybindings\]\]/u);
    }
  });
});
