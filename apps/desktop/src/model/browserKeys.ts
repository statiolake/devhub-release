/**
 * The keys a browser pane answers as a browser does (`docs/browser.md`,
 * "Keys"), said once: main matches a key over a page against this
 * (`main/browser/browserHost.ts`), and the pane's toolbar names the same
 * key in its tooltips (`shell/pageHost/BrowserPage.tsx`). They are not rows
 * of the binding table (`model/commands.ts`): that table's places are
 * DevHub's own regions, and these are a web page's, where the platform's
 * browser keys are what a person's hands know.
 *
 * The first stroke of each is the platform's own and the one named; a
 * second is answered as well (`Super+[` off the Mac, for hands that learned
 * Back on one).
 */

import {
  displayKeys,
  hostKeyPlatform,
  type KeyPlatform,
} from "./keyNotation.js";

export type BrowserKey =
  | "address"
  | "comment"
  | "reload"
  | "systemBrowser"
  | "closeTab"
  | "newTab"
  | "secretTab"
  | "back"
  | "forward";

/** One key with its modifiers, as Electron's `Input` and the DOM say them. */
export interface BrowserStroke {
  /** `Input.key`, lower-cased. */
  readonly key: string;
  readonly meta?: true;
  readonly control?: true;
  readonly alt?: true;
  readonly shift?: true;
}

/** A key event, as far as a stroke is matched: Electron's or the DOM's. */
export interface BrowserKeyInput {
  readonly key: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

/** The platform's command key with `key`: Command on the Mac, Control off it. */
function command(
  key: string,
  shift = false,
): Readonly<Record<KeyPlatform, readonly BrowserStroke[]>> {
  const more = shift ? ({ shift: true } as const) : {};
  return {
    mac: [{ key, meta: true, ...more }],
    other: [{ key, control: true, ...more }],
  };
}

const STROKES: Readonly<
  Record<BrowserKey, Readonly<Record<KeyPlatform, readonly BrowserStroke[]>>>
> = {
  address: command("l"),
  comment: command("c", true),
  reload: {
    mac: [
      { key: "r", meta: true },
      { key: "r", meta: true, shift: true },
    ],
    other: [
      { key: "r", control: true },
      { key: "r", control: true, shift: true },
    ],
  },
  systemBrowser: command("o", true),
  closeTab: command("w"),
  newTab: command("t"),
  secretTab: command("n", true),
  back: {
    mac: [{ key: "[", meta: true }],
    other: [
      { key: "arrowleft", alt: true },
      { key: "[", meta: true },
    ],
  },
  forward: {
    mac: [{ key: "]", meta: true }],
    other: [
      { key: "arrowright", alt: true },
      { key: "]", meta: true },
    ],
  },
};

function matches(stroke: BrowserStroke, input: BrowserKeyInput): boolean {
  return (
    input.key.toLowerCase() === stroke.key &&
    input.meta === (stroke.meta === true) &&
    input.control === (stroke.control === true) &&
    input.alt === (stroke.alt === true) &&
    input.shift === (stroke.shift === true)
  );
}

/** Which of the browser's keys this is, or none. */
export function browserKeyOf(
  input: BrowserKeyInput,
  platform: KeyPlatform = hostKeyPlatform(),
): BrowserKey | undefined {
  for (const [name, strokes] of Object.entries(STROKES) as [
    BrowserKey,
    (typeof STROKES)[BrowserKey],
  ][])
    if (strokes[platform].some((stroke) => matches(stroke, input))) return name;
  return undefined;
}

/**
 * The key a person presses for it here, written as every key DevHub shows
 * is (`displayKeys`): `⌘[`, `⇧⌘O` on the Mac; `Alt+←`, `Ctrl+Shift+C` off it.
 */
export function browserKeyHint(
  key: BrowserKey,
  platform: KeyPlatform = hostKeyPlatform(),
): string {
  const stroke = STROKES[key][platform][0]!;
  const modifiers = [
    ...(stroke.control === true ? ["C"] : []),
    ...(stroke.alt === true ? ["A"] : []),
    ...(stroke.shift === true ? ["S"] : []),
    ...(stroke.meta === true ? ["D"] : []),
  ];
  return displayKeys(`<${[...modifiers, stroke.key].join("-")}>`, platform);
}
