import { describe, expect, expectTypeOf, it } from "vitest";
import {
  checkValue,
  coerceWord,
  describeSchema,
  type Schema,
  type ValueOf,
} from "./schema.js";

const FONT = {
  type: "object",
  keys: {
    family: { schema: { type: "string" } },
    size: { schema: { type: "number", minimum: 6 }, optional: true },
    style: { schema: { type: "enum", values: ["normal", "italic"] } },
  },
} as const satisfies Schema;

describe("the schema language", () => {
  it("checks a value, saying what is wrong and where", () => {
    expect(
      checkValue(FONT, { family: "Iosevka", style: "italic", size: 13 }),
    ).toEqual({ value: { family: "Iosevka", style: "italic", size: 13 } });
    expect(checkValue(FONT, { family: "x", style: "bold" })).toEqual({
      error: '"bold" is not "normal" | "italic"',
      path: ".style",
    });
    expect(checkValue(FONT, { family: "x", style: "normal", size: 3 })).toEqual(
      { error: "3 is not a number from 6: less than 6", path: ".size" },
    );
    expect(checkValue(FONT, { style: "normal" })).toMatchObject({
      error: expect.stringMatching(/"family" is missing$/u) as string,
    });
    expect(
      checkValue({ type: "list", of: { type: "boolean" } }, [true, 1]),
    ).toMatchObject({ path: "[1]" });
  });

  it("says what it expects", () => {
    expect(describeSchema(FONT)).toBe("an object { family, size?, style }");
    expect(
      describeSchema({ type: "number", integer: true, minimum: 1, maximum: 8 }),
    ).toBe("a whole number from 1 to 8");
  });

  it("reads an untyped word as the schema it meets, never a list or an object", () => {
    expect(coerceWord({ type: "number" }, "4")).toEqual({ value: 4 });
    expect(coerceWord({ type: "string" }, "4")).toEqual({ value: "4" });
    expect(coerceWord({ type: "boolean" }, "yes")).toMatchObject({
      error: "yes is not true or false",
    });
    expect(coerceWord(FONT, "x")).toMatchObject({
      error: expect.stringMatching(/write it as JSON/u) as string,
    });
  });

  it("gives the reading side its static type", () => {
    expectTypeOf<ValueOf<typeof FONT>>().toEqualTypeOf<
      { readonly family: string; readonly style: "normal" | "italic" } & {
        readonly size?: number;
      }
    >();
  });
});
