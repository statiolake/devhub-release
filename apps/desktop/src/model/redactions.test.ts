import { describe, expect, it } from "vitest";
import { MIN_MASKED, maskOf, Redactions } from "./redactions.js";

const VALUE = "sk-test-DEVHUB-placed-secret";

describe("the redaction set", () => {
  it("masks a value it was given, saying only its length", () => {
    const redactions = new Redactions();
    expect(redactions.add(VALUE)).toBe(true);
    expect(redactions.apply(`the key is ${VALUE}.`)).toBe(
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
      const masked = redactions.apply(`[${form}]`);
      expect(masked).toBe(`[${maskOf(value.length)}]`);
    }
  });

  it("masks a value that contains another whole, longest first", () => {
    const redactions = new Redactions();
    redactions.add("abcd");
    redactions.add("abcdefgh");
    expect(redactions.apply("abcdefgh abcd")).toBe(`${maskOf(8)} ${maskOf(4)}`);
  });

  it(`keeps no value shorter than ${String(MIN_MASKED)} characters`, () => {
    const redactions = new Redactions();
    expect(redactions.add("abc")).toBe(false);
    expect(redactions.apply("abc")).toBe("abc");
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
