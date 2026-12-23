import { describe, expect, it } from "vitest";
import { defaultConfig } from "./config.js";
import { keyEdits, listEdits, setTo, withEdits } from "./settingsChange.js";

const AT = ["claude", "api_keys"] as const;
const shipped = defaultConfig();
const keys = (api_keys: readonly string[]) => ({
  ...shipped,
  claude: { ...shipped.claude, api_keys },
});

/** What the edits that make `before` `after` make of `now`. */
const made = (
  before: readonly string[],
  after: readonly string[],
  now: readonly string[] = before,
) => withEdits(keys(now), listEdits(AT, before, after)).claude.api_keys;

describe("the edits of a list", () => {
  it("make the one the other, entries that are the same too", () => {
    const lists = [
      [],
      ["a"],
      ["a", "b", "c"],
      ["c", "a", "b"],
      ["b", "a"],
      ["a", "a", "a"],
      ["a", "b", "a"],
      ["b", "a", "a", "c", "b"],
      ["x", "c", "y", "a"],
    ];
    for (const before of lists)
      for (const after of lists) expect(made(before, after)).toEqual(after);
  });

  it("are of what they name, in a list somebody else changed", () => {
    expect(made(["a", "b"], ["b"], ["n", "a", "b"])).toEqual(["n", "b"]);
    expect(made(["a", "b"], ["a", "c"], ["n", "a", "b"])).toEqual([
      "n",
      "a",
      "c",
    ]);
    expect(made(["a", "b"], ["a", "b", "c"], ["a", "b", "n"])).toEqual([
      "a",
      "b",
      "n",
      "c",
    ]);
    expect(made(["a", "b"], ["b"], ["b"])).toEqual(["b"]);
  });
});

describe("a change of a key", () => {
  it("leaves every other key as it is by then", () => {
    const now = defaultConfig();
    const next = withEdits(now, [
      setTo(["general", "notice_seconds"], 31),
      setTo(["orchestrator", "effort"], "high"),
      setTo(["orchestrator", "effort"], undefined),
    ]);
    expect(next).toEqual({
      ...now,
      general: { ...now.general, notice_seconds: 31 },
    });
  });

  it("of an entry is of that one's keys that differ", () => {
    const profile = { id: "a", args: ["-v"], kind: "codex", bare: true };
    expect(
      keyEdits([{ entry: "a" }], profile, {
        id: "a",
        args: ["-v", "-x"],
        kind: "codex",
        bare: undefined,
      }),
    ).toEqual([
      { kind: "add", at: [{ entry: "a" }, "args"], value: "-x" },
      { kind: "remove", at: [{ entry: "a" }, "bare"] },
    ]);
  });

  it("of an entry that is not there any more is refused, and its removal is done", () => {
    const at = ["workspace_sources", { entry: "gone" }] as const;
    const now = defaultConfig();
    expect(() =>
      withEdits(now, [{ kind: "set", at: [...at, "path"], value: "~/x" }]),
    ).toThrow("もうありません");
    expect(withEdits(now, [{ kind: "remove", at }])).toEqual(now);
  });
});
