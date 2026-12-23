import { describe, expect, it } from "vitest";
import { plainJson } from "./jsonc.js";

const read = (text: string): unknown => JSON.parse(plainJson(text));

describe("JSON with comments, made plain", () => {
  it("takes out comments and trailing commas", () => {
    expect(
      read('{ "a": "x//y", /* c */ "b": [1, 2, /* d */], // e\n}'),
    ).toEqual({ a: "x//y", b: [1, 2] });
  });

  it("keeps a comma a value follows, whatever the comments after it say", () => {
    expect(
      read('{"a": [1, // see [x]\n 2], /* one */ "b": 3 /* two */ }'),
    ).toEqual({ a: [1, 2], b: 3 });
    expect(read("[1, /* not ] the end */ 2]")).toEqual([1, 2]);
  });

  it("looks into no string", () => {
    const text = '{"a": ",}", "b": "/* no */ , ]", "c": "\\",}"}';
    expect(read(text)).toEqual({ a: ",}", b: "/* no */ , ]", c: '",}' });
  });

  it("keeps every place where it was", () => {
    const text = '{\n/* one\ntwo */ "a": 1,\n}';
    expect(plainJson(text)).toHaveLength(text.length);
    expect(plainJson(text).split("\n")).toHaveLength(4);
  });
});
