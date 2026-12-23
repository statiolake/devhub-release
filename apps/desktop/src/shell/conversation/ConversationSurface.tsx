/**
 * A GUI Agent's conversation, drawn: the Agents page's counterpart of
 * `TerminalSurface`.
 *
 * It draws a `Transcript` and nothing else. Where the Transcript comes from —
 * the snapshot and the events that follow it — is the page's wiring; this
 * component is handed the current one and draws it, which is also what lets a
 * test hand it a fixture.
 *
 * The whole transcript is in the document, always. There is no windowing:
 * each entry is `content-visibility: auto`, so the browser skips laying out
 * and painting what is off screen, while Cmd+F, a drag selection and a copy
 * still reach every word of it and the scroll is the browser's own, pixel for
 * pixel. See `transcript.css`. The top-level entries are drawn in chunks
 * (`entryChunks.tsx`), so what an entry added costs does not grow with the
 * transcript; and what the view opens on is drawn first, the rest behind it,
 * so neither does what opening it costs.
 *
 * Around the transcript: the header (usage, the way out to a terminal) above
 * it, and below it a line naming the requests still waiting, while none of
 * their cards is in view, and the composer
 * (with the settings and Stop in its toolbar). The messages held for a busy
 * Agent are the transcript's last lines (`QueuedMessages`), in its scroll. Before the first entry, the
 * transcript's place says what the pane is for. Beside the conversation, when
 * the pane is wide, a column of subagents; in its place, a subagent the
 * person maximized (`SubagentPanes`). Esc and Ctrl+C stop a running turn from anywhere in the
 * pane, as they do in a terminal Agent (Ctrl+B is the composer's own: what the
 * turn waits on goes to the background from its call's row); being shown puts the keyboard in the
 * composer, as being shown puts it in a terminal Agent's xterm. Cmd+F opens
 * the find bar (`FindBar`), and F3 / Shift+F3 step through its matches from
 * anywhere in the pane while it is open. "Anywhere in the pane" includes the
 * keyboard being nowhere — on the page's body, where a click on the
 * transcript's words leaves it — so the pane shown takes those keys from the
 * document, not from its own element. Cmd+Q and
 * the chords after it never reach here — main takes them first.
 */

import type { FindHears } from "../find/engine";
import { startupMark } from "../startupMarks";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  goesOnFrom,
  rewindTargets,
  turnAnswers,
  lastEnd,
} from "../../model/conversationReadings";
import {
  type EntryId,
  type SettingName,
  type Transcript,
  type UserEntry,
  turnOf,
  isGoing,
} from "../../model/conversation";
import { isImeComposing } from "../../model/ime";
import { StandingBar } from "./StandingBar";
import { useInView } from "./useInView";
import { failureWords, spokenFailure } from "../failure";
import { Composer, type CameBack, type ComposerSend } from "./Composer";
import { composerRefusal } from "./composerWords";
import { inputHistory } from "./commandCompletion";
import { SkillWordsProvider } from "./skillTokens";
import {
  AgentCwdProvider,
  AnswerCopiesProvider,
  ConversationActionsProvider,
  RewindMessageProvider,
  FocusComposerProvider,
  GoOnProvider,
  RequestHandoverProvider,
  type RequestHandover,
  type ConversationActions,
} from "./ConversationContext";
import { answerSource } from "./AssistantView";
import { copySelected, hasSelection } from "./copyAcross";
import { openLinkMenu } from "./linkMenu";
import { EntryTreeContext, useEntryTreeStore } from "./EntryView";
import { CompactingView } from "./TranscriptLines";
import { SendingView } from "./UserView";
import { ChunkedEntries } from "./entryChunks";
import { FindBar } from "../find/FindBar";
import { useFind } from "../find/useFind";
import { DocumentFind } from "./documentFind";
import { entryTree, NO_ENTRIES, type EntryTree } from "./entryTree";
import { useFollowScroll } from "./followScroll";
import { ActivityLine } from "./ActivityLine";
import { isRestoring, READING_CONVERSATION } from "./activity";
import { limitResumeLine } from "../agents/conversationNotices";
import { Lingers } from "../motion";
import { AgentStopped, type Stopped } from "../components/shell/AgentStopped";
import {
  UnreadSurface as UnreadPlace,
  Waiting,
} from "../components/shell/SurfaceState";
import { useFreshEntries, useNoReplayOnShow } from "./freshEntries";
import { IssueHistoryProvider, useIssueHistory } from "./issueHistory";
import { IssuePlaceProvider, type IssuePlace } from "./issueLinks";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import { QueuedMessages, usePendingEdits } from "./QueuedMessages";
import { ArrowDownIcon, ArrowUpIcon } from "./icons";
import { submitKeys } from "../../editor/page/personKeymap";
import { perfProbe } from "../perfProbe";
import {
  arrivingKeyboard,
  mayTakeFocus,
  raisesKeyboard,
} from "../window/keyboard";
import { TYPING_QUIET_MS } from "../../model/quiet";
import { registerQuestion } from "../window/questionHere";
import { useCardHold } from "./cardHold";
import { cardHome, heldKey } from "./requestKeys";
import { RequestCard } from "./RequestCard";
import {
  CredentialQuestionList,
  CredentialQuestions,
} from "./CredentialQuestionCard";
import type { SettingPickerHandle } from "./SettingPicker";
import { SubagentColumn, SubagentPane } from "./SubagentPanes";
import {
  NO_CHILD_AGENTS,
  SubagentLayoutProvider,
  useSubagentLayout,
  type ChildAgent,
} from "./subagentLayout";
import { composerCommands } from "../../model/composerLine";
import { ASIDES_PANE, asideRow, useSidePane } from "./SideQuestions";
import { ComposerFooter, taskRow, type BackgroundRow } from "./BackgroundTasks";
import { useReveal } from "./useReveal";
import "./conversation.css";
import { displayKeys } from "../../model/keyNotation";
import { keptClear } from "../toasts/clearPlaces";

export function waitingSentence(count: number): string {
  return count === 1
    ? "回答待ちのリクエスト 1 件"
    : `回答待ちのリクエスト ${count} 件`;
}

/** An Agent that has not started, as its conversation shows it. */
export interface NotStarted {
  /** What its launch waits for (`launchWait`); absent: it failed. */
  readonly wait?: string;
  /** Its conversation is known to be empty (`AgentLaunch`). */
  readonly blank?: true | undefined;
}

/**
 * Why the conversation could not be read, and what reads it again; absent:
 * nothing can, as its Agent has ended.
 */
export interface Unread {
  readonly reason: string;
  readonly again?: () => void;
}

/** `before` where it holds the same ids as `next`, else `next`'s. */
function sameIds(
  before: ReadonlySet<EntryId>,
  next: ReadonlySet<EntryId> | ReadonlyMap<EntryId, unknown>,
): ReadonlySet<EntryId> {
  const ids = [...next.keys()];
  return ids.length === before.size && ids.every((id) => before.has(id))
    ? before
    : new Set(ids);
}

/** What stands where the conversation was waited for when it did not come. */
export function UnreadConversation({ reason, again }: Unread) {
  return <UnreadPlace what="会話" reading={{ failure: reason, again }} />;
}

/**
 * What the transcript's place shows before anything has been said. What its
 * Agent's start waits for (`awaited`) is said under it, in a line kept for it.
 */
function EmptyTranscript({
  awaited,
}: {
  readonly awaited: string | undefined;
}) {
  return (
    <div className="mac-empty conversation-empty">
      <span className="mac-empty-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M4.5 5.5h15v10h-8l-4 3.5v-3.5h-3z" />
        </svg>
      </span>
      <p className="mac-empty-title">エージェントに何をさせますか？</p>
      <p className="mac-empty-message">
        <span className="conversation-empty-keys">
          {submitKeys()} で送信、{displayKeys("↩")}{" "}
          で改行、画像は貼り付けかドロップで添付、
        </span>
        / でエージェントのコマンドを一覧。
      </p>
      <p className="conversation-empty-wait">
        {awaited === undefined ? null : (
          <Waiting key={awaited} label={awaited} line />
        )}
      </p>
    </div>
  );
}

/** The cards of what waits, and the line that points at them while none is in view. */
const WAITING_CARDS = {
  selector: ".conversation-request",
  clip: ".conversation-scroll",
  own: ".conversation-waiting",
};

/**
 * Whether what `card` can be answered with is on view: its keys are never
 * taken where they cannot be seen. It is looked at as it is, and not brought:
 * a place the person was reading at stays, with the line that points at what
 * waits. A view that follows its end is on it, which one drawn just now is not
 * put at until its size is told (`useFollowScroll`).
 */
function answersOnView(card: HTMLElement): boolean {
  if (card.closest(".conversation-body[hidden], details:not([open])") !== null)
    return false;
  const clip = card.closest(WAITING_CARDS.clip);
  if (clip === null) return true;
  const view = clip.getBoundingClientRect();
  const toEnd = clip.hasAttribute("data-following")
    ? clip.scrollHeight - clip.clientHeight - clip.scrollTop
    : 0;
  const answers = (
    card.querySelector(".conversation-request-choices") ?? card
  ).getBoundingClientRect();
  return (
    answers.top - toEnd >= view.top - 1 &&
    answers.bottom - toEnd <= view.bottom + 1
  );
}

/**
 * The Agents shown in this conversation as its subagents, and their lines
 * among its background tasks (`shell/agents/childAgents.tsx`).
 */
export interface ShownHere {
  readonly agents: readonly ChildAgent[];
  /** A line for each of them, and for what waits to be one or failed to. */
  readonly rows: readonly BackgroundRow[];
}

/** What 「続ける」 says to the Agent. */
const GO_ON_LINE = "続けてください。";

const NO_TARGETS: ReadonlySet<EntryId> = new Set();

export function ConversationSurface({
  transcript,
  actions,
  hidden,
  label,
  savedDraft,
  issues,
  shownHere,
  instead,
  inside,
  notStarted,
  unread,
  partial = false,
  stopped,
  composerSend,
  kept,
  cameBack,
}: {
  readonly transcript: Transcript;
  readonly actions: ConversationActions;
  /**
   * The Agent has not started: what is waited for stands where its
   * conversation will be, and what is typed is held for it. No `wait`: its
   * launch failed (`stopped`).
   */
  readonly notStarted?: NotStarted | undefined;
  /** The Agents shown in it; the same object while it says the same. Absent: none. */
  readonly shownHere?: ShownHere | undefined;
  /**
   * What stands where the composer would: the Agent has ended (`ended.tsx`),
   * or it is shown in another's conversation, which has the composer
   * (`inside`).
   */
  readonly instead?: ReactNode;
  /**
   * It could not be read, or no longer is: said where its wait was, in the
   * middle or at the end of what is drawn. Absent: it is read, or being
   * read. Nothing while `notStarted` says why there is none.
   */
  readonly unread?: Unread | undefined;
  /** The page has only the conversation's end yet (`ConversationAttachment.partial`). */
  readonly partial?: boolean;
  /**
   * The Agent's failure and what can be done about it, said where `unread` is
   * for as long as the Agent does not go on: its launch failed, or its CLI
   * takes no more input. The same object while it says the same. Absent: none.
   */
  readonly stopped?: Stopped | undefined;
  /**
   * It is drawn in a subagent's place in another conversation
   * (`SubagentPane`): that one has the pane's keys and says what waits here,
   * and this is filled with what brings it into view.
   */
  readonly inside?: RefObject<(() => void) | undefined>;
  /**
   * What the conversation's Issue references are resolved against: the
   * Agent's Workspace's GitHub repository and the clones DevHub knows
   * (`issueLinks.tsx`). The same object while it says the same.
   */
  readonly issues: IssuePlace;
  /**
   * What the person had typed to this Agent and not sent, as main kept it
   * (`ConversationAttachment.draft`); `undefined` until main has said. It
   * comes back into the composer once.
   */
  readonly savedDraft: string | undefined;
  /** Parked in the pool: mounted, not shown. */
  readonly hidden: boolean;
  /** The Agent's name, for the screen reader. */
  readonly label: string;
  /** Filled with what sends the composer's words now (`ComposerSend`). */
  readonly composerSend?: RefObject<ComposerSend>;
  /**
   * The name where it was scrolled to is kept under while it is not
   * mounted (`useFollowScroll`, `shell/window/keptViews.ts`).
   */
  readonly kept?: string;
  /** The words left unsent in the session it was put on: they come to the composer once. */
  readonly cameBack?: CameBack | undefined;
}) {
  const previousTree = useRef<EntryTree | undefined>(undefined);
  const tree = useMemo(() => {
    const next = entryTree(transcript, previousTree.current);
    previousTree.current = next;
    return next;
  }, [transcript]);
  // What each entry's bare `#12` is read by: the entries before it.
  const issueHistory = useIssueHistory(transcript.entries, issues);
  // What the tool calls read their children from (`EntryTreeContext`).
  const treeStore = useEntryTreeStore(tree);

  // The conversation's file links (`pathLinks.tsx`): asked about in batches,
  // remembered for as long as the surface is mounted, and a word that named
  // no file asked about again once a turn has ended — it may have made it.
  const pathLinks = useMemo(
    () => new PathLinks(actions.resolvePaths, actions.reportFailure),
    [actions.resolvePaths, actions.reportFailure],
  );
  // A turn ending is the turn's state leaving `running`: read off the
  // state, not counted through every entry for each delta.
  const running = turnOf(transcript.state) === "running";
  useEffect(() => {
    if (!running) pathLinks.askAgainAbsent();
  }, [pathLinks, running]);

  const surface = useRef<HTMLElement>(null);
  const children = shownHere?.agents ?? NO_CHILD_AGENTS;
  /** Filled with what puts words in the composer's field, unsent. */
  const composerInsert = useRef<(words: string) => void>(() => undefined);
  /** Filled with what sends a line as the person's, past the field. */
  const composerSay = useRef<(line: string) => void>(() => undefined);
  const quote = useCallback(
    (words: string) => composerInsert.current(words),
    [],
  );
  // What is quoted is read in the composer, so the conversation comes back.
  const comeBack = useRef<() => void>(() => undefined);
  const quoteHere = useCallback(
    (words: string) => {
      comeBack.current();
      quote(words);
    },
    [quote],
  );
  // Where another stands in the composer's place, nothing is asked or quoted.
  const composed = instead === undefined;
  const side = useSidePane(transcript, {
    ask: composed ? actions.askAside : undefined,
    quote: composed ? quoteHere : undefined,
  });
  const others = useMemo(
    () => (side.pane === undefined ? children : [...children, side.pane]),
    [children, side.pane],
  );
  const subagents = useSubagentLayout(transcript, others, surface);
  const { maximized } = subagents;
  // The side questions take the page with their field: one field to write in,
  // the conversation's composer and what stands on it back with ←. What waits
  // for the person is still said, and leads there.
  const setAside = maximized?.kind === "aside";

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // First: what arrived in a draw is known before following the end reads it.
  const arrivals = useFreshEntries(content, transcript);
  const { following, unseen, jumpToLatest, opensAt } = useFollowScroll({
    scroller,
    content,
    // Set aside while a subagent fills the pane: held where it was, as a
    // parked surface is.
    hidden: hidden || maximized !== undefined,
    revision: transcript,
    arrivals,
    ...(kept === undefined ? {} : { kept }),
  });
  useLayoutEffect(() => {
    if (!hidden) {
      perfProbe("conversation-committed", transcript);
      startupMark("conversation:first-commit");
    }
  }, [hidden, transcript]);
  useNoReplayOnShow(surface, hidden, maximized?.id);

  // What the composer recalls is read when it recalls it: the transcript
  // as it is then.
  const latest = useRef(transcript);
  latest.current = transcript;
  const history = useCallback(() => inputHistory(latest.current), []);

  // What the session was asked from here (Stop, a setting) and DevHub would
  // not do is said under the composer that asked, for as long as the session
  // is as it was when it said so. What the CLI refuses, the conversation says.
  const [refusal, setRefusal] = useState<
    { readonly words: string; readonly state: Transcript["state"] } | undefined
  >(undefined);
  const { reportFailure } = actions;
  const askSession = useCallback(
    (asking: Promise<void>) => {
      setRefusal(undefined);
      asking.catch((error: unknown) => {
        // Only what was worded for the person belongs there (`spokenFailure`).
        if (spokenFailure(error) === undefined) reportFailure(error);
        else
          setRefusal({
            words: failureWords(error),
            state: latest.current.state,
          });
      });
    },
    [reportFailure],
  );

  const composer = useRef<HTMLTextAreaElement>(null);
  const model = useRef<SettingPickerHandle>(null);
  const effort = useRef<SettingPickerHandle>(null);
  const mode = useRef<SettingPickerHandle>(null);
  const pickers = useMemo(() => ({ model, effort, mode }), []);

  // The queued messages being changed are part of the composer's draft.
  const { edits, reportEdit } = usePendingEdits();
  const draftFlush = useRef<() => void>(() => undefined);
  const flushDraft = useCallback(() => draftFlush.current(), []);
  const writing = useRef<() => boolean>(() => false);

  /** The field that is written in now: the composer, or the side questions' own. */
  const field = useCallback(
    () =>
      setAside
        ? (surface.current?.querySelector<HTMLTextAreaElement>(
            `[data-view="${ASIDES_PANE}"] .conversation-subagent-message-input`,
          ) ?? null)
        : composer.current,
    [setAside],
  );
  /** When the person arrived at a card here (`arrive`). */
  const arrivedAt = useRef(Number.NEGATIVE_INFINITY);
  /**
   * Where the person who arrives here has the keyboard: on the card that waits
   * for them, when they were writing nothing and it is on view with its
   * answers, since what is asked is what they came for and its keys are drawn
   * on it; else in the field. `at` is where it would be otherwise: a card they
   * left the keyboard in keeps its place.
   */
  const arrive = useCallback(
    (at: Element | null): HTMLElement | null => {
      const input = field();
      if (input === null || input !== composer.current || writing.current())
        return input;
      const cards = [
        ...(surface.current?.querySelectorAll<HTMLElement>(
          WAITING_CARDS.selector,
        ) ?? []),
      ].filter(
        (card) =>
          card.closest(".conversation-surface") === surface.current &&
          answersOnView(card),
      );
      const card = cards.find((one) => one.contains(at)) ?? cards[0];
      if (card === undefined) return input;
      arrivedAt.current = performance.now();
      return card.contains(at) ? (at as HTMLElement) : cardHome(card);
    },
    [field],
  );
  // Placed here from another pane, the keyboard lands on what had it last, or
  // on the composer (`window/keyboard.ts`): from there it goes where the
  // person who arrives has it. A card that comes up later takes nothing.
  const belongs = useCallback(
    (target: HTMLElement, held: HTMLElement | undefined) => {
      const written = target === composer.current;
      if (
        !arrivingKeyboard() ||
        (!written && target.closest(WAITING_CARDS.selector) === null)
      )
        return undefined;
      return arrive(written ? (held ?? target) : target) ?? undefined;
    },
    [arrive],
  );
  const hold = useCardHold(surface, composer, belongs);
  const focusComposer = useCallback(() => {
    hold.release();
    field()?.focus();
  }, [field, hold]);
  /** Whether the person's last act here was a press, not a key. */
  const pointed = useRef(false);
  const handover = useMemo((): RequestHandover => {
    // Where the keyboard was left, until the person uses it.
    let left: Element | undefined;
    const write = () => {
      const field = composer.current;
      if (field === null || raisesKeyboard(field)) return false;
      hold.release();
      field.focus({ preventScroll: true });
      return document.activeElement === field;
    };
    return {
      surface: () => surface.current,
      write,
      release: hold.release,
      has: hold.has,
      pointed: () => pointed.current,
      early: () => performance.now() - arrivedAt.current < TYPING_QUIET_MS,
      letGo: () => {
        write();
        const field = composer.current;
        const on = document.activeElement === field ? field : null;
        left = on ?? document.body;
        const used = () => (left = undefined);
        on?.addEventListener("keydown", used, { once: true });
        on?.addEventListener("pointerdown", used, { once: true });
      },
      take: () => {
        const there = left !== undefined && document.activeElement === left;
        left = undefined;
        return there;
      },
    };
  }, [hold]);

  // A request that is gone, answered here or elsewhere or withdrawn, takes
  // what was being written for it along.
  const asked = useRef<readonly string[]>([]);
  const read =
    unread === undefined &&
    notStarted === undefined &&
    transcript.state.phase === "ready" &&
    !isRestoring(transcript, partial);
  useEffect(() => {
    // One not read, or being read again (its engine was started anew), has
    // none of what is asked yet.
    if (!read) return;
    const now = transcript.requests.map((request) => request.id);
    for (const request of asked.current)
      if (!now.includes(request as (typeof now)[number]))
        for (const part of ["answers", "choice"] as const)
          void actions
            .saveDraft("", { kind: "request", request, part })
            .catch(actions.reportFailure);
    asked.current = now;
  }, [transcript.requests, actions, read]);
  // A rewound message's words go back to the composer, each rewind once.
  const [restored, setRestored] = useState<CameBack | undefined>(undefined);
  // So do those left unsent in a session gone on with.
  useEffect(() => {
    if (cameBack !== undefined) setRestored(cameBack);
  }, [cameBack]);
  // The same set while it holds the same messages: it is in a context every
  // message of the transcript is under, and a new one each frame had React
  // look through all of them for its readers.
  const previousTargets = useRef<ReadonlySet<EntryId>>(NO_TARGETS);
  const answers = useMemo(
    () => turnAnswers(transcript.entries),
    [transcript.entries],
  );
  const latestAnswers = useRef(answers);
  latestAnswers.current = answers;
  const previousEnds = useRef<ReadonlySet<EntryId>>(NO_TARGETS);
  const ends = useMemo(
    () => (previousEnds.current = sameIds(previousEnds.current, answers)),
    [answers],
  );
  const answerCopies = useMemo(
    () => ({
      ends,
      source: (end: EntryId) =>
        answerSource(latestAnswers.current.get(end) ?? []),
    }),
    [ends],
  );
  const targets = useMemo(() => {
    // A rewound message's words go back to a composer.
    const next = inside === undefined ? rewindTargets(transcript) : NO_TARGETS;
    return (previousTargets.current = sameIds(previousTargets.current, next));
  }, [transcript, inside]);
  // Said to the Agent, whatever is in the field: so not where a line in the
  // field's place takes the words, nor to one that has to be started first.
  const from =
    inside === undefined && notStarted === undefined && stopped === undefined
      ? goesOnFrom(transcript)
      : undefined;
  const selectionMenu = useCallback(
    (event: MouseEvent) => {
      // A link and a picture have menus of their own, and a finger's press on
      // what it selected is answered by its device.
      const { nativeEvent } = event;
      if (event.defaultPrevented || !hasSelection()) return;
      if ("pointerType" in nativeEvent && nativeEvent.pointerType === "touch")
        return;
      event.preventDefault();
      openLinkMenu(
        [{ id: "copy", label: "コピー", run: copySelected }],
        { x: event.clientX, y: event.clientY },
        actions.showContextMenu,
        actions.reportFailure,
      );
    },
    [actions],
  );
  const { limitResume } = transcript;
  const goOn = useMemo(
    () =>
      from === undefined
        ? undefined
        : {
            from,
            goOn: () => composerSay.current(GO_ON_LINE),
            byItself:
              limitResume === undefined
                ? undefined
                : limitResumeLine(limitResume, Date.now())[0],
          },
    [from, limitResume],
  );
  const rewindMessage = useMemo(
    () => ({
      targets,
      rewind: async (entry: UserEntry) => {
        if ((await actions.rewind(entry.id)) === "rewound") setRestored(entry);
      },
    }),
    [targets, actions],
  );

  // Being shown is a request to type into it, and so is becoming able to
  // take input while shown: a pane shown while its conversation is still
  // connecting has a disabled composer, which cannot take the keyboard, so the
  // keyboard goes there the moment it can — if the pane still has it
  // (`mayTakeFocus`): the person who went on to another pane, or to a field of
  // this one, keeps it. The field that takes the page's place takes its keys
  // as well, and gives them back.
  //
  // Shown, or read for the first time while shown, it is arrived at: what
  // waits in it was there before the person was.
  const accepting = composerRefusal(transcript.state) === undefined;
  const arrived = useRef(false);
  useLayoutEffect(() => {
    if (hidden) {
      arrived.current = false;
      return;
    }
    const input = field();
    if (!accepting || input === null) return;
    // Reading what waits, they are not brought to the field by its taking
    // words again; it only lends its focus from now on.
    if (
      arrived.current &&
      document.activeElement?.closest(WAITING_CARDS.selector) != null
    ) {
      hold.settle();
      return;
    }
    const to = !arrived.current && read ? arrive(hold.at() ?? null) : input;
    if (read) arrived.current = true;
    if (to !== null && mayTakeFocus(to)) to.focus({ preventScroll: true });
  }, [hidden, accepting, read, field, arrive, hold]);

  const openSetting = useCallback(
    (setting: SettingName) => {
      const picker = pickers[setting].current;
      if (!picker) {
        // The command's route names a setting this session offers no choices
        // for: the adapter and the session facts disagree.
        throw new Error(
          `a command opens the ${setting} picker, but the session offers no ${setting} choices`,
        );
      }
      picker.open();
    },
    [pickers],
  );

  // Its keys are the shown pane's; one drawn inside another has none.
  const holdsKeys = !hidden && inside === undefined;
  const find = useFind({
    element: surface,
    shown: holdsKeys,
    focus: focusComposer,
  });
  // What is shown is searched: the conversation, or the subagent that fills
  // the pane.
  const startFind = useCallback(
    (hears: FindHears) => {
      const root =
        maximized === undefined
          ? content.current
          : (surface.current?.querySelector<HTMLElement>(
              `[data-view="${CSS.escape(maximized.id)}"] .conversation-transcript`,
            ) ?? null);
      if (root === null) return undefined;
      const scroller = root.closest(".conversation-scroll");
      if (scroller === null)
        throw new Error("the transcript searched is not in a scrolling view");
      return new DocumentFind(root, scroller, hears);
    },
    [content, maximized],
  );
  const findScope = useMemo(
    () =>
      maximized === undefined
        ? { key: "conversation", name: "会話を検索中" }
        : {
            key: maximized.id,
            name:
              maximized.kind === "aside"
                ? `${maximized.spawns.label}を検索中`
                : `サブエージェント ${maximized.spawns.label} を検索中`,
          },
    [maximized],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeComposing(event)) return;
    if (!running) return;
    const stop =
      (event.key === "Escape" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey) ||
      (event.key === "c" && event.ctrlKey && !event.metaKey && !event.altKey);
    if (!stop) return;
    event.preventDefault();
    // Held down, it was pressed for what it closed (an edit given up, a
    // list): one press does one thing.
    if (event.repeat) return;
    askSession(actions.interrupt());
  };
  // The pane's keys are the shown pane's wherever the keyboard is in it —
  // and also when it is nowhere: a click on the transcript's words, which
  // take no focus, leaves it on the page's body, outside the pane.
  const paneKeys = useRef(onKeyDown);
  paneKeys.current = onKeyDown;
  useEffect(() => {
    if (!holdsKeys) return;
    const keyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const inPane =
        target instanceof Node && surface.current?.contains(target) === true;
      const nowhere =
        target === document.body || target === document.documentElement;
      if (inPane || nowhere) paneKeys.current(event);
    };
    document.addEventListener("keydown", keyDown);
    return () => document.removeEventListener("keydown", keyDown);
  }, [holdsKeys]);

  const { maximize } = subagents;
  useLayoutEffect(() => {
    comeBack.current = () => {
      if (setAside) maximize(undefined);
    };
  }, [setAside, maximize]);
  const reveal = useReveal(surface, latest, maximize);

  const showFirstRequest = useCallback(
    () =>
      reveal({
        selector: WAITING_CARDS.selector,
        open: cardHome,
        within: latest.current.requests.flatMap((request) =>
          request.entry === undefined ? [] : [request.entry],
        ),
        missing:
          "requests are waiting, but no request card is drawn for any of them",
      }),
    [reveal],
  );

  // What waits for the person: a request of the Agent's own first, then an
  // Agent shown here that asks. That one is opened unless it is on view, and
  // what it asks is found in it once it is drawn.
  const asking = children.filter((one) => one.asking);
  const [finds, setFinds] = useState<ChildAgent["showRequest"] | undefined>();
  useLayoutEffect(() => {
    if (finds === undefined) return;
    setFinds(undefined);
    finds.current?.();
  }, [finds]);
  const showWaiting = () => {
    const [first] = asking;
    if (transcript.requests.length > 0 || first === undefined)
      return showFirstRequest();
    const onView =
      subagents.placeOf(first.id) !== "inline" &&
      !subagents.column.folded.has(first.id);
    if (!onView) maximize(first.id);
    setFinds(first.showRequest);
  };
  useLayoutEffect(() => {
    if (inside === undefined) return;
    inside.current = () => {
      // DevHub's own question is the last thing in the transcript, and so is
      // one of a transcript still being read.
      if (latest.current.requests.length > 0) showFirstRequest();
      else jumpToLatest();
    };
    return () => {
      inside.current = undefined;
    };
  }, [inside, showFirstRequest, jumpToLatest]);

  const { stopTask } = actions;
  const rows = shownHere?.rows;
  // The side questions have a line while their pane is not on view.
  const asidesOnView = subagents.placeOf(ASIDES_PANE) !== "inline";
  const asides = useMemo(
    () => (asidesOnView ? undefined : asideRow(transcript.asides)),
    [asidesOnView, transcript.asides],
  );
  const background = useMemo(
    () => [
      ...transcript.backgroundTasks.map((task) => taskRow(task, stopTask)),
      ...(rows ?? []),
      ...(asides === undefined ? [] : [asides]),
    ],
    [transcript.backgroundTasks, stopTask, rows, asides],
  );

  /** Bring the side questions' pane on view: beside the conversation, or filling a narrow pane. */
  const { wide } = subagents;
  const { setOpen: openSide } = side;
  const showAsides = useCallback(() => {
    openSide(true);
    if (!wide) maximize(ASIDES_PANE);
  }, [openSide, wide, maximize]);
  const { askAside } = actions;
  const aside = useCallback(
    async (question: string | undefined) => {
      if (question !== undefined) await askAside(question);
      showAsides();
    },
    [askAside, showAsides],
  );

  // A background task's call, opened: a subagent fills the pane, in a narrow
  // pane and a wide one alike; any other call is opened where it is drawn.
  const openTask = useCallback(
    (call: EntryId) => {
      if (call === ASIDES_PANE) return showAsides();
      if (subagents.all.some((each) => each.id === call)) {
        maximize(call);
        return;
      }
      reveal({
        selector: `[data-entry-id="${CSS.escape(call)}"]`,
        within: [call],
        missing: `a background task names call ${call}, which is not drawn`,
        open: (entry) => {
          const fold = entry.querySelector<HTMLDetailsElement>(
            ":scope > .conversation-tool-entry > details.conversation-tool",
          );
          const summary = fold?.querySelector<HTMLElement>(":scope > summary");
          if (!fold || !summary) {
            throw new Error(
              `call ${entry.dataset.entryId} is not drawn as a tool call`,
            );
          }
          fold.open = true;
          return summary;
        },
      });
    },
    [subagents.all, maximize, reveal, showAsides],
  );

  const commands = useMemo(
    () => composerCommands(transcript.session.commands),
    [transcript.session.commands],
  );

  /** How many things wait for the person here: `showWaiting` goes to the first. */
  const waiting = transcript.requests.length + asking.length;
  /** A card of what waits is in view: the line that points at it has nothing to say. */
  const goToWaiting = useRef(showWaiting);
  goToWaiting.current = showWaiting;
  const secrets = useContext(CredentialQuestions)?.questions.length ?? 0;
  const waits = holdsKeys && waiting + secrets > 0;
  useLayoutEffect(
    () =>
      waits
        ? registerQuestion({
            element: () => surface.current,
            go: () => {
              goToWaiting.current();
            },
          })
        : undefined,
    [waits],
  );
  const waitingInView = useInView(surface, WAITING_CARDS, waiting > 0);

  const topLevel = tree.children.get(null) ?? NO_ENTRIES;
  // What DevHub holds is drawn in two places: a message on its way where it
  // will land, as one being sent, and those that wait at the very end.
  const { pending } = transcript;
  const [going, held] = useMemo(
    () => [
      pending.filter(isGoing).map((each) => ({
        ...each,
        origin: each.devhub?.origin ?? ("person" as const),
      })),
      pending.filter((each) => !isGoing(each)),
    ],
    [pending],
  );
  const sendingNow =
    going.length === 0 ? transcript.sending : [...transcript.sending, ...going];
  const nothingDrawn =
    topLevel.length === 0 &&
    sendingNow.length === 0 &&
    tree.unattached.length === 0;
  // What the conversation does not go on for, one at a time: its Agent's
  // failure, then its reading's. `null`: it does not, and why is still to come.
  const goesOn =
    notStarted === undefined ? accepting : notStarted.wait !== undefined;
  const trouble =
    !goesOn && stopped !== undefined ? (
      <AgentStopped
        stopped={stopped}
        // The composer takes words while the launch can be tried again, and
        // in another's conversation the keys are that one's.
        keysElsewhere={accepting || inside !== undefined}
      />
    ) : unread !== undefined && notStarted === undefined ? (
      <UnreadConversation {...unread} />
    ) : goesOn ? undefined : null;
  // Its Agent's start, then its past being read: one thing at a time.
  const awaited =
    notStarted !== undefined
      ? notStarted.wait
      : trouble === undefined && isRestoring(transcript, partial)
        ? READING_CONVERSATION
        : undefined;
  // A new Agent's conversation is empty before anything has read it, and is
  // drawn with its page: until it has been read once.
  const [blank, setBlank] = useState(notStarted?.blank === true);
  if (blank && awaited === undefined) setBlank(false);
  return (
    <ConversationActionsProvider value={actions}>
      <FocusComposerProvider value={focusComposer}>
        <RequestHandoverProvider value={handover}>
          <RewindMessageProvider value={rewindMessage}>
            <AnswerCopiesProvider value={answerCopies}>
              <GoOnProvider value={goOn}>
                <AgentCwdProvider value={transcript.session.cwd}>
                  <SkillWordsProvider commands={commands}>
                    <PathLinksProvider value={pathLinks}>
                      <IssuePlaceProvider value={issues}>
                        <IssueHistoryProvider value={issueHistory}>
                          <EntryTreeContext.Provider value={treeStore}>
                            <SubagentLayoutProvider value={subagents}>
                              <section
                                ref={surface}
                                className="conversation-surface"
                                aria-label={label}
                                hidden={hidden}
                                onPointerDownCapture={() => {
                                  pointed.current = true;
                                }}
                                onKeyDownCapture={(event) => {
                                  pointed.current = false;
                                  if (event.target === composer.current)
                                    heldKey(
                                      event,
                                      hold,
                                      focusComposer,
                                      handover,
                                    );
                                }}
                              >
                                <div className="conversation-views">
                                  <div className="conversation-main">
                                    <Lingers>
                                      {find.finding ? (
                                        <FindBar
                                          ref={find.bar}
                                          start={startFind}
                                          scope={findScope}
                                          revision={transcript}
                                          onClose={find.close}
                                        />
                                      ) : null}
                                    </Lingers>
                                    <div
                                      className="conversation-body"
                                      data-view="conversation"
                                      hidden={maximized !== undefined}
                                    >
                                      <div
                                        className="conversation-scroll"
                                        ref={scroller}
                                      >
                                        {/* A past still being read is not an
                                    empty conversation: it is waited for,
                                    here until some of it is drawn, then at
                                    the transcript's end (`ActivityLine`). */}
                                        {!nothingDrawn ? null : awaited !==
                                            undefined && !blank ? (
                                          <Waiting
                                            key={awaited}
                                            label={awaited}
                                          />
                                        ) : trouble !== undefined ? (
                                          trouble
                                        ) : (
                                          <EmptyTranscript
                                            awaited={notStarted?.wait}
                                          />
                                        )}
                                        {/* Clips what a follow's glide moves past
                                    the end (`followGlide.ts`). */}
                                        <div className="conversation-follow">
                                          <div
                                            className="conversation-transcript conversation-selectable"
                                            onContextMenu={selectionMenu}
                                            ref={content}
                                          >
                                            <ChunkedEntries
                                              entries={topLevel}
                                              read={
                                                awaited === undefined &&
                                                unread === undefined
                                              }
                                              hidden={
                                                hidden ||
                                                maximized !== undefined
                                              }
                                              openAt={opensAt}
                                            />
                                            {sendingNow.map((message) => (
                                              <SendingView
                                                key={message.id}
                                                message={message}
                                              />
                                            ))}
                                            {transcript.compacting ? (
                                              <CompactingView />
                                            ) : null}
                                            {tree.unattached.map((request) => (
                                              <div
                                                className="conversation-entry"
                                                data-kind="request"
                                                data-entry-id={`request:${request.id}`}
                                                key={request.id}
                                              >
                                                <RequestCard
                                                  request={request}
                                                />
                                              </div>
                                            ))}
                                            {/* DevHub's own questions about a
                                        secret, after the Agent's. */}
                                            <CredentialQuestionList />
                                            {!nothingDrawn &&
                                            trouble !== undefined &&
                                            trouble !== null ? (
                                              trouble
                                            ) : (
                                              <ActivityLine
                                                transcript={transcript}
                                                partial={partial}
                                                awaited={
                                                  nothingDrawn
                                                    ? undefined
                                                    : awaited
                                                }
                                              />
                                            )}
                                            <QueuedMessages
                                              pending={held}
                                              state={transcript.state}
                                              unasked={transcript.unasked}
                                              afterFailure={
                                                lastEnd(transcript)?.outcome ===
                                                "failed"
                                              }
                                              reportEdit={reportEdit}
                                              flushDraft={flushDraft}
                                            />
                                          </div>
                                        </div>
                                      </div>
                                      {following ? null : (
                                        <button
                                          type="button"
                                          className="mac-button conversation-latest"
                                          data-size="small"
                                          onClick={jumpToLatest}
                                        >
                                          <ArrowDownIcon />
                                          {unseen ? "新しい出力" : "最新"}
                                        </button>
                                      )}
                                    </div>
                                    {maximized !== undefined ? (
                                      <SubagentPane
                                        key={maximized.id}
                                        entry={maximized}
                                        place="maximized"
                                        hidden={hidden}
                                        tree={tree}
                                      />
                                    ) : null}
                                    {/* The composer and what stands on it. */}
                                    <div
                                      className="conversation-dock"
                                      ref={keptClear}
                                    >
                                      {instead ?? null}
                                      {inside !== undefined &&
                                      background.length > 0 ? (
                                        <ComposerFooter
                                          rows={background}
                                          openTask={openTask}
                                          readout={null}
                                        />
                                      ) : null}
                                      {instead === undefined &&
                                      waiting > 0 &&
                                      !waitingInView ? (
                                        <button
                                          type="button"
                                          className="mac-button conversation-waiting"
                                          data-size="small"
                                          onClick={showWaiting}
                                        >
                                          <span
                                            className="conversation-waiting-mark"
                                            aria-hidden="true"
                                          />
                                          {waitingSentence(waiting)}
                                          <ArrowUpIcon />
                                        </button>
                                      ) : null}
                                      {instead === undefined ? (
                                        <div
                                          className="conversation-asking"
                                          hidden={setAside}
                                        >
                                          <div className="conversation-standings">
                                            <StandingBar
                                              transcript={transcript}
                                            />
                                          </div>
                                          <Composer
                                            state={transcript.state}
                                            session={transcript.session}
                                            pending={transcript.pending}
                                            asked={transcript.asked}
                                            askSession={askSession}
                                            notDone={
                                              refusal?.state ===
                                              transcript.state
                                                ? refusal.words
                                                : undefined
                                            }
                                            background={background}
                                            usage={transcript.usage}
                                            history={history}
                                            openTask={openTask}
                                            inputRef={composer}
                                            pickers={pickers}
                                            openSetting={openSetting}
                                            restored={restored}
                                            savedDraft={savedDraft}
                                            edits={edits}
                                            draftFlush={draftFlush}
                                            writing={writing}
                                            composerSend={composerSend}
                                            composerInsert={composerInsert}
                                            composerSay={composerSay}
                                            aside={aside}
                                            launchFailed={
                                              notStarted !== undefined &&
                                              notStarted.wait === undefined
                                            }
                                            onSend={jumpToLatest}
                                          />
                                        </div>
                                      ) : null}
                                    </div>
                                  </div>
                                  <SubagentColumn tree={tree} hidden={hidden} />
                                </div>
                              </section>
                            </SubagentLayoutProvider>
                          </EntryTreeContext.Provider>
                        </IssueHistoryProvider>
                      </IssuePlaceProvider>
                    </PathLinksProvider>
                  </SkillWordsProvider>
                </AgentCwdProvider>
              </GoOnProvider>
            </AnswerCopiesProvider>
          </RewindMessageProvider>
        </RequestHandoverProvider>
      </FocusComposerProvider>
    </ConversationActionsProvider>
  );
}
