/**
 * The command line (`docs/keybindings.md` "The command line"): the one
 * component every line is typed in, the Editor's `:` `/` `?` and DevHub's
 * `<D-q>:` alike. One line of the Editor's own component (`lineEditor.ts`),
 * its completion the one table's (`lineCompletion.ts`) in the Editor's
 * completion menu, its look the same markup and styles wherever it is.
 *
 * Only two things come from where it is opened (`LineContext`): where it
 * is drawn (`rect`: over an Editor; none: in the flow of what holds it, the
 * sheet `<D-q>:` opens, a code view's `/` `?` under the view), and what it
 * runs in (`LineTarget`): the Editor it is in, a code view's engine
 * (`extensionPage/viewKeys.ts`), or none.
 * What a line runs is decided by its head (`whoRuns`): DevHub's command
 * goes to main; any other line is the Editor's, and with no Editor it is
 * refused here, with why under the line. A `/` `?` line is a pattern,
 * always the Editor's: it is drawn with the matches it finds at its end
 * (`editor.incremental_search`) and offers nothing to complete.
 */

import {
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import type { CommandLineEntryWire } from "../../ipc/contract";
import { whoRuns } from "../../model/commandLine";
import {
  commandLineTable,
  type EditorCommandName,
} from "../../model/commandLineEntries";
import type { CmdlineKind } from "../core/cmdline";
import type { BoundCommands, SharedServices } from "../core/execute";
import { subscribeEditorTheme, wornEditorTheme } from "../monaco/theme";
import type { Rect } from "../session/layout";
import type { LineNote } from "./controller";
import type { LineCompleter } from "./lineFeatures";
import { lineCompleter } from "./lineCompletion";
import { LineEditor } from "./lineEditor";
import "./editor.css";

export const box = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
});

/**
 * What a line typed here runs in: an Editor's current window, or a code
 * view's engine (`ViewKeys`). It reads the line, says what a search finds
 * as it is typed, and takes the keys back.
 */
export interface LineTarget {
  handleLine(text: string): void;
  cancelLine(): void;
  /** The line opened: where the view was, for `<Esc>` after an incsearch scrolled it. */
  lineOpened(): void;
  lineEdited(): void;
  previewSearch(kind: CmdlineKind, text: string): void;
  focus(): void;
  /** What a `:` line completes from in it (the Editor's buffers, files…); none: the table alone. */
  lineCompletion?(): LineCompleter;
}

/** What the line is opened with: all that differs between where it is opened. */
export interface LineContext {
  /** What it runs in; none: the Editor's commands are refused, with why. */
  readonly target: LineTarget | undefined;
  /** DevHub's commands that would do something now (main's `commandLineEntries`). */
  readonly entries: () => Promise<readonly CommandLineEntryWire[]>;
  /** The Editor's commands by name, named even where there is no Editor. */
  readonly editorCommands: readonly EditorCommandName[];
  /** The lines of this kind run before, oldest first. */
  readonly history: readonly string[];
  /** A line DevHub runs: main reads it, and a refusal opens the line again with why. */
  readonly runDevHub: (line: string) => void;
  /** Closed without running. */
  readonly cancel: () => void;
  /** DevHub's commands for the line's own bindings. */
  readonly commands: BoundCommands;
  /** The registers and settings it shares: the Editor's, or the document's. */
  readonly shared: SharedServices;
}

export function CommandLine({
  kind,
  start,
  note,
  rect,
  context,
}: {
  readonly kind: CmdlineKind;
  readonly start: string;
  /** Why the line before failed (under it), or what a search finds (at its end). */
  readonly note: LineNote | undefined;
  /** Where it is drawn over an Editor; none: in the flow of what holds it. */
  readonly rect?: Rect;
  readonly context: LineContext;
}) {
  const root = useRef<HTMLDivElement>(null);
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
  // The context is fixed for the line's life: whoever draws the line again
  // (a notice, another modal) hands the same one.
  const made = useRef(context);

  useEffect(() => {
    const element = root.current;
    // The line is drawn in the Editor's font: it waits for the theme.
    if (!element || !worn) return;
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
      },
      (failed: unknown) => {
        if (open)
          setFailure(failed instanceof Error ? failed.message : String(failed));
      },
    );
    const line = new LineEditor({
      root: element,
      history: ctx.history,
      start: again?.text ?? start,
      complete:
        kind === ":"
          ? lineCompleter(table, editor?.lineCompletion?.())
          : (_text, caret) => ({ from: caret, to: caret, items: [] }),
      submit: (text) => {
        const runner =
          kind === ":"
            ? whoRuns(table(), text, editor !== undefined)
            : ({ kind: "editor" } as const);
        if (runner.kind === "devhub") {
          ctx.runDevHub(text);
        } else if (runner.kind === "refused") {
          // Refused here: the line again, with why under it.
          setAgain({ text, why: runner.message });
          bump();
        } else {
          if (editor === undefined)
            throw new Error(`a ${kind} line was typed with no Editor`);
          editor.handleLine(text);
          editor.focus();
        }
      },
      cancel: () => {
        if (editor !== undefined) {
          editor.cancelLine();
          editor.focus();
        }
        ctx.cancel();
      },
      edited: (text) => {
        setAgain(undefined);
        setFailure(undefined);
        setEdited(true);
        editor?.lineEdited();
        editor?.previewSearch(kind, text);
      },
      say: setFailure,
      shared: ctx.shared,
      commands: ctx.commands,
      optionIsMeta: () => false,
    });
    // The keyboard placed on a modal layer lands in the line (`window/keyboard.ts`).
    element.querySelector("textarea")?.setAttribute("data-focus-home", "");
    editor?.lineOpened();
    return () => {
      open = false;
      line.dispose();
    };
    // `again` is read when the line is made again (`serial`), not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, start, worn, serial]);

  const search = kind !== ":";
  const notes = [
    search || edited ? undefined : note?.text,
    again?.why,
    failure,
  ].filter((text): text is string => text !== undefined);
  return (
    <div
      className="devhub-editor-page devhub-editor-cmdline"
      data-kind={search ? "search" : "command"}
      data-placed={rect === undefined ? "flow" : "over"}
      style={rect === undefined ? undefined : box(rect)}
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
    </div>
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
