/**
 * The Editor's pickers, drawn as the one
 * picker (`shell/components/shell/Picker.tsx`): its field, its keys, its
 * rows, its ranking — the same control as every list in DevHub. What is
 * the Editor's here is only the edge:
 *
 * - **where it is mounted**: in the Editor's own region (`inPlace`), which
 *   keeps the keys; the panel is the one picker's, in its one place;
 * - **the rows**: a file glyph, the base name, and its folder dimmed after
 *   it (a symbol: its kind and containers; a grep match: the line's text
 *   in the editor font under it, the match marked as the editor marks a
 *   search's);
 * - **the aside**: a preview of the row the person is on, in the editor
 *   font: every Editor picker's declared column (`preview`), left out only
 *   by the stylesheet's narrow-window rule;
 * - **what choosing does**: `<CR>` opens in the current window, to the
 *   side (`picker:alternate`) in a split to the right, or (`picker:split`)
 *   in one below; `picker:send` sends a grep's query to
 *   a result list (`pickers.ts`).
 */

import { machineFile } from "../../../model/workspaceFile";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { baseName } from "../../../model/pathNames";
import { placeKeys } from "../personKeymap";
import {
  marked,
  Picker,
  type PickerItem,
} from "../../../shell/components/shell/Picker";
import { Failure, Waiting } from "../../../shell/components/shell/SurfaceState";
import { bufferOfFile } from "../../session/buffers";
import type { EditorController } from "../controller";
import { fileRow, cutShortNote } from "./fileRow";
import { SymbolGlyph } from "../icons";
import { rowExcerpt } from "./grep";
import { itemKey, type FoundItem, type PickerSource } from "./model";
import {
  GREP_DEBOUNCE,
  type OpenPicker,
  type PickerPorts,
  type Pickers,
} from "./pickers";
import { ItemPreview, type PreviewSaid } from "./preview";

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

/** What each picker's source is answering with, while it does. */
const WAITING: Record<PickerSource, string> = {
  files: "ファイルの一覧を読み込み中…",
  buffers: "バッファの一覧を読み込み中…",
  grep: "ファイル内のテキストを検索中…",
  symbols: "シンボルの一覧を読み込み中…",
};

/** What live grep looks in (`picker:scope`). */
const SCOPES = [
  { id: "tracked", label: ".gitignore の除外に従う" },
  { id: "ignored", label: "除外中のファイルも" },
] as const;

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

/** A candidate as the one picker's row. */
function rowOf(item: FoundItem): PickerItem {
  switch (item.kind) {
    case "file":
      return fileRow(item.path);
    case "buffer":
      return {
        ...fileRow(item.name, item),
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
    case "symbol": {
      const where = [item.symbolKind, item.container]
        .filter((one) => one !== undefined)
        .join(" · ");
      return {
        id: itemKey(item),
        label: item.name,
        ...(where === "" ? {} : { description: where }),
        searchText: item.name,
        glyph: <SymbolGlyph />,
        accessory: () => `:${String(item.line)}`,
      };
    }
    case "match": {
      const excerpt = rowExcerpt(item.text, item.column);
      const start = item.column - 1;
      const positions: number[] = [];
      for (let i = start; i < start + item.length; i++) positions.push(i);
      return {
        // The search found it: nothing here matches it again (`ordered`).
        ...fileRow(item.path, item),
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
const rows = new WeakMap<FoundItem, PickerItem>();
function rowsOf(items: readonly FoundItem[]): readonly PickerItem[] {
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
function useRows(items: readonly FoundItem[]): readonly PickerItem[] {
  const kept = useRef<{
    items: readonly FoundItem[];
    rows: readonly PickerItem[];
  }>({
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
  if (state === undefined) return null;
  return (
    <PickerPanel
      // Each opening is the one picker anew, from what is here.
      key={state.serial}
      pickers={pickers}
      controller={controller}
      ports={ports}
      state={state}
    />
  );
}

function PickerPanel({
  pickers,
  controller,
  ports,
  state,
}: {
  readonly pickers: Pickers;
  readonly controller: EditorController;
  readonly ports: PickerPorts;
  readonly state: OpenPicker;
}) {
  const items = useRows(state.items);
  const panel = useRef<HTMLDivElement>(null);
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
    (row: PickerItem | undefined) => {
      pickers.activeChanged(row?.id);
    },
    [pickers],
  );
  const lineEnv = useMemo(() => controller.cmdlineEnv(), [controller]);

  const more = placeKeys("picker", "scope");
  const nothing =
    grep && !state.ignored
      ? `結果なし。除外中のファイルは検索していません${more === undefined ? "" : `（${more} で検索）`}`
      : empty.noMatch;

  const note = cutShortNote(
    status,
    grep ? "一致" : "ファイル",
    state.items.length,
  );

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
        waiting={status.loading ? WAITING[state.source] : undefined}
        capped={status.capped}
        // A grep with nothing typed has searched nothing: no news to give.
        {...(grep && state.query.trim() === "" && !status.loading
          ? {}
          : {
              ...(nothing === undefined ? {} : { emptyNoMatch: nothing }),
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
        {...(grep
          ? {
              scope: {
                name: "検索するファイル",
                options: SCOPES,
                chosen: state.ignored ? "ignored" : "tracked",
                onChoose: (id: string) => {
                  pickers.setIgnored(id === "ignored");
                },
              },
            }
          : {})}
        onSend={(query) => {
          pickers.send(query);
        }}
        inPlace
        lineEnv={lineEnv}
        // Every Editor picker previews the row it is on, in the Editor: its
        // declared column (a narrow window leaves it out by the stylesheet's
        // one rule, `macos.css`).
        preview={{
          aside: (
            <PreviewPane
              pickers={pickers}
              controller={controller}
              ports={ports}
            />
          ),
        }}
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
  const [said, setSaid] = useState<PreviewSaid>();

  useEffect(() => {
    if (!host.current) return;
    const made = new ItemPreview(
      host.current,
      {
        loaded: (path) => {
          const buffer = bufferOfFile(controller.session, machineFile(path));
          return buffer === undefined
            ? Promise.resolve(undefined)
            : controller.whenShown(buffer);
        },
        readFile: (path, atMost) => ports.readFile(path, atMost),
        font: controller.windows.font,
      },
      setSaid,
    );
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
      {said === undefined ? null : (
        <PreviewInstead said={said} pickers={pickers} />
      )}
    </div>
  );
}

/** What the preview says in the text's place. */
function PreviewInstead({
  said,
  pickers,
}: {
  readonly said: PreviewSaid;
  readonly pickers: Pickers;
}) {
  switch (said.kind) {
    case "reading":
      return (
        <Waiting
          key={said.path}
          label={`${baseName(said.path)} を読み込み中…`}
        />
      );
    case "note":
      return <p className="devhub-picker-note">{said.text}</p>;
    case "unopened": {
      const { summary, detail, again } = said.file;
      return (
        <Failure
          summary={summary}
          detail={detail}
          actions={
            again && {
              quiet: {
                label: again.label,
                run: () => {
                  again.run();
                  // The query keeps the keys.
                  pickers.focusQuery();
                },
              },
            }
          }
        />
      );
    }
  }
}
