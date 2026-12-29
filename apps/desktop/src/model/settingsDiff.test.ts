/**
 * The diff a change to a settings file is asked about with
 * (`docs/decisions/settings-reload.md`): by key, in the file's own names,
 * old → new; a value never shown is named, not shown.
 */

import { describe, expect, it } from "vitest";
import {
  configChanges,
  configLines,
  defaultConfig,
  type Config,
} from "./config.js";
import {
  KEEP_LABEL,
  PENDING_LINES_SHOWN,
  pendingFits,
  pendingWords,
  RELOAD_LABEL,
  SHOW_ALL_LABEL,
} from "./pendingChange.js";
import {
  changeLine,
  documentChanges,
  documentLines,
  programChanges,
  tomlChanges,
  UNSHOWN_CHANGE,
} from "./settingsDiff.js";
import { valuesEqual } from "./tomlValue.js";

describe("the keys a document changes", () => {
  it("are each key whose value differs, by its path, old and new as TOML spells them", () => {
    expect(
      documentChanges(
        { general: { sound: true, seconds: 5 }, name: "a" },
        { general: { sound: false, seconds: 5 }, name: "b" },
      ),
    ).toEqual([
      { key: "general.sound", before: "true", after: "false" },
      { key: "name", before: '"a"', after: '"b"' },
    ]);
  });

  it("say a key that came or went, and quote a key that is not a bare one", () => {
    expect(
      documentChanges(
        { extensions: { "me/a": { enabled: true } } },
        { extensions: { "me/b": { enabled: true } }, secrets: {} },
      ),
    ).toEqual([
      { key: 'extensions."me/a".enabled', before: "true" },
      { key: 'extensions."me/b".enabled', after: "true" },
      { key: "secrets", after: "{}" },
    ]);
  });

  it("say a table or a list of tables that got its first entry, or lost its last, by the entry's keys alone", () => {
    const none = { env: {}, profiles: [] };
    const some = { env: { A: "1" }, profiles: [{ id: "x" }] };
    expect(documentChanges(none, some)).toEqual([
      { key: "env.A", after: '"1"' },
      { key: "profiles[x].id", after: '"x"' },
    ]);
    expect(documentChanges(some, none)).toEqual([
      { key: "env.A", before: '"1"' },
      { key: "profiles[x].id", before: '"x"' },
    ]);
  });

  it("name an element of an array of tables by its id or name, so one inserted moves no other", () => {
    expect(
      documentChanges(
        { profiles: [{ id: "claude", model: "a" }] },
        {
          profiles: [
            { id: "codex", model: "x" },
            { id: "claude", model: "b" },
          ],
        },
      ),
    ).toEqual([
      { key: "profiles[claude].model", before: '"a"', after: '"b"' },
      { key: "profiles[codex].id", after: '"codex"' },
      { key: "profiles[codex].model", after: '"x"' },
    ]);
    // No name of their own: by place.
    expect(
      documentChanges(
        { timers: [{ every: 1 }] },
        { timers: [{ every: 1 }, { every: 2 }] },
      ),
    ).toEqual([{ key: "timers[1].every", after: "2" }]);
  });

  it("say named elements that stand in another order, which none of their keys says", () => {
    const one = { id: "one", model: "a" };
    const two = { id: "two", model: "b" };
    expect(
      documentChanges({ profiles: [one, two] }, { profiles: [two, one] }),
    ).toEqual([
      {
        key: "profiles の順序",
        before: '[ "one", "two" ]',
        after: '[ "two", "one" ]',
      },
    ]);
    // One put in between moves no other.
    expect(
      documentChanges(
        { profiles: [one, two] },
        { profiles: [one, { id: "new" }, two] },
      ),
    ).toEqual([{ key: "profiles[new].id", after: '"new"' }]);
  });

  it("are never none in lines for documents that differ", () => {
    expect(documentLines({ a: 1 }, { a: 1 })).toEqual([]);
    expect(documentLines({ a: 1 }, { a: 2 })).toEqual(["a: 1 → 2"]);
    expect(valuesEqual({ a: { b: 1, c: 2 } }, { a: { c: 2, b: 1 } })).toBe(
      true,
    );
    expect(valuesEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    // A difference no line was made for is still said.
    expect(documentLines({ a: [1, 2] }, { a: [2, 1] }, [])).toEqual([
      UNSHOWN_CHANGE,
    ]);
  });

  it("take an array of values as one value", () => {
    expect(
      documentChanges({ access: [] }, { access: ["read", "type"] }),
    ).toEqual([{ key: "access", before: "[]", after: '[ "read", "type" ]' }]);
  });

  it("are none for the same document, whatever its order", () => {
    expect(
      documentChanges({ a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 }),
    ).toEqual([]);
  });
});

describe("a change, as a line", () => {
  it("is the key, the old value and the new", () => {
    expect(changeLine({ key: "a.b", before: "1", after: "2" })).toBe(
      "a.b: 1 → 2",
    );
    expect(changeLine({ key: "a.b", after: "2" })).toBe("a.b:（未設定）→ 2");
    expect(changeLine({ key: "a.b", before: "1" })).toBe("a.b: 1 →（未設定）");
    expect(changeLine({ key: "a.b", hidden: true })).toBe(
      "a.b: 値が変わります（値は表示しません）",
    );
  });
});

describe("what a settings.toml changes", () => {
  const base = defaultConfig();

  it("is nothing between the same settings", () => {
    expect(configChanges(base, structuredClone(base))).toEqual([]);
    expect(configLines(base, structuredClone(base))).toEqual([]);
  });

  it("names a grant an Agent would give itself, old and new", () => {
    const granted: Config = {
      ...base,
      secrets: { ...base.secrets, agent_access: ["secrets_for_programs"] },
    };
    expect(configChanges(base, granted).map(changeLine)).toEqual([
      'secrets.agent_access: [] → [ "secrets_for_programs" ]',
    ]);
  });

  it("names a key given in plain text without its value", () => {
    const withEnv = (value: string): Config => ({
      ...base,
      orchestrator: {
        ...base.orchestrator,
        env: { ...base.orchestrator.env, API_TOKEN: value },
      },
    });
    const lines = configChanges(withEnv("first-value"), withEnv("second-value"))
      .map(changeLine)
      .join("\n");
    expect(lines).toContain("API_TOKEN");
    expect(lines).not.toContain("first-value");
    expect(lines).not.toContain("second-value");
  });
});

describe("what a TOML file read as written changes", () => {
  it("is its keys' changes in lines; a file not there is an empty one", () => {
    expect(tomlChanges(undefined, 'a = 1\n[gopls]\nx = "y"\n')).toEqual([
      "a:（未設定）→ 1",
      'gopls.x:（未設定）→ "y"',
    ]);
    expect(tomlChanges("a = 1\n", "# why\na = 1\n")).toEqual([]);
    expect(tomlChanges("a = 1\n", undefined)).toEqual(["a: 1 →（未設定）"]);
  });

  it("is no diff when the file is not TOML now", () => {
    expect(tomlChanges("a = 1\n", "[a\n")).toBeUndefined();
  });
});

describe("what a program's text changes", () => {
  it("is the lines that differ, old then new", () => {
    expect(programChanges("a\nb\nc\nd\n", "a\nx\ny\nd\n")).toEqual([
      "- b",
      "- c",
      "+ x",
      "+ y",
    ]);
    expect(programChanges("a\nb\nc\nd\n", "x\nb\nc\ny\n")).toEqual([
      "- a",
      "+ x",
      "- d",
      "+ y",
    ]);
    expect(programChanges(undefined, "a\n")).toEqual(["+ a"]);
    expect(programChanges("a\r\n", "a\n")).toEqual([]);
    expect(programChanges("a\n", "a\n")).toEqual([]);
  });
});

describe("the question", () => {
  it("names the file and asks, shows the diff, and says what DevHub does until answered", () => {
    expect(pendingWords("settings.toml", ["a: 1 → 2"])).toEqual({
      summary:
        "settings.toml が DevHub の外で変更されました。再読み込みしますか?",
      detail: `a: 1 → 2\n「${RELOAD_LABEL}」を押すまで、DevHub はこれまでの内容で動作します。`,
    });
    expect(KEEP_LABEL).not.toBe(RELOAD_LABEL);
  });

  it("cuts a long diff short, saying how many lines more and how to see them; whole, it is every line", () => {
    const lines = Array.from(
      { length: PENDING_LINES_SHOWN + 3 },
      (_, index) => `k${String(index)}: 1 → 2`,
    );
    // Cut short, the answer that applies is not offered (`pendingFits`).
    expect(pendingFits(lines)).toBe(false);
    expect(pendingFits(lines.slice(0, PENDING_LINES_SHOWN))).toBe(true);
    const detail = pendingWords("settings.toml", lines).detail!.split("\n");
    expect(detail).toHaveLength(PENDING_LINES_SHOWN + 2);
    expect(detail.at(-2)).toBe(
      `ほか 3 行。「${SHOW_ALL_LABEL}」ですべて確かめてから再読み込みできます。`,
    );
    const whole = pendingWords("settings.toml", lines, true).detail!.split(
      "\n",
    );
    expect(whole.slice(0, -1)).toEqual(lines);
  });
});
