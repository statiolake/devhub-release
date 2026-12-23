/**
 * The command line (`docs/keybindings.md` "The command line"): the one
 * component every line is typed in, the Editor's `:` `/` `?` and DevHub's
 * `<D-q>:` alike. One line of the Editor's own component (`lineEditor.ts`),
 * its completion the one table's (`lineCompletion.ts`) in the Editor's
 * completion menu, drawn in the one place (`lineLayer.ts`): the top of the
 * window, whatever opened it.
 *
 * Only one thing comes from where it is opened (`LineContext`): what it
 * runs in (`LineTarget`): the Editor that had the keys, a code view's
 * engine (`extensionPage/viewKeys.ts`), or none. Which key opened it is
 * not known here. A line in an Editor is the Editor's to run: it hands a
 * line naming DevHub's command to main (`DevHubLines`, `whoRuns`). With no
 * Editor, DevHub's command goes to main and any other is refused here, with
 * why under the line. A `/` `?` line is a pattern, always the Editor's: it
 * is drawn with the matches it finds at its end (`editor.incremental_search`)
 * and offers nothing to complete. Every `:` line typed goes into the one
 * history (`commandHistory.ts`).
 */

import { SearchGlyph } from "../../shell/components/shell/PickerParts";
import {
  ListRow,
  rowsPerPage,
  useCurrentInSight,
} from "../../shell/components/ListRow";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import {
  lineRows,
  lineRowTo,
  lineRuns,
  whoRuns,
  type CommandDeclaration,
  type CommandTable,
  type LineRunner,
} from "../../model/commandLine";
import { commandLineTable } from "../../model/commandLineEntries";
import type { CmdlineKind } from "../core/cmdline";
import type { Key } from "../core/types";
import type { BoundCommands, SharedServices } from "../core/services";
import { subscribeEditorTheme, wornEditorTheme } from "../monaco/theme";
import type { LineCompleter } from "./lineFeatures";
import { lineCompleter } from "./lineCompletion";
import { commandTyped } from "./commandHistory";
import { LineEditor } from "./lineEditor";
import { lineLayer } from "./lineLayer";
import "./editor.css";
import { failureWords } from "../../shell/failure";
import { useKeysOffPanes } from "../../shell/window/keysOffPanes";

/**
 * What a line typed here runs in: an Editor's current window, or a code
 * view's engine (`ViewKeys`). It reads the line, says what a search finds
 * as it is typed, and takes the keys back.
 */
export interface LineTarget {
  handleLine(text: string): void;
  cancelLine(): void;
  /** Whether its engine still waits for this line: one it left by itself (a click in its text) is no line to cancel. */
  lineOpen(): boolean;
  /** Whether the keys going to `element` leave the line open: a click in the Editor's own windows, which give the line its keys back at the next key. */
  keepsLineAt(element: Element): boolean;
  /**
   * The line opened: where the view was, for `<Esc>` after an incsearch
   * scrolled it; `line` takes a key that came to the view while it is open
   * (the line owns the keys) and says what is typed in it. Returns its
   * end, as the line is dropped.
   */
  lineOpened(line: OpenLine): () => void;
  lineEdited(): void;
  previewSearch(kind: CmdlineKind, text: string): void;
  focus(): void;
  /** Whether it takes a `:` line as one of its commands (`lineRuns`); none: it has no `:` line. */
  reads?(line: string): boolean;
  /** What a `:` line completes from in it (the Editor's buffers, files…); none: the table alone. */
  lineCompletion?(): LineCompleter;
}

/** A line open, as what it runs in reaches it. */
export interface OpenLine {
  /** A key for the line, typed in it as its own. */
  take(key: Key): void;
  /** What is typed in it: the cursor's line. */
  readonly text: string;
}

/** What the line's field says under it: why the line typed failed, or what a search line finds. */
export interface LineNote {
  readonly text: string;
  readonly error: boolean;
}

/** What the line is opened with: all that differs between where it is opened. */
export interface LineContext {
  /** What it runs in, decided by what had the keys; none: the Editor's commands are refused, with why. */
  readonly target: LineTarget | undefined;
  /** DevHub's commands, those that would do nothing now disabled (main's `commandLineEntries`). */
  readonly entries: () => Promise<readonly CommandDeclaration[]>;
  /** The Editor's commands (`editorCommands`), named even where there is no Editor. */
  readonly editorCommands: readonly CommandDeclaration[];
  /** The lines of this kind typed before, oldest first (`:`: `commandHistory`). */
  readonly history: readonly string[];
  /**
   * With no target, the line typed, and who runs it once DevHub's commands
   * have come (`entries`): it closes at once, and a refusal, from here or
   * from main, opens it again with why.
   */
  readonly runDevHub?: (typed: string, runner: Promise<LineRunner>) => void;
  /** Closed without running; `refocus`: the keys go back (none: they went elsewhere). */
  readonly cancel: (refocus: boolean) => void;
  /** DevHub's commands for the line's own bindings. */
  readonly commands: BoundCommands;
  /** The registers and settings it shares: the Editor's, or the document's. */
  readonly shared: SharedServices;
}

/**
 * DevHub's commands as main last named them: what a line opened reads by
 * until main names them now, so its rows are there at once.
 */
let lastEntries: readonly CommandDeclaration[] = [];

/** The commands a line opened in `context` can name, `entries` DevHub's. */
function tableIn(
  context: LineContext,
  entries: readonly CommandDeclaration[],
): CommandTable {
  return commandLineTable(entries, context.editorCommands);
}

export function CommandLine({
  kind,
  start,
  note,
  context,
}: {
  readonly kind: CmdlineKind;
  readonly start: string;
  /** Why the line before failed (under it), or what a search finds (at its end). */
  readonly note: LineNote | undefined;
  readonly context: LineContext;
}) {
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  useKeysOffPanes();
  useMenuBelowField(field, root);
  /** Close the line without running it (`leave`): when the keys go elsewhere. */
  const leaving = useRef<((refocus: boolean) => void) | undefined>(undefined);
  const theme = useSyncExternalStore(subscribeEditorTheme, wornEditorTheme);
  /** A completion's failure. */
  const [failure, setFailure] = useState<string | undefined>();
  /** The line was edited since it opened: why the line before failed is about another text. */
  const [edited, setEdited] = useState(false);
  const worn = theme !== undefined;
  // The `:` line is the picker over the lines run before and the commands
  // (`lineRows`): its rows, none chosen, so `<CR>` runs what is typed.
  const [typed, setTyped] = useState(start);
  /** The chosen row's line: the row stays chosen when the rows change around it. */
  const [chosen, setChosen] = useState<string | undefined>();
  // DevHub's commands are main's last until it has said them now.
  const [table, setTable] = useState(() => tableIn(context, lastEntries));
  /** The lines typed before that run here: what is offered is what runs. */
  const runnable = useMemo(
    () =>
      kind === ":"
        ? context.history.filter((line) =>
            lineRuns(
              table,
              line,
              context.target &&
                ((one) => context.target?.reads?.(one) === true),
            ),
          )
        : [],
    [kind, context, table],
  );
  const rows = useMemo(
    () => (kind === ":" ? lineRows(runnable, table, typed) : []),
    [kind, runnable, table, typed],
  );
  const selected = rows.findIndex((row) => row.line === chosen);
  const list = useRef({ rows, selected });
  list.current = { rows, selected };
  const drawn = useRef<HTMLUListElement>(null);
  useCurrentInSight(drawn, selected, rows);
  /** Run a row pressed with the pointer, as `<CR>` on it does. */
  const run = useRef<((text: string) => void) | undefined>(undefined);
  // The context is fixed for the line's life: whoever draws the line again
  // (a notice, another modal) hands the same one.
  const made = useRef(context);

  // Made as the line is committed, before the browser paints or hands out
  // the next key: the keys typed after the one that opened it are the
  // line's, however soon they come.
  useLayoutEffect(() => {
    const element = root.current;
    // Made at once, the theme worn or not: the keys typed after the one
    // that opened it are its own (`LineEditor` wears the theme when it
    // comes; until then the field shows nothing, `data-unworn`).
    if (!element) return;
    const ctx = made.current;
    const editor = ctx.target;
    let open = true;
    let table = tableIn(ctx, lastEntries);
    const come = ctx.entries().then((got) => {
      if (kind === ":") lastEntries = got;
      table = tableIn(ctx, got);
      if (open) setTable(table);
    });
    come.catch((failed: unknown) => {
      if (open) setFailure(failureWords(failed));
    });
    /** Closed without running: the keys back where they were, unless they went elsewhere. */
    const leave = (refocus: boolean) => {
      if (!open) return;
      open = false;
      if (editor !== undefined) {
        if (editor.lineOpen()) editor.cancelLine();
        if (refocus) editor.focus();
      }
      ctx.cancel(refocus);
    };
    const choose = (to: number) => {
      list.current = { ...list.current, selected: to };
      setChosen(list.current.rows[to]?.line);
    };
    /** The line typed before that `<Up>` put in the field, and what was typed there first. */
    let recalled: { readonly at: number; readonly draft: string } | undefined;
    /**
     * The line typed before the one in the field (`by` -1), or after it:
     * every line typed, one refused too, to be mended and run.
     */
    const recall = (by: 1 | -1): string | undefined => {
      const { history } = ctx;
      const now = line.text;
      const from = recalled !== undefined && history[recalled.at] === now;
      if (!from && by > 0) return undefined;
      let at = (from && recalled ? recalled.at : history.length) + by;
      // A line that failed is in the field already, and the newest typed.
      if (!from && history[at] === now) at += by;
      if (at < 0) return undefined;
      const draft = from && recalled ? recalled.draft : now;
      recalled = at < history.length ? { at, draft } : undefined;
      return history[at] ?? draft;
    };
    const submit = (text: string) => {
      // Run, not left: the keys going back to where it was opened are no
      // blur that closes it (`leave`).
      open = false;
      if (kind === ":") commandTyped(text);
      if (editor !== undefined) {
        // The Editor runs it, and hands DevHub's to main (`DevHubLines`).
        editor.handleLine(text);
        editor.focus();
        return;
      }
      if (kind !== ":")
        throw new Error(`a ${kind} line was typed with no Editor`);
      if (ctx.runDevHub === undefined)
        throw new Error("a line with no Editor has no DevHub to run it");
      // Judged by the commands there are, however soon it was typed: never
      // by a table that has not come.
      ctx.runDevHub(
        text,
        come.then(() => whoRuns(table, text, false)),
      );
    };
    run.current = submit;
    const line = new LineEditor({
      root: element,
      history: ctx.history,
      start,
      complete:
        kind === ":"
          ? lineCompleter(() => table, editor?.lineCompletion?.())
          : (_text, caret) => ({ from: caret, to: caret, items: [] }),
      submit,
      ...(kind === ":"
        ? {
            list: {
              move: (by) => {
                const { rows, selected } = list.current;
                if (selected < 0 && (by === 1 || by === -1)) {
                  const line = recall(by);
                  if (line !== undefined || by < 0) return line;
                }
                choose(lineRowTo(rows, selected, by));
                return undefined;
              },
              page: () => rowsPerPage(drawn.current),
              selected: () => list.current.rows[list.current.selected]?.line,
              clear: () => {
                choose(-1);
              },
            },
          }
        : {}),
      cancel: () => {
        leave(true);
      },
      edited: (text) => {
        setFailure(undefined);
        setEdited(true);
        setTyped(text);
        choose(-1);
        editor?.lineEdited();
        editor?.previewSearch(kind, text);
      },
      say: setFailure,
      shared: ctx.shared,
      commands: ctx.commands,
      optionIsMeta: () => false,
    });
    line.focus();
    leaving.current = leave;
    const taken = editor?.lineOpened({
      take: (key) => {
        line.focus();
        line.key(key);
      },
      get text() {
        return line.text;
      },
    });
    return () => {
      open = false;
      leaving.current = undefined;
      run.current = undefined;
      taken?.();
      line.dispose();
    };
  }, [kind, start]);

  const search = kind !== ":";
  // A command's meaning is the completion menu's details panel, beside the
  // menu (`lineFeatures.ts`): the line has no preview of its own.
  const body = !search && rows.length > 0;
  const notes = [search || edited ? undefined : note?.text, failure].filter(
    (text): text is string => text !== undefined,
  );
  return createPortal(
    <div
      className="devhub-editor-page devhub-editor-cmdline"
      data-kind={search ? "search" : "command"}
      data-unworn={worn ? undefined : ""}
      onBlur={(event) => {
        // The keys went elsewhere (a click outside it, another region, a
        // sheet): closed, running nothing, as a quick input closes. A click
        // in the Editor it runs in keeps it (`keepsLineAt`).
        const to = event.relatedTarget;
        if (
          to instanceof Element &&
          !event.currentTarget.contains(to) &&
          made.current.target?.keepsLineAt(to) !== true
        )
          leaving.current?.(false);
      }}
    >
      <div ref={field} className="devhub-editor-cmdline-field">
        <span className="devhub-editor-cmdline-kind" aria-hidden="true">
          {search ? <SearchGlyph backward={kind === "?"} /> : ":"}
        </span>
        <div
          ref={root}
          className="devhub-editor-cmdline-line"
          aria-label={
            kind === ":" ? "コマンド" : kind === "/" ? "前方検索" : "後方検索"
          }
        />
        {search && note !== undefined ? (
          <span
            className="devhub-editor-cmdline-count"
            data-none={note.error ? "" : undefined}
            aria-live="polite"
          >
            {note.text}
          </span>
        ) : null}
      </div>
      {notes.length === 0 ? null : (
        <div className="devhub-editor-cmdline-note" role="alert">
          {notes.join("\n")}
        </div>
      )}
      {body ? (
        <div className="devhub-editor-cmdline-body">
          <ul
            ref={drawn}
            className="devhub-editor-cmdline-history"
            role="listbox"
            aria-label="実行したコマンドとコマンドの候補"
          >
            {rows.map((row, at) => (
              <li key={row.line} role="presentation">
                <ListRow
                  current={at === selected}
                  disabled={row.disabled === true}
                  className="devhub-editor-cmdline-row"
                  // A press runs the row; the keys stay in the line.
                  onTake={() => {
                    if (row.disabled !== true) run.current?.(row.line);
                  }}
                >
                  <span className="devhub-editor-cmdline-row-line">
                    {row.line}
                  </span>
                  {row.title === undefined ? null : (
                    <span className="devhub-editor-cmdline-row-title">
                      {row.title}
                    </span>
                  )}
                  {row.keys === undefined ? null : (
                    <kbd className="mac-keycap">{row.keys}</kbd>
                  )}
                </ListRow>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>,
    lineLayer(document),
  );
}

/**
 * The completion menu below the field, `--space-1` clear of it (the
 * language's Shape: rounded shapes never touch). Monaco hangs the menu
 * under the cursor's line, and the field is taller than that line: how far
 * the field's bottom is below the line's is measured, whatever the font,
 * and `editor.css` drops the menu by it (`--cmdline-menu-drop`).
 */
function useMenuBelowField(
  field: { readonly current: HTMLDivElement | null },
  line: { readonly current: HTMLDivElement | null },
): void {
  useLayoutEffect(() => {
    const fieldElement = field.current;
    const lineElement = line.current;
    const float = fieldElement?.parentElement;
    if (!fieldElement || !lineElement || !float) return;
    const measure = () => {
      const drop =
        fieldElement.getBoundingClientRect().bottom -
        lineElement.getBoundingClientRect().bottom;
      float.style.setProperty("--cmdline-menu-drop", `${String(drop)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(fieldElement);
    observer.observe(lineElement);
    return () => {
      observer.disconnect();
    };
  }, [field, line]);
}
