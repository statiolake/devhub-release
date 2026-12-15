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

import {
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { CommandLineEntryWire } from "../../ipc/contract";
import {
  helpUsage,
  readHead,
  whoRuns,
  type CommandDeclaration,
} from "../../model/commandLine";
import { fuzzyMatch } from "../../model/fuzzy";
import {
  commandLineTable,
  type EditorCommandName,
} from "../../model/commandLineEntries";
import type { CmdlineKind } from "../core/cmdline";
import type { Key } from "../core/types";
import type { BoundCommands, SharedServices } from "../core/execute";
import { subscribeEditorTheme, wornEditorTheme } from "../monaco/theme";
import type { LineNote } from "./controller";
import type { LineCompleter } from "./lineFeatures";
import { lineCompleter } from "./lineCompletion";
import { commandTyped } from "./commandHistory";
import { LineEditor } from "./lineEditor";
import { lineLayer } from "./lineLayer";
import "./editor.css";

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

/** What the line is opened with: all that differs between where it is opened. */
export interface LineContext {
  /** What it runs in, decided by what had the keys; none: the Editor's commands are refused, with why. */
  readonly target: LineTarget | undefined;
  /** DevHub's commands that would do something now (main's `commandLineEntries`). */
  readonly entries: () => Promise<readonly CommandLineEntryWire[]>;
  /** The Editor's commands by name, named even where there is no Editor. */
  readonly editorCommands: readonly EditorCommandName[];
  /** The lines of this kind typed before, oldest first (`:`: `commandHistory`). */
  readonly history: readonly string[];
  /** With no target, a line DevHub runs (`line`; `typed`: as it was typed): main reads it, and a refusal opens the line again with why. */
  readonly runDevHub?: (line: string, typed: string) => void;
  /** Closed without running; `refocus`: the keys go back (none: they went elsewhere). */
  readonly cancel: (refocus: boolean) => void;
  /** DevHub's commands for the line's own bindings. */
  readonly commands: BoundCommands;
  /** The registers and settings it shares: the Editor's, or the document's. */
  readonly shared: SharedServices;
}

/**
 * The rows under a `:` line: the lines run before, newest first, each
 * once, those that match what is typed (the picker's fuzzy scorer), the
 * best match first and the newer of two alike.
 */
export function historyRows(
  history: readonly string[],
  typed: string,
): readonly string[] {
  const seen = new Set<string>();
  const newest: string[] = [];
  for (let at = history.length - 1; at >= 0; at--) {
    const line = history[at]!;
    if (line === "" || seen.has(line)) continue;
    seen.add(line);
    newest.push(line);
  }
  if (typed.trim() === "") return newest;
  return newest
    .map((line, at) => ({ line, at, match: fuzzyMatch(typed, line) }))
    .filter((one) => one.match !== undefined)
    .sort((a, b) => b.match!.score - a.match!.score || a.at - b.at)
    .map((one) => one.line);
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
  /** Close the line without running it (`leave`): when the keys go elsewhere. */
  const leaving = useRef<((refocus: boolean) => void) | undefined>(undefined);
  const theme = useSyncExternalStore(subscribeEditorTheme, wornEditorTheme);
  /** A line refused here, opened again with it and why; a completion's failure. */
  const [again, setAgain] = useState<
    { readonly text: string; readonly why: string } | undefined
  >();
  const [failure, setFailure] = useState<string | undefined>();
  /** The line was edited since it opened: why the line before failed is about another text. */
  const [edited, setEdited] = useState(false);
  const worn = theme !== undefined;
  const [serial, bump] = useReducer((n: number) => n + 1, 0);
  // The `:` line is the picker over the lines run before: its rows, none
  // selected as it opens, so `<CR>` runs what is typed.
  const [typed, setTyped] = useState(start);
  const [selected, setSelected] = useState(-1);
  const [entries, setEntries] = useState<readonly CommandLineEntryWire[]>([]);
  const rows = useMemo(
    () => (kind === ":" ? historyRows(context.history, typed) : []),
    [kind, context.history, typed],
  );
  const list = useRef({ rows, selected });
  list.current = { rows, selected };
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
    let entries: readonly CommandLineEntryWire[] = [];
    let open = true;
    const table = () =>
      commandLineTable(entries, {
        commands: ctx.editorCommands,
        here: editor !== undefined,
      });
    ctx.entries().then(
      (got) => {
        entries = got;
        if (open) setEntries(got);
      },
      (failed: unknown) => {
        if (open)
          setFailure(failed instanceof Error ? failed.message : String(failed));
      },
    );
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
      setSelected(to);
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
      const runner = whoRuns(table(), text, false);
      if (runner.kind === "refused") {
        // Refused here: the line again, with why under it.
        setAgain({ text, why: runner.message });
        bump();
        return;
      }
      if (ctx.runDevHub === undefined)
        throw new Error("a line with no Editor has no DevHub to run it");
      ctx.runDevHub(
        runner.kind === "devhub" && runner.line !== undefined
          ? runner.line
          : text,
        text,
      );
    };
    run.current = submit;
    const line = new LineEditor({
      root: element,
      history: ctx.history,
      start: again?.text ?? start,
      complete:
        kind === ":"
          ? lineCompleter(table, editor?.lineCompletion?.())
          : (_text, caret) => ({ from: caret, to: caret, items: [] }),
      submit,
      ...(kind === ":"
        ? {
            list: {
              move: (by) => {
                const { rows, selected } = list.current;
                if (rows.length === 0) return;
                choose(
                  selected < 0
                    ? by > 0
                      ? 0
                      : rows.length - 1
                    : (selected + by + rows.length) % rows.length,
                );
              },
              selected: () => list.current.rows[list.current.selected],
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
        setAgain(undefined);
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
    // `again` is read when the line is made again (`serial`), not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, start, serial]);

  const search = kind !== ":";
  // What the line would run: the selected row's command, else the one
  // typed so far (a candidate selected in the menu is in the line).
  const about = useMemo((): CommandDeclaration | undefined => {
    if (kind !== ":") return undefined;
    const table = commandLineTable(entries, {
      commands: context.editorCommands,
      here: context.target !== undefined,
    });
    return readHead(table, rows[selected] ?? typed).command;
  }, [kind, entries, context, rows, selected, typed]);
  const body = !search && (rows.length > 0 || about !== undefined);
  const notes = [
    search || edited ? undefined : note?.text,
    again?.why,
    failure,
  ].filter((text): text is string => text !== undefined);
  return createPortal(
    <div
      className="devhub-editor-page devhub-editor-cmdline"
      data-kind={search ? "search" : "command"}
      data-unworn={worn ? undefined : ""}
      data-preview={about === undefined ? undefined : ""}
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
      <div className="devhub-editor-cmdline-field">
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
            className="devhub-editor-cmdline-history"
            role="listbox"
            aria-label="実行したコマンド"
          >
            {rows.map((row, at) => (
              <li
                key={row}
                role="option"
                aria-selected={at === selected}
                data-current={at === selected ? "" : undefined}
                className="mac-list-row devhub-editor-cmdline-row"
                ref={
                  at === selected
                    ? (element) => {
                        element?.scrollIntoView({ block: "nearest" });
                      }
                    : undefined
                }
                // A press runs the row; the keys stay in the line.
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={() => run.current?.(row)}
              >
                {row}
              </li>
            ))}
          </ul>
          {about === undefined ? null : (
            <aside
              className="devhub-editor-cmdline-about"
              aria-label="コマンドの説明"
            >
              <h3 className="devhub-editor-cmdline-about-name">{about.name}</h3>
              {about.title === undefined ? null : (
                <p className="devhub-editor-cmdline-about-title">
                  {about.title}
                </p>
              )}
              {about.english === undefined ? null : (
                <p className="devhub-editor-cmdline-about-english">
                  {about.english}
                </p>
              )}
              <pre className="devhub-editor-cmdline-about-usage">
                {helpUsage(about)}
              </pre>
              {about.keys === undefined || about.keys.length === 0 ? null : (
                <p className="devhub-editor-cmdline-about-keys">
                  {about.keys.join("、")}
                </p>
              )}
            </aside>
          )}
        </div>
      ) : null}
    </div>,
    lineLayer(document),
  );
}

/** A magnifier, with an arrow up for `?` (searching backward). */
function SearchGlyph({ backward }: { readonly backward: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" />
      <path d="m10 10 3.5 3.5" stroke="currentColor" strokeLinecap="round" />
      {backward ? (
        <path
          d="M7 9V5m-1.5 1.5L7 5l1.5 1.5"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
}
