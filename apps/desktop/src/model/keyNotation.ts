/**
 * How a key is written on screen, in one notation everywhere: a Mac's.
 *
 * DevHub shows keys from many sources — a program's hint row
 * (`<C-v>`, `<CR>`), tmux's tables (`C-q`, `M-x`), DevHub's own hints
 * (`Ctrl-X`, `Return`, `Esc`) — and each wrote them its own way: `^v`
 * beside `⌥v` beside `Return` beside an `Enter` keycap. One person reads all
 * of them, so they are all written as the menus of the Mac they sit on
 * write them:
 *
 * - **Modifiers are symbols, in the Mac's order**: `⌃` Control, `⌥` Option
 *   (Alt, Meta), `⇧` Shift, `⌘` Command, then the key.
 * - **A modified letter is a capital**, as it is printed on the key:
 *   `⌃V`, `⌥V`, `⇧V`. A letter on its own is the character typed and keeps
 *   its case — `j` and `J` are two different keys in Neovim, so neither is
 *   spelled as the other.
 * - **Named keys are their symbols**: `↩` Return (Enter, `<CR>`), `⎋`
 *   Escape, `⇥` Tab, `⌫` Backspace, `⌦` Delete, the arrows `↑ ↓ ← →`,
 *   `⇞ ⇟` Page Up and Down, `↖ ↘` Home and End. Space stays a word: a Mac
 *   has no symbol for it that reads.
 * - **A sequence is its keys apart by a space**: `<C-w>v` is `⌃W v`; a list
 *   already apart (`<C-j> <C-k>`, `j/k`) keeps its separators.
 *
 * That is the notation DevHub keeps keys in. What a person reads on a machine
 * that is not a Mac is `displayKeys`'s rewriting of it (`Super+Q`, `Ctrl+J`).
 *
 * Anything that is not a key in one of those notations is left as written,
 * so the function is safe on text already in this notation (`⌃V` is `⌃V`)
 * and on a hint that is a word (`:write`).
 */

/** The last function key there is a code for: `F1` … `F24`. */
const LAST_FUNCTION_KEY = 24;

/** The function keys, as a sentence names them. */
export const FUNCTION_KEYS = `F1…F${String(LAST_FUNCTION_KEY)}`;

/** Whether a key's name is a function key's (`FUNCTION_KEYS`). */
export function isFunctionKey(name: string): boolean {
  const n = /^F([1-9]\d?)$/u.exec(name)?.[1];
  return n !== undefined && Number(n) <= LAST_FUNCTION_KEY;
}

/** The modifiers in the order a Mac writes them. */
const ORDER = ["⌃", "⌥", "⇧", "⌘"] as const;

/** Each notation's name for a modifier, lower-cased. */
const MODIFIER: Readonly<Record<string, (typeof ORDER)[number]>> = {
  c: "⌃",
  ctrl: "⌃",
  control: "⌃",
  "⌃": "⌃",
  "^": "⌃",
  m: "⌥",
  a: "⌥",
  alt: "⌥",
  meta: "⌥",
  opt: "⌥",
  option: "⌥",
  "⌥": "⌥",
  s: "⇧",
  shift: "⇧",
  "⇧": "⇧",
  d: "⌘",
  cmd: "⌘",
  command: "⌘",
  "⌘": "⌘",
};

/** Each notation's name for a key that types no character, lower-cased. */
const NAMED: Readonly<Record<string, string>> = {
  cr: "↩",
  enter: "↩",
  return: "↩",
  "↩": "↩",
  "⏎": "↩",
  nl: "↩",
  esc: "⎋",
  escape: "⎋",
  "⎋": "⎋",
  tab: "⇥",
  "⇥": "⇥",
  bs: "⌫",
  backspace: "⌫",
  bspace: "⌫",
  "⌫": "⌫",
  del: "⌦",
  delete: "⌦",
  dc: "⌦",
  "⌦": "⌦",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  "↑": "↑",
  "↓": "↓",
  "←": "←",
  "→": "→",
  pageup: "⇞",
  pagedown: "⇟",
  ppage: "⇞",
  npage: "⇟",
  home: "↖",
  end: "↘",
  space: "Space",
  lt: "<",
  bar: "|",
  bslash: "\\",
};

/** Names that are keys written bare, outside Vim's brackets (`Return`, `esc`). */
const BARE = new Set([
  "enter",
  "return",
  "esc",
  "escape",
  "tab",
  "backspace",
  "delete",
  "del",
  "up",
  "down",
  "left",
  "right",
  "pageup",
  "pagedown",
  "home",
  "end",
  "space",
]);

/** Modifier names that are modifiers bare (`C-q`, `Ctrl-X`): not Vim's `a`, `d`. */
const BARE_MODIFIERS = new Set([
  "c",
  "m",
  "s",
  "ctrl",
  "control",
  "alt",
  "meta",
  "opt",
  "option",
  "shift",
  "cmd",
  "command",
]);

/** A key without its modifiers, in this notation; undefined when it is none. */
function baseKey(
  text: string,
  modified: boolean,
  bracketed: boolean,
): string | undefined {
  const lower = text.toLowerCase();
  const named = NAMED[lower];
  if (named !== undefined && (bracketed || modified || BARE.has(lower)))
    return named;
  if (named !== undefined && [...text].length === 1) return named;
  if (isFunctionKey(text.toUpperCase())) return text.toUpperCase();
  if ([...text].length !== 1) return undefined;
  return modified ? text.toUpperCase() : text;
}

/** Modifier symbols plus a key, the modifiers in the Mac's order. */
function written(mods: ReadonlySet<string>, key: string): string {
  return ORDER.filter((m) => mods.has(m)).join("") + key;
}

/**
 * One key with its modifiers, in any of the notations above (`<C-v>`,
 * `C-v`, `Ctrl-V`, `Ctrl+v`, `^v`, `⌃V`, `<CR>`, `Return`, `esc`), or
 * undefined when the text is not one.
 */
export function keyCap(text: string): string | undefined {
  const bracket = /^<([^<>]+)>$/u.exec(text);
  const inner = bracket?.[1] ?? text;
  const bracketed = bracket !== null;
  if (inner.length === 0) return undefined;
  // `^v`: the terminal's caret notation for Control.
  const caret = /^\^(\S)$/u.exec(inner);
  if (caret && !bracketed)
    return written(new Set(["⌃"]), caret[1].toUpperCase());
  // Symbols run together (`⌃⇧V`), or names joined by `-` or `+`.
  const mods = new Set<string>();
  let rest = inner;
  for (;;) {
    const symbol = /^([⌃⌥⇧⌘])(.+)$/u.exec(rest);
    if (symbol) {
      mods.add(symbol[1]);
      rest = symbol[2];
      continue;
    }
    const named = /^([A-Za-z]+)[-+](.+)$/u.exec(rest);
    const name = named?.[1].toLowerCase();
    const modifier = name !== undefined ? MODIFIER[name] : undefined;
    if (
      named &&
      name !== undefined &&
      modifier !== undefined &&
      (bracketed || BARE_MODIFIERS.has(name))
    ) {
      mods.add(modifier);
      rest = named[2];
      continue;
    }
    break;
  }
  const key = baseKey(rest, mods.size > 0, bracketed);
  if (key === undefined) return undefined;
  return written(mods, key);
}

/** A Vim key sequence (`<C-w>v`, `gg`, `<Leader>f`) as its keys. */
function vimSequence(text: string): string[] | undefined {
  const keys: string[] = [];
  let plain = "";
  const re = /<[^<>\s]+>/gu;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const key = keyCap(m[0]);
    if (key === undefined) return undefined;
    plain += text.slice(last, m.index);
    if (plain !== "") keys.push(plain);
    plain = "";
    keys.push(key);
    last = m.index + m[0].length;
  }
  if (keys.length === 0) return undefined;
  plain += text.slice(last);
  if (plain !== "") keys.push(plain);
  return keys;
}

/**
 * Keys as a hint shows them (`formatKeys("<C-j> <C-k>")` is `⌃J ⌃K`,
 * `formatKeys("Ctrl-X")` is `⌃X`, `formatKeys("j/k")` is `j/k`): each
 * word that is a key in another notation, in this one; anything else as
 * it was.
 */
export function formatKeys(text: string): string {
  return text
    .split(/(\s+|\/)/u)
    .map((word) => {
      if (word === "" || /^\s+$/u.test(word) || word === "/") return word;
      const one = keyCap(word);
      if (one !== undefined) return one;
      return vimSequence(word)?.join(" ") ?? word;
    })
    .join("");
}

/**
 * The operating systems DevHub runs on: what a binding's `on` names
 * (`model/keybindings.ts`), and what the host is (`hostPlatform`).
 */
export const PLATFORMS = ["mac", "windows", "linux"] as const;
export type Platform = (typeof PLATFORMS)[number];
/** Every one but the Mac: where Ctrl is what Cmd is there. */
export const OFF_MAC: readonly Platform[] = ["windows", "linux"];

/**
 * The platform this code runs on: the renderer's user agent. Main has no
 * user agent worth reading (Node's own `navigator` says `Node.js`), so there
 * `process.platform` decides. The one place that tells the host's
 * platform; everything else derives from it.
 */
export function hostPlatform(): Platform {
  const host = (
    globalThis as { process?: { platform?: string; type?: string } }
  ).process;
  const fromNode = (platform: string | undefined): Platform =>
    platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
  if (host?.type === "browser") return fromNode(host.platform);
  const agent =
    typeof navigator === "undefined" ? undefined : navigator.userAgent;
  if (agent !== undefined && agent !== "")
    return agent.includes("Mac")
      ? "mac"
      : agent.includes("Windows")
        ? "windows"
        : "linux";
  return fromNode(host?.platform);
}

/**
 * Which keyboard a person is reading hints for. DevHub keeps every key in
 * the Mac's notation above, and `displayKeys` writes it for the machine it is
 * shown on: the Mac's signs, or the names a PC's keys carry (the same on
 * Windows and Linux).
 */
export type KeyPlatform = "mac" | "other";

/** The host's keyboard, as `displayKeys` writes for it (`hostPlatform`). */
export function hostKeyPlatform(): KeyPlatform {
  return hostPlatform() === "mac" ? "mac" : "other";
}

/**
 * What Electron's `meta`, `alt` and `control` are called off the Mac, where
 * the chord table's Command is the Super (Windows) key — `input.meta` — and
 * Option is Alt. In the order a PC writes them.
 */
const PC_MODIFIER: Readonly<Record<string, string>> = {
  "⌃": "Ctrl",
  "⌥": "Alt",
  "⇧": "Shift",
  "⌘": "Super",
};

/** The Mac's modifiers in letters, where its symbols are not to be read. */
const MAC_MODIFIER: typeof PC_MODIFIER = {
  "⌃": "Ctrl",
  "⌥": "Option",
  "⇧": "Shift",
  "⌘": "Cmd",
};

const KEY_WORDS: Readonly<Record<string, string>> = {
  "↩": "Enter",
  "⎋": "Esc",
  "⇥": "Tab",
  "⌫": "Backspace",
  "⌦": "Delete",
  "⇞": "PageUp",
  "⇟": "PageDown",
  "↖": "Home",
  "↘": "End",
};

/** What stands for the keys of a command that has none. */
export const NO_KEYS = "未割り当て";

/**
 * Keys as the person reads them on the machine they are shown on: the one
 * place every key DevHub shows is written (a tooltip, a keycap, a hint, a
 * menu's key column). Keys in any notation above (`<C-d>`, `Cmd+Q`, `⌘↩`)
 * are first put in this one (`formatKeys`), then written for the machine:
 * unchanged on a Mac (`⌘Q ⇧N`, `⌃D`), and elsewhere as the names printed on
 * the keys, `Super+Enter`, `Super+Q Shift+N`, `Ctrl+J`. Text that is not keys
 * passes through; sentences may be given whole.
 */
export function displayKeys(
  text: string,
  platform: KeyPlatform = hostKeyPlatform(),
): string {
  const keys = formatKeys(text);
  return platform === "mac" ? keys : inWords(keys, PC_MODIFIER);
}

/**
 * The Mac's keys in letters (`Cmd+Q f`), whatever the machine: for the text
 * of the `devhub` command, which an Agent or a terminal reads.
 */
export const lettersOfKeys = (text: string): string =>
  inWords(formatKeys(text), MAC_MODIFIER);

function inWords(keys: string, modifier: typeof PC_MODIFIER): string {
  return keys.replace(
    /([⌃⌥⇧⌘]+)(\S)|[↩⎋⇥⌫⌦⇞⇟↖↘]/gu,
    (whole, mods: string | undefined, key: string | undefined) => {
      if (mods === undefined || key === undefined)
        return KEY_WORDS[whole] ?? whole;
      const names = ORDER.filter((m) => mods.includes(m)).map(
        (m) => modifier[m],
      );
      return [...names, KEY_WORDS[key] ?? key].join("+");
    },
  );
}

/** A tooltip's words for something with keys: `名前（⌘P）`; the name alone with none. */
export const withKeys = (name: string, keys: string | undefined): string =>
  keys === undefined || keys === "" ? name : `${name}（${keys}）`;
