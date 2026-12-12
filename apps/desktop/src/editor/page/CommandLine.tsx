/**
 * The command input while `:`, `/` or `?` is typed (`docs/editor.md` "The
 * chrome"): drawn as VS Code's Quick Input for `:` and as its
 * find widget for `/` `?` (`Chrome.tsx` places it), and the Vim command
 * line underneath: a real one-line `<input>`, always inserting, so the
 * caret, the selection, IME and paste work as in any input. The page's
 * capture listener lets every event at it through (`COMMAND_LINE_INPUT`);
 * here each keydown is read as a Vim key and routed by `cmdlineKeyRoute`:
 * the line's own keys go to the `cmdline.ts` reducer, text and the keys an
 * input edits with go to the input, any other key is swallowed. A paste is
 * one line (`registerAsLine`). A `/` or `?` line previews its match as it
 * changes (`editor.incremental_search`, `controller.previewSearch`).
 *
 * It is made anew for each line (Chrome mounts it while one is awaited),
 * starting with the engine's `lineStart` (`'<,'>`), or with a line that
 * failed, opened again. Under the field it says why that line failed, or
 * what a search line finds (`3/17`, `0/0`), as VS Code's quick input and
 * find widget do (`Chrome.lineNote`, `docs/editor.md` "Feedback").
 */

import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { BaseKeys } from "../../shell/surfaces/baseKeys";
import {
  cmdlineInsert,
  cmdlineKey,
  cmdlineKeyRoute,
  cmdlineTyped,
  openCmdline,
  registerAsLine,
  type CmdlineKind,
  type CmdlineState,
} from "../core/cmdline";
import type { Key } from "../core/types";
import {
  completer,
  completionSite,
  extensionKey,
  extensionNeeded,
  listingNeeded,
  menuFor,
  pick,
  type CompletionHolder,
  type DirectoryEntry,
} from "../core/cmdlineComplete";
import { readKey } from "../monaco/keys";
import type { Rect } from "../session/layout";
import {
  COMPLETION_LIST_ID,
  CompletionMenu,
  completionRowId,
} from "./CompletionMenu";
import type { EditorController, LineNote } from "./controller";

/** The class the command line's input (and the pager) carries: the page's listeners let its events through. */
export const COMMAND_LINE_INPUT = "devhub-editor-cmdline-input";

export const box = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
});

/** Events of the input that the page's own window listeners must not hear. */
const stop = (event: SyntheticEvent) => {
  event.stopPropagation();
};

export function CommandLine({
  rect,
  kind,
  start,
  note,
  controller,
}: {
  readonly rect: Rect;
  readonly kind: CmdlineKind;
  readonly start: string;
  readonly note: LineNote | undefined;
  readonly controller: EditorController;
}) {
  const input = useRef<HTMLInputElement>(null);
  const state = useRef<CmdlineState>(openCmdline(kind, start));
  const layout = useMemo(() => new BaseKeys(), []);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  /** `<Tab>`'s cycle, and the directories listed for file names (one line's). */
  const holder = useRef<CompletionHolder>({ session: undefined });
  const listings = useRef(new Map<string, readonly DirectoryEntry[]>());
  const loads = useRef(new Map<string, Promise<void>>());
  /** What extensions' commands completed, by `extensionKey`. */
  const answers = useRef(new Map<string, readonly string[]>());

  /** The directory a file word needs is listed (once), then the menu is drawn again. */
  const prefetch = (at: CmdlineState): Promise<void> => {
    const source = controller.completionSource(
      listings.current,
      answers.current,
    );
    const site = completionSite(at.text, at.caret, source.registry);
    const asked = extensionNeeded(site);
    if (asked !== undefined) {
      const key = extensionKey(asked.command, asked.before);
      if (answers.current.has(key)) return Promise.resolve();
      let load = loads.current.get(key);
      if (load === undefined) {
        load = controller
          .completeForExtension(asked.command, asked.before)
          .then((words) => {
            answers.current.set(key, words);
            loads.current.delete(key);
            redraw();
          });
        loads.current.set(key, load);
      }
      return load;
    }
    const directory = listingNeeded(site, source.names);
    if (directory === undefined || listings.current.has(directory)) {
      return Promise.resolve();
    }
    let load = loads.current.get(directory);
    if (load === undefined) {
      load = controller.listForCompletion(directory).then((entries) => {
        listings.current.set(directory, entries);
        loads.current.delete(directory);
        redraw();
      });
      loads.current.set(directory, load);
    }
    return load;
  };

  /** The reducer's state with what the input holds now (typed, the caret moved). */
  const synced = (): CmdlineState => {
    const el = input.current;
    if (!el) return state.current;
    state.current = cmdlineTyped(
      state.current,
      el.value,
      el.selectionStart ?? el.value.length,
    );
    return state.current;
  };

  const show = (next: CmdlineState) => {
    const before = state.current;
    state.current = next;
    const el = input.current;
    if (el) {
      if (el.value !== next.text) el.value = next.text;
      el.setSelectionRange(next.caret, next.caret);
    }
    if (next.text !== before.text) {
      controller.lineEdited();
      controller.previewSearch(kind, next.text);
    }
    redraw();
    void prefetch(next);
  };

  const press = (key: Key) => {
    const result = cmdlineKey(synced(), key, {
      ...controller.cmdlineEnv(),
      complete: completer(
        controller.completionSource(listings.current, answers.current),
        holder.current,
      ),
    });
    if (result.done === "submit") {
      controller.handleLine(result.state.text);
      controller.focus();
    } else if (result.done === "cancel") {
      controller.cancelLine();
      controller.focus();
    } else {
      show(result.state);
    }
  };

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.value = start;
    el.setSelectionRange(start.length, start.length);
    el.focus();
    controller.lineOpened();
  }, [controller, start]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    const read = readKey(native, false, layout);
    if (read.kind === "compose") return;
    layout.learn(native);
    if (read.kind === "none") return;
    const now = synced();
    const route = cmdlineKeyRoute(now, read.key);
    if (route === "input") return;
    event.preventDefault();
    if (route === "none") return;
    if (read.key === "<Tab>" || read.key === "<S-Tab>") {
      // the entries of the directory typed are asked for as it is typed: wait for them
      void prefetch(now).then(() => {
        press(read.key);
      });
    } else {
      press(read.key);
    }
  };

  const onChange = () => {
    const before = state.current.text;
    const now = synced();
    if (now.text !== before) {
      controller.lineEdited();
      controller.previewSearch(kind, now.text);
    }
    redraw();
    void prefetch(now);
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const text = event.clipboardData.getData("text/plain");
    show(cmdlineInsert(synced(), registerAsLine(text)));
  };

  const source = controller.completionSource(listings.current, answers.current);
  const menu = menuFor(state.current, holder.current.session, source);
  const el = input.current;
  // the menu's left edge is at the word being completed, as the input draws the text before it
  const wordAt = (): number => {
    if (!menu || !el) return rect.x;
    const base =
      el.getBoundingClientRect().left -
      el.ownerDocument.body.getBoundingClientRect().left;
    const canvas = el.ownerDocument.createElement("canvas").getContext("2d");
    if (!canvas) return base;
    canvas.font = el.ownerDocument.defaultView?.getComputedStyle(el).font ?? "";
    return (
      base +
      canvas.measureText(state.current.text.slice(0, menu.site.from)).width
    );
  };
  const left = menu
    ? Math.max(rect.x, Math.min(wordAt(), rect.x + rect.width - 360))
    : 0;
  // (the menu opens below the input, as VS Code's suggest widget does)

  return (
    <>
      <div
        className="devhub-editor-cmdline"
        data-kind={kind === ":" ? "command" : "search"}
        style={box(rect)}
      >
        <div className="devhub-editor-cmdline-field">
          <span className="devhub-editor-cmdline-kind" aria-hidden="true">
            {kind === ":" ? ":" : <SearchGlyph backward={kind === "?"} />}
          </span>
          <input
            ref={input}
            className={COMMAND_LINE_INPUT}
            defaultValue={start}
            spellCheck={false}
            autoComplete="off"
            aria-label={
              kind === ":" ? "コマンド" : kind === "/" ? "前方検索" : "後方検索"
            }
            onKeyDown={onKeyDown}
            onChange={onChange}
            onPaste={onPaste}
            onInput={stop}
            onCompositionStart={stop}
            onCompositionEnd={stop}
            onBlur={stop}
            role="combobox"
            aria-expanded={menu !== undefined}
            aria-controls={menu ? COMPLETION_LIST_ID : undefined}
            aria-autocomplete="list"
            aria-activedescendant={
              menu && menu.selected >= 0
                ? completionRowId(menu.selected)
                : undefined
            }
          />
          {note !== undefined && kind !== ":" ? (
            <span
              className="devhub-editor-cmdline-count"
              data-none={note.error ? "" : undefined}
              aria-live="polite"
            >
              {note.text}
            </span>
          ) : null}
          {state.current.awaitingRegister ? (
            <span
              className="devhub-editor-cmdline-register"
              title="CTRL-R: レジスタ名"
            >
              &quot;
            </span>
          ) : null}
        </div>
        {note !== undefined && kind === ":" ? (
          <div className="devhub-editor-cmdline-note" role="alert">
            {note.text}
          </div>
        ) : null}
      </div>
      {menu ? (
        <CompletionMenu
          menu={menu}
          left={left}
          top={rect.y + rect.height + 2}
          onPick={(index) => {
            const picked = pick({ ...menu, selected: index }, synced());
            holder.current.session = picked.session;
            show(picked.state);
            input.current?.focus();
          }}
        />
      ) : null}
    </>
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
