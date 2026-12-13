/**
 * A command's output (`docs/editor.md` "Command output"): what a command
 * says in more than one line (`:ls`, `:reg`, `:!cmd`, `:set --help`,
 * `:lsp info`) is a read-only buffer of no file, Neovim's scratch
 * (`nofile`) buffer, shown in a window below the current one. It is a
 * `list` buffer (`addList`) named by the command, so every motion, search,
 * yank, window command and `:q` / `:bd` work on it as on any buffer, and
 * the one binding table applies: it has no keys of its own.
 *
 * - **One buffer per command.** Running the command again replaces the
 *   text of the buffer it made (`listText`), shown where it is.
 * - **The focus stays.** The cursor, the window and the mode are left
 *   exactly where they were, at the first run and every run after: the
 *   person goes into the output with the window commands (`CTRL-W j`, a
 *   click) and leaves or closes it with them (`:q`).
 * - **Its height** is its lines, at most Neovim's 'previewheight' (12).
 * - One line is not output: it stays the message line (`messages.ts`).
 */

import type { WindowGeometry } from "./host";
import { resizeWindowBy, splitWindow } from "./windows";
import {
  addEntry,
  andThen,
  currentTabPage,
  isFailed,
  ok,
  tabWindows,
  windowOf,
  withBuffer,
  withTab,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
} from "./model";

/** Neovim's 'previewheight': the most lines an output window opens with. */
export const OUTPUT_HEIGHT = 12;

/** The output buffer `command` made, if there is one. */
export function outputBuffer(
  session: Session,
  command: string,
): BufferNumber | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === "list" && entry.list?.output === command)
      return entry.number;
  return undefined;
}

/**
 * `command`'s output `text` (more than one line): its buffer's text
 * replaced, or a new buffer; shown below the current window when no
 * window of the current tab page shows it; the current window, and the
 * tab page's previous one, as they were.
 */
export function showOutput(
  session: Session,
  output: {
    readonly command: string;
    readonly text: string;
    /** The buffer it is about (`:lsp info`'s), whose state it follows. */
    readonly about?: BufferNumber;
  },
  geometry?: WindowGeometry,
): Step {
  const known = outputBuffer(session, output.command);
  let s = session;
  let buffer: BufferNumber;
  const effects: Effect[] = [];
  if (known === undefined) {
    const added = addEntry(s, {
      kind: "list",
      readOnly: true,
      list: {
        title: output.command,
        text: output.text,
        output: output.command,
        ...(output.about === undefined ? {} : { about: output.about }),
      },
    });
    s = added.session;
    buffer = added.buffer;
  } else {
    buffer = known;
    const entry = s.buffers.get(known)!;
    const list = {
      ...entry.list!,
      text: output.text,
      ...(output.about === undefined ? {} : { about: output.about }),
    };
    s = withBuffer(s, { ...entry, list });
    if (entry.loaded) effects.push({ type: "listText", buffer });
  }
  const tab = currentTabPage(s);
  const shown = tabWindows(tab).some(
    (window) => windowOf(s, window).buffer === buffer,
  );
  if (shown) return ok(s, effects);
  const lines = output.text.split("\n").length;
  const opened = andThen(splitWindow(s, { side: "below", buffer }), (next) =>
    geometry === undefined
      ? ok(next)
      : resizeWindowBy(next, geometry, "height", {
          to: Math.min(lines, OUTPUT_HEIGHT),
        }),
  );
  if (isFailed(opened)) return opened;
  // The split made the output's window current: the focus goes back.
  const after = opened.session;
  const index = after.currentTab;
  const { previous: _split, ...made } = after.tabPages[index]!;
  const back = withTab(after, index, {
    ...made,
    current: tab.current,
    ...(tab.previous === undefined ? {} : { previous: tab.previous }),
  });
  return { ...opened, session: back, effects: [...effects, ...opened.effects] };
}

/** `text` as an output of `command` replaced where it is, when the buffer is there (a live output: `:lsp info`). */
export function refreshOutput(
  session: Session,
  command: string,
  text: string,
): Step {
  const buffer = outputBuffer(session, command);
  if (buffer === undefined) return ok(session);
  const entry = session.buffers.get(buffer)!;
  if (entry.list?.text === text) return ok(session);
  return ok(withBuffer(session, { ...entry, list: { ...entry.list!, text } }), [
    ...(entry.loaded ? [{ type: "listText" as const, buffer }] : []),
  ]);
}
