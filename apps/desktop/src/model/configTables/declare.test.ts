import { ok, refused } from "../result.js";
import { describe, expect, it } from "vitest";
import {
  defaultsOf,
  permissionsOf,
  settingValueRefusal,
  retiredKeysOf,
  setting,
  settingsOf,
  settledSetting,
  type ConfigTable,
} from "./declare.js";
import { documentOf, readValue, wrongIn } from "./fileValues.js";
import { SETTINGS_FILE } from "./index.js";
import { SSH } from "./ssh.js";

const TABLE = {
  kind: "table",
  name: "t",
  keys: {
    size: setting(
      { type: "number", minimum: 1 },
      { default: 2, refused: "invalid_appearance", means: "", example: 3 },
    ),
    folder: setting(
      { type: "string" },
      {
        kept: (value) => value.trim() || undefined,
        means: "",
        example: "/a",
      },
    ),
    inner: {
      kind: "table",
      keys: {
        open: setting(
          { type: "boolean" },
          {
            default: true,
            means: "",
            example: false,
            permission: { closed: () => false, said: "閉じます。" },
          },
        ),
      },
    },
    old: { kind: "removed", removed: "なくなりました。" },
  },
} as const satisfies ConfigTable;

describe("a declared table", () => {
  it("is its keys at their defaults without a file, one that may be unset left out", () => {
    expect(defaultsOf(TABLE)).toEqual({ size: 2, inner: { open: true } });
  });

  it("gives each key by its path in the file, a retired one apart", () => {
    expect(settingsOf(TABLE).map(([path]) => path.join("."))).toEqual([
      "t.size",
      "t.folder",
      "t.inner.open",
    ]);
    expect(retiredKeysOf(TABLE)).toEqual({
      "t.old": { kind: "removed", removed: "なくなりました。" },
    });
    expect(permissionsOf(TABLE).map(([path]) => path.join("."))).toEqual([
      "t.inner.open",
    ]);
  });

  it("refuses a value out of bounds by the key's own code, and another kind of value as one, saying what the key takes", () => {
    expect(settingValueRefusal(TABLE.keys.size, 0)).toEqual({
      code: "invalid_appearance",
      hint: "書けるのは 1 以上の数値です。",
    });
    expect(settingValueRefusal(TABLE.keys.size, "2")).toEqual({
      code: "invalid_type",
      hint: "書けるのは 1 以上の数値です。",
    });
    expect(wrongIn(TABLE, { size: 1, inner: { open: "yes" } }, ["t"])).toEqual({
      path: ["t", "inner", "open"],
      refusal: {
        code: "invalid_type",
        hint: "書けるのは true か false です。",
      },
    });
  });

  it("keeps of a value what the key keeps of it", () => {
    expect(settledSetting(TABLE.keys.folder, " /a ")).toEqual(ok("/a"));
    expect(settledSetting(TABLE.keys.folder, " ")).toEqual(ok(undefined));
    expect(settledSetting(TABLE.keys.folder, 1)).toEqual(
      refused({ code: "invalid_type", hint: "書けるのは文字列です。" }),
    );
  });

  it("has an entry of a list of things with its keys in the schema's order, however they were written", () => {
    const read = readValue(
      SSH.keys.keys,
      [{ hosts: ["build.example.com"], key: "devhub://ssh/deploy" }],
      ["ssh", "keys"],
    );
    expect(JSON.stringify(read)).toBe(
      '[{"key":"devhub://ssh/deploy","hosts":["build.example.com"]}]',
    );
  });

  it("states every key that has a value, at its default too", () => {
    const values = { size: 2, inner: { open: true } };
    expect(documentOf(TABLE, values)).toEqual(values);
    expect(documentOf(TABLE, { ...values, folder: "/a" })).toEqual({
      ...values,
      folder: "/a",
    });
  });
});

describe("the declared tables", () => {
  const settings = settingsOf(SETTINGS_FILE);

  it("take their own defaults, examples and permissions' strictest values", () => {
    for (const [path, one] of settings) {
      const key = path.join(".");
      expect(settingValueRefusal(one, one.default), `${key} default`).toEqual(
        one.required === undefined
          ? undefined
          : { code: "missing_required_field" },
      );
      if (one.example !== undefined)
        expect(
          settingValueRefusal(one, one.example),
          `${key} example`,
        ).toBeUndefined();
      if (one.permission !== undefined)
        expect(
          settingValueRefusal(one, one.permission.closed(undefined)),
          `${key} closed`,
        ).toBeUndefined();
    }
    expect(
      wrongIn(SETTINGS_FILE, defaultsOf(SETTINGS_FILE), []),
    ).toBeUndefined();
  });

  it("name every value of an enumeration whose row names any", () => {
    for (const [path, { schema, row }] of settings) {
      if (schema.type !== "enum" || row?.values === undefined) continue;
      expect(Object.keys(row.values).sort(), path.join(".")).toEqual(
        schema.values.map(String).sort(),
      );
    }
  });
});
