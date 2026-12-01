/**
 * The picker's look (`docs/editor-tasks.md` P1), after VS Code's Quick
 * Open: a panel centred at the top of the windows, its query field first,
 * then the results and, beside them, a preview of the selected one. A row
 * is a file glyph, the base name, and the folder dimmed after it; the
 * characters the query matched are emphasised. The UI's type (tokens.css);
 * only the preview's text is the editor font.
 *
 * The query field is a real `<input>` with the keys (the page's listeners
 * let its events through: `COMMAND_LINE_INPUT`). Each keydown is read as a
 * Vim key: the picker's own keys go to `Pickers.key`, and any other is
 * routed as on the command line (`cmdlineKeyRoute`): text and the keys an
 * input edits with go to the input, `<C-w> <C-u> <C-b> <C-e> <C-r>` to the
 * command line's reducer, the rest is swallowed.
 *
 * The list draws only the rows in view (a file listing can be 100,000).
 * A click opens the row, as in Quick Open; a press outside the panel closes it.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { BaseKeys } from "../../../shell/surfaces/baseKeys";
import {
  cmdlineKey,
  cmdlineKeyRoute,
  cmdlineTyped,
  openCmdline,
  type CmdlineState,
} from "../../core/cmdline";
import type { Ranked } from "../../core/fuzzy";
import type { Key } from "../../core/types";
import { readKey } from "../../monaco/keys";
import { bufferForPath } from "../../session/buffers";
import type { Rect } from "../../session/layout";
import { COMMAND_LINE_INPUT } from "../CommandLine";
import type { EditorController } from "../controller";
import { FileGlyph, SearchGlyph, SymbolGlyph } from "./icons";
import { rowExcerpt } from "./grep";
import { splitPath, type PickerItem, type PickerState } from "./model";
import type { PickerPorts, Pickers } from "./pickers";
import { Preview } from "./preview";

/** A row's height, as VS Code's Quick Open's. */
export const ROW = 22;
/** Rows drawn beyond the view at either end. */
const OVERSCAN = 8;
/** Below this width the preview is left out. */
const PREVIEW_MIN_WIDTH = 720;

const PLACEHOLDER: Record<PickerState["source"], string> = {
  files: "Search files by name",
  buffers: "Search open buffers",
  grep: "Search text in files (pattern -- -g glob)",
  symbols: "Go to symbol in file",
};

/** Keys that are the command line's (history, completion) and nothing in a picker. */
const SWALLOWED = new Set<Key>(["<Tab>", "<S-Tab>", "<S-Up>", "<S-Down>"]);
const BACKSPACE = new Set<Key>(["<BS>", "<C-h>"]);

const stop = (event: SyntheticEvent) => {
  event.stopPropagation();
};

/** The panel's place in the windows' area. */
export function panelRect(area: Rect): Rect {
  const width = Math.min(area.width - 24, Math.max(560, area.width * 0.8));
  const height = Math.min(area.height - 24, Math.max(240, area.height * 0.75));
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 8,
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function PickerLayer({
  pickers,
  controller,
  ports,
}: {
  readonly pickers: Pickers;
  readonly controller: EditorController;
  readonly ports: PickerPorts;
}) {
  const state = useSyncExternalStore(
    (listener) => pickers.subscribe(listener),
    () => pickers.state,
  );
  const chrome = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome(),
  );
  if (state === undefined) return null;
  return (
    <PickerPanel
      pickers={pickers}
      controller={controller}
      ports={ports}
      state={state}
      rect={panelRect(chrome.frames.windowArea)}
    />
  );
}

function PickerPanel({
  pickers,
  controller,
  ports,
  state,
  rect,
}: {
  readonly pickers: Pickers;
  readonly controller: EditorController;
  readonly ports: PickerPorts;
  readonly state: PickerState;
  readonly rect: Rect;
}) {
  const input = useRef<HTMLInputElement>(null);
  const cmdline = useRef<CmdlineState>(openCmdline(":", state.query));
  const layout = useMemo(() => new BaseKeys(), []);
  const withPreview = rect.width >= PREVIEW_MIN_WIDTH;

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.value = state.query;
    el.setSelectionRange(state.query.length, state.query.length);
    el.focus();
    pickers.focusQuery = () => {
      input.current?.focus();
    };
    return () => {
      pickers.focusQuery = () => undefined;
    };
    // Once, as it opens: the query is the input's from here on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const synced = (): CmdlineState => {
    const el = input.current;
    if (!el) return cmdline.current;
    cmdline.current = cmdlineTyped(
      cmdline.current,
      el.value,
      el.selectionStart ?? el.value.length,
    );
    return cmdline.current;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    const read = readKey(native, false, layout);
    if (read.kind === "compose") return;
    layout.learn(native);
    if (read.kind === "none") return;
    const key = read.key;
    if (pickers.key(key)) {
      event.preventDefault();
      return;
    }
    if (key === "<PageDown>" || key === "<PageUp>") {
      event.preventDefault();
      const page = Math.max(1, Math.floor(rect.height / ROW) - 3);
      pickers.move(key === "<PageDown>" ? page : -page);
      return;
    }
    const now = synced();
    if (SWALLOWED.has(key) || (BACKSPACE.has(key) && now.text === "")) {
      event.preventDefault();
      return;
    }
    const route = cmdlineKeyRoute(now, key);
    if (route === "input") return;
    event.preventDefault();
    if (route === "none") return;
    const result = cmdlineKey(now, key, controller.cmdlineEnv());
    if (result.done === "submit") {
      pickers.accept("window");
      return;
    }
    if (result.done === "cancel") {
      pickers.close();
      return;
    }
    cmdline.current = result.state;
    const el = input.current;
    if (el) {
      if (el.value !== result.state.text) el.value = result.state.text;
      el.setSelectionRange(result.state.caret, result.state.caret);
    }
    pickers.setQuery(result.state.text);
  };

  const onChange = () => {
    pickers.setQuery(synced().text);
  };

  return (
    <>
      <div
        className="devhub-picker-backdrop"
        onMouseDown={(event) => {
          event.preventDefault();
          pickers.close();
        }}
      />
      <div
        className="devhub-picker"
        role="dialog"
        aria-label={PLACEHOLDER[state.source]}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
        }}
      >
        <div className="devhub-picker-query">
          <span className="devhub-picker-query-glyph">
            <SearchGlyph />
          </span>
          <input
            ref={input}
            className={`${COMMAND_LINE_INPUT} devhub-picker-input`}
            defaultValue={state.query}
            placeholder={PLACEHOLDER[state.source]}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded
            aria-controls="devhub-picker-list"
            onKeyDown={onKeyDown}
            onChange={onChange}
            onInput={stop}
            onCompositionStart={stop}
            onCompositionEnd={stop}
            onBlur={stop}
          />
          <Count state={state} />
        </div>
        <div className="devhub-picker-body">
          <Results pickers={pickers} state={state} />
          {withPreview ? (
            <PreviewPane
              pickers={pickers}
              controller={controller}
              ports={ports}
            />
          ) : null}
        </div>
      </div>
    </>
  );
}

function Count({ state }: { readonly state: PickerState }) {
  const shown = state.ranked.length;
  const total = state.items.length;
  const more = state.status.capped ? "+" : "";
  const text =
    state.query.trim() === "" || state.source === "grep"
      ? `${String(total)}${more}`
      : `${String(shown)} of ${String(total)}${more}`;
  return (
    <span className="devhub-picker-count">
      {state.status.loading ? `${text}…` : text}
    </span>
  );
}

function Results({
  pickers,
  state,
}: {
  readonly pickers: Pickers;
  readonly state: PickerState;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => {
      setView({ top: el.scrollTop, height: el.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  // The selected row stays in view.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const top = state.selected * ROW;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW > el.scrollTop + el.clientHeight) {
      el.scrollTop = top + ROW - el.clientHeight;
    }
    setView({ top: el.scrollTop, height: el.clientHeight });
  }, [state.selected, state.ranked]);

  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(
    state.ranked.length,
    Math.ceil((view.top + view.height) / ROW) + OVERSCAN,
  );
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    const ranked = state.ranked[i];
    rows.push(
      <div
        key={i}
        id={i === state.selected ? "devhub-picker-selected" : undefined}
        className="devhub-picker-row"
        role="option"
        aria-selected={i === state.selected}
        style={{ top: i * ROW }}
        onMouseDown={(event) => {
          event.preventDefault();
          pickers.select(i);
          pickers.accept("window");
        }}
      >
        <Row ranked={ranked} />
      </div>,
    );
  }
  const empty = emptyText(state);
  return (
    <div
      ref={list}
      id="devhub-picker-list"
      className="devhub-picker-list"
      role="listbox"
      onScroll={(event) => {
        setView({
          top: event.currentTarget.scrollTop,
          height: event.currentTarget.clientHeight,
        });
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {empty === undefined ? null : (
        <p
          className="devhub-picker-note"
          data-error={state.status.error === undefined ? undefined : ""}
        >
          {empty}
        </p>
      )}
      <div
        className="devhub-picker-rows"
        style={{ height: state.ranked.length * ROW }}
      >
        {rows}
      </div>
    </div>
  );
}

function emptyText(state: PickerState): string | undefined {
  if (state.status.error !== undefined) return state.status.error;
  if (state.ranked.length > 0) return undefined;
  if (state.status.loading) return undefined;
  if (state.source === "grep" && state.query.trim() === "") return undefined;
  switch (state.source) {
    case "files":
      return state.items.length === 0 ? "No files" : "No matching files";
    case "buffers":
      return "No matching buffers";
    case "grep":
      return "No results";
    case "symbols":
      return "No matching symbols";
  }
}

function Row({ ranked }: { readonly ranked: Ranked<PickerItem> }) {
  const { item, positions } = ranked;
  switch (item.kind) {
    case "file":
      return <PathLabel path={item.path} positions={positions} />;
    case "buffer":
      return (
        <>
          <PathLabel path={item.name} positions={positions} />
          {item.modified ? (
            <span className="devhub-picker-dirty" aria-label="modified">
              ●
            </span>
          ) : null}
        </>
      );
    case "match":
      return <MatchRow item={item} />;
    case "symbol":
      return <SymbolRow item={item} positions={positions} />;
  }
}

/** A symbol row, as VS Code's Go to Symbol: its glyph, the name, then its kind and containers dimmed. */
function SymbolRow({
  item,
  positions,
}: {
  readonly item: Extract<PickerItem, { kind: "symbol" }>;
  readonly positions: readonly number[];
}) {
  const where = [item.symbolKind, item.container]
    .filter((one) => one !== undefined)
    .join(" · ");
  return (
    <>
      <span className="devhub-picker-icon">
        <SymbolGlyph />
      </span>
      <span className="devhub-picker-name">
        {highlighted(item.name, 0, positions)}
      </span>
      <span className="devhub-picker-dir">{where}</span>
      <span className="devhub-picker-line">:{String(item.line)}</span>
    </>
  );
}

/**
 * A grep row, as VS Code's search results: the file (glyph, base name, its
 * folder dimmed, its line), then the line's text in the editor font
 * from a little before the match, the match marked as the editor marks a
 * search's.
 */
function MatchRow({
  item,
}: {
  readonly item: Extract<PickerItem, { kind: "match" }>;
}) {
  const [base, dir] = splitPath(item.path);
  const excerpt = rowExcerpt(item.text, item.column);
  const start = item.column - 1;
  const positions: number[] = [];
  for (let i = start; i < start + item.length; i++) positions.push(i);
  return (
    <>
      <span className="devhub-picker-location">
        <span className="devhub-picker-icon">
          <FileGlyph />
        </span>
        <span className="devhub-picker-name">{base}</span>
        {dir === "" ? null : <span className="devhub-picker-dir">{dir}</span>}
        <span className="devhub-picker-line">:{String(item.line)}</span>
      </span>
      <span className="devhub-picker-text">
        {excerpt.clipped ? "…" : ""}
        {highlighted(
          excerpt.text,
          excerpt.offset,
          positions,
          "devhub-picker-match",
        )}
      </span>
    </>
  );
}

/** A file glyph, the base name, and its folder dimmed after it, the matched characters emphasised. */
function PathLabel({
  path,
  positions,
}: {
  readonly path: string;
  readonly positions: readonly number[];
}) {
  const [base, dir] = splitPath(path);
  const baseStart = path.length - base.length;
  return (
    <>
      <span className="devhub-picker-icon">
        <FileGlyph />
      </span>
      <span className="devhub-picker-name">
        {highlighted(base, baseStart, positions)}
      </span>
      {dir === "" ? null : (
        <span className="devhub-picker-dir">
          {highlighted(dir, 0, positions)}
        </span>
      )}
    </>
  );
}

/** `text` (at `offset` in the matched string) with the matched characters in `<mark>`s. */
export function highlighted(
  text: string,
  offset: number,
  positions: readonly number[],
  className = "devhub-picker-hl",
): ReactNode[] {
  const hit = new Set(positions);
  const out: ReactNode[] = [];
  let run = "";
  let marked = false;
  const flush = () => {
    if (run === "") return;
    out.push(
      marked ? (
        <mark key={out.length} className={className}>
          {run}
        </mark>
      ) : (
        run
      ),
    );
    run = "";
  };
  for (let i = 0; i < text.length; i++) {
    const m = hit.has(offset + i);
    if (m !== marked) {
      flush();
      marked = m;
    }
    run += text[i];
  }
  flush();
  return out;
}

function PreviewPane({
  pickers,
  controller,
  ports,
}: {
  readonly pickers: Pickers;
  readonly controller: EditorController;
  readonly ports: PickerPorts;
}) {
  const host = useRef<HTMLDivElement>(null);
  const note = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!host.current || !note.current) return;
    const made = new Preview(host.current, note.current, {
      loadedModel: (path) => {
        const buffer = bufferForPath(controller.session, path);
        return buffer === undefined ? undefined : controller.modelOf(buffer);
      },
      readFile: (path, atMost) => ports.readFile(path, atMost),
      font: controller.editorFont,
    });
    made.show(pickers.previewTarget());
    const off = pickers.subscribe(() => {
      made.show(pickers.previewTarget());
    });
    return () => {
      off();
      made.dispose();
    };
  }, [pickers, controller, ports]);

  return (
    <div className="devhub-picker-preview">
      <div ref={host} className="devhub-picker-preview-editor" />
      <p ref={note} className="devhub-picker-note" hidden />
    </div>
  );
}
