import { ok, refused } from "./result.js";
import { Place } from "./place.js";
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
    ).toEqual(ok({ family: "Iosevka", style: "italic", size: 13 }));
    expect(checkValue(FONT, { family: "x", style: "bold" })).toEqual(
      refused({
        reason: '"bold" は "normal"、"italic" のいずれかではありません',
        path: Place.of("").at("style"),
      }),
    );
    expect(checkValue(FONT, { family: "x", style: "normal", size: 3 })).toEqual(
      refused({
        reason: "3 は 6 以上の数値ではありません: 6 未満です",
        path: Place.of("").at("size"),
      }),
    );
    expect(checkValue(FONT, { style: "normal" })).toMatchObject(
      refused({
        reason: expect.stringMatching(/"family" がありません$/u) as string,
      }),
    );
    expect(
      checkValue({ type: "list", of: { type: "boolean" } }, [true, 1]),
    ).toMatchObject(refused({ path: Place.of("").item(1) }));
  });

  it("says what it expects", () => {
    expect(describeSchema(FONT)).toBe("オブジェクト { family, size?, style }");
    expect(
      describeSchema({ type: "number", integer: true, minimum: 1, maximum: 8 }),
    ).toBe("1 から 8 までの整数");
  });

  it("reads an untyped word as the schema it meets, never a list or an object", () => {
    expect(coerceWord({ type: "number" }, "4")).toEqual(ok(4));
    expect(coerceWord({ type: "string" }, "4")).toEqual(ok("4"));
    expect(coerceWord({ type: "boolean" }, "yes")).toMatchObject(
      refused({ reason: "yes は true か false ではありません" }),
    );
    expect(coerceWord(FONT, "x")).toMatchObject(
      refused({
        reason: expect.stringMatching(/JSON で書いてください/u) as string,
      }),
    );
  });

  it("gives the reading side its static type", () => {
    expectTypeOf<ValueOf<typeof FONT>>().toEqualTypeOf<
      { readonly family: string; readonly style: "normal" | "italic" } & {
        readonly size?: number;
      }
    >();
  });
});
