/**
 * What main reads of a Workspace's kept Editor session
 * (`editor/session/persist.ts` writes and reads the whole of it): its
 * windows and what each is called, so the layout tree can agree with them
 * before the Editor's page has started and said so itself
 * (`main/pane/editorPages.ts`). A buffer's name is said by one rule
 * (`bufferTitle`), here, for both.
 */

/** The name Vim gives a buffer without a file. */
export const NO_NAME = "[無名]";

/** The Markdown preview's name (`:ls`, its window's place). */
export const PREVIEW_NAME = "Markdown プレビュー";
export const LSP_TRACE_NAME = "LSP トレース";
/** The file tree's window's name (`:ls`, its place). */
export const FILES_NAME = "エクスプローラー";

/** How a container file is named: `:e container:/etc/hosts`, and its buffer's name. */
export const CONTAINER_PREFIX = "container:";

/** What a buffer's name is made from. */
export interface TitledBuffer {
  readonly kind:
    | "file"
    | "untitled"
    | "list"
    | "preview"
    | "lspTrace"
    | "files";
  readonly path?: string;
  readonly on?: "toolchain";
  readonly list?: { readonly title: string };
}

/**
 * The name `:ls` shows, `:b {name}` matches and a window's place is called:
 * a file relative to `root` when it is under it; a container file as `:e`
 * takes it, `container:/etc/hosts`. `root` is normalised.
 */
export function bufferTitle(entry: TitledBuffer, root: string): string {
  if (entry.list !== undefined) return entry.list.title;
  if (entry.kind === "preview") return PREVIEW_NAME;
  if (entry.kind === "lspTrace") return LSP_TRACE_NAME;
  if (entry.kind === "files") return FILES_NAME;
  if (entry.path === undefined) return NO_NAME;
  if (entry.on === "toolchain") return `${CONTAINER_PREFIX}${entry.path}`;
  const prefix = root === "/" ? "/" : `${root}/`;
  return entry.path.startsWith(prefix)
    ? entry.path.slice(prefix.length)
    : entry.path;
}

/** Neovim's message for a close a modified buffer stops: E37, then E162 naming it. */
export function quitRefusal(name: string): string {
  return `E37: 保存していない変更があります  E162: バッファ "${name}" に保存していない変更があります`;
}

/**
 * A window as the tree knows it (`EditorWindowWire`): its number as its
 * place's subject, its buffer's name, its buffer, and whether that is
 * modified.
 */
export interface KeptWindow {
  readonly id: string;
  readonly label: string;
  readonly buffer: number;
  readonly modified?: true;
}

/**
 * Why closing `window` together with the rest of `closing` would lose
 * something: its buffer is modified and every window showing it closes.
 * Undefined: it may close. The one rule, for the page and for the tree.
 */
export function closeRefusal(
  windows: readonly KeptWindow[],
  window: string,
  closing: readonly string[],
): string | undefined {
  const one = windows.find((w) => w.id === window);
  if (one?.modified !== true) return undefined;
  const left = windows.some(
    (w) => w.buffer === one.buffer && !closing.includes(w.id),
  );
  return left ? undefined : quitRefusal(one.label);
}

/**
 * The windows of a kept session (`raw`, as `serializeSession` wrote it),
 * each with its buffer's name; none from junk. `modified`: the buffers hot
 * exit keeps, modified when the page starts again. Lenient where the
 * page's own reading is strict: a window this keeps that the page drops
 * leaves the tree when the page says its windows.
 */
export function keptWindows(
  raw: string | undefined,
  root: string,
  modified: ReadonlySet<number>,
): readonly KeptWindow[] {
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const p = parsed as Record<string, unknown>;
  const buffers = new Map<number, TitledBuffer>();
  for (const b of Array.isArray(p["buffers"]) ? p["buffers"] : []) {
    if (typeof b !== "object" || b === null) continue;
    const one = b as Record<string, unknown>;
    if (typeof one["number"] !== "number") continue;
    buffers.set(one["number"], one as unknown as TitledBuffer);
  }
  const windows: KeptWindow[] = [];
  for (const w of Array.isArray(p["windows"]) ? p["windows"] : []) {
    if (typeof w !== "object" || w === null) continue;
    const one = w as Record<string, unknown>;
    const buffer =
      typeof one["buffer"] === "number"
        ? buffers.get(one["buffer"])
        : undefined;
    if (typeof one["id"] !== "number" || buffer === undefined) continue;
    const number = one["buffer"] as number;
    windows.push({
      id: String(one["id"]),
      label: bufferTitle(buffer, root),
      buffer: number,
      ...(modified.has(number) ? { modified: true as const } : {}),
    });
  }
  return windows;
}
