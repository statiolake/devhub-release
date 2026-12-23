import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Refusal } from "./refusal.js";
import { updateTomlDocument } from "./tomlDocument.js";
import { readBack } from "./tomlReadBack.js";
import { parseTomlDocument, parseTomlValue } from "./tomlSource.js";
import { type TomlValue } from "./tomlValue.js";

describe("the text read back before it is written", () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(console, "error").mockImplementation((line: string) => {
      logged.push(line);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The refusal of `made` as the text of `source` changed to say `desired`; undefined: it is taken. */
  function refusalOf(
    source: string,
    desired: Record<string, TomlValue>,
    made: string,
  ): Refusal | undefined {
    try {
      expect(
        readBack(parseTomlDocument(source), desired, made, "settings.toml"),
      ).toBe(made);
      return undefined;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return error;
    }
  }

  it("is refused where it does not parse, the key to write by hand named", () => {
    const source = [
      "[[things]]",
      'id = "a"',
      "",
      "[[things]]",
      'id = "b"',
      "# one",
      "[[things.rows]]",
      "n = 1",
      'v = "p" # v',
      "# two",
      "[[things.rows]]",
      "n = 2 # n",
      "",
      "[[things]]",
      'id = "c"',
      "",
    ].join("\n");
    const desired: Record<string, TomlValue> = {
      things: [
        { id: "a" },
        { id: "c" },
        { id: "b", rows: [{ n: 2 }, { n: 1, v: "sesame" }] },
      ],
    };
    const right = updateTomlDocument(source, desired);
    expect(parseTomlValue(right)).toEqual(desired);
    expect(refusalOf(source, desired, right)).toBeUndefined();
    expect(logged).toEqual([]);

    // A change made twice, the second time over text that is gone.
    const refusal = refusalOf(
      source,
      desired,
      right.replace('id = "b"\n', 'id = "b"\n v\n'),
    );
    expect(refusal?.shown).toBe(
      "変更を保存しませんでした。settings.toml は元のままです。DevHub が書こうとした内容を読み直すと、求めた変更と違っていました（DevHub の不具合です）。settings.toml を開いて、things を直接書き換えてください。",
    );
    expect(refusal?.message).toContain("11 行目が TOML として読めません");
    expect(logged).toEqual([
      expect.stringMatching(
        /^\[devhub\] settings\.toml was not written: .* does not parse at line 11: /u,
      ),
    ]);
    expect(`${refusal?.message ?? ""}${logged.join("")}`).not.toContain(
      "sesame",
    );
  });

  it("is refused where it says something else, each path on the log and no value", () => {
    const source = 'key = "old"\n[box]\nwide = 1\n[box.env]\n"A.B" = "x"\n';
    const desired = {
      key: "old",
      box: { wide: 2, env: { "A.B": "sesame" } },
    };
    const refusal = refusalOf(
      source,
      desired,
      'key = "old"\n[box]\nwide = 2\nmore = 1\n',
    );
    expect(refusal?.shown).toContain(
      'settings.toml を開いて、box.wide、box.env."A.B" を直接書き換えてください。',
    );
    expect(refusal?.message).toContain('box.more, box.env."A.B"');
    expect(logged).toEqual([
      expect.stringContaining('at box.more, box.env."A.B"'),
    ]);
    expect(`${refusal?.message ?? ""}${logged.join("")}`).not.toContain(
      "sesame",
    );
  });

  it("may leave out a table with nothing in it: dots alone cannot say it", () => {
    expect(refusalOf("box.wide = 1\n", { box: {} }, "")).toBeUndefined();
    expect(refusalOf("[box]\nwide = 1\n", {}, "[box]\n")).toBeDefined();
  });

  it("says on the log where a comment is lost though its key stays, and refuses nothing", () => {
    const source = [
      "# sesame",
      "",
      "size = 1 # how large",
      "# about the box",
      "[box]",
      "wide = 2 # cells",
      "",
    ].join("\n");
    expect(
      refusalOf(
        source,
        { size: 1, box: { wide: 3 } },
        "size = 1\n[box]\nwide = 3 # cells\n",
      ),
    ).toBeUndefined();
    expect(logged).toEqual([
      "[devhub] settings.toml: a save lost the comment on line 1, which is on no key",
      "[devhub] settings.toml: a save lost the comment on line 3, which is on size",
      "[devhub] settings.toml: a save lost the comment on line 4, which is on box",
    ]);
    logged.length = 0;
    expect(
      refusalOf(source, { size: 1 }, "# sesame\n\nsize = 1 # how large\n"),
    ).toBeUndefined();
    expect(logged).toEqual([]);
  });

  it("is what it was for a value that is only ever itself: a date, nan", () => {
    const source =
      "day = 1979-05-27 # birth\nat = 07:32:00\nodd = nan\nsize = 1\n";
    expect(
      updateTomlDocument(source, {
        ...(parseTomlValue(source) as Record<string, TomlValue>),
        size: 2,
      }),
    ).toBe(source.replace("size = 1", "size = 2"));
  });
});
