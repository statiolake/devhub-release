/**
 * The command line row while `:`, `/` or `?` is typed (`docs/editor.md`
 * "The command line"): a real one-line `<input>`, always inserting, so the
 * caret, the selection, IME and paste work as in any input. The page's
 * capture listener lets every event at it through (`COMMAND_LINE_INPUT`);
 * here each keydown is read as a Vim key and routed by `cmdlineKeyRoute`:
 * the line's own keys go to the `cmdline.ts` reducer, text and the keys an
 * input edits with go to the input, any other key is swallowed. A paste is
 * one line (`registerAsLine`). A `/` or `?` line previews its match as it
 * changes ('incsearch', `controller.previewSearch`).
 *
 * It is made anew for each line (Chrome mounts it while one is awaited),
 * starting with the engine's `lineStart` (`'<,'>`).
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
import type { EditorController } from "./controller";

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
  controller,
}: {
  readonly rect: Rect;
  readonly kind: CmdlineKind;
  readonly start: string;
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

  /** The directory a file word needs is listed (once), then the menu is drawn again. */
  const prefetch = (at: CmdlineState): Promise<void> => {
    const source = controller.completionSource(listings.current);
    const site = completionSite(at.text, at.caret, source.registry);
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
    if (next.text !== before.text) controller.previewSearch(kind, next.text);
    redraw();
    void prefetch(next);
  };

  const press = (key: Key) => {
    const result = cmdlineKey(synced(), key, {
      ...controller.cmdlineEnv(),
      complete: completer(
        controller.completionSource(listings.current),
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
    if (now.text !== before) controller.previewSearch(kind, now.text);
    redraw();
    void prefetch(now);
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const text = event.clipboardData.getData("text/plain");
    show(cmdlineInsert(synced(), registerAsLine(text)));
  };

  const source = controller.completionSource(listings.current);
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

  return (
    <>
      <div className="devhub-editor-cmdline" style={box(rect)}>
        <span>{kind}</span>
        <input
          ref={input}
          className={COMMAND_LINE_INPUT}
          defaultValue={start}
          spellCheck={false}
          autoComplete="off"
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
        {state.current.awaitingRegister ? (
          <span className="devhub-editor-cmdline-register">&quot;</span>
        ) : null}
      </div>
      {menu ? (
        <CompletionMenu
          menu={menu}
          left={left}
          top={rect.y}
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
