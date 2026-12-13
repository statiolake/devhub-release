/**
 * The Editor's pickers (`docs/editor-tasks.md` P1), drawn as the one
 * picker (`shell/components/shell/Picker.tsx`): its field, its keys, its
 * rows, its ranking — the same control as every list in DevHub. What is
 * the Editor's here is only the edge:
 *
 * - **where it is drawn**: a panel over the windows (`rect`), centred at
 *   their top as VS Code's Quick Open is, a press outside it closing it;
 * - **the rows**: a file glyph, the base name, and its folder dimmed after
 *   it (a symbol: its kind and containers; a grep match: the line's text
 *   in the editor font under it, the match marked as the editor marks a
 *   search's);
 * - **the aside**: a preview of the row the person is on, in the editor
 *   font, beside the list when the panel is wide enough;
 * - **what choosing does**: `<CR>` opens in the current window, to the
 *   side (`<C-v>`, Option-Return) in a split to the left, the other way
 *   (`<C-x>`, Command-Return) in one above; `<C-q>` sends a grep's query to
 *   a result list (`pickers.ts`).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  marked,
  Picker,
  type PickerItem as Row,
} from "../../../shell/components/shell/Picker";
import { bufferForPath } from "../../session/buffers";
import type { Rect } from "../../session/layout";
import type { EditorController } from "../controller";
import { FileGlyph, SymbolGlyph } from "./icons";
import { rowExcerpt } from "./grep";
import {
  itemKey,
  itemText,
  splitPath,
  type PickerItem,
  type PickerSource,
} from "./model";
import {
  GREP_DEBOUNCE,
  type OpenPicker,
  type PickerPorts,
  type Pickers,
} from "./pickers";
import { Preview } from "./preview";

/** Below this width the preview is left out. */
const PREVIEW_MIN_WIDTH = 720;

/** What each picker asks, as the one picker's title. */
const TITLE: Record<PickerSource, string> = {
  files: "ファイルを開く",
  buffers: "バッファを開く",
  grep: "ファイル内のテキストを検索",
  symbols: "ファイル内のシンボルへ移動",
};

/** The shape of an answer, where it has one. */
const PLACEHOLDER: Partial<Record<PickerSource, string>> = {
  grep: "パターン -- -g glob",
};

const EMPTY: Record<
  PickerSource,
  { readonly noMatch?: string; readonly noItems?: string }
> = {
  files: {
    noMatch: "一致するファイルがありません",
    noItems: "ファイルがありません",
  },
  buffers: { noMatch: "一致するバッファがありません" },
  grep: { noMatch: "結果なし" },
  symbols: { noMatch: "一致するシンボルがありません" },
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

/** A candidate as the one picker's row. */
function rowOf(item: PickerItem): Row {
  const id = itemKey(item);
  switch (item.kind) {
    case "file": {
      const [base, dir] = splitPath(item.path);
      return {
        id,
        label: base,
        ...(dir === "" ? {} : { description: dir }),
        searchText: item.path,
        glyph: <FileGlyph />,
      };
    }
    case "buffer": {
      const [base, dir] = splitPath(item.name);
      return {
        id,
        label: base,
        ...(dir === "" ? {} : { description: dir }),
        searchText: itemText(item),
        glyph: <FileGlyph />,
        ...(item.modified
          ? {
              accessory: () => (
                <span className="devhub-picker-dirty" aria-label="変更あり">
                  ●
                </span>
              ),
            }
          : {}),
      };
    }
    case "symbol": {
      const where = [item.symbolKind, item.container]
        .filter((one) => one !== undefined)
        .join(" · ");
      return {
        id,
        label: item.name,
        ...(where === "" ? {} : { description: where }),
        searchText: itemText(item),
        glyph: <SymbolGlyph />,
        accessory: () => `:${String(item.line)}`,
      };
    }
    case "match": {
      const [base, dir] = splitPath(item.path);
      const excerpt = rowExcerpt(item.text, item.column);
      const start = item.column - 1;
      const positions: number[] = [];
      for (let i = start; i < start + item.length; i++) positions.push(i);
      return {
        id,
        label: base,
        ...(dir === "" ? {} : { description: dir }),
        // The search found it: nothing here matches it again (`ordered`).
        searchText: item.path,
        glyph: <FileGlyph />,
        accessory: () => `:${String(item.line)}`,
        detail: (
          <span className="devhub-picker-text">
            {excerpt.clipped ? "…" : ""}
            {marked(
              excerpt.text,
              excerpt.offset,
              positions,
              "devhub-picker-match",
            )}
          </span>
        ),
      };
    }
  }
}

/** The rows of a list of candidates, each made once (a listing can be 100,000). */
const rows = new WeakMap<PickerItem, Row>();
function rowsOf(items: readonly PickerItem[]): readonly Row[] {
  return items.map((item) => {
    let made = rows.get(item);
    if (made === undefined) {
      made = rowOf(item);
      rows.set(item, made);
    }
    return made;
  });
}

/** The rows of the last list, kept so a list that grew stays the list it grew from. */
function useRows(items: readonly PickerItem[]): readonly Row[] {
  const kept = useRef<{ items: readonly PickerItem[]; rows: readonly Row[] }>({
    items: [],
    rows: [],
  });
  const was = kept.current;
  if (was.items !== items) {
    const grew =
      was.items.length > 0 &&
      items.length >= was.items.length &&
      items[0] === was.items[0] &&
      items[was.items.length - 1] === was.items[was.items.length - 1];
    kept.current = {
      items,
      rows: grew
        ? [...was.rows, ...rowsOf(items.slice(was.items.length))]
        : rowsOf(items),
    };
  }
  return kept.current.rows;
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
      // Each opening is the one picker anew, from what is here.
      key={state.serial}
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
  readonly state: OpenPicker;
  readonly rect: Rect;
}) {
  const items = useRows(state.items);
  const panel = useRef<HTMLDivElement>(null);
  const withPreview = rect.width >= PREVIEW_MIN_WIDTH;
  const grep = state.source === "grep";
  const empty = EMPTY[state.source];
  const status = state.status;

  useEffect(() => {
    pickers.focusQuery = () => {
      panel.current?.querySelector<HTMLInputElement>(".picker-input")?.focus();
    };
    return () => {
      pickers.focusQuery = () => undefined;
    };
  }, [pickers]);

  const onQueryChange = useCallback(
    (query: string) => {
      pickers.queried(query);
    },
    [pickers],
  );
  const onActiveChange = useCallback(
    (row: Row | undefined) => {
      pickers.activeChanged(row?.id);
    },
    [pickers],
  );
  const lineEnv = useMemo(() => controller.cmdlineEnv(), [controller]);

  const note =
    status.error !== undefined ? (
      <span className="picker-note-failure">{status.error}</span>
    ) : status.warning !== undefined ? (
      status.warning
    ) : undefined;

  return (
    <div ref={panel} className="devhub-picker">
      <Picker
        title={TITLE[state.source]}
        question={undefined}
        {...(PLACEHOLDER[state.source] === undefined
          ? {}
          : { placeholder: PLACEHOLDER[state.source] })}
        initialQuery={state.query}
        {...(state.active === undefined ? {} : { initialActive: state.active })}
        items={items}
        ordered={grep}
        busy={status.loading}
        capped={status.capped}
        // A grep with nothing typed has searched nothing: no news to give.
        {...(grep && state.query.trim() === "" && !status.loading
          ? {}
          : {
              ...(empty.noMatch === undefined
                ? {}
                : { emptyNoMatch: empty.noMatch }),
              ...(empty.noItems === undefined
                ? {}
                : { emptyNoItems: empty.noItems }),
            })}
        note={note}
        {...(grep ? { onQueryChange, queryDelayMs: GREP_DEBOUNCE } : {})}
        onActiveChange={onActiveChange}
        onChoose={(choice) => {
          pickers.choose(choice);
        }}
        onCancel={(query) => {
          pickers.close(query);
        }}
        onSend={(query) => {
          pickers.send(query);
        }}
        rect={rect}
        lineEnv={lineEnv}
        {...(withPreview
          ? {
              aside: (
                <PreviewPane
                  pickers={pickers}
                  controller={controller}
                  ports={ports}
                />
              ),
            }
          : {})}
      />
    </div>
  );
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
