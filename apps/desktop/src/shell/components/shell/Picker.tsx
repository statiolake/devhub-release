/**
 * Open Quickly, for anything.
 *
 * One control answers every "which one?" DevHub asks: a heading that says what
 * is being asked, a search field, and a ranked list. Typing filters,
 * the arrows move, Return chooses, Escape cancels or goes back a question —
 * and Command-Return and Command-Shift-Return choose the same row the other way,
 * which are the only things a caller may vary. A person does not have to know
 * which list they are looking at to know what Return does.
 *
 * **One list, everywhere.** This is the only list DevHub narrows by typing
 * and chooses from: the window's questions, a page's quick pick, and the
 * Editor's pickers (files, buffers, live grep, symbols:
 * `editor/page/picker/`) are all this control over one candidate
 * pipeline (`model/picker.ts`: the one scorer, the one search-text rule, the
 * one order of rows, the one selection), with one key table (the `picker` place)
 * and one row. What differs is only the edge: where the candidates come
 * from, what choosing one does, what the row's glyph and second line say,
 * and where the list is mounted (the window's modal layer, a popover under
 * a control, or the Editor's own region: `inPlace`).
 *
 * **Filtering is local.** The caller hands over everything it knows
 * about; this ranks it with the shared scorer (`model/fuzzy.ts`) and draws what
 * matches — except for a source that ranks for itself (`ordered`: live
 * grep, whose rows are the search's answer). A caller whose candidates come from somewhere slow — the workspace
 * sources — also gets `onQueryChange`, so it can go and ask for more; what
 * comes back is simply added to the items it passes. Nothing here waits for
 * that. That is what makes the list survive typing: the rows already on screen
 * are re-ranked in the same frame as the keystroke, and a search still running
 * can only add to them, never blank them.
 *
 * **The keys** are the one table's `picker` place (`model/pagePlaces.ts`,
 * the person's word over DevHub's defaults), read as the Editor reads a
 * key (`model/vimKeys.ts`): Down / Ctrl-N and Up / Ctrl-P move (wrapping
 * round), PageDown / PageUp move a page, Return chooses, the platform's
 * Return chord (Command's on the Mac, Control's off it) chooses the other
 * way the entry names (`alternate`), with Shift the second one (`split`),
 * Escape or Ctrl-C cancels, the platform's L sends the query on (`onSend`,
 * where a caller has somewhere to send it). The field edits as the command
 * line's input does (`editor/core/cmdline.ts`): Ctrl-W deletes a word,
 * Ctrl-U the line, Ctrl-B and Ctrl-E go to its ends, Ctrl-R puts a
 * register (the Editor's, in the Editor); any other key is the field's
 * own (the platform's paste, its cursor keys).
 *
 * Focus lives in the field for as long as the sheet stands. Rows do not take
 * it (they refuse it on mousedown), a press anywhere else in the sheet leaves
 * it there (`window/keyboard.ts`), and a key typed on what else was given it
 * takes it back: a picker that has stopped answering the keyboard is a dead
 * end with no way out but the mouse.
 *
 * # The rule
 *
 * **Every question that takes a choice among options is this control.** Not
 * a control like this one — this one: a panel under the title bar, over the
 * window's body, with no scrim (a list the person leaves at once dims
 * nothing), a preview beside the list where its source declares one
 * (`PickerProps.preview`). What is not
 * a list is not this control: a confirmation, and one line of typing, are a
 * dialog (`Dialog.tsx`), where Return takes the safe button when the other
 * one destroys something.
 *
 * The reason is not tidiness. Keys are muscle memory, and muscle memory does
 * not know which list it is looking at — so a second control answering the
 * same kind of question is a place where Return, Escape and Command-Return
 * quietly mean something else, and the person finds out by losing something.
 *
 * **No button under the list.** This control keeps the focus in its field, so
 * a button there could only ever be clicked: a band spent on a mouse-only
 * copy of Escape. An answer is a row — the arrows reach
 * a row, Return takes it, and the pinned rows are where the answers that *do*
 * something rather than name something live — and leaving is Escape or the
 * scrim, as in VS Code's quick pick. The footer is drawn only for a `note`.
 *
 * A list that is looked things up in (the key help, `ChordHelp`) is this
 * control too: it is narrowed by typing, and Return does what the row says.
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

/** When what `waiting` names began to be waited for (`performance.now()`). */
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
  /**
   * Shown beside the list while the row is the current one, in a source
   * whose column is its rows' (`PickerProps.preview` `"rows"`); not drawn in
   * any other.
   */
  readonly preview?: PickerPreview;
  /**
   * More about the row on its own line, dimmed, after the name: a file's
   * folder, a symbol's kind. Its characters the query matched are marked
   * where they are in its names, as the label's are.
   */
  readonly description?: string;
  /** The second line, when a row has more to say than its name. */
  readonly detail?: ReactNode;
  readonly glyph?: ReactNode;
  /**
   * What `picker:complete` puts in the field for this row, to type on from: a
   * folder's path, whose folders are then listed.
   */
  readonly completes?: string;
  /**
   * What the row says at its right end, given whether Command is held.
   *
   * A function of the modifier because what Command-Return would do is only
   * worth reading while Command is down, and a row that said it the whole time
   * would be two answers where the person asked for one.
   */
  readonly accessory?: (alternate: boolean) => ReactNode;
}

/**
 * A row, and how the person asked for it.
 *
 * `split` is Command with Shift — Command-Shift-Return or
 * Command-Shift-click: the second other way (the Editor's split below) — and
 * it is reported for every picker whether or not the caller has anything to do
 * with it. One key means one thing everywhere; a picker that quietly dropped
 * the modifier would teach that it sometimes does nothing.
 */
export interface PickerChoice<I extends PickerItem = PickerItem> {
  /** The row taken, as the caller made it. */
  readonly row: I;
  readonly split: boolean;
  /**
   * The Command modifier — Command-Return or Command-click: the other
   * presentation (the Editor's split to the right) — reported for every
   * picker for the reason `split` is. A choice is one or the other, never
   * both.
   */
  readonly alternate: boolean;
  /**
   * What was in the field when the row was taken.
   *
   * Reported for every choice, like `split`, and for the same reason: a row
   * that means "make the thing I just typed" — "New Branch…", "Use this URL" —
   * needs the typing, and a caller that had to reach for it separately would be
   * reading a second copy of the field's state.
   */
  readonly query: string;
}

/** The scopes a list can be of, and the one it is of (`PickerProps.scope`). */
export type PickerScope = Pick<
  SegmentedProps<string>,
  "label" | "options" | "chosen" | "onChoose"
>;

export interface PickerProps<I extends PickerItem = PickerItem> {
  /** What is being chosen, drawn across the top and read as the dialog's name. */
  readonly title: string;
  /**
   * The sentence under the title: what this list is for, and — when the person
   * did not ask for it — how they got here.
   *
   * Required, and deliberately. A picker that came up on its own because a
   * repository could not be found is a list of folders with no visible reason
   * to exist, and the person is left reverse-engineering the question from the
   * rows. Every caller has to answer "what am I asking, and why now?", because
   * the one that does not is exactly the one that needed to.
   *
   * `undefined` only where the title *is* the question, and a sentence
   * under it would say it twice.
   */
  readonly question: string | undefined;
  /**
   * How many questions have been asked, for a picker that is one of several.
   *
   * There is no total. A flow's length is not known until it is walked — the
   * Issue wizard asks about a clone only when there are several, and about
   * where to clone only when there are none — so "Step 2 of 5" would be a
   * number this cannot know and would sometimes be wrong. What the ordinal
   * says is true and is the part that matters: this is not the only question,
   * and there is something behind it for Escape to go back to.
   */
  readonly step?: number;
  /**
   * An example of what the field takes — and only ever an example.
   *
   * The heading above says what is being asked, so a placeholder that says it
   * again ("Agent" under "Which agent should start on this Issue?") is the
   * same sentence twice in two type sizes. What a placeholder can say that the
   * heading cannot is the *shape* of an answer: a whole Issue URL, so a person
   * can see where the number goes. Most fields here filter a list that is
   * already on screen and have no shape to demonstrate, so most pass nothing.
   */
  readonly placeholder?: string;
  /**
   * What the field starts with, for a question whose answer is mostly known —
   * a branch name that is going to begin `feature/128-` whatever else it says.
   * The caret starts after it, so the person types the rest and nothing else.
   */
  readonly initialQuery?: string;
  /** The row to start on, by id (a picker opened again as it was left). */
  readonly initialActive?: string;
  readonly items: readonly I[];
  /**
   * The source ranks the rows itself (live grep: its rows are the search's
   * answer for the query): they are drawn in the order given, nothing
   * filtered here.
   */
  readonly ordered?: boolean;
  /**
   * Rows that are not candidates: they *do* something rather than name
   * something that already exists — "New Project…", "Clone Project…".
   *
   * Two things follow from that, and they are the whole of why the picker
   * knows about them at all. They are never filtered out, because a person who
   * has typed the name of a project that does not exist yet is exactly the
   * person who wants to make it. And they move: first while nothing is typed,
   * because that is the menu of what one can do here; last once something is,
   * because then the list is an answer to a question and these are not part of
   * the answer. In every other respect they are rows — the arrows reach them,
   * Return takes them, the caller has back the one taken (`PickerChoice.row`). The one row
   * that comes after them is one that makes a branch (`PickerItem.creates`).
   */
  readonly pinned?: readonly I[];
  /**
   * The source is still answering, in the wait's words: 「ファイルの一覧を
   * 読み込み中…」 (`Waiting`). It stands in the rows' place while there are
   * none, instead of a count and of there being no such row, and beside the
   * count once there are.
   */
  readonly waiting?: string;
  /** The source stopped at its cap: there are more than it listed (the count says 以上). */
  readonly capped?: boolean;
  /**
   * Nothing matches what was typed, and nothing to pick from at all — the two
   * ways of having no rows, which are different news and so are two messages.
   *
   * Both optional, and omitted together by a question that never had
   * candidates to run out of: the Issue URL is typed, not chosen, so its list
   * is empty every time it is drawn and "Paste an Issue URL" under the
   * heading that just said so was a caption for a list nobody was reading.
   * A list that can empty out says why; a question that never had one says
   * nothing.
   */
  readonly emptyNoMatch?: string;
  readonly emptyNoItems?: string;
  /** A caveat about the list itself, under it. */
  readonly note?: ReactNode;
  /** Why the last attempt failed, or the list could not be had: in the note's place. */
  readonly problem?: string;
  /** A slow source's cue to go and look for more. Optional. */
  readonly onQueryChange?: (query: string) => void;
  /** How long to sit on a keystroke before `onQueryChange`. */
  readonly queryDelayMs?: number;
  readonly onChoose: (choice: PickerChoice<I>) => void;
  /** Escape, Ctrl-C, the scrim, a confirmation's safe row: with what was in the field. */
  readonly onCancel: (query: string) => void;
  /** Command-L: the query sent on as it stands (the Editor's live grep, to a result list). */
  readonly onSend?: (query: string) => void;
  /**
   * What the list is of, where that can be chosen (this project's sessions or
   * every one's; a grep past what `.gitignore` leaves out): one of a few,
   * between the search field and the list. `picker:scope` takes the next.
   */
  readonly scope?: PickerScope;
  /** Told which row the arrows or the pointer are on, for an `aside` about it. */
  readonly onActiveChange?: (item: I | undefined) => void;
  /**
   * Whether the source has a preview column beside its list, and what fills
   * it (`PickerPreviewColumn`). Required: every source says, where it opens
   * the picker, and nothing the sheet comes to hold changes it.
   */
  readonly preview: PickerPreviewColumn;
  /**
   * The control this list drops from, in the page's coordinates: the picker
   * is then a popover under it, a float like every other (no arrow),
   * rather than a sheet from the top of the window. Everything else is the
   * same control — the field, the keys, a click outside closing it — so a
   * list that drops from a button answers as every other list does.
   */
  readonly anchor?: LayoutRect;
  /**
   * Drawn where it is mounted, not on the window's modal layer: the
   * Editor's pickers, which keep the keys in the Editor's region. The panel
   * is the same one in the same place.
   */
  readonly inPlace?: boolean;
  /** The registers Ctrl-R puts from (the Editor's); none elsewhere. */
  readonly lineEnv?: CmdlineEnv;
}

/** What a list of any things says when it has no row: the words of a source with none sharper. */
export const NOTHING_LISTED = {
  emptyNoMatch: "一致するものはありません。",
  emptyNoItems: "選択できるものはありません。",
} as const satisfies Pick<PickerProps, "emptyNoMatch" | "emptyNoItems">;

/** A command as it is; those that take a row say how (`PickerChoice`). */
type PickerAction =
  | Exclude<PickerCommandId, "choose" | "split" | "alternate" | "makeDefault">
  | Pick<PickerChoice, "split" | "alternate">;

/** What each of the `picker` place's commands does (`model/pagePlaces.ts`). */
const PICKER_ACTIONS: Readonly<
  Record<PickerCommandId, PickerAction | undefined>
> = {
  down: "down",
  up: "up",
  pageDown: "pageDown",
  pageUp: "pageUp",
  choose: { split: false, alternate: false },
  alternate: { split: false, alternate: true },
  split: { split: true, alternate: false },
  cancel: "cancel",
  send: "send",
  scope: "scope",
  complete: "complete",
  // No row of this list is a default to be made.
  makeDefault: undefined,
};

/** The list's own action on `key`: the `picker` place's binding, or none (the field's). */
function pickerAction(
  event: KeyInput,
  layout: BaseKeys,
): PickerAction | undefined {
  const id = placeCommandOf("picker", event, layout);
  return id === undefined ? undefined : PICKER_ACTIONS[id];
}

/**
 * Whether the modifiers of a choice's key in the table (`alternate`:
 * Command on the Mac, Control off it; `split`: with Shift) are the ones
 * held: a click chooses so, and the rows' accessories say what that choice
 * would do.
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

/** Rows drawn at first, and added each time the list is scrolled near its end. */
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

/** `part` of a row, the characters of it the query matched marked. */
function drawFound(row: Ranked<PickerItem>, part: string): ReactNode {
  const { at, matched } = foundIn(row, part);
  return marked(part, at, matched);
}

/** `text` (at `offset` in the name matched) with the characters the query matched marked. */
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

  // Where the keyboard was before this sheet, recorded before anything here
  // moves it — which is why it is its own effect, declared above the one that
  // does the moving. Effects run in the order they are written. A sheet that
  // comes in another's place (the next step's question) goes back where that
  // one would have.
  useEffect(() => {
    restoreTo.current =
      interrupted ?? (document.activeElement as HTMLElement | null);
  }, []);

  /**
   * The field, focused for as long as this sheet stands.
   *
   * The shared rule rather than a mount effect of this control's own: a picker
   * drawn as a second sheet over a first, or one standing when DevHub is
   * switched away from and back, is exactly where a once-only `focus()` leaves
   * a sheet nothing can be typed into. A starting value is a prefix to be typed
   * on, not a selection to be replaced, so the caret goes after it.
   */
  const input = useInitialFocus<HTMLInputElement>((element) => {
    if (initialQuery.length > 0) caretToEnd(element);
  });
  const listRef = useRef<HTMLUListElement | null>(null);
  const line = useRef<CmdlineState>(openCmdline(":", initialQuery));

  // One wait, from the empty list to beside the count.
  const waitingSince = useBeganAt(waiting);

  /**
   * The candidates (`model/picker.ts`): the one pipeline, whatever the list
   * is. What the caller hands over is joined to it as it is drawn — the
   * candidates a search adds are merged into the ranking, not ranked again.
   */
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
      // Going away, the keyboard goes back where it was — unless something
      // else has taken it: the sheet that is drawn in this one's place as it
      // goes, which is known once the effects of the same draw have run. The
      // keyboard is never behind the two in between. A sheet that opened over
      // this one
      // is holding it on purpose, and handing it back to what this one
      // interrupted would put the caret behind the sheet the person is now
      // looking at. Measured in the Issue flow, where the review sheet opens
      // while the wizard is still up and the wizard closes a moment later.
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
  // focused" rule here. It was written, and it made the app unusable: every
  // other window — DevTools, Settings — got into a tug of war with the sheet
  // the moment it opened, because the sheet cannot tell "focus came back to
  // me" from "focus went somewhere the person chose". Recovery is driven by
  // what happens *inside* the sheet instead: it is opened, it is clicked in
  // (`window/keyboard.ts`), it is typed into. Those are the three ways focus
  // can be lost to something this control owns.

  // The source, if there is one, is told what was typed — after a pause, so a
  // burst of keystrokes is one search. The first call is not delayed: the
  // sheet comes up empty and the only thing that fills it is this.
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

  /**
   * How many rows are drawn. A list can be the 100,000 files of a folder:
   * the rows are drawn a page at a time, more as the list is scrolled near
   * its end or the selection goes past what is drawn.
   */
  const [drawnRows, setDrawnRows] = useState(ROWS_DRAWN);
  // A list never mixes the two heights: one row with a second line makes
  // every row a two-line row. Why a row cannot be chosen is no second line
  // but a sentence, which its row alone grows by.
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
   * worktree, and the sheet stands there for that second or two. Live, it
   * would take a second Return as a second thing asked for, and the arrows
   * would leave another row under the answer than the one chosen. Once a row is taken the sheet stops listening: no second
   * choice, no moving underneath the answer. It can only be left.
   *
   * It stays on screen rather than closing, because a caller that fails
   * re-asks this same question with the reason under the field, and a sheet
   * that had already gone would have nowhere to put it.
   */
  const [taken, setTaken] = useState<string>();

  /**
   * Escape, Ctrl-C, a press outside. A question not answered yet is
   * cancelled, which is its asker's; one that was is left, and what was taken
   * goes on (`sheetLeave.ts`).
   */
  const leaveSheet = useContext(SheetLeave);
  const leave = () => {
    if (taken !== undefined && leaveSheet !== undefined) leaveSheet();
    else onCancel(query);
  };

  /**
   * Whether the alternate choice's modifiers are down (`chordHeld`), for the rows' accessories.
   *
   * Read off every key event the sheet sees, and let go when the window loses
   * focus: a key released while another app had the keyboard is a keyup this
   * sheet never hears, and a row still saying what Command would do after it
   * was let go would be a row describing a launch that Return will not make.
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

  /** The query typed or edited: the pipeline ranks again. */
  const typed = (text: string) => {
    update((now) => setQuery(now, text));
  };

  const act = (action: PickerAction): void => {
    if (action === "cancel") {
      leave();
      return;
    }
    if (action === "send") {
      onSend?.(query);
      return;
    }
    if (action === "scope") {
      if (scope === undefined) return;
      const { options, chosen } = scope;
      const at = options.findIndex((one) => one.id === chosen);
      const next = options[ringPlace(at + 1, options.length)];
      if (next !== undefined) scope.onChoose(next.id);
      return;
    }
    if (action === "complete") {
      const text = rows[active]?.item.completes;
      const field = input.current;
      if (text === undefined || field === null) return;
      field.value = text;
      caretToEnd(field);
      line.current = cmdlineTyped(line.current, text, text.length);
      typed(text);
      return;
    }
    if (typeof action === "object") {
      const candidate = rows[active];
      if (candidate) choose(candidate.item, action.split, action.alternate);
      return;
    }
    if (rows.length === 0) return;
    scrollToActive.current = true;
    const by =
      action === "down"
        ? 1
        : action === "up"
          ? -1
          : action === "pageDown"
            ? rowsPerPage(listRef.current)
            : -rowsPerPage(listRef.current);
    update((now) => moveSelection(now, by));
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    setAlternate(chordHeld("alternate", event));
    const native = event.nativeEvent;
    // Answered: every key is this sheet's, and the only one it acts on leaves.
    if (taken !== undefined) {
      event.preventDefault();
      if (pickerAction(native, layout.current) === "cancel") {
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
    // The list's own keys, Option read as a modifier.
    const action = pickerAction(native, layout.current);
    if (action !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      act(action);
      return;
    }
    // Anything else is typing, and typing belongs in the field.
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
      act({ split: false, alternate: false });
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
  // Both the rows and the message can be missing, and then the band is empty
  // rather than holding a paragraph with nothing in it.
  const showEmpty = state.ranked.length === 0 && emptyMessage !== undefined;
  // The rows under it, every one of them, so it never says another number
  // than the list shows.
  const count = `${grouped(rows.length)} 件${capped ? "以上" : ""}`;

  // The preview column is the source's declaration (`PickerPreviewColumn`):
  // there from the first frame or never, whatever rows come, go or change.
  const columned = preview !== "none";

  return (
    <PanelLayer anchor={anchor} inPlace={inPlace} onPressOutside={leave}>
      <section
        {...panelSheet(anchor, columned ? "has-preview" : "")}
        role="dialog"
        aria-modal="true"
        // Named by the heading that is now on screen rather than by a label
        // only assistive technology could read: one title, in one place, so it
        // cannot say one thing to the eye and another to a screen reader.
        aria-labelledby={headingId}
        aria-describedby={question === undefined ? undefined : questionId}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          setAlternate(chordHeld("alternate", event));
        }}
      >
        {/* What is being asked, and why. One band, not two: the title and the
            sentence under it are one statement, and the stack's rule goes
            between bands — a seam drawn between a heading and its own
            subtitle would read as two unrelated things. */}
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
            // Answered: the field keeps the keyboard so nothing else grabs it,
            // and takes nothing.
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

        {/* One band whatever it holds. The message and the rows can both be
            here at once — nothing you typed exists yet, but "New Project…"
            still does — so the sheet's seams do not move with its state. A
            line of typing has no list, and so no band. */}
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
                        // The row taken is the row shown as taken: the spinner and
                        // the selection must not end up on two different rows when
                        // one was clicked while another was under the arrows.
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
                      {/* On the row that was taken, so the wait is attached to the
                        answer rather than floating at the top of the sheet. */}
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
          {preview === "none" ? null : (
            <aside className="picker-aside">
              {preview === "rows" ? (
                <RowPreview of={activeItem?.id} preview={activeItem?.preview} />
              ) : (
                preview.aside
              )}
            </aside>
          )}
        </div>

        {/* The footer is the note's, and drawn only for one. The note is
            the sheet saying something about itself — what the modifier does,
            why the list is short — under the list it is about. There is no
            button in it: leaving is Escape or a click outside the sheet. */}
        {problem || note ? (
          <footer className="picker-footer">
            {/* A `div` and not a `p`: a note is whatever the caller has to say
              about the question — a line of guidance, a refusal, the list of
              what a close is about to take with it — and a paragraph cannot
              legally contain a list. */}
            <div className="picker-note mac-caption" role="status">
              {problem ? <PickerProblem>{problem}</PickerProblem> : note}
            </div>
          </footer>
        ) : null}
      </section>
    </PanelLayer>
  );
}

/** The list's scopes, the chosen one filled, over the list. */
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
