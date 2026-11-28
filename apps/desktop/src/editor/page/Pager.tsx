/**
 * The pager (`docs/editor.md` "The command line, messages and status
 * lines"): output longer than one line (`:jumps`, `:ls`, `:reg`, `:!cmd`)
 * over the bottom of the page, Vim's more and hit-enter prompts. It has
 * the keys while it is open (it carries `COMMAND_LINE_INPUT`, so the page's
 * listeners let them through): `<CR>` `<Esc>` `q` close it, `j k <Space> b
 * d u G g` move in it, `:` closes it and starts a command line
 * (`cmdline.ts` `pagerKey`).
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { BaseKeys } from "../../shell/surfaces/baseKeys";
import { openPager, pagerKey } from "../core/cmdline";
import { readKey } from "../monaco/keys";
import type { Rect } from "../session/layout";
import { box, COMMAND_LINE_INPUT } from "./CommandLine";
import type { EditorController } from "./controller";

/** One row of the pager, in pixels. */
export const PAGER_ROW = 18;

/** How many lines fit: at most most of the page, less a row for the prompt. */
export function pagerRows(lines: number, page: Rect): number {
  const most = Math.max(1, Math.floor((page.height * 0.7) / PAGER_ROW) - 1);
  return Math.max(1, Math.min(lines, most));
}

export function Pager({
  text,
  page,
  controller,
}: {
  readonly text: string;
  readonly page: Rect;
  readonly controller: EditorController;
}) {
  const lineCount = useMemo(() => text.split("\n").length, [text]);
  const rows = pagerRows(lineCount, page);
  const [state, setState] = useState(() => openPager(text, rows));
  const layout = useMemo(() => new BaseKeys(), []);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    el.current?.focus();
  }, []);
  const view = state.height === rows ? state : { ...state, height: rows };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    event.preventDefault();
    const read = readKey(native, false, layout);
    if (read.kind !== "key") return;
    layout.learn(native);
    const result = pagerKey(view, read.key);
    if (result.close) controller.closePager(result.then);
    else setState(result.state);
  };

  const height = (rows + 1) * PAGER_ROW;
  const rect: Rect = {
    x: page.x,
    y: page.y + page.height - height,
    width: page.width,
    height,
  };
  const end = view.top + rows >= view.lines.length;
  const percent = Math.round(((view.top + rows) / view.lines.length) * 100);
  return (
    <div
      ref={el}
      className={`devhub-editor-pager ${COMMAND_LINE_INPUT}`}
      role="log"
      tabIndex={-1}
      style={box(rect)}
      onKeyDown={onKeyDown}
    >
      {view.lines.slice(view.top, view.top + rows).map((line, i) => (
        <div key={view.top + i} className="devhub-editor-pager-line">
          {line}
        </div>
      ))}
      <div className="devhub-editor-pager-prompt">
        {end
          ? "Press ENTER or type command to continue"
          : `-- More -- ${String(percent)}%`}
      </div>
    </div>
  );
}
