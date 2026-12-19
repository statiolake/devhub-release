/**
 * Open Quickly, for anything.
 *
 * One control answers every "which one?" DevHub asks: a heading that says what
 * is being asked, a search field, and a ranked list. Typing filters,
 * the arrows move, Return chooses, Escape cancels or goes back a question —
 * and Command-Return and Command-Shift-Return choose the same row the other way,
 * which are the only things a caller may vary. There used to be two of these, a searchable one
 * for workspaces and a plain list for agent profiles, and the second was a
 * different control answering the same question with different keys. A person
 * should not have to know which list they are looking at to know what Return
 * does.
 *
 * **One list, everywhere.** This is the only list DevHub narrows by typing
 * and chooses from: the window's questions, a page's quick pick, and the
 * Editor's pickers (`<C-e>` files, `<C-t>` buffers, `<C-f>` live grep, `gO`
 * symbols: `editor/page/picker/`) are all this control over one candidate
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
 * it — they refuse it on mousedown — and anything that manages to steal it is
 * taken back, because a picker that has stopped answering the keyboard and
 * cannot be clicked back into is a dead end with no way out but the mouse.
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
 * **No button under the list.** There was a footer Cancel, and before it a
 * second button beside it for the answer no list could carry — "Other…", the
 * native folder chooser. Both were `tabIndex={-1}`, which in a control that
 * keeps focus in its field means they could only ever be clicked: a band
 * spent on a mouse-only copy of Escape. An answer is a row — the arrows reach
 * a row, Return takes it, and the pinned rows are where the answers that *do*
 * something rather than name something live — and leaving is Escape or the
 * scrim, as in VS Code's quick pick. The footer is drawn only for a `note`.
 *
 * The other thing not drawn by this control is not a question at all, and so
 * is not an exception to a rule about questions: `ChordHelp` is a
 * reference one reads and closes.
 */

import {
  useContext,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useFloatHost } from "./floatHost";
import {
  activeRow,
  moveSelection,
  openPicker,
  selectRow,
  setItems,
  setPinned,
  setQuery,
  textOf,
  type Candidate,
  type PickerState,
} from "../../../model/picker";
import { readKey } from "../../../model/vimKeys";
import {
  pageCommandId,
  pageCommandName,
  type PickerCommandId,
} from "../../../model/pagePlaces";
import { lookupPlace, placeBindings } from "../../../editor/page/personKeymap";
import { BaseKeys } from "../../surfaces/baseKeys";
import {
  cmdlineKey,
  cmdlineKeyRoute,
  cmdlineTyped,
  openCmdline,
  type CmdlineEnv,
  type CmdlineState,
} from "../../../editor/core/cmdline";
import type { Key } from "../../../editor/core/types";
import { isImeComposing } from "../../accessibility/ime";
import { useInitialFocus } from "../../picker/initialFocus";
import { PickerHeader, PickerRowText, PickerSearchGlyph } from "./PickerParts";
import type { PopoverAnchorWire } from "../../../ipc/contract";
import { PickerResume } from "../../picker/resume";
import { useKeysOffPanes } from "../../window/keysOffPanes";

/**
 * Whether the picker has a preview column, and what fills it: a fact of the
 * source, declared where the picker is opened and never read from what the
 * sheet holds (statiolake/project-items#320).
 *
 * - `"none"`: the list alone, whatever its rows carry. A row's `preview`
 *   in such a source is not drawn: the column is the source's, not a row's,
 *   and a row cannot open one.
 * - `"rows"`: the column of the row the person is on (`PickerItem.preview`);
 *   empty on a row that has none, and before any row has come.
 * - `{ aside }`: the column the source draws itself (an Editor's file, an
 *   earlier session), about the row `onActiveChange` reports.
 *
 * A source that declares one has its column from the first frame, before a
 * row, a listing or a preview has arrived; one that does not never has it.
 * Nothing after the sheet opens adds or takes the column away, so the split
 * of `--picker-width` (the list 400, the preview the rest) is the one the
 * sheet opened with. Under 720 of room the column is left out by the
 * stylesheet (`macos.css`), the one narrow-window rule.
 */
export type PickerPreviewColumn =
  | "none"
  | "rows"
  | { readonly aside: ReactNode };

/**
 * What the picker shows beside its list about the row the person is on
 * (`PickerItem.preview`), in a source that declares `preview: "rows"`. `text` is words (a notice,
 * an Issue, a note); `still` is an existing component mounted still, taking
 * no key and no pointer (a file is the Editor's own, given as `aside`).
 */
export type PickerPreview =
  | { readonly kind: "text"; readonly title?: string; readonly text: string }
  /** A Workspace: its tabs, each with the pages it shows. */
  | {
      readonly kind: "tabs";
      readonly title: string;
      readonly tabs: readonly {
        readonly name: string;
        /** The tab on screen in that Workspace. */
        readonly current: boolean;
        readonly pages: readonly {
          readonly glyph?: ReactNode;
          readonly label: string;
        }[];
      }[];
    }
  /**
   * A page that is not drawn still (a terminal, a browser, an Agent): its
   * kind's glyph, its title and what it is at (a folder, an address, what
   * it is doing), a line each.
   */
  | {
      readonly kind: "page";
      readonly glyph?: ReactNode;
      readonly title: string;
      readonly lines: readonly string[];
    }
  | { readonly kind: "still"; readonly node: ReactNode };

function Preview({ preview }: { readonly preview: PickerPreview }) {
  switch (preview.kind) {
    case "text":
      return (
        <>
          {preview.title === undefined ? null : (
            <h3 className="picker-preview-title">{preview.title}</h3>
          )}
          <p className="picker-preview-text">{preview.text}</p>
        </>
      );
    case "tabs":
      return (
        <>
          <h3 className="picker-preview-title">{preview.title}</h3>
          {preview.tabs.map((tab, index) => (
            <section key={index} className="picker-preview-tab">
              <h4
                className="picker-preview-tab-name"
                data-current={tab.current ? "" : undefined}
              >
                {tab.name}
              </h4>
              <ul className="picker-preview-pages">
                {tab.pages.map((page, at) => (
                  <li key={at} className="picker-preview-page">
                    <span className="picker-preview-glyph" aria-hidden="true">
                      {page.glyph}
                    </span>
                    <span className="picker-preview-label">{page.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      );
    case "page":
      return (
        <>
          <h3 className="picker-preview-title picker-preview-page">
            <span className="picker-preview-glyph" aria-hidden="true">
              {preview.glyph}
            </span>
            <span className="picker-preview-label">{preview.title}</span>
          </h3>
          {preview.lines.map((line, index) => (
            <p key={index} className="picker-preview-text">
              {line}
            </p>
          ))}
        </>
      );
    case "still":
      return <>{preview.node}</>;
  }
}

export interface PickerItem extends Candidate {
  readonly id: string;
  readonly label: string;
  /**
   * Shown beside the list while the row is the current one, in a source
   * whose column is its rows' (`PickerProps.preview` `"rows"`); not drawn in
   * any other.
   */
  readonly preview?: PickerPreview;
  /**
   * More about the row on its own line, dimmed, after the name: a file's
   * folder, a symbol's kind. Its characters the query matched are marked
   * where they are in the search text, as the label's are.
   */
  readonly description?: string;
  /** The second line, when a row has more to say than its name. */
  readonly detail?: ReactNode;
  /** What the query matches: its names, one per line (`model/fuzzy.ts` `searchText`). The label, when a row is only its name. */
  readonly searchText?: string;
  readonly glyph?: ReactNode;
  /**
   * A pinned row that means *what was typed*, and so is not offered until
   * something has been.
   *
   * "Clone into the folder typed above" with an empty field is a row that can
   * only fail, and pinned rows lead the list while nothing is typed — so
   * without this it is the row Return takes the instant the sheet opens, ahead
   * of every real answer. With it the list opens on its candidates, and the row
   * appears the moment the field stops being empty, which is the moment it
   * starts meaning something.
   */
  readonly needsQuery?: boolean;
  /**
   * What the row says at its right end, given whether Command is held.
   *
   * A function of the modifier because what Command-Return would do is only
   * worth reading while Command is down, and a row that said it the whole time
   * would be two answers where the person asked for one.
   */
  readonly accessory?: (alternate: boolean) => ReactNode;
  /**
   * Why this row cannot be taken, when it cannot: it is listed with the
   * reason under its name, and Return or a click on it does nothing. A row
   * the person expects that is missing would take the reason with it.
   */
  readonly unavailable?: string;
  /**
   * The row is a git worktree — a second checkout cut from a repository.
   *
   * Only rows about folders say either way, and a row that does not say is not
   * one. It decides nothing but a tie: of two rows the query matches equally
   * well, the repository comes before a worktree of it, because the checkout a
   * person keeps is the one they usually mean and a worktree is the one made
   * for a single piece of work. A worktree the query matches better still
   * leads — this orders rows the scorer cannot tell apart, never overrules it.
   */
  readonly worktree?: boolean;
  /**
   * The row makes a branch — "New Branch", "Create feature/128-wip in a new
   * worktree" — rather than naming somewhere that already is.
   *
   * It goes last, after every other row, pinned or not and however well the
   * query matches it, and so it is never the row the list opens on or the
   * row a keystroke resets the selection to while there is any other. The
   * New Branch row is the very name typed, so the scorer ranks it above
   * every branch the typing only begins — and a row that leads the list is
   * the row Return takes, which made "type a little, press Return" cut a
   * branch nobody asked for. Last, it is still one arrow (Up, from the top)
   * away, and still the row Return takes when it is the only one.
   */
  readonly creates?: boolean;
  /**
   * The row names something that is already open — a Workspace on the
   * Sidebar — rather than something choosing it would open or make.
   *
   * It leads, before every other row, pinned or not and however well the
   * query matches the others: going to what is there comes before opening
   * something new, so a folder open on another machine is never outranked by
   * a local folder of the same name that choosing would open beside it.
   * Among themselves such rows keep the order the query and the caller give
   * them. The mirror of `creates`.
   */
  readonly open?: boolean;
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
export interface PickerChoice {
  readonly id: string;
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

export interface PickerProps {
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
  readonly items: readonly PickerItem[];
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
   * Return takes them, the caller tells them apart by their id. The one row
   * that comes after them is one that makes a branch (`PickerItem.creates`).
   */
  readonly pinned?: readonly PickerItem[];
  /** A source is still answering. Shown as a spinner, never as an empty list. */
  readonly busy?: boolean;
  /** The source stopped at its cap: there are more than it listed (the count says "+"). */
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
  /** A slow source's cue to go and look for more. Optional. */
  readonly onQueryChange?: (query: string) => void;
  /** How long to sit on a keystroke before `onQueryChange`. */
  readonly queryDelayMs?: number;
  readonly onChoose: (choice: PickerChoice) => void;
  /** Escape, Ctrl-C, the scrim, a confirmation's safe row: with what was in the field. */
  readonly onCancel: (query: string) => void;
  /** Command-L: the query sent on as it stands (the Editor's live grep, to a result list). */
  readonly onSend?: (query: string) => void;
  /** Controls between the search field and the list, such as a filter. */
  readonly toolbar?: ReactNode;
  /** Told which row the arrows or the pointer are on, for an `aside` about it. */
  readonly onActiveChange?: (item: PickerItem | undefined) => void;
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
  readonly anchor?: PopoverAnchorWire;
  /**
   * Drawn where it is mounted, not on the window's modal layer: the
   * Editor's pickers, which keep the keys in the Editor's region. The panel
   * is the same one in the same place.
   */
  readonly inPlace?: boolean;
  /** The registers Ctrl-R puts from (the Editor's); none elsewhere. */
  readonly lineEnv?: CmdlineEnv;
}

type PickerAction =
  | "down"
  | "up"
  | "pageDown"
  | "pageUp"
  | "cancel"
  | "send"
  | { readonly split: boolean; readonly alternate: boolean };

/** What each of the `picker` place's commands does (`model/pagePlaces.ts`). */
const PICKER_ACTIONS: Readonly<Record<PickerCommandId, PickerAction>> = {
  down: "down",
  up: "up",
  pageDown: "pageDown",
  pageUp: "pageUp",
  choose: { split: false, alternate: false },
  alternate: { split: false, alternate: true },
  split: { split: true, alternate: false },
  cancel: "cancel",
  send: "send",
};

/** The list's own action on `key`: the `picker` place's binding, or none (the field's). */
function pickerAction(key: Key): PickerAction | undefined {
  const found = lookupPlace("picker", [key]);
  if (found === undefined || found === "prefix") return undefined;
  const id = pageCommandId("picker", found.command);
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
  event: {
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
  },
): boolean {
  const key = placeBindings("picker").find(
    (b) => b.command === pageCommandName("picker", id),
  )?.keys[0];
  const held = (key === undefined ? null : /^<((?:[DCMS]-)+)/u.exec(key))?.[1];
  if (held === undefined) return false;
  return (
    held.includes("D-") === event.metaKey &&
    held.includes("C-") === event.ctrlKey &&
    held.includes("M-") === event.altKey &&
    held.includes("S-") === event.shiftKey
  );
}

/** Keys the command line's input has (history, completion) that mean nothing in a list's field. */
const SWALLOWED = new Set<Key>(["<Tab>", "<S-Tab>", "<S-Up>", "<S-Down>"]);
const BACKSPACE = new Set<Key>(["<BS>", "<C-h>"]);

/** No registers to put: outside the Editor. */
const NO_LINE_ENV: CmdlineEnv = {
  history: () => [],
  register: () => undefined,
};

const NO_PINNED: readonly PickerItem[] = [];

/** Rows drawn at first, and added each time the list is scrolled near its end. */
const ROWS_DRAWN = 120;

const INLINE: CSSProperties = { display: "inline" };

/** `text` (at `offset` in the search text) with the characters the query matched marked. */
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

export function Picker({
  title,
  question,
  step,
  placeholder,
  initialQuery: givenQuery,
  initialActive: givenActive,
  items,
  ordered = false,
  pinned = NO_PINNED,
  busy = false,
  capped = false,
  emptyNoMatch,
  emptyNoItems,
  note,
  onQueryChange,
  queryDelayMs = 150,
  onChoose,
  onCancel,
  onSend,
  toolbar,
  onActiveChange,
  preview,
  anchor,
  inPlace = false,
  lineEnv = NO_LINE_ENV,
}: PickerProps) {
  // Reopened by the resume key, it starts as it was closed (`resume.ts`).
  const resume = useContext(PickerResume);
  const initialQuery = givenQuery ?? resume?.initial?.query ?? "";
  const initialActive = givenActive ?? resume?.initial?.active;
  const floatHost = useFloatHost();
  // A sheet holds the keys; a popover is about the pane it points at.
  useKeysOffPanes(anchor === undefined);
  const headingId = useId();
  const questionId = useId();
  const composing = useRef(false);
  const restoreTo = useRef<HTMLElement | null>(null);
  const layout = useRef(new BaseKeys());

  // Where the keyboard was before this sheet, recorded before anything here
  // moves it — which is why it is its own effect, declared above the one that
  // does the moving. Effects run in the order they are written.
  useEffect(() => {
    restoreTo.current = document.activeElement as HTMLElement | null;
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
    if (initialQuery.length > 0) {
      element.setSelectionRange(initialQuery.length, initialQuery.length);
    }
  });
  const listRef = useRef<HTMLUListElement | null>(null);
  const line = useRef<CmdlineState>(openCmdline(":", initialQuery));

  const answers = items;

  /**
   * The candidates (`model/picker.ts`): the one pipeline, whatever the list
   * is. What the caller hands over is joined to it as it is drawn — the
   * candidates a search adds are merged into the ranking, not ranked again.
   */
  const [held, setHeld] = useState<PickerState<PickerItem>>(() =>
    openPicker(answers, {
      query: initialQuery,
      pinned,
      ordered,
      ...(initialActive === undefined ? {} : { chosen: initialActive }),
    }),
  );
  let state = held;
  if (state.items !== answers || state.pinned !== pinned) {
    state = setPinned(setItems(state, answers), pinned);
    setHeld(state);
  }
  const query = state.query;
  const rows = state.rows;
  const active = state.active;
  const update = (
    change: (now: PickerState<PickerItem>) => PickerState<PickerItem>,
  ) => {
    setHeld((now) => change(now));
  };

  const focusField = useCallback(() => {
    const field = input.current;
    if (field && document.activeElement !== field) field.focus();
  }, [input]);

  useEffect(
    () => () => {
      // Going away, the keyboard goes back where it was — unless something
      // else has taken it in the meantime. A sheet that opened over this one
      // is holding it on purpose, and handing it back to what this one
      // interrupted would put the caret behind the sheet the person is now
      // looking at. Measured in the Issue flow, where the review sheet opens
      // while the wizard is still up and the wizard closes a moment later.
      const target = restoreTo.current;
      if (!target?.isConnected) return;
      const now = document.activeElement;
      const ours =
        now === null || now === document.body || now === input.current;
      if (!ours) return;
      target.focus();
    },
    [input],
  );

  // There is deliberately no "take the keyboard back whenever this window is
  // focused" rule here. It was written, and it made the app unusable: every
  // other window — DevTools, Settings — got into a tug of war with the sheet
  // the moment it opened, because the sheet cannot tell "focus came back to
  // me" from "focus went somewhere the person chose". Recovery is driven by
  // what happens *inside* the sheet instead: it is opened, it is clicked in,
  // it is typed into. Those are the three ways focus can be lost to something
  // this control owns, and they are the three it takes it back from.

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
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  const pointerMoved = (event: React.MouseEvent): boolean => {
    const last = pointerAt.current;
    pointerAt.current = { x: event.screenX, y: event.screenY };
    return (
      last !== null && (last.x !== event.screenX || last.y !== event.screenY)
    );
  };

  /**
   * How many rows are drawn. A list can be the 100,000 files of a folder:
   * the rows are drawn a page at a time, more as the list is scrolled near
   * its end or the selection goes past what is drawn.
   */
  const [drawnRows, setDrawnRows] = useState(ROWS_DRAWN);
  // A list never mixes the two heights: one row with a second line makes
  // every row a two-line row.
  const twoLines = rows.some(
    (one) =>
      one.item.english !== undefined ||
      one.item.detail !== undefined ||
      one.item.unavailable !== undefined,
  );
  const drawCount = Math.min(
    rows.length,
    Math.max(drawnRows, active + ROWS_DRAWN / 2),
  );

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
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
      scroller = scroller.parentElement;
    }
    if (!scroller || scroller === document.body) {
      row.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const box = scroller.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < box.top) scroller.scrollTop -= box.top - at.top;
    else if (at.bottom > box.bottom) {
      scroller.scrollTop += at.bottom - box.bottom;
    }
    row.scrollIntoView?.({ block: "nearest" });
  }, [active, activeId]);

  /**
   * The row that was taken, once one has been.
   *
   * A choice is not instant: the caller goes away and clones, or makes a
   * worktree, and the sheet stands there for that second or two. It used to
   * stand there *live* — the arrows still moved the selection, Return still
   * fired — so the person who pressed Return twice had asked for two things,
   * and the row they were looking at when it finally closed was not the row
   * they had chosen. Once a row is taken the sheet stops listening: no second
   * choice, no moving underneath the answer.
   *
   * It stays on screen rather than closing, because a caller that fails
   * re-asks this same question with the reason under the field, and a sheet
   * that had already gone would have nowhere to put it.
   */
  const [taken, setTaken] = useState<string>();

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

  const choose = (id: string, split: boolean, alternateChoice: boolean) => {
    if (taken !== undefined) return;
    if (
      rows.some(
        (row) => row.item.id === id && row.item.unavailable !== undefined,
      )
    )
      return;
    setTaken(id);
    onChoose({ id, split, alternate: alternateChoice, query });
  };

  /** The query typed or edited: the pipeline ranks again. */
  const typed = (text: string) => {
    update((now) => setQuery(now, text));
  };

  /** Rows a page moves: as many as the list shows, less one. */
  const page = (): number => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[role=option]");
    if (!list || !row || row.offsetHeight === 0) return 8;
    return Math.max(1, Math.floor(list.clientHeight / row.offsetHeight) - 1);
  };

  const act = (action: PickerAction): void => {
    if (action === "cancel") {
      onCancel(query);
      return;
    }
    if (action === "send") {
      onSend?.(query);
      return;
    }
    if (typeof action === "object") {
      const candidate = rows[active];
      if (candidate) choose(candidate.item.id, action.split, action.alternate);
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
            ? page()
            : -page();
    update((now) => moveSelection(now, by));
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    setAlternate(chordHeld("alternate", event));
    // Answered. The keyboard is no longer this sheet's to act on — including
    // Escape, which would otherwise cancel a clone that is already running.
    if (taken !== undefined) {
      event.preventDefault();
      return;
    }
    const native = event.nativeEvent;
    if (isImeComposing(native, composing.current)) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    // The list's own keys, Option read as a modifier.
    const chord = readKey(native, true, layout.current);
    if (chord.kind === "key") {
      const action = pickerAction(chord.key);
      if (action !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        act(action);
        return;
      }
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
      onCancel(query);
      return;
    }
    line.current = result.state;
    if (field.value !== result.state.text) field.value = result.state.text;
    field.setSelectionRange(result.state.caret, result.state.caret);
    typed(result.state.text);
  };

  const emptyMessage =
    answers.length === 0 && busy
      ? "検索中…"
      : query.length > 0
        ? emptyNoMatch
        : emptyNoItems;
  // Both the rows and the message can be missing, and then the band is empty
  // rather than holding a paragraph with nothing in it.
  const showEmpty = state.ranked.length === 0 && emptyMessage !== undefined;
  const count = `${
    query.trim() === "" || ordered
      ? String(state.items.length)
      : `${String(state.ranked.length)} / ${String(state.items.length)}`
  }${capped ? "+" : ""}`;

  // The preview column is the source's declaration (`PickerPreviewColumn`):
  // there from the first frame or never, whatever rows come, go or change.
  // The old row's preview gives way to the new by a fade, and by none while
  // keys arrive faster than the fade.
  const columned = preview !== "none";
  const turned = useRef(0);
  const previewOf = activeItem?.id;
  const hurried = useMemo(() => {
    const now = performance.now();
    const fast = now - turned.current < 120;
    turned.current = now;
    return fast;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewOf]);
  const beside =
    preview === "none" ? undefined : preview === "rows" ? (
      <div
        key={previewOf}
        className="picker-preview"
        data-hurried={hurried ? "" : undefined}
        inert
      >
        {activeItem?.preview === undefined ? null : (
          <Preview preview={activeItem.preview} />
        )}
      </div>
    ) : (
      preview.aside
    );

  const scrim = (
    <div
      className={`picker-layer mac${anchor === undefined ? "" : " is-popover"}`}
      role="presentation"
      // Where the anchor is, for the stylesheet to lay the popover and its
      // arrow by (`.picker.is-popover` in `macos.css`): its middle and its
      // foot.
      style={
        anchor === undefined
          ? undefined
          : ({
              "--anchor-x": `${String(anchor.x + anchor.width / 2)}px`,
              "--anchor-bottom": `${String(anchor.y + anchor.height)}px`,
            } as CSSProperties)
      }
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          onCancel(query);
        }
      }}
    >
      <section
        className={`picker${anchor === undefined ? "" : " is-popover"}${columned ? " has-preview" : ""}`}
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
        // A click inside the sheet acts, it does not move the keyboard. The
        // field keeps it whatever was pressed, which is what makes the sheet
        // still answer Return after a row was clicked and missed.
        onMouseDown={focusField}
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

        <div className="picker-search">
          <PickerSearchGlyph />
          <input
            ref={input}
            className="picker-input"
            // The sheet's home: the keyboard placed on the modal layer lands
            // here (`window/keyboard.ts`), not on the layer, where Escape and
            // typing would reach nothing.
            data-focus-home=""
            type="text"
            aria-label={title}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete="off"
            value={query}
            // Answered: the field keeps the keyboard so nothing else grabs it,
            // and takes nothing.
            readOnly={taken !== undefined}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onChange={(event) => {
              typed(event.target.value);
            }}
          />
          {busy ? (
            <span className="mac-spinner" aria-label="検索中" role="status" />
          ) : null}
          <span
            className="picker-count mac-caption"
            data-count={state.ranked.length}
          >
            {count}
          </span>
        </div>

        {toolbar === undefined ? null : (
          <div className="picker-toolbar">{toolbar}</div>
        )}

        {/* One band whatever it holds. The message and the rows can both be
            here at once — nothing you typed exists yet, but "New Project…"
            still does — so the sheet's seams do not move with its state. A
            line of typing has no list, and so no band. */}
        {
          <div className="picker-body">
            <div className="picker-list">
              {showEmpty ? (
                <p className="picker-empty mac-caption" role="status">
                  {emptyMessage}
                </p>
              ) : null}
              <ul
                className={`mac-list picker-results${taken === undefined ? "" : " is-answered"}`}
                role="listbox"
                aria-label={title}
                aria-busy={taken === undefined ? undefined : true}
                ref={listRef}
                hidden={rows.length === 0}
                onScroll={(event) => {
                  const list = event.currentTarget;
                  if (
                    drawCount < rows.length &&
                    list.scrollTop + list.clientHeight >
                      list.scrollHeight - list.clientHeight
                  ) {
                    setDrawnRows(drawCount + ROWS_DRAWN);
                  }
                }}
              >
                {rows.slice(0, drawCount).map(({ item, positions }, index) => {
                  const text = textOf(item);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="option"
                        data-id={item.id}
                        aria-selected={index === active}
                        data-current={index === active ? "" : undefined}
                        aria-disabled={
                          item.unavailable === undefined ? undefined : true
                        }
                        className="mac-list-row"
                        data-lines={twoLines ? "2" : undefined}
                        tabIndex={-1}
                        onMouseDown={(event) => {
                          // The row is a target, not a place to stand: taking focus
                          // here is what used to leave the sheet deaf to the keyboard.
                          event.preventDefault();
                        }}
                        onMouseMove={(event) => {
                          if (pointerMoved(event) && taken === undefined) {
                            update((now) => selectRow(now, index));
                          }
                        }}
                        onClick={(event) => {
                          // The row taken is the row shown as taken: the spinner and
                          // the selection must not end up on two different rows when
                          // one was clicked while another was under the arrows.
                          update((now) => selectRow(now, index));
                          choose(
                            item.id,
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
                                {marked(
                                  item.label,
                                  text.lastIndexOf(item.label),
                                  positions,
                                )}
                              </span>
                              {item.description === undefined ? null : (
                                <span className="picker-description mac-caption">
                                  {marked(
                                    item.description,
                                    text.indexOf(item.description),
                                    positions,
                                  )}
                                </span>
                              )}
                            </>
                          }
                          detail={
                            // The English name is the second line; what
                            // else the row says follows it there.
                            item.english === undefined ? (
                              item.detail
                            ) : (
                              <>
                                <span className="picker-english">
                                  {marked(item.english, 0, positions)}
                                </span>
                                {item.detail ? <> · {item.detail}</> : null}
                              </>
                            )
                          }
                          {...(item.unavailable === undefined
                            ? {}
                            : { unavailable: item.unavailable })}
                        />
                        {item.accessory ? (
                          <span className="picker-accessory mac-caption">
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
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            {columned ? <aside className="picker-aside">{beside}</aside> : null}
          </div>
        }

        {/* The footer is the note's, and drawn only for one. The note is
            the sheet saying something about itself — what the modifier does,
            why the list is short — under the list it is about. There is no
            button in it: leaving is Escape or a click outside the sheet. */}
        {note ? (
          <footer className="picker-footer">
            {/* A `div` and not a `p`: a note is whatever the caller has to say
              about the question — a line of guidance, a refusal, the list of
              what a close is about to take with it — and a paragraph cannot
              legally contain a list. */}
            <div className="picker-note mac-caption" role="status">
              {note}
            </div>
          </footer>
        ) : null}
      </section>
    </div>
  );
  // The Editor's is drawn where it is mounted; any other, on the window's
  // modal layer.
  return inPlace ? scrim : createPortal(scrim, floatHost);
}
