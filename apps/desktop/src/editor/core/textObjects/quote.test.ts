/** Quote objects, nested in brackets too. */

import { describe, expect, it } from "vitest";
import { vim as harness } from "../vim.testKit";

const vim = (text: string) => harness(text);

describe('i" a"', () => {
  it("take the text inside, or the quotes and a blank after", () => {
    vim('x = "he|llo" + y').keys('di"').is('x = "|" + y');
    vim('x = "he|llo" + y').keys('da"').is("x = |+ y");
    vim('say "hi|" now').keys('di"').is('say "|" now');
  });

  it("a takes the blanks before the opening quote when none follow", () => {
    vim('say "h|i"').keys('da"').is("sa|y");
    vim('say  "h|i"').keys('da"').is("sa|y");
  });

  it("stay in the line, and fail without a pair", () => {
    const v = vim('a "b\nc|" d').keys('di"');
    v.is('a "b\nc|" d');
    expect(v.engine.lastFailed).toBe(true);
    vim('a "|b').keys('di"').is('a "|b');
    vim("a| b").keys('di"').is("a| b");
  });

  it("an empty pair gives an empty object", () => {
    vim('a "|" b').keys('di"').is('a "|" b');
    vim('a |"" b').keys('da"').is("a |b");
  });
});

describe("with c", () => {
  it("ci\" and ci' insert between the quotes", () => {
    vim('x = "a|b" y').keys('ci"Z<Esc>').is('x = "|Z" y');
    vim("x = 'a|b'").keys("ci'Z<Esc>").is("x = '|Z'");
    vim('x = "|" y').keys('ci"Z<Esc>').is('x = "|Z" y');
  });
});

describe('i" again on what it selected', () => {
  it("takes the quotes too", () => {
    vim('a "b| c" d').keys('vi"i"d').is("a | d");
    vim('a "b| c" d').keys('vi"d').is('a "|" d');
  });
});

describe("where the cursor is", () => {
  it("before the first quote: the first pair after the cursor", () => {
    vim('|a "b" c "d"').keys('di"').is('a "|" c "d"');
  });

  it("between two pairs: Vim's quote before and after", () => {
    vim('"a" b| c "d"').keys('di"').is('"a"|"d"');
  });

  it("on a quote: the pairs are counted from the line start", () => {
    vim('"a|" b "c"').keys('di"').is('"|" b "c"');
    vim('"a" b |"c"').keys('di"').is('"a" b "|"');
    vim('"a" b "c|"').keys('di"').is('"a" b "|"');
  });

  it("a quote escaped by 'quoteescape' does not count", () => {
    vim('x = "a\\\\"|b"').keys('di"').is('x = "|"');
    vim('f("a\\\\")|", b)').keys('di"').is('f("|", b)');
    vim('x = "a\\\\\\\\|" b').keys('di"').is('x = "|" b');
  });

  it("'quoteescape' is an option", () => {
    harness('x = "a\\\\"|b"', { options: { "editor.quote_escape": "" } })
      .keys('di"')
      .is('x = "a\\\\"|"');
  });
});

describe("counts, and the other quotes", () => {
  it("2i takes the quotes but no blanks", () => {
    vim('x "a|b" y').keys('d2i"').is("x | y");
    vim('x "a|b" y').keys('2di"').is("x | y");
  });

  it("i' a' i` a`", () => {
    vim("it's 'a|b' c").keys("di'").is("it's '|' c");
    vim("x = 'a|b' y").keys("da'").is("x = |y");
    vim("x = `te|mp`").keys("di`").is("x = `|`");
    vim("x = `te|mp` y").keys("da`").is("x = |y");
  });

  it("each quote only pairs with its own kind", () => {
    vim(`a "it's| here" b`).keys('di"').is(`a "|" b`);
    vim(`a "it|'s here" b`).keys("di'").is(`a "it|'s here" b`);
  });
});

describe("at every cursor", () => {
  it("each cursor finds its own pair; one without a pair stays", () => {
    vim('"a|b" "c|d"\nx|y z').keys('di"').is('"|" "|"\nx|y z');
  });
});
