/** Which code is coloured, and what is left in the text's own ink. */

import { expect, it } from "vitest";
import { COLOURED_LINE, colourCode } from "./colourCode";

const MINIFIED = "function a(t){return t[0]||'x'}";

it("leaves a minified line in the text's ink, and colours the lines around it", async () => {
  const long = MINIFIED.repeat(
    Math.ceil((20 * COLOURED_LINE) / MINIFIED.length),
  );
  const lines = await colourCode(
    `let a = 1;\n${long}\nlet b = 'x';`,
    "javascript",
  );
  expect(lines).toHaveLength(3);
  expect(lines[1]).toEqual([{ text: long, light: undefined, dark: undefined }]);
  expect([lines[0], lines[2]]).toEqual([
    ...(await colourCode("let a = 1;", "javascript")),
    ...(await colourCode("let b = 'x';", "javascript")),
  ]);
  expect(lines[2]?.some((token) => token.dark !== undefined)).toBe(true);
});

it("colours the end of a line just under that", async () => {
  const line =
    MINIFIED.repeat(COLOURED_LINE).slice(0, COLOURED_LINE - 6) + "let 1";
  const [tokens] = await colourCode(line, "javascript");
  expect(tokens?.map((token) => token.text).join("")).toBe(line);
  expect(tokens?.at(-1)?.text.length).toBeLessThan(10);
});
