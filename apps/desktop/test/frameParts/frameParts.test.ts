/**
 * The UI parts of an extension's web frame, built as the app builds them
 * (`scripts/build-frame-parts.mjs`, which itself fails on a public name
 * with no rule and on a name of DevHub's left in), held to the page that
 * shows them all (`packages/extension-api/examples/parts/`): what is offered is shown
 * there, and what is shown there is offered.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CODE_TOKENS,
  PART_CLASSES,
  PART_HOOKS,
  PART_TOKENS,
} from "../../src/frameParts/names";

const EXAMPLE = fileURLToPath(
  new URL(
    "../../../../packages/extension-api/examples/parts/page/",
    import.meta.url,
  ),
);
const DOCS = fileURLToPath(
  new URL("../../../../docs/extensions.md", import.meta.url),
);
const ELEMENTS = [
  "dh-status",
  "dh-wait",
  "dh-empty",
  "dh-failure",
  "dh-splitter",
];

/** What a script or an element draws, never written by an author. */
const DRAWN = new Set([
  "mac-status",
  "mac-status-marks",
  "mac-status-mark",
  "mac-status-was",
  "mac-sash",
  "is-resizing-row",
  "is-resizing-column",
  "mac-empty",
  "mac-empty-glyph",
  "mac-empty-title",
  "mac-empty-message",
  "mac-wait",
  "mac-wait-line",
  ...PART_HOOKS,
]);

let out: string;
let css: string;
let js: string;
const html = readFileSync(join(EXAMPLE, "index.html"), "utf8");

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "devhub-frame-parts-"));
  const built = (await import(
    new URL("../../scripts/build-frame-parts.mjs", import.meta.url).href
  )) as { buildFrameParts: (out: string) => Promise<string> };
  await built.buildFrameParts(out);
  css = readFileSync(join(out, "parts.css"), "utf8");
  js = readFileSync(join(out, "parts.js"), "utf8");
}, 60_000);

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

function classesIn(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/class="([^"]*)"/gu)].flatMap((one) =>
      one[1]!.split(/\s+/u).filter((name) => name.startsWith("dh-")),
    ),
  );
}

describe("the UI parts", () => {
  it("are all on the page that shows them", () => {
    const shown = classesIn(html);
    expect(
      Object.entries(PART_CLASSES)
        .filter(([own, name]) => !DRAWN.has(own) && !shown.has(`dh-${name}`))
        .map(([, name]) => name),
    ).toEqual([]);
    for (const element of ELEMENTS) expect(html).toContain(`<${element}`);
  });

  it("are all the page names: a class, an icon or a token of no part is a mistake in it", () => {
    for (const name of classesIn(html)) expect(css).toContain(`.${name}`);
    const page = readFileSync(join(EXAMPLE, "page.css"), "utf8");
    for (const [, name] of page.matchAll(/var\(--dh-([\w-]+)/gu))
      expect([...PART_TOKENS, ...CODE_TOKENS]).toContain(name);
  });

  it("are all in the documentation", () => {
    const docs = readFileSync(DOCS, "utf8");
    for (const name of Object.values(PART_CLASSES).filter(
      (one) => !one.startsWith("resizing-"),
    ))
      expect(docs, name).toContain(`dh-${name}`);
  });

  it("have every public token, and what each is made of", () => {
    for (const name of PART_TOKENS)
      expect(css, name).toMatch(new RegExp(`--dh-${name}:`, "u"));
  });

  it("are DevHub's words and marks, drawn by its components", () => {
    // The build writes what is not ASCII as `\u…`, as a frame may be read in any charset.
    const words = js.replace(/\\u([0-9A-F]{4})/gu, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    );
    for (const word of ["処理中", "回答待ち", "完了"])
      expect(words).toContain(word);
    expect(js).toContain("dh-empty-glyph");
  });

  it("take no frame's document from it: a page of its own scrolls and is selected by its own rules", () => {
    expect(css).not.toMatch(/body\{[^}]*overflow:\s*hidden/u);
    expect(css).toContain(".dh-selectable");
  });
});
