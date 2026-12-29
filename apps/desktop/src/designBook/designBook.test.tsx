// @vitest-environment jsdom

/**
 * The design book shows the app (`docs/design/book/`): every part on its pages
 * is the app's own component, drawn here and kept beside the pages, because a
 * page opened from disk runs no React. The book's script asks for a part by
 * name and by what it says of it (`drawn` in `book.js`); its pages are run
 * here to hear what they ask for.
 *
 * `drawn.js` holds the parts and `drawn.css` what a sheet cannot give a page
 * that stands still: the theme's colours, the app's rules for a part under the
 * pointer or with the keys, and the pictures its sheets mask with. `pnpm book`
 * writes both anew; a component, a sheet or a page changed without it fails
 * here.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readSheet, selectorsOf } from "../../test/sheet";
import { paletteVariables } from "../model/palette";
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
} from "../model/themes/selection";
import { DEVHUB_THEMES } from "../model/themes/devhubThemes";
import { shellPaletteOfTheme } from "../model/themes/theme";
import { chromeVariables } from "../model/windowLayout";
import { quietBridge } from "../shell/bridge.testKit";
import { drawings, NOW } from "./book.testKit";

// The book is written with the Mac's keys, whichever machine draws it: said
// before a module reads it (`hostPlatform`).
vi.hoisted(() => {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Macintosh",
  });
});

const SRC = join(__dirname, "..");
const BOOK = join(SRC, "../../../docs/design/book");
const read = (name: string) => readFileSync(join(BOOK, name), "utf8");
const pages = readdirSync(BOOK).filter((name) => name.endsWith(".html"));

/** Every part the book's pages ask for, by the key they ask with. */
function askedFor(): readonly string[] {
  const asked = new Set<string>();
  const DRAWN = new Proxy(
    {},
    {
      get: (_, key) => {
        asked.add(String(key));
        return "<b></b>";
      },
    },
  );
  const bookScript = read("book.js");
  for (const name of pages) {
    const page = new DOMParser().parseFromString(read(name), "text/html");
    const ready: (() => void)[] = [];
    const listened = page.addEventListener.bind(page);
    page.addEventListener = ((type: string, heard: () => void) => {
      if (type === "DOMContentLoaded") ready.push(heard);
      else listened(type, heard);
    }) as typeof page.addEventListener;
    const own: { DRAWN: unknown; DH?: unknown } = { DRAWN };
    const run = (script: string) => {
      const page_ = new Function(
        "window",
        "document",
        "location",
        "DH",
        script,
      );
      page_(own, page, { search: "", pathname: `/${name}` }, own.DH);
    };
    run(bookScript);
    for (const script of page.querySelectorAll("script:not([src])")) {
      Object.defineProperty(page, "currentScript", {
        configurable: true,
        value: script,
      });
      run(script.textContent);
    }
    for (const heard of ready) heard();
  }
  return [...asked].sort();
}

async function draw(key: string): Promise<string> {
  const at = key.indexOf("[");
  const part = key.slice(0, at);
  if (!(part in drawings))
    throw new Error(
      `the book asks for "${part}", which book.testKit.tsx does not draw. It draws: ${Object.keys(drawings).join(", ")}.`,
    );
  const drawing = drawings[part as keyof typeof drawings] as (
    ...said: unknown[]
  ) => string | Promise<string>;
  const html = await drawing(...(JSON.parse(key.slice(at)) as unknown[]));
  // React counts its ids through the run: a part has its own, from 0.
  const ids: string[] = [];
  return html.replace(/«r\w+»|:r\w+:/gu, (id) => {
    if (!ids.includes(id)) ids.push(id);
    return `id${String(ids.indexOf(id))}`;
  });
}

/** What a theme gives the page (`paletteVariables`), light and dark as one. */
function themeRule(): string {
  const of = (name: string) => {
    const theme = DEVHUB_THEMES.find((one) => one.name === name);
    if (theme === undefined) throw new Error(`no built-in theme ${name}`);
    return new Map(paletteVariables(shellPaletteOfTheme(theme)));
  };
  const light = of(DEFAULT_LIGHT_THEME);
  const dark = of(DEFAULT_DARK_THEME);
  const lines = [...light].map(([name, value]) => {
    const other = dark.get(name);
    return `  ${name}: ${other === value || other === undefined ? value : `light-dark(${value}, ${other})`};`;
  });
  const given = chromeVariables().map(
    ([name, value]) => `  ${name}: ${value};`,
  );
  return `:root {\n${[...lines, ...given].join("\n")}\n}\n`;
}

const HELD: readonly (readonly [RegExp, string])[] = [
  [/:focus-within|:focus-visible|:focus(?![-\w])/gu, '[data-held="focus"]'],
  [/:hover/gu, ':is([data-held="hover"], [data-held="pressed"])'],
  [/:active(?![-\w])/gu, '[data-held="pressed"]'],
];
/** The sheets of what a figure shows in a state (`held` in `book.js`). */
const HELD_SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/components/tabStrip/tabStrip.css",
  "shell/statusBar/statusBar.css",
];

interface Block {
  readonly head: string;
  readonly body: string;
}

/** The blocks of a sheet, one level deep. */
function blocks(css: string): readonly Block[] {
  const found: Block[] = [];
  for (let from = 0; ; ) {
    const open = css.indexOf("{", from);
    if (open === -1) return found;
    let end = open + 1;
    for (let depth = 1; depth > 0; end += 1) {
      if (css[end] === undefined) throw new Error("a sheet's braces are open");
      if (css[end] === "{") depth += 1;
      if (css[end] === "}") depth -= 1;
    }
    // What ends at a semicolon before the block (`@import`) is no part of it.
    const head = css.slice(from, open).split(";").at(-1)!;
    found.push({
      head: head.replace(/\s+/gu, " ").trim(),
      body: css.slice(open + 1, end - 1).trim(),
    });
    from = end;
  }
}

/** The rules of `css` for a pointer or the keys on a part, for one that stands still. */
function heldRules(css: string): string {
  return blocks(css)
    .map(({ head, body }) => {
      if (/^@(?:media|supports|container|layer)\b/u.test(head)) {
        const inner = heldRules(body);
        return inner === "" ? "" : `${head} {\n${inner}\n}`;
      }
      if (head.startsWith("@")) return "";
      const kept = selectorsOf(head).filter(
        (one) =>
          /:(?:hover|active|focus)/u.test(one) &&
          !/:has\(|::-webkit/u.test(one),
      );
      if (kept.length === 0) return "";
      const now = kept.map((one) =>
        HELD.reduce((said, [state, held]) => said.replace(state, held), one),
      );
      return `${now.join(",\n")} {\n  ${body.replace(/\s*\n\s*/gu, "\n  ")}\n}`;
    })
    .filter((rule) => rule !== "")
    .join("\n");
}

/**
 * The app's rules that mask with a picture file, the picture in them: a page
 * read from disk may not mask with another file.
 */
function maskRules(path: string): string {
  const folder = dirname(join(SRC, path));
  const masked = (css: string): string =>
    blocks(css)
      .map(({ head, body }) => {
        if (body.includes("{")) {
          const inner = masked(body);
          return inner === "" ? "" : `${head} {\n${inner}\n}`;
        }
        const mask = /mask(?:-image)?: url\("(\.[^"]+\.webp)"\)/u.exec(body);
        if (mask === null) return "";
        const picture = readFileSync(join(folder, mask[1]!), "base64");
        return `${head} {\n  mask-image: url("data:image/webp;base64,${picture}");\n}`;
      })
      .filter((rule) => rule !== "")
      .join("\n");
  return masked(plain(readFileSync(join(SRC, path), "utf8")));
}
/** The sheets that mask with a picture file. */
const MASK_SHEETS = [
  "shell/styles/dialogs.css",
  "shell/styles/buttons.css",
  "shell/conversation/messages.css",
];

const plain = (css: string) => css.replace(/\/\*.*?\*\//gsu, "");
const heldSheets = () =>
  HELD_SHEETS.map((path) => heldRules(plain(readSheet(join(SRC, path))))).join(
    "\n",
  );

const SAID_BY =
  "Written by `pnpm book` in apps/desktop (src/designBook/designBook.test.tsx); not edited.";

/** `pnpm book` writes a file beside the pages; a test run holds it to `now`. */
function kept(name: string, now: string): void {
  const path = join(BOOK, name);
  if (process.env.DEVHUB_BOOK === "write") {
    writeFileSync(path, now);
    return;
  }
  const was = new Set(existsSync(path) ? read(name).split("\n") : []);
  const is = now.split("\n");
  const changed = [
    ...is.filter((line) => !was.has(line)),
    ...[...was].filter((line) => !is.includes(line)),
  ].map((line) => line.trim().slice(0, 80));
  expect(
    [...new Set(changed)].slice(0, 20),
    `docs/design/book/${name} is not what the app draws now. Run \`pnpm book\` in apps/desktop, look at the pages that show these parts, and commit it with the change`,
  ).toEqual([]);
}

describe("the design book", () => {
  beforeAll(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "performance"] });
    Element.prototype.checkVisibility = () => true;
    Element.prototype.scrollIntoView = () => undefined;
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it("shows each part as the app draws it now", async () => {
    const lines: string[] = [];
    for (const key of askedFor()) {
      window.devhub = quietBridge({ voice: quietBridge() });
      lines.push(
        `  ${JSON.stringify(key)}: ${JSON.stringify(await draw(key))},`,
      );
    }
    kept(
      "drawn.js",
      `// ${SAID_BY}\nwindow.DRAWN = {\n${lines.join("\n")}\n};\n`,
    );
  }, 60_000);

  it("wears the app's theme, and the app's rules for a part that is held", () => {
    kept(
      "drawn.css",
      `/* ${SAID_BY} */\n\n${themeRule()}\n${heldSheets()}\n\n${MASK_SHEETS.map(maskRules).join("\n")}\n`,
    );
  });
});
