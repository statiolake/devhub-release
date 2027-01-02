/**
 * A GUI Agent's conversation, drawn: the Agents page's counterpart of
 * `TerminalSurface`. It draws a `Transcript` and nothing else: where that comes
 * from is the page's wiring, which is also what lets a test hand it a fixture.
 *
 * The whole transcript is in the document, always
 * (`docs/decisions/long-conversations.md`): the find bar, a drag selection and
 * a copy reach every word of it, and the scroll is the browser's own.
 */

import { CLIPBOARD_WORDS } from "../../model/clipboardWords";
import type { Unread } from "../useReading";
import { cameTooEarly } from "../window/byItself";
import { roomBelow } from "../scrollRoom";
import { isNowhere, isWithin } from "../window/focusAt";
import { ownBox } from "../cssZoom";
import { BackToEnd } from "../components/BackToEnd";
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
  endedFailed,
} from "../../model/conversationReadings";
import {
  type EntryId,
  type SettingName,
  type Transcript,
  type UserEntry,
  turnOf,
  isGoing,
  originOf,
} from "../../model/conversation";
import { isImeComposing } from "../../model/ime";
import { interrupts } from "../../model/keyPress";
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
import { isOf } from "./chunkElements";
import { openLinkMenu } from "./linkMenu";
import { EntryTreeContext, useEntryTreeStore } from "./EntryView";
import { CompactingView } from "./TranscriptLines";
import { SendingView } from "./UserView";
import { ChunkedEntries } from "./entryChunks";
import { FindBar } from "../find/FindBar";
import { useFind } from "../find/useFind";
import { DocumentFind } from "./documentFind";
import { entryTree, NO_ENTRIES, sameIds, type EntryTree } from "./entryTree";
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
import { ArrowUpIcon } from "./icons";
import { submitKeys } from "../../editor/page/personKeymap";
import { perfProbe } from "../perfProbe";
import {
  arrivingKeyboard,
  mayTakeFocus,
  raisesKeyboard,
} from "../window/keyboard";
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
  isSide,
} from "./subagentLayout";
import { composerCommands } from "../../model/composerLine";
import { Refusal } from "../../model/refusal";
import { NO_SIDE_OPEN } from "../../model/sideConversation";
import { ASIDES_PANE, asideRow, useSidePane } from "./SideQuestions";
import { ComposerFooter, taskRow, type BackgroundRow } from "./BackgroundTasks";
import { useReveal } from "./useReveal";
import "./conversation.css";
import { displayKeys } from "../../model/keyNotation";
import { keptClear } from "../toasts/clearPlaces";
import { isLeaving } from "../components/shell/leavesBy";
import { byFinger } from "../coarsePointer";
import { agentStatusWord } from "../../model/agentStatus";
import { TranscriptContent } from "./FollowedTranscript";

export function waitingSentence(count: number): string {
  return `${agentStatusWord("waiting")}のリクエスト ${count} 件`;
}

export interface NotStarted {
  /** What its launch waits for (`launchWait`); absent: it failed. */
  readonly wait?: string;
  /** Its conversation is known to be empty (`AgentLaunch`). */
  readonly blank?: true | undefined;
}

/** What stands where the conversation was waited for when it did not come. */
export function UnreadConversation({ unread }: { readonly unread: Unread }) {
  return <UnreadPlace what="会話" reading={unread} />;
}

/**
 * What its Agent's start waits for (`awaited`) is said under it, in a line kept
 * for it.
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
 * Whether what `card` can be answered with is on view. A view that follows its
 * end is on it, which one drawn just now is not put at until its size is told
 * (`useFollowScroll`).
 */
function answersOnView(card: HTMLElement): boolean {
  if (card.closest(".conversation-body[hidden], details:not([open])") !== null)
    return false;
  const clip = card.closest(WAITING_CARDS.clip);
  if (clip === null) return true;
  const view = ownBox(clip);
  const toEnd = clip.hasAttribute("data-following") ? roomBelow(clip) : 0;
  const answers = ownBox(
    card.querySelector(".conversation-request-choices") ?? card,
  );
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
   * What is waited for stands where its conversation will be, and what is typed
   * is held for it.
   */
  readonly notStarted?: NotStarted | undefined;
  /** The same object while it says the same. */
  readonly shownHere?: ShownHere | undefined;
  /**
   * What stands where the composer would: the Agent has ended (`ended.tsx`),
   * or it is shown in another's conversation, which has the composer
   * (`inside`).
   */
  readonly instead?: ReactNode;
  /**
   * It could not be read, or no longer is: said where its wait was, in the
   * middle or at the end of what is drawn. Nothing while `notStarted` says why
   * there is none.
   */
  readonly unread?: Unread | undefined;
  readonly partial?: boolean;
  /**
   * Why the Agent does not go on, said where `unread` is. The same object while
   * it says the same.
   */
  readonly stopped?: Stopped | undefined;
  /**
   * It is drawn in a subagent's place in another conversation
   * (`SubagentPane`): that one has the pane's keys and says what waits here,
   * and this is filled with what brings it into view.
   */
  readonly inside?: RefObject<(() => void) | undefined>;
  /** The same object while it says the same. */
  readonly issues: IssuePlace;
  /**
   * What main kept (`ConversationAttachment.draft`); `undefined` until main has
   * said.
   */
  readonly savedDraft: string | undefined;
  /** Parked in the pool: mounted, not shown. */
  readonly hidden: boolean;
  /** The Agent's name, for the screen reader. */
  readonly label: string;
  readonly composerSend?: RefObject<ComposerSend>;
  readonly kept?: string;
  readonly cameBack?: CameBack | undefined;
}) {
  const previousTree = useRef<EntryTree | undefined>(undefined);
  const tree = useMemo(() => {
    const next = entryTree(transcript, previousTree.current);
    previousTree.current = next;
    return next;
  }, [transcript]);
  const issueHistory = useIssueHistory(transcript.entries, issues);
  const treeStore = useEntryTreeStore(tree);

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
  const composerInsert = useRef<(words: string) => void>(() => undefined);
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
    over: !composed,
    quote: composed ? quoteHere : undefined,
  });
  const others = useMemo(
    () => (side.pane === undefined ? children : [...children, side.pane]),
    [children, side.pane],
  );
  const subagents = useSubagentLayout(transcript, others, surface);
  const { maximized } = subagents;
  /** The transcript is out of sight: its pane is, or one part fills it. */
  const covered = hidden || maximized !== undefined;
  // The side conversation has a field of its own: two would be mistaken.
  const setAside = maximized !== undefined && isSide(maximized);

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const arrivals = useFreshEntries(content, transcript);
  const { following, unseen, jumpToLatest, opensAt } = useFollowScroll({
    scroller,
    content,
    // Set aside while a subagent fills the pane: held where it was, as a
    // parked surface is.
    hidden: covered,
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
  const arrivedAt = useRef(Number.NEGATIVE_INFINITY);
  /**
   * Where the person who arrives here has the keyboard (`docs/agent-gui.md`,
   * "Arriving at an Agent that waits"). `at` is where it would be otherwise: a
   * card they left the keyboard in keeps its place.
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
      ].filter((card) => isOf(surface.current, card) && answersOnView(card));
      const card = cards.find((one) => one.contains(at)) ?? cards[0];
      if (card === undefined) return input;
      arrivedAt.current = performance.now();
      return card.contains(at) ? (at as HTMLElement) : cardHome(card);
    },
    [field],
  );
  // Placed here from another pane, the keyboard lands on what had it last, or
  // on the composer (`window/keyboard.ts`): from there it goes where the person
  // who arrives has it.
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
      early: () => cameTooEarly(arrivedAt.current),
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

  const [restored, setRestored] = useState<CameBack | undefined>(undefined);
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
      if (byFinger(nativeEvent)) return;
      event.preventDefault();
      openLinkMenu(
        [{ id: "copy", label: CLIPBOARD_WORDS.copy, run: copySelected }],
        { x: event.clientX, y: event.clientY },
        actions,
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
  const read =
    unread === undefined &&
    notStarted === undefined &&
    transcript.state.kind === "ready" &&
    !isRestoring(transcript, partial);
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
              maximized.kind === "aside" || isSide(maximized)
                ? `${maximized.spawns.label}を検索中`
                : `サブエージェント ${maximized.spawns.label} を検索中`,
          },
    [maximized],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeComposing(event)) return;
    if (!running) return;
    if (!isLeaving(event) && !interrupts(event)) return;
    event.preventDefault();
    if (event.repeat) return;
    askSession(actions.interrupt());
  };
  // The pane's keys, taken from the document: the keyboard may be nowhere, on
  // the page's body, where a click on the transcript's words leaves it.
  const paneKeys = useRef(onKeyDown);
  paneKeys.current = onKeyDown;
  useEffect(() => {
    if (!holdsKeys) return;
    const keyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (isWithin(surface.current, target) || isNowhere(target))
        paneKeys.current(event);
    };
    document.addEventListener("keydown", keyDown);
    return () => document.removeEventListener("keydown", keyDown);
  }, [holdsKeys]);

  const { maximize } = subagents;
  useLayoutEffect(() => {
    comeBack.current = () => {
      maximize(undefined);
    };
  }, [maximize]);
  const reveal = useReveal(surface, latest, maximize);

  const showFirstRequest = useCallback(
    () =>
      reveal({
        selector: WAITING_CARDS.selector,
        open: cardHome,
        within: latest.current.requests.flatMap((request) =>
          request.entryId === undefined ? [] : [request.entryId],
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

  const { wide, setBeside } = subagents;
  const { setOpen: openSide } = side;
  const showAsides = useCallback(() => {
    openSide(true);
    if (!wide) maximize(ASIDES_PANE);
  }, [openSide, wide, maximize]);
  const sideOpen = children.find(isSide)?.id;
  /** `/btw` was sent: its conversation is shown once it is there. */
  const [toSide, setToSide] = useState(false);
  useLayoutEffect(() => {
    if (!toSide || sideOpen === undefined) return;
    setToSide(false);
    if (wide) setBeside(sideOpen, true);
    else maximize(sideOpen);
  }, [toSide, sideOpen, wide, setBeside, maximize]);
  const { saySide } = actions;
  const aside = useCallback(
    async (words: string | undefined) => {
      if (words === undefined && sideOpen === undefined)
        throw new Refusal(NO_SIDE_OPEN);
      setToSide(true);
      if (words === undefined) return;
      try {
        await saySide(words);
      } catch (error) {
        setToSide(false);
        throw error;
      }
    },
    [saySide, sideOpen],
  );

  const openTask = useCallback(
    (callId: EntryId) => {
      if (callId === ASIDES_PANE) return showAsides();
      if (subagents.all.some((each) => each.id === callId)) {
        maximize(callId);
        return;
      }
      reveal({
        selector: `[data-entry-id="${CSS.escape(callId)}"]`,
        within: [callId],
        missing: `a background task names call ${callId}, which is not drawn`,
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

  const waiting = transcript.requests.length + asking.length;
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
        origin: originOf(each),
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
  const launchFailed =
    notStarted !== undefined && notStarted.wait === undefined;
  const goesOn = notStarted === undefined ? accepting : !launchFailed;
  const trouble =
    !goesOn && stopped !== undefined ? (
      <AgentStopped
        stopped={stopped}
        // The composer takes words while the launch can be tried again, and
        // in another's conversation the keys are that one's.
        keysElsewhere={accepting || inside !== undefined}
      />
    ) : unread !== undefined && notStarted === undefined ? (
      <UnreadConversation unread={unread} />
    ) : goesOn ? undefined : null;
  // Its Agent's start, then its past being read: one thing at a time.
  const awaited =
    notStarted !== undefined
      ? notStarted.wait
      : trouble === undefined && isRestoring(transcript, partial)
        ? READING_CONVERSATION
        : undefined;
  // Drawn with its page until it has been read once (`docs/motion.md`,
  // "Reserved space for late content").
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
                                        <TranscriptContent
                                          onContextMenu={selectionMenu}
                                          ref={content}
                                        >
                                          <ChunkedEntries
                                            entries={topLevel}
                                            read={
                                              awaited === undefined &&
                                              unread === undefined
                                            }
                                            hidden={covered}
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
                                              <RequestCard request={request} />
                                            </div>
                                          ))}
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
                                            withheld={transcript.withheld}
                                            afterFailure={endedFailed(
                                              transcript,
                                            )}
                                            reportEdit={reportEdit}
                                            flushDraft={flushDraft}
                                          />
                                        </TranscriptContent>
                                      </div>
                                      {following ? null : (
                                        <BackToEnd
                                          unseen={unseen}
                                          onPress={jumpToLatest}
                                        />
                                      )}
                                    </div>
                                    {maximized !== undefined ? (
                                      <SubagentPane
                                        key={maximized.id}
                                        entry={maximized}
                                        place="maximized"
                                        quote={composed ? quoteHere : undefined}
                                        hidden={hidden}
                                        tree={tree}
                                      />
                                    ) : null}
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
                                            className="mac-dot mac-breathes conversation-waiting-mark"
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
                                            launchFailed={launchFailed}
                                            onSend={jumpToLatest}
                                          />
                                        </div>
                                      ) : null}
                                    </div>
                                  </div>
                                  <SubagentColumn
                                    tree={tree}
                                    hidden={hidden}
                                    quote={composed ? quoteHere : undefined}
                                  />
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
