/**
 * Tab pages (`docs/editor.md` "Buffers, windows, tab pages"; devhubVim's
 * "Tab pages"): each its own layout of windows. Where `gt` `{N}gt` `gT`
 * `:tabn 3` `:tabm +1` `:tabc $` go, as Vim computes it, and the
 * operations: new, go to, close, only, move.
 *
 * Every buffer keeps its text model whichever tab page shows it, so going
 * to another tab page has no effect of its own: the page sees `currentTab`
 * change, saves the view state of the editors it leaves and disposes them,
 * and makes the other page's editors.
 */

import type { Table, TableRow } from "../core/table";
import { leaf, windowsOf } from "./layout";
import {
  addEntry,
  addWindow,
  beep,
  bufferName,
  bufferOf,
  currentWindow,
  ensureLoaded,
  failed,
  ok,
  withBuffer,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
  type TabPage,
} from "./model";

// ---- tab page numbers ----------------------------------------------------------------

/**
 * A tab page number as `:tabn` `:tabc` take it (0-based result): `N` (the
 * first page is 1; `0` is the first too), `$` (the last), `+N` / `-N` (after
 * / before the current one), `+` / `-` (the next / previous one); E474 past
 * either end and for anything else. `undefined`: no argument.
 */
export function tabPageIndex(
  arg: string,
  current: number,
  length: number,
): number | undefined | { readonly error: string } {
  const a = arg.trim();
  if (a === "") return undefined;
  let n: number;
  const m = /^([+-])(\d*)$/u.exec(a);
  if (a === "$") {
    n = length - 1;
  } else if (m) {
    const by = m[2] ? Number(m[2]) : 1;
    n = m[1] === "+" ? current + by : current - by;
  } else if (/^\d+$/u.test(a)) {
    n = Math.max(1, Number(a)) - 1;
  } else {
    return { error: "E474: 引数が正しくありません" };
  }
  if (n < 0 || n >= length) return { error: "E474: 引数が正しくありません" };
  return n;
}

/**
 * `gt` / `:tabn`: `{count}gt` goes to page {count} (`undefined` when there
 * is no such page: Vim beeps), `gt` to the next one, from the last to the
 * first.
 */
export function nextTabPage(
  count: number | undefined,
  current: number,
  length: number,
): number | undefined {
  if (count !== undefined && count > 0) {
    return count <= length ? count - 1 : undefined;
  }
  return (current + 1) % length;
}

/** `{count}gT` / `:tabp {count}`: {count} pages back, from the first round to the last. */
export function previousTabPage(
  count: number | undefined,
  current: number,
  length: number,
): number {
  const by = count !== undefined && count > 0 ? count : 1;
  return (((current - by) % length) + length) % length;
}

/** Where the current page goes after the current one is closed: the next one, or the previous one from the last. */
export function afterClosing(current: number, length: number): number {
  return current + 1 < length ? current + 1 : current - 1;
}

/**
 * `:tabm[ove] [N]`: the index the current page moves to. No argument and
 * `$`: last; `N`: after page N (`0`: first; past the last: last); `+N` /
 * `-N`: N places to the right / left (E474 past either end).
 */
export function tabMoveTarget(
  arg: string,
  current: number,
  length: number,
): number | { readonly error: string } {
  const a = arg.trim();
  if (a === "" || a === "$") return length - 1;
  const m = /^([+-])(\d*)$/u.exec(a);
  if (m) {
    const by = m[2] ? Number(m[2]) : 1;
    const to = m[1] === "+" ? current + by : current - by;
    if (to < 0 || to >= length)
      return { error: "E474: 引数が正しくありません" };
    return to;
  }
  if (!/^\d+$/u.test(a)) return { error: "E474: 引数が正しくありません" };
  const n = Number(a);
  return Math.max(0, Math.min(length - 1, n <= current ? n : n - 1));
}

// ---- operations ----------------------------------------------------------------------

/**
 * `:tabnew` / `:tabe` (`buffer`: with that buffer; without one, a new
 * empty untitled buffer): a new tab page with one window, at `at` (an index
 * from 0 to the number of pages; default after the current one), made
 * current. The new window's alternate is the buffer of the window it was
 * opened from, as a split's.
 */
export function tabNew(
  session: Session,
  args: { readonly buffer?: BufferNumber; readonly at?: number } = {},
): Step {
  const from = currentWindow(session);
  const effects: Effect[] = [];
  let s = session;
  let buffer = args.buffer;
  if (buffer === undefined) {
    const added = addEntry(s, { kind: "untitled" });
    s = added.session;
    buffer = added.buffer;
  }
  const entry = bufferOf(s, buffer);
  if (!entry.listed) s = withBuffer(s, { ...entry, listed: true });
  s = ensureLoaded(s, buffer, effects);
  const made = addWindow(s, {
    buffer,
    alternate: from.buffer !== buffer ? from.buffer : from.alternate,
    cursorsByBuffer: new Map(
      [...from.cursorsByBuffer].filter(([b]) => b === buffer),
    ),
  });
  s = made.session;
  effects.push({ type: "openWindow", window: made.window, from: from.id });
  const tab: TabPage = {
    id: s.next.tab,
    layout: leaf(made.window),
    current: made.window,
  };
  const at = Math.max(
    0,
    Math.min(s.tabPages.length, args.at ?? s.currentTab + 1),
  );
  const tabPages = [...s.tabPages];
  tabPages.splice(at, 0, tab);
  return ok(
    {
      ...s,
      tabPages,
      currentTab: at,
      next: { ...s.next, tab: s.next.tab + 1 },
    },
    effects,
  );
}

/** Go to tab page `index` (0-based). */
export function goToTab(session: Session, index: number): Step {
  if (index < 0 || index >= session.tabPages.length) {
    throw new Error(`session: there is no tab page ${String(index)}`);
  }
  return ok({ ...session, currentTab: index });
}

/** `gt` / `{N}gt` / `:tabn [N]`: a page that is not there beeps. */
export function nextTab(session: Session, count: number | undefined): Step {
  const to = nextTabPage(count, session.currentTab, session.tabPages.length);
  return to === undefined ? beep(session) : goToTab(session, to);
}

/** `gT` / `{N}gT` / `:tabp [N]`. */
export function previousTab(session: Session, count: number | undefined): Step {
  return goToTab(
    session,
    previousTabPage(count, session.currentTab, session.tabPages.length),
  );
}

/**
 * Tab page `index` taken out of the session with its windows (one effect
 * each); when it was current, the next one is current (the previous one
 * from the last). Its buffers stay, hidden: 'hidden' is on. The caller
 * makes sure another page is left.
 */
export function removeTab(
  session: Session,
  index: number,
  effects: Effect[],
): Session {
  const gone = session.tabPages[index];
  const windows = new Map(session.windows);
  for (const w of windowsOf(gone.layout)) {
    windows.delete(w);
    effects.push({ type: "closeWindow", window: w });
  }
  const length = session.tabPages.length;
  const currentTab =
    index === session.currentTab
      ? afterClosing(index, length) - (index < length - 1 ? 1 : 0)
      : index < session.currentTab
        ? session.currentTab - 1
        : session.currentTab;
  return {
    ...session,
    windows,
    tabPages: session.tabPages.filter((_, i) => i !== index),
    currentTab,
  };
}

/**
 * `:tabc[lose][!] [N]`: close tab page `index` (default: the current one).
 * Its buffers become hidden, modified or not, so `!` changes nothing (Vim
 * with 'hidden'). E784 for the last page.
 */
export function tabClose(
  session: Session,
  args: { readonly index?: number } = {},
): Step {
  if (session.tabPages.length === 1) {
    return failed(session, "E784: 最後のタブページを閉じることはできません");
  }
  const effects: Effect[] = [];
  const s = removeTab(session, args.index ?? session.currentTab, effects);
  return ok(s, effects);
}

/** `:tabo[nly]`: close every tab page but `index` (default: the current one). */
export function tabOnly(
  session: Session,
  args: { readonly index?: number } = {},
): Step {
  const keep = session.tabPages[args.index ?? session.currentTab];
  const effects: Effect[] = [];
  let s = session;
  for (let i = s.tabPages.length - 1; i >= 0; i--) {
    if (s.tabPages[i] !== keep) s = removeTab(s, i, effects);
  }
  if (effects.length === 0) {
    return { ...ok(s), message: "既にタブページは 1 つしかありません" };
  }
  return ok({ ...s, currentTab: 0 }, effects);
}

/** `:tabm`: the current page put at index `to` (`tabMoveTarget`). */
export function tabMove(session: Session, to: number): Step {
  const tabPages = [...session.tabPages];
  const [moved] = tabPages.splice(session.currentTab, 1);
  const at = Math.max(0, Math.min(tabPages.length, to));
  tabPages.splice(at, 0, moved);
  return ok({ ...session, tabPages, currentTab: at });
}

/**
 * A tab dragged along the tab strip: page `from` put at index `to`, the
 * current page staying current wherever it goes (`:tabm` for a page that
 * need not be the current one).
 */
export function tabMoveFrom(session: Session, from: number, to: number): Step {
  const tabPages = [...session.tabPages];
  const current = tabPages[session.currentTab];
  const [moved] = tabPages.splice(from, 1);
  tabPages.splice(Math.max(0, Math.min(tabPages.length, to)), 0, moved);
  return ok({ ...session, tabPages, currentTab: tabPages.indexOf(current) });
}

/**
 * The modified buffers closing tab page `index` would leave hidden, no other
 * tab page showing them: what a close by the pointer asks about before it
 * closes (a GUI editor's question; `:tabclose` itself hides them, 'hidden').
 */
export function unsavedIn(
  session: Session,
  index: number,
): readonly BufferNumber[] {
  const shownElsewhere = new Set<BufferNumber>();
  session.tabPages.forEach((tab, i) => {
    if (i === index) return;
    for (const w of windowsOf(tab.layout)) {
      const win = session.windows.get(w);
      if (win) shownElsewhere.add(win.buffer);
    }
  });
  const out: BufferNumber[] = [];
  for (const w of windowsOf(session.tabPages[index].layout)) {
    const buffer = session.windows.get(w)?.buffer;
    if (
      buffer === undefined ||
      shownElsewhere.has(buffer) ||
      out.includes(buffer)
    )
      continue;
    if (session.buffers.get(buffer)?.modified === true) out.push(buffer);
  }
  return out;
}

// ---- what is drawn -------------------------------------------------------------------------

/** A page's label in the tab line: its current window's buffer name, `+` when modified. */
export function tabLabel(session: Session, tab: TabPage): string {
  const win = session.windows.get(tab.current);
  const entry = win && session.buffers.get(win.buffer);
  if (!entry) return "[無名]";
  return bufferName(session, entry);
}

/** `:tabs` as a table: a row per window, with its tab page's number; the current window marked. */
export function tabsTable(session: Session): Table {
  const here = currentWindow(session).id;
  const rows = session.tabPages.flatMap((tab, i) =>
    windowsOf(tab.layout).map((w, j): TableRow => {
      const win = session.windows.get(w);
      const entry = win && session.buffers.get(win.buffer);
      return {
        cells: [
          j === 0 ? String(i + 1) : "",
          entry ? bufferName(session, entry) : "[無名]",
          { text: entry?.modified === true ? "modified" : "", dim: true },
        ],
        ...(w === here ? { current: true } : {}),
      };
    }),
  );
  return {
    title: "タブページ",
    columns: [
      { label: "タブ", align: "end" },
      { label: "ウインドウ" },
      { label: "状態" },
    ],
    rows,
  };
}

/**
 * `:tabs` as Vim prints it: `Tab page N`, then a line per window, `>` for
 * the current window, `+` for a modified buffer, and the buffer's name.
 */
export function listTabs(session: Session): string[] {
  const here = currentWindow(session).id;
  return session.tabPages.flatMap((tab, i) => [
    `タブページ ${String(i + 1)}`,
    ...windowsOf(tab.layout).map((w) => {
      const win = session.windows.get(w);
      const entry = win && session.buffers.get(win.buffer);
      const name = entry ? bufferName(session, entry) : "[無名]";
      return `${w === here ? ">" : " "}${entry?.modified === true ? "+" : " "}  ${name}`;
    }),
  ]);
}
