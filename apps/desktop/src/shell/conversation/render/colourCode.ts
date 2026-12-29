/**
 * Syntax colouring for a closed code block, done in a render worker
 * (`renderService.ts`).
 *
 * Shiki with the grammars and the two default themes of VS Code itself, so a
 * block in a transcript is coloured the way the editor beside it colours the
 * same file. The regex engine is Shiki's JavaScript one: no WebAssembly to
 * ship or instantiate.
 *
 * Nothing loads until the first block asks. The highlighter, each grammar and
 * the themes are their own chunks, fetched on first use and kept: a person who
 * never sees a Rust block never downloads the Rust grammar (`grammars.ts`).
 *
 * Every token carries both themes' colours, and the stylesheet picks one with
 * `light-dark()`. A change of appearance is therefore a restyle, not a second
 * pass over every block in the transcript.
 */

import { keptUnlessFailed } from "../../../model/keptUnlessFailed";
import { Library } from "../library";
import type { HighlighterCore, ThemeRegistration } from "shiki/core";
import { GRAMMARS, type GrammarId } from "../grammars";

const LIGHT = "light-plus";
const DARK = "dark-plus";

/**
 * A line this long is drawn in the text's own ink: a minified file, a line of
 * data. Colouring one costs by the square of its length. No line a person reads
 * is this long, and one just under it takes about a tenth of a second.
 */
export const COLOURED_LINE = 1000;

interface Palette {
  readonly highlighter: HighlighterCore;
  /** Each theme's foreground: a token in it is drawn in the text's own ink. */
  readonly lightForeground: string;
  readonly darkForeground: string;
}

const grammarsLoaded = new Map<GrammarId, Promise<void>>();

async function createPalette(): Promise<Palette> {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] =
    await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ]);
  const themes: Promise<{ default: ThemeRegistration }>[] = [
    import("shiki/themes/light-plus.mjs"),
    import("shiki/themes/dark-plus.mjs"),
  ];
  const highlighter = await createHighlighterCore({
    themes,
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return {
    highlighter,
    lightForeground: highlighter.getTheme(LIGHT).fg.toLowerCase(),
    darkForeground: highlighter.getTheme(DARK).fg.toLowerCase(),
  };
}

function loadGrammar(
  highlighter: HighlighterCore,
  grammar: GrammarId,
): Promise<void> {
  return keptUnlessFailed(grammarsLoaded, grammar, () =>
    highlighter.loadLanguage(GRAMMARS[grammar]()),
  );
}

/**
 * One run of text in one colour. A colour is absent where the theme draws
 * the text's own foreground, so that run takes the transcript's ink.
 */
export interface Token {
  readonly text: string;
  readonly light: string | undefined;
  readonly dark: string | undefined;
}

function ownColour(
  colour: string | undefined,
  foreground: string,
): string | undefined {
  return colour === undefined || colour.toLowerCase() === foreground
    ? undefined
    : colour;
}

export type Colouring = readonly (readonly Token[])[];

const palette = new Library(createPalette);

/** `code`, coloured by `grammar`: one array of tokens per line. */
export async function colourCode(
  code: string,
  grammar: GrammarId,
): Promise<Colouring> {
  const ready = await palette.get();
  await loadGrammar(ready.highlighter, grammar);
  const { tokens } = ready.highlighter.codeToTokens(code, {
    lang: grammar,
    themes: { light: LIGHT, dark: DARK },
    defaultColor: false,
    tokenizeMaxLineLength: COLOURED_LINE,
    // The length is the only limit. Shiki's own, half a second by the clock,
    // is met on a busy machine by any line, and leaves it half coloured and
    // the lines after it in the wrong colours.
    tokenizeTimeLimit: 0,
  });
  return tokens.map((line) =>
    line.map((token) => {
      const style = token.htmlStyle ?? {};
      return {
        text: token.content,
        light: ownColour(style["--shiki-light"], ready.lightForeground),
        dark: ownColour(style["--shiki-dark"], ready.darkForeground),
      };
    }),
  );
}
