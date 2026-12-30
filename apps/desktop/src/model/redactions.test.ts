import { describe, expect, it } from "vitest";
import { MIN_MASKED, maskOf, Redactions } from "./redactions.js";
import { Refusal } from "./refusal.js";

/**
 * Of no known shape: what is cut from a refusal by its shape alone is not the
 * mask's.
 */
const VALUE = "DEVHUB-placed-words";

describe("the redaction set", () => {
  it("masks a value it was given, saying only its length", () => {
    const redactions = new Redactions();
    expect(redactions.add(VALUE)).toBe(true);
    expect(redactions.masked(`the key is ${VALUE}.`)).toBe(
      `the key is ${maskOf(VALUE.length)}.`,
    );
    expect(maskOf(5)).toBe("●●●● (5 文字)");
  });

  it("masks the forms a program or a page passes a value on in", () => {
    const value = 'a b/c+d"e';
    const redactions = new Redactions();
    redactions.add(value);
    const bytes = Buffer.from(value, "utf8");
    for (const form of [
      encodeURIComponent(value),
      encodeURIComponent(value).replaceAll("%20", "+"),
      JSON.stringify(value).slice(1, -1),
      bytes.toString("base64"),
      bytes.toString("hex"),
    ]) {
      const masked = redactions.masked(`[${form}]`);
      expect(masked).toBe(`[${maskOf(value.length)}]`);
    }
  });

  it("masks what a form sends and what an address holds, however it is cased", () => {
    const value = "p!s'(w)~ r/d?>é";
    const redactions = new Redactions();
    redactions.add(value);
    const form = new URLSearchParams([["", value]]).toString().slice(1);
    for (const passed of [
      form,
      form.toLowerCase(),
      encodeURI(value),
      Buffer.from(value, "utf8").toString("base64url"),
      Buffer.from(value, "utf8").toString("hex").toUpperCase(),
    ])
      expect(redactions.masked(`[${passed}]`)).toBe(
        `[${maskOf(value.length)}]`,
      );
  });

  it("masks a value that contains another whole, longest first", () => {
    const redactions = new Redactions();
    redactions.add("abcd");
    redactions.add("abcdefgh");
    expect(redactions.masked("abcdefgh abcd")).toBe(
      `${maskOf(8)} ${maskOf(4)}`,
    );
  });

  it(`keeps no value shorter than ${String(MIN_MASKED)} characters`, () => {
    const redactions = new Redactions();
    expect(redactions.add("abc")).toBe(false);
    expect(redactions.masked("abc")).toBe("abc");
  });
});

/** A refusal with a field of its own, and one that is no text. */
class Refused extends Refusal {
  constructor(
    readonly wire: { readonly detail: string; readonly code: number },
    readonly settled: Promise<void>,
    options?: ErrorOptions,
  ) {
    super(`asked with ${wire.detail}`, `見せるのは ${wire.detail}`, options);
  }
}

describe("a value as a whole", () => {
  const masks = (...values: readonly string[]) => {
    const redactions = new Redactions();
    for (const value of values) redactions.add(value);
    return redactions;
  };

  it("masks the strings of a list or an object, never across its numbers or syntax", () => {
    const data = {
      count: 1234567,
      on: true,
      said: "a123456b",
      list: ["123456", 9123456],
      "123456": null,
    };
    expect(masks("123456", "true").masked(data)).toEqual({
      count: 1234567,
      on: true,
      said: "a●●●● (6 文字)b",
      list: ["●●●● (6 文字)", 9123456],
      "●●●● (6 文字)": null,
    });
    expect(data.said).toBe("a123456b");
    expect(masks(VALUE).masked(undefined)).toBeUndefined();
  });

  it("is the very same where nothing in it is masked", () => {
    const data = { list: [{ said: "nothing" }], bytes: new Uint8Array(3) };
    expect(masks(VALUE).masked(data)).toBe(data);
  });

  it("masks every field an error has, whatever its name, and it stays the error it was", () => {
    const wire = Object.freeze({ detail: VALUE, code: 7 });
    const settled = Promise.resolve();
    const inner = new Error(`inner ${VALUE}`);
    const error = new Refused(wire, settled, { cause: inner });
    const masked = masks(VALUE).masked(error);
    expect(masked).toBe(error);
    expect(masked).toBeInstanceOf(Refused);
    const mask = maskOf(VALUE.length);
    expect(masked.message).toBe(`asked with ${mask}`);
    expect(masked.shown).toBe(`見せるのは ${mask}`);
    expect(masked.wire).toEqual({ detail: mask, code: 7 });
    expect(masked.settled).toBe(settled);
    expect(masked.cause).toBe(inner);
    expect(inner.message).toBe(`inner ${mask}`);
    expect(`${String(masked.stack)}${String(inner.stack)}`).not.toContain(
      VALUE,
    );
    // Copied, not written into: another error may hold the same one.
    expect(wire.detail).toBe(VALUE);
  });

  it("masks the message a DOMException has from its prototype", () => {
    const error = new DOMException(`gone: ${VALUE}`, "AbortError");
    expect(masks(VALUE).masked(error).message).not.toContain(VALUE);
    expect(error.name).toBe("AbortError");
  });

  it("ends on an error that causes itself", () => {
    const error = new Error(VALUE);
    error.cause = new AggregateError([error, new Error(VALUE)], VALUE);
    masks(VALUE).masked(error);
    const all = error.cause as AggregateError;
    expect([error.message, all.message]).not.toContain(VALUE);
    expect((all.errors[1] as Error).message).not.toContain(VALUE);
  });
});

describe("the longest form kept", () => {
  it("is what a cut output drops from its end, less one", () => {
    const redactions = new Redactions();
    expect(redactions.longest()).toBe(0);
    redactions.add("abcdef");
    // Its hex form is the longest: two characters a byte.
    expect(redactions.longest()).toBe(12);
  });
});
