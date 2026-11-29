/**
 * The panel (`docs/editor.md` "The chrome", decision 9): what
 * a command says in more than one line, docked over the bottom of the
 * windows as VS Code's panel is. A listing (`:ls`, `:reg`, `:marks` …) is
 * a table in the UI font, buffer text in its cells monospace; a shell
 * command's output (`:!`) is terminal text, monospace; other text is lines
 * in the UI font. Its header names it and says where in it the view is.
 *
 * It is Vim's more and hit-enter prompts underneath, and has the keys while
 * it is open (it carries `COMMAND_LINE_INPUT`, so the page's listeners let
 * them through): `<CR>` `<Esc>` `q` close it, `j k <Space> b d u G g` move
 * in it, `:` closes it and starts a command line (`cmdline.ts` `pagerKey`).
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
import type { Message } from "../core/engine";
import { cellOf, type Table } from "../core/table";
import { readKey } from "../monaco/keys";
import type { Rect } from "../session/layout";
import { box, COMMAND_LINE_INPUT } from "./CommandLine";
import type { EditorController } from "./controller";

/** One row of the panel, in pixels; its header, and a table's head row. */
export const PANEL_ROW = 22;
export const PANEL_HEADER = 35;

/** How many rows fit: at most about half the windows. */
export function panelRows(lines: number, area: Rect, table: boolean): number {
  const room = area.height * 0.55 - PANEL_HEADER - (table ? PANEL_ROW : 0);
  const most = Math.max(1, Math.floor(room / PANEL_ROW));
  return Math.max(1, Math.min(lines, most));
}

/** The panel's lines: a table's rows (as text, for the pager's moves), or the text's. */
function linesOf(message: Message): readonly string[] {
  if (message.table) {
    return message.table.rows.map((row) =>
      row.cells.map((cell) => cellOf(cell).text).join("\t"),
    );
  }
  return message.text.split("\n");
}

/** The panel's title: the table's, `Output` for a command's, else `Messages`. */
function titleOf(message: Message): string {
  if (message.table) return message.table.title;
  return message.output === true ? "Output" : "Messages";
}

function TableView({
  table,
  top,
  rows,
}: {
  readonly table: Table;
  readonly top: number;
  readonly rows: number;
}) {
  return (
    <table className="devhub-editor-panel-table">
      <thead>
        <tr>
          {table.columns.map((column, i) => (
            <th
              key={i}
              scope="col"
              data-align={column.align === "end" ? "end" : undefined}
            >
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.slice(top, top + rows).map((row, i) => (
          <tr
            key={top + i}
            className="devhub-editor-pager-line"
            aria-current={row.current === true ? "true" : undefined}
          >
            {row.cells.map((raw, j) => {
              const cell = cellOf(raw);
              return (
                <td
                  key={j}
                  data-align={
                    table.columns[j]?.align === "end" ? "end" : undefined
                  }
                  data-mono={cell.mono === true ? "" : undefined}
                  data-dim={cell.dim === true ? "" : undefined}
                >
                  {cell.text}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Panel({
  message,
  area,
  controller,
}: {
  readonly message: Message;
  readonly area: Rect;
  readonly controller: EditorController;
}) {
  const lines = useMemo(() => linesOf(message), [message]);
  const table = message.table;
  const rows = panelRows(lines.length, area, table !== undefined);
  const [state, setState] = useState(() => openPager(lines.join("\n"), rows));
  const layout = useMemo(() => new BaseKeys(), []);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    el.current?.focus();
  }, []);
  const view =
    state.height === rows
      ? { ...state, lines }
      : { ...state, lines, height: rows };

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

  const height = PANEL_HEADER + (table ? PANEL_ROW : 0) + rows * PANEL_ROW + 6;
  const rect: Rect = {
    x: area.x,
    y: area.y + Math.max(0, area.height - height),
    width: area.width,
    height: Math.min(height, area.height),
  };
  const total = lines.length;
  const first = total === 0 ? 0 : view.top + 1;
  const last = Math.min(total, view.top + rows);
  const where =
    total <= rows
      ? `${String(total)} ${total === 1 ? "item" : "items"}`
      : `${String(first)}–${String(last)} of ${String(total)}`;
  return (
    <div
      ref={el}
      className={`devhub-editor-panel devhub-editor-pager ${COMMAND_LINE_INPUT}`}
      role="region"
      aria-label={titleOf(message)}
      tabIndex={-1}
      style={box(rect)}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        event.preventDefault();
        el.current?.focus();
      }}
    >
      <div className="devhub-editor-panel-header">
        <span className="devhub-editor-panel-title">{titleOf(message)}</span>
        <span className="devhub-editor-panel-where devhub-editor-pager-prompt">
          {where}
        </span>
        <span className="devhub-editor-panel-keys">
          <kbd>J</kbd>
          <kbd>K</kbd>
          Scroll
          <kbd>Q</kbd>
          Close
        </span>
      </div>
      <div
        className="devhub-editor-panel-body"
        data-output={message.output === true ? "" : undefined}
        data-error={message.error ? "" : undefined}
      >
        {table ? (
          table.rows.length === 0 ? (
            <div className="devhub-editor-panel-empty">Nothing to list</div>
          ) : (
            <TableView table={table} top={view.top} rows={rows} />
          )
        ) : (
          lines.slice(view.top, view.top + rows).map((line, i) => (
            <div key={view.top + i} className="devhub-editor-pager-line">
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
