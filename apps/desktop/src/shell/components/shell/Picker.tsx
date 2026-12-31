/**
 * Open Quickly, for anything: the one list DevHub narrows by typing and chooses
 * from (`docs/native-picker.md`; its look is `docs/design-language.md`, "Picker and command line").
 *
 * **Filtering is local.** The caller hands over everything it knows about and
 * this ranks it, except for a source that ranks for itself (`ordered`). A
 * caller whose candidates come from somewhere slow also gets `onQueryChange`,
 * so it can ask for more; what comes back is added to the items it passes.
 * Nothing here waits for that: the rows on screen are ranked again in the frame
 * of the keystroke, and a search still running can only add to them, never
 * blank them.
 *
 * Focus lives in the field for as long as the sheet stands. Rows do not take it
 * (they refuse it on mousedown), a press anywhere else in the sheet leaves it
 * there (`window/keyboard.ts`), and a key typed on what else was given it takes
 * it back: a picker that has stopped answering the keyboard is a dead end with
 * no way out but the mouse.
 */

import { SETTLED_MS } from "../../../model/hand";
import { clamp } from "../../../model/clamp";
import { caretToEnd } from "../../fieldCaret";
import { grouped } from "../../../model/amounts";
import { overflows, roomBelow } from "../../scrollRoom";
import { useComposing } from "../../useComposing";
import { isNowhere } from "../../window/focusAt";
import { Segmented, type SegmentedProps } from "../Segmented";
import { withKeys } from "../../../model/keyNotation";
import {
  useContext,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { PanelLayer, panelSheet } from "./Panel";
import {
  activeRow,
  headingAt,
  moveSelection,
  openPicker,
  selectRow,
  setItems,
  setPinned,
  setQuery,
  namesOf,
  type Candidate,
  type Ranked,
  type PickerState,
  nothingTyped,
} from "../../../model/picker";
import type { PickRow } from "../../../model/pickRow";
import { readKey, keyParts, type KeyInput } from "../../../model/vimKeys";
import { type PickerCommandId } from "../../../model/pagePlaces";
import {
  placeCommandOf,
  placeSequences,
  placeKeys,
} from "../../../editor/page/personKeymap";
import { BaseKeys } from "../../surfaces/baseKeys";
import {
  cmdlineKey,
  cmdlineKeyRoute,
  cmdlineTyped,
  openCmdline,
  type CmdlineEnv,
  type CmdlineState,
  BACKSPACE,
} from "../../../editor/core/cmdline";
import type { Key } from "../../../editor/core/types";
import { isImeComposing } from "../../../model/ime";
import { useInitialFocus } from "../../picker/initialFocus";
import { CutName } from "./CutName";
import {
  PickerHeader,
  PickerProblem,
  PickerRowText,
  SearchGlyph,
} from "./PickerParts";
import { ListRow, rowsPerPage, rowId, walks } from "../ListRow";
import { Waiting } from "./SurfaceState";
import {
  type LayoutRect,
  type Point,
  samePoint,
} from "../../../model/geometry";
import { PickerResume } from "../../picker/resume";
import { SheetLeave } from "../../picker/sheetLeave";
import {
  type PickerPreview,
  type PickerPreviewColumn,
  RowPreview,
} from "./PickerPreview";
import { ringPlace } from "../../../model/ringPlace";

function useBeganAt(waiting: string | undefined): number {
  const began = () => ({ waiting, at: performance.now() });
  const [held, setHeld] = useState(began);
  if (held.waiting === waiting) return held.at;
  const now = began();
  setHeld(now);
  return now.at;
}

export interface PickerItem extends Candidate, Pick<PickRow, "unavailable"> {
  /** The label is a file's name (`CutName`). */
  readonly file?: boolean;
  /** In a source whose column is its rows' (`PickerProps.preview` `rows`). */
  readonly preview?: PickerPreview;
  /**
   * More about the row on its own line, after the name: a file's folder, a
   * symbol's kind.
   */
  readonly description?: string;
  readonly detail?: ReactNode;
  readonly glyph?: ReactNode;
  /**
   * What `picker:complete` puts in the field for this row, to type on from: a
   * folder's path, whose folders are then listed.
   */
  readonly completes?: string;
  /**
   * What the row says at its right end, given whether Command is held: what
   * `picker:alternate` would do is only worth reading while Command is down.
   */
  readonly accessory?: (alternate: boolean) => ReactNode;
}

/**
 * A row, and how the person asked for it, reported for every picker whether or
 * not the caller has anything to do with it. One key means one thing
 * everywhere; a picker that quietly dropped the modifier would teach that it
 * sometimes does nothing.
 */
export interface PickerChoice<I extends PickerItem = PickerItem> {
  readonly row: I;
  readonly split: boolean;
  /**
   * `picker:alternate`, or a click with Command held. Never together with
   * `split` (`picker:split`, or a click with Command and Shift).
   */
  readonly alternate: boolean;
  /**
   * What was in the field when the row was taken, for a row that means "make
   * the thing I just typed": "New Branch…", "Use this URL".
   */
  readonly query: string;
}

export type PickerScope = Pick<
  SegmentedProps<string>,
  "label" | "options" | "chosen" | "onChoose"
>;

export interface PickerProps<I extends PickerItem = PickerItem> {
  /** Read as the dialog's name too. */
  readonly title: string;
  /**
   * What this list is for, and, when the person did not ask for it, how they
   * got here.
   *
   * Required: a picker that came up on its own because a repository could not
   * be found is a list of folders with no visible reason to exist. `undefined`
   * only where the title *is* the question.
   */
  readonly question: string | undefined;
  /**
   * How many questions have been asked, for a picker that is one of several.
   *
   * There is no total. A flow's length is not known until it is walked (the
   * Issue wizard asks about a clone only when there are several, and about
   * where to clone only when there are none), so "Step 2 of 5" would sometimes
   * be wrong.
   */
  readonly step?: number;
  /**
   * An example of what the field takes, and only ever an example: a whole Issue
   * URL, so a person can see where the number goes. The heading says what is
   * being asked, and a list on screen has no shape to show, so most pass
   * nothing.
   */
  readonly placeholder?: string;
  /**
   * What the field starts with, for a question whose answer is mostly known: a
   * branch name that is going to begin `feature/128-` whatever else it says.
   */
  readonly initialQuery?: string;
  /** The row to start on, by id (a picker opened again as it was left). */
  readonly initialActive?: string;
  readonly items: readonly I[];
  readonly ordered?: boolean;
  /**
   * Rows that are not candidates: they *do* something rather than name
   * something that already exists ("New Project…", "Clone Project…").
   *
   * They are never filtered out: a person who has typed the name of a project
   * that does not exist yet is exactly the person who wants to make it. And
   * they move (`model/picker.ts`): first while nothing is typed, as the menu of
   * what one can do here, and last once something is, when the list is an
   * answer to a question.
   */
  readonly pinned?: readonly I[];
  /** The source is still answering, in the wait's words: 「ファイルの一覧を読み込み中…」. */
  readonly waiting?: string;
  /** The source stopped at its cap: there are more than it listed (the count says 以上). */
  readonly capped?: boolean;
  /**
   * Nothing matches what was typed, and nothing to pick from at all: different
   * news, so two messages.
   *
   * Both omitted by a question that never had candidates to run out of: the
   * Issue URL is typed, not chosen, so its list is empty every time it is
   * drawn.
   */
  readonly emptyNoMatch?: string;
  readonly emptyNoItems?: string;
  /** A caveat about the list itself, under it. */
  readonly note?: ReactNode;
  /** In the note's place. */
  readonly problem?: string;
  readonly onQueryChange?: (query: string) => void;
  readonly queryDelayMs?: number;
  readonly onChoose: (choice: PickerChoice<I>) => void;
  /** `picker:cancel`, the scrim, a confirmation's safe row: with what was in the field. */
  readonly onCancel: (query: string) => void;
  /** `picker:send`: the query sent on as it stands (the Editor's live grep, to a result list). */
  readonly onSend?: (query: string) => void;
  /** `docs/design-language.md`, "Picker and command line" (Scope). */
  readonly scope?: PickerScope;
  /** Told which row the arrows or the pointer are on, for an `aside` about it. */
  readonly onActiveChange?: (item: I | undefined) => void;
  readonly preview: PickerPreviewColumn;
  /**
   * The control this list drops from, in the page's coordinates: a popover
   * under it, rather than a sheet from the top of the window.
   */
  readonly anchor?: LayoutRect;
  /** The Editor's pickers, which keep the keys in the Editor's region. */
  readonly inPlace?: boolean;
  /** The registers Ctrl-R puts from (the Editor's); none elsewhere. */
  readonly lineEnv?: CmdlineEnv;
}

/** The words of a source with none sharper. */
export const NOTHING_LISTED = {
  emptyNoMatch: "一致するものはありません。",
  emptyNoItems: "選択できるものはありません。",
} as const satisfies Pick<PickerProps, "emptyNoMatch" | "emptyNoItems">;

/** A command as it is; those that take a row say how (`PickerChoice`). */
type PickerAction =
  | {
      readonly kind: Exclude<
        PickerCommandId,
        "choose" | "split" | "alternate" | "makeDefault"
      >;
    }
  | ({ readonly kind: "choose" } & Pick<PickerChoice, "split" | "alternate">);

const PICKER_ACTIONS: Readonly<
  Record<PickerCommandId, PickerAction | undefined>
> = {
  down: { kind: "down" },
  up: { kind: "up" },
  pageDown: { kind: "pageDown" },
  pageUp: { kind: "pageUp" },
  choose: { kind: "choose", split: false, alternate: false },
  alternate: { kind: "choose", split: false, alternate: true },
  split: { kind: "choose", split: true, alternate: false },
  cancel: { kind: "cancel" },
  send: { kind: "send" },
  scope: { kind: "scope" },
  complete: { kind: "complete" },
  // No row of this list is a default to be made.
  makeDefault: undefined,
};

/** Undefined: the field's key. */
function pickerAction(
  event: KeyInput,
  layout: BaseKeys,
): PickerAction | undefined {
  const id = placeCommandOf("picker", event, layout);
  return id === undefined ? undefined : PICKER_ACTIONS[id];
}

/**
 * Whether the modifiers of a choice's key in the table are the ones held: a
 * click chooses so, and the rows' accessories say what that choice would do.
 */
function chordHeld(
  id: "alternate" | "split",
  event: Pick<KeyInput, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  const key = placeSequences("picker", id)[0]?.[0];
  if (key === undefined) return false;
  const { modifiers: held } = keyParts(key);
  if (held.size === 0) return false;
  return (
    held.has("D") === event.metaKey &&
    held.has("C") === event.ctrlKey &&
    held.has("M") === event.altKey &&
    held.has("S") === event.shiftKey
  );
}

/** Keys the command line's input has (history, completion) that mean nothing in a list's field. */
const SWALLOWED = new Set<Key>(["<S-Tab>", "<S-Up>", "<S-Down>"]);

/** No registers to put: outside the Editor. */
const NO_LINE_ENV: CmdlineEnv = {
  history: () => [],
  register: () => undefined,
};

const NO_PINNED: readonly never[] = [];

const ROWS_DRAWN = 120;

const INLINE: CSSProperties = { display: "inline" };

/** Where in one of `item`'s names `part` is, the last that has it, and what of that name was matched. */
function foundIn(
  { item, positions }: Ranked<PickerItem>,
  part: string,
): { readonly at: number; readonly matched: readonly number[] } {
  const name = [...namesOf(item)].reverse().find((one) => one.includes(part));
  return {
    at: name?.lastIndexOf(part) ?? -1,
    matched: (name === undefined ? undefined : positions.get(name)) ?? [],
  };
}

function drawFound(row: Ranked<PickerItem>, part: string): ReactNode {
  const { at, matched } = foundIn(row, part);
  return marked(part, at, matched);
}

/** `offset`: where `text` is in the name matched. */
export function marked(
  text: string,
  offset: number,
  positions: readonly number[],
  className = "picker-mark",
): ReactNode {
  if (positions.length === 0 || offset < 0) return text;
  const hit = new Set(positions);
  const out: ReactNode[] = [];
  let run = "";
  let on = false;
  const flush = () => {
    if (run === "") return;
    out.push(
      on ? (
        // Said inline, so a name read aloud stays one word ("Gamut", not
        // "Gam ut": an accessible name puts a space round anything else).
        <span key={out.length} className={className} style={INLINE}>
          {run}
        </span>
      ) : (
        run
      ),
    );
    run = "";
  };
  for (let i = 0; i < text.length; i++) {
    const m = hit.has(offset + i);
    if (m !== on) {
      flush();
      on = m;
    }
    run += text[i];
  }
  flush();
  return out;
}

/**
 * Where the keyboard was before a sheet that is going, for the one drawn in
 * its place, until the effects of the draw that does both have run.
 */
let interrupted: HTMLElement | undefined;

export function Picker<I extends PickerItem>({
  title,
  question,
  step,
  placeholder,
  initialQuery: givenQuery,
  initialActive: givenActive,
  items,
  ordered = false,
  pinned = NO_PINNED,
  waiting,
  capped = false,
  emptyNoMatch,
  emptyNoItems,
  note,
  problem,
  onQueryChange,
  queryDelayMs = SETTLED_MS,
  onChoose,
  onCancel,
  onSend,
  scope,
  onActiveChange,
  preview,
  anchor,
  inPlace = false,
  lineEnv = NO_LINE_ENV,
}: PickerProps<I>) {
  // Reopened by the resume key, it starts as it was closed (`resume.ts`).
  const resume = useContext(PickerResume);
  const initialQuery = givenQuery ?? resume?.initial?.query ?? "";
  const initialActive = givenActive ?? resume?.initial?.active;
  const headingId = useId();
  const questionId = useId();
  const listId = useId();
  const [composing, composition] = useComposing();
  const restoreTo = useRef<HTMLElement | null>(null);
  const layout = useRef(new BaseKeys());

  // Its own effect, declared above the one that moves the keyboard: effects run
  // in the order they are written. A sheet that comes in another's place (the
  // next step's question) goes back where that one would have.
  useEffect(() => {
    restoreTo.current =
      interrupted ?? (document.activeElement as HTMLElement | null);
  }, []);

  /**
   * The shared rule rather than a mount effect of this control's own: a picker
   * drawn as a second sheet over a first, or one standing when DevHub is
   * switched away from and back, is exactly where a once-only `focus()` leaves
   * a sheet nothing can be typed into. A starting value is a prefix to be typed
   * on, not a selection to be replaced.
   */
  const input = useInitialFocus<HTMLInputElement>((element) => {
    if (initialQuery.length > 0) caretToEnd(element);
  });
  const listRef = useRef<HTMLUListElement | null>(null);
  const line = useRef<CmdlineState>(openCmdline(":", initialQuery));

  const waitingSince = useBeganAt(waiting);

  const [held, setHeld] = useState<PickerState<I>>(() =>
    openPicker(items, {
      query: initialQuery,
      pinned,
      ordered,
      ...(initialActive === undefined ? {} : { chosen: initialActive }),
    }),
  );
  let state = held;
  if (state.items !== items || state.pinned !== pinned) {
    state = setPinned(setItems(state, items), pinned);
    setHeld(state);
  }
  const query = state.query;
  const rows = state.rows;
  const active = state.active;
  const update = (change: (now: PickerState<I>) => PickerState<I>) => {
    setHeld((now) => change(now));
  };

  const focusField = useCallback(() => {
    const field = input.current;
    if (field && document.activeElement !== field) field.focus();
  }, [input]);

  useEffect(
    () => () => {
      // Going away, the keyboard goes back where it was, unless something else
      // has taken it: the sheet drawn in this one's place as it goes, which is
      // known once the effects of the same draw have run. A sheet that opened
      // over this one is holding it on purpose. Measured in the Issue flow,
      // where the review sheet opens while the wizard is still up and the
      // wizard closes a moment later.
      const target = restoreTo.current;
      if (target === null) return;
      interrupted = target;
      queueMicrotask(() => {
        interrupted = undefined;
        const now = document.activeElement;
        if (target.isConnected && isNowhere(now)) target.focus();
      });
    },
    [],
  );

  // There is deliberately no "take the keyboard back whenever this window is
  // focused" rule here: the sheet cannot tell "focus came back to me" from
  // "focus went somewhere the person chose", and every other window (DevTools,
  // Settings) got into a tug of war with it the moment it opened, which made
  // the app unusable.

  // After a pause, so a burst of keystrokes is one search. The first call is
  // not delayed: the sheet comes up empty and the only thing that fills it is
  // this.
  const first = useRef(true);
  useEffect(() => {
    if (!onQueryChange) return;
    if (first.current) {
      first.current = false;
      onQueryChange(query);
      return;
    }
    const timer = window.setTimeout(() => {
      onQueryChange(query);
    }, queryDelayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [onQueryChange, query, queryDelayMs]);

  const activeId = rows[active]?.item.id;
  const activeItem = activeRow(state);
  useEffect(() => {
    onActiveChange?.(activeItem);
  }, [onActiveChange, activeItem]);
  useEffect(() => {
    resume?.report({ query, active: activeId });
  }, [resume, query, activeId]);

  /**
   * Whether a `mousemove` is the pointer moving. A sheet opening under a
   * resting pointer, or rows re-filtering and scrolling beneath one, puts a
   * new row under it without the person pointing at anything — and Chromium
   * reports that as a `mousemove` at the same screen position. So the pointer
   * selects only when its screen position differs from the last one seen; the
   * first one seen is only where it was resting, and selects nothing.
   */
  const pointerAt = useRef<Point | null>(null);
  const pointerMoved = (event: React.MouseEvent): boolean => {
    const last = pointerAt.current;
    const at = { x: event.screenX, y: event.screenY };
    pointerAt.current = at;
    return last !== null && !samePoint(last, at);
  };

  /** A list can be the 100,000 files of a folder. */
  const [drawnRows, setDrawnRows] = useState(ROWS_DRAWN);
  // A list never mixes the two heights (`docs/design-language.md`, "The row").
  const twoLines = rows.some((one) => one.item.detail !== undefined);
  const drawCount = clamp(active + ROWS_DRAWN / 2, drawnRows, rows.length);

  // Only keyboard-driven changes scroll: a row under a hovering pointer is
  // already visible, and nudging the list beneath it makes it jump.
  const scrollToActive = useRef(false);
  useEffect(() => {
    if (!scrollToActive.current) return;
    scrollToActive.current = false;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !row) return;
    // Scroll the nearest scrollable ancestor by hand so outer containers and
    // the window never move. Instant, so reduced motion is respected.
    let scroller: HTMLElement | null = list;
    while (scroller && !overflows(scroller)) {
      scroller = scroller.parentElement;
    }
    if (!scroller || scroller === document.body) {
      row.scrollIntoView({ block: "nearest" });
      return;
    }
    const box = scroller.getBoundingClientRect();
    // With the heading over it, where it is its group's first.
    const at = (row.closest("li") ?? row).getBoundingClientRect();
    if (at.top < box.top) scroller.scrollTop -= box.top - at.top;
    else if (at.bottom > box.bottom) {
      scroller.scrollTop += at.bottom - box.bottom;
    }
    row.scrollIntoView({ block: "nearest" });
  }, [active, activeId]);

  /**
   * The row that was taken, once one has been.
   *
   * A choice is not instant: the caller goes away and clones, or makes a
   * worktree. Live, the sheet would take a second Return as a second thing
   * asked for, so it stops listening, and can only be left. It stays on screen,
   * because a caller that fails asks this same question again with the reason
   * under the field.
   */
  const [taken, setTaken] = useState<string>();

  /**
   * A question not answered yet is cancelled, which is its asker's; one that
   * was is left, and what was taken goes on (`sheetLeave.ts`).
   */
  const leaveSheet = useContext(SheetLeave);
  const leave = () => {
    if (taken !== undefined && leaveSheet !== undefined) leaveSheet();
    else onCancel(query);
  };

  /**
   * Let go when the window loses focus: a key released while another app had
   * the keyboard is a keyup this sheet never hears, and a row still saying what
   * Command would do would describe a launch that Return will not make.
   */
  const [alternate, setAlternate] = useState(false);
  useEffect(() => {
    const release = () => {
      setAlternate(false);
    };
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("blur", release);
    };
  }, []);

  const choose = (row: I, split: boolean, alternateChoice: boolean) => {
    if (taken !== undefined || row.unavailable !== undefined) return;
    setTaken(row.id);
    onChoose({ row, split, alternate: alternateChoice, query });
  };

  const typed = (text: string) => {
    update((now) => setQuery(now, text));
  };

  const act = (action: PickerAction): void => {
    if (action.kind === "cancel") {
      leave();
      return;
    }
    if (action.kind === "send") {
      onSend?.(query);
      return;
    }
    if (action.kind === "scope") {
      if (scope === undefined) return;
      const { options, chosen } = scope;
      const at = options.findIndex((one) => one.id === chosen);
      const next = options[ringPlace(at + 1, options.length)];
      if (next !== undefined) scope.onChoose(next.id);
      return;
    }
    if (action.kind === "complete") {
      const text = rows[active]?.item.completes;
      const field = input.current;
      if (text === undefined || field === null) return;
      field.value = text;
      caretToEnd(field);
      line.current = cmdlineTyped(line.current, text, text.length);
      typed(text);
      return;
    }
    if (action.kind === "choose") {
      const candidate = rows[active];
      if (candidate) choose(candidate.item, action.split, action.alternate);
      return;
    }
    if (rows.length === 0) return;
    scrollToActive.current = true;
    const by =
      action.kind === "down"
        ? 1
        : action.kind === "up"
          ? -1
          : action.kind === "pageDown"
            ? rowsPerPage(listRef.current)
            : -rowsPerPage(listRef.current);
    update((now) => moveSelection(now, by));
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    setAlternate(chordHeld("alternate", event));
    const native = event.nativeEvent;
    if (taken !== undefined) {
      event.preventDefault();
      if (pickerAction(native, layout.current)?.kind === "cancel") {
        event.stopPropagation();
        leave();
      }
      return;
    }
    if (isImeComposing(native, composing.current)) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const action = pickerAction(native, layout.current);
    if (action !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      act(action);
      return;
    }
    const field = input.current;
    if (field === null || event.target !== field) {
      focusField();
      return;
    }
    const read = readKey(native, false, layout.current);
    if (read.kind !== "key") return;
    layout.current.learn(native);
    const key = read.key;
    line.current = cmdlineTyped(
      line.current,
      field.value,
      field.selectionStart ?? field.value.length,
    );
    const now = line.current;
    if (SWALLOWED.has(key) || (BACKSPACE.has(key) && now.text === "")) {
      event.preventDefault();
      return;
    }
    const route = cmdlineKeyRoute(now, key);
    if (route === "input") return;
    event.preventDefault();
    event.stopPropagation();
    const result = cmdlineKey(now, key, lineEnv);
    if (result.done === "submit") {
      act({ kind: "choose", split: false, alternate: false });
      return;
    }
    if (result.done === "cancel") {
      leave();
      return;
    }
    line.current = result.state;
    if (field.value !== result.state.text) field.value = result.state.text;
    field.setSelectionRange(result.state.caret, result.state.caret);
    typed(result.state.text);
  };

  // No row yet is not that there is none.
  const waitsForRows = waiting !== undefined && state.ranked.length === 0;
  const waits =
    waiting === undefined ? null : (
      <Waiting key={waiting} line label={waiting} since={waitingSince} />
    );
  const emptyMessage = waitsForRows
    ? waits
    : nothingTyped(query)
      ? emptyNoItems
      : emptyNoMatch;
  const showEmpty = state.ranked.length === 0 && emptyMessage !== undefined;
  // The rows under it, every one of them, so it never says another number
  // than the list shows.
  const count = `${grouped(rows.length)} 件${capped ? "以上" : ""}`;

  const columned = preview.kind !== "none";

  return (
    <PanelLayer anchor={anchor} inPlace={inPlace} onPressOutside={leave}>
      <section
        {...panelSheet(anchor, columned ? "has-preview" : "")}
        role="dialog"
        aria-modal="true"
        // Named by the heading on screen, so it cannot say one thing to the eye
        // and another to a screen reader.
        aria-labelledby={headingId}
        aria-describedby={question === undefined ? undefined : questionId}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          setAlternate(chordHeld("alternate", event));
        }}
      >
        <PickerHeader
          title={title}
          {...(question === undefined ? {} : { question })}
          {...(step === undefined ? {} : { step })}
          headingId={headingId}
          questionId={questionId}
        />

        <div className="mac-field-box picker-search">
          <SearchGlyph className="picker-search-glyph" />
          <input
            ref={input}
            className="picker-input"
            type="text"
            {...walks(rows.length === 0 ? undefined : listId, active)}
            aria-label={title}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete="off"
            value={query}
            // The field keeps the keyboard, so nothing else grabs it.
            readOnly={taken !== undefined}
            {...composition}
            onChange={(event) => {
              typed(event.target.value);
            }}
          />
          {waitsForRows ? null : waits}
          <span
            className="picker-count mac-caption"
            data-count={state.ranked.length}
          >
            {waitsForRows ? null : count}
          </span>
        </div>

        {scope === undefined ? null : <ScopeBar scope={scope} />}

        {/* One band whatever it holds, so the sheet's seams do not move with its state. The message and the rows can both be here at once: nothing you typed exists yet, but "New Project…" does. */}
        <div className="picker-body">
          <div className="picker-list">
            {showEmpty ? (
              <p
                className="picker-empty mac-caption"
                // The wait says itself.
                role={waitsForRows ? undefined : "status"}
              >
                {emptyMessage}
              </p>
            ) : null}
            <ul
              className={`mac-list picker-results${taken === undefined ? "" : " is-answered"}`}
              role="listbox"
              aria-label={title}
              aria-busy={taken === undefined ? undefined : true}
              id={listId}
              ref={listRef}
              hidden={rows.length === 0}
              onScroll={(event) => {
                const list = event.currentTarget;
                if (
                  drawCount < rows.length &&
                  roomBelow(list) < list.clientHeight
                ) {
                  setDrawnRows(drawCount + ROWS_DRAWN);
                }
              }}
            >
              {rows.slice(0, drawCount).map((row, index) => {
                const { item } = row;
                const heading = headingAt(state, index);
                const { at, matched } = foundIn(row, item.label);
                const drawLabel = (part: string, from: number) =>
                  marked(part, at < 0 ? -1 : at + from, matched);
                return (
                  <li key={item.id} role="presentation">
                    {heading === undefined ? null : (
                      <div className="mac-list-heading" role="presentation">
                        {heading}
                      </div>
                    )}
                    <ListRow
                      id={rowId(listId, index)}
                      data-id={item.id}
                      current={index === active}
                      disabled={item.unavailable !== undefined}
                      lines={twoLines || item.unavailable !== undefined ? 2 : 1}
                      onMouseMove={(event) => {
                        if (pointerMoved(event) && taken === undefined) {
                          update((now) => selectRow(now, index));
                        }
                      }}
                      onTake={(event) => {
                        // The spinner and the selection must not end up on two
                        // different rows when one was clicked while another was
                        // under the arrows.
                        update((now) => selectRow(now, index));
                        choose(
                          item,
                          chordHeld("split", event),
                          chordHeld("alternate", event),
                        );
                      }}
                    >
                      <PickerRowText
                        glyph={item.glyph}
                        label={
                          <>
                            <span className="picker-label">
                              {item.file === true ? (
                                <CutName name={item.label} draw={drawLabel} />
                              ) : (
                                drawLabel(item.label, 0)
                              )}
                            </span>
                            {item.description === undefined ? null : (
                              <span className="picker-description mac-caption">
                                {drawFound(row, item.description)}
                              </span>
                            )}
                          </>
                        }
                        detail={item.detail}
                        {...(item.unavailable === undefined
                          ? {}
                          : { unavailable: item.unavailable })}
                      />
                      {item.accessory ? (
                        <span className="mac-list-accessory mac-caption">
                          {item.accessory(alternate)}
                        </span>
                      ) : null}
                      {taken === item.id ? (
                        <span
                          className="mac-spinner"
                          role="status"
                          aria-label="処理中"
                        />
                      ) : null}
                    </ListRow>
                  </li>
                );
              })}
            </ul>
          </div>
          {preview.kind === "none" ? null : (
            <aside className="picker-aside">
              {preview.kind === "rows" ? (
                <RowPreview of={activeItem?.id} preview={activeItem?.preview} />
              ) : (
                preview.aside
              )}
            </aside>
          )}
        </div>

        {problem || note ? (
          <footer className="picker-footer">
            {/* A `div` and not a `p`: a note can hold a list, which a paragraph cannot legally contain. */}
            <div className="picker-note mac-caption" role="status">
              {problem ? <PickerProblem>{problem}</PickerProblem> : note}
            </div>
          </footer>
        ) : null}
      </section>
    </PanelLayer>
  );
}

function ScopeBar({ scope }: { readonly scope: PickerScope }) {
  const keys = placeKeys("picker", "scope");
  return (
    <div className="picker-toolbar">
      <Segmented
        label={scope.label}
        options={scope.options.map(({ id, label }) => ({
          id,
          label,
          tooltip: withKeys(label, keys),
        }))}
        chosen={scope.chosen}
        onChoose={scope.onChoose}
        within="field"
      />
    </div>
  );
}
