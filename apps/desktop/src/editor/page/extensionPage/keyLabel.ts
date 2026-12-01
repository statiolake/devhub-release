/**
 * A key of the Editor's notation as a person reads it on a keycap: `<C-d>`
 * is `Ctrl+D`, `<S-F10>` `Shift+F10`, `<CR>` `Enter`; a plain key is itself.
 * `kbd` and a toolbar's key hints draw these; a sequence (`]c`, `g?`) is its
 * keys one after another.
 */

const NAMED: Readonly<Record<string, string>> = {
  CR: "Enter",
  Enter: "Enter",
  Esc: "Esc",
  Space: "Space",
  Tab: "Tab",
  BS: "Backspace",
  Del: "Delete",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  lt: "<",
};

const MODIFIERS: Readonly<Record<string, string>> = {
  C: "Ctrl",
  S: "Shift",
  A: "Alt",
  M: "Alt",
  D: "Cmd",
};

function oneKey(key: string): string {
  const inner = /^<(.+)>$/u.exec(key)?.[1];
  if (inner === undefined) return key;
  const parts = inner.split("-");
  // `<C-->` is Ctrl and the minus.
  const base = inner.endsWith("--") ? "-" : (parts.pop() ?? inner);
  if (inner.endsWith("--")) parts.splice(parts.length - 2);
  const mods = parts
    .filter((part) => part !== "")
    .map((part) => MODIFIERS[part] ?? part);
  const name = NAMED[base] ?? (base.length === 1 ? base.toUpperCase() : base);
  return [...mods, name].join("+");
}

/** Each key of a sequence, as a keycap's label. */
export function keyLabels(keys: string): string[] {
  return (keys.match(/<[^>]+>|./gu) ?? []).map(oneKey);
}
