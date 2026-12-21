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
 * pixel. See `conversation.css`. The top-level entries are drawn in chunks
 * (`entryChunks.tsx`), so what an entry added costs does not grow with the
 * transcript.
 *
 * Around the transcript: the header (usage, the way out to a terminal) above
 * it, and below it a line naming the requests still waiting and the composer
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

import { startupMark } from "../startupMarks";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  rewindTargets,
  type EntryId,
  type Transcript,
  type UserEntry,
} from "../../model/conversation";
import { isImeComposing } from "../accessibility/ime";
import { GoalBar } from "./GoalBar";
import { Composer, inputRefusal, type ComposerSend } from "./Composer";
import { inputHistory } from "./commandCompletion";
import { SkillWordsProvider } from "./skillTokens";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
  RewindMessageProvider,
  FocusComposerProvider,
  RequestHandoverProvider,
  type RequestHandover,
  type ConversationActions,
  type SettingName,
} from "./ConversationContext";
import {
  CompactingView,
  EntryTreeContext,
  useEntryTreeStore,
  SendingView,
} from "./EntryView";
import { ChunkedEntries } from "./entryChunks";
import { FindBar, type FindBarHandle } from "./FindBar";
import { entryTree, NO_ENTRIES, type EntryTree } from "./entryTree";
import { markScrollIntent, useFollowScroll } from "./followScroll";
import { ActivityLine } from "./ActivityLine";
import { isRestoring } from "./activity";
import { useFreshEntries, useNoReplayOnShow } from "./freshEntries";
import { IssueHistoryProvider, useIssueHistory } from "./issueHistory";
import { IssuePlaceProvider, type IssuePlace } from "./issueLinks";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import {
  QueuedMessages,
  usePendingEdits,
  useSendInFlight,
} from "./QueuedMessages";
import { ArrowDownIcon, ArrowUpIcon } from "./icons";
import { submitKeys } from "../../editor/page/personKeymap";
import { perfProbe } from "../perfProbe";
import { RequestCard } from "./RequestCard";
import type { SettingPickerHandle } from "./SettingPickers";
import {
  SubagentColumn,
  SubagentLayoutProvider,
  SubagentPane,
  useSubagentLayout,
} from "./SubagentPanes";
import "./conversation.css";
import { displayKeys } from "../../model/keyNotation";

export function waitingSentence(count: number): string {
  return count === 1
    ? "回答待ちのリクエスト 1 件"
    : `回答待ちのリクエスト ${count} 件`;
}

/** What the transcript's place shows before anything has been said. */
function EmptyTranscript() {
  return (
    <div className="mac-empty conversation-empty">
      <span className="mac-empty-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M4.5 5.5h15v10h-8l-4 3.5v-3.5h-3z" />
        </svg>
      </span>
      <p className="mac-empty-title">エージェントに何をさせますか？</p>
      <p className="mac-empty-message">
        {submitKeys()} で送信、{displayKeys("↩")} で改行、/
        でエージェントのコマンドを一覧。
      </p>
    </div>
  );
}

/**
 * Something to bring into view in the pane: the first element `selector`
 * finds, which must be drawn (`missing` says what broke if it is not). `open`
 * opens what of its own it has folded and says what takes the keyboard; by
 * default the element itself.
 */
interface Reveal {
  readonly selector: string;
  readonly missing: string;
  readonly open?: (found: HTMLElement) => HTMLElement;
}

const NO_TARGETS: ReadonlySet<EntryId> = new Set();

export function ConversationSurface({
  transcript,
  actions,
  hidden,
  label,
  savedDraft,
  issues,
  ended,
  composerSend,
  kept,
}: {
  readonly transcript: Transcript;
  readonly actions: ConversationActions;
  /**
   * The Agent has ended: its transcript is read from its stored session,
   * and this stands where the composer would (`EndedConversation`).
   */
  readonly ended?: ReactNode;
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
  const running =
    transcript.state.phase === "ready" && transcript.state.turn === "running";
  useEffect(() => {
    if (!running) pathLinks.askAgainAbsent();
  }, [pathLinks, running]);

  const surface = useRef<HTMLElement>(null);
  const subagents = useSubagentLayout(transcript, surface);
  const { maximized } = subagents;

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // First: what arrived in a draw is known before following the end reads it.
  const arrivals = useFreshEntries(content, transcript);
  const { following, unseen, jumpToLatest } = useFollowScroll({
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

  const composer = useRef<HTMLTextAreaElement>(null);
  const model = useRef<SettingPickerHandle>(null);
  const effort = useRef<SettingPickerHandle>(null);
  const mode = useRef<SettingPickerHandle>(null);
  const pickers = useMemo(() => ({ model, effort, mode }), []);

  // The queued messages being changed are part of the composer's draft.
  const { edits, reportEdit } = usePendingEdits();
  const draftFlush = useRef<() => void>(() => undefined);
  const flushDraft = useCallback(() => draftFlush.current(), []);
  const sending = useSendInFlight();

  const focusComposer = useCallback(() => {
    composer.current?.focus();
  }, []);
  const handover = useRef<RequestHandover>({
    surface: () => surface.current,
    pending: false,
  }).current;

  // A rewound message's words go back to the composer, each rewind once.
  const [restored, setRestored] = useState<UserEntry | undefined>(undefined);
  // The same set while it holds the same messages: it is in a context every
  // message of the transcript is under, and a new one each frame had React
  // look through all of them for its readers.
  const previousTargets = useRef<ReadonlySet<EntryId>>(NO_TARGETS);
  const targets = useMemo(() => {
    const next = rewindTargets(transcript);
    const before = previousTargets.current;
    if (next.size === before.size && [...next].every((id) => before.has(id)))
      return before;
    previousTargets.current = next;
    return next;
  }, [transcript]);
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
  // keyboard goes there the moment it can.
  const accepting = inputRefusal(transcript.state) === undefined;
  useLayoutEffect(() => {
    if (!hidden && accepting) focusComposer();
  }, [hidden, accepting, focusComposer]);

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

  // Cmd+F: the find bar, searching what is shown. Closing it gives the
  // keyboard back to where it was when it opened.
  const [finding, setFinding] = useState(false);
  const findBar = useRef<FindBarHandle>(null);
  const focusBeforeFind = useRef<HTMLElement | null>(null);
  const closeFind = useCallback(() => {
    setFinding(false);
    const before = focusBeforeFind.current;
    focusBeforeFind.current = null;
    if (before?.isConnected) before.focus();
    else focusComposer();
  }, [focusComposer]);
  const findRoot = useCallback(
    () =>
      maximized === undefined
        ? content.current
        : (surface.current?.querySelector<HTMLElement>(
            `[data-view="${CSS.escape(maximized.id)}"] .conversation-transcript`,
          ) ?? null),
    [maximized],
  );
  const findScope = useMemo(
    () =>
      maximized === undefined
        ? { key: "conversation", name: "会話を検索中" }
        : {
            key: maximized.id,
            name: `サブエージェント ${maximized.spawns.label} を検索中`,
          },
    [maximized],
  );
  /** The find bar's keys; whether this one was one of them. */
  const findKey = (event: KeyboardEvent): boolean => {
    const onlyCommandOrShift = !event.altKey && !event.ctrlKey;
    if (
      event.metaKey &&
      !event.shiftKey &&
      onlyCommandOrShift &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      if (finding) findBar.current?.focus();
      else {
        focusBeforeFind.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        setFinding(true);
      }
      return true;
    }
    if (finding && event.key === "F3" && !event.metaKey && onlyCommandOrShift) {
      event.preventDefault();
      findBar.current?.step(event.shiftKey ? -1 : 1);
      return true;
    }
    return false;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeComposing(event)) return;
    if (findKey(event) || !running) return;
    const stop =
      (event.key === "Escape" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey) ||
      (event.key === "c" && event.ctrlKey && !event.metaKey && !event.altKey);
    if (!stop) return;
    event.preventDefault();
    void actions.interrupt().catch(actions.reportFailure);
  };
  // The pane's keys are the shown pane's wherever the keyboard is in it —
  // and also when it is nowhere: a click on the transcript's words, which
  // take no focus, leaves it on the page's body, outside the pane.
  const paneKeys = useRef(onKeyDown);
  paneKeys.current = onKeyDown;
  useEffect(() => {
    if (hidden) return;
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
  }, [hidden]);

  // Something drawn in the conversation while a subagent fills the pane is
  // shown by switching back first; it is then found once it is drawn.
  const [revealing, setRevealing] = useState<Reveal | undefined>(undefined);
  const { maximize } = subagents;
  const reveal = useCallback(
    (wanted: Reveal) => {
      const found = surface.current?.querySelector<HTMLElement>(
        wanted.selector,
      );
      if (!found) throw new Error(wanted.missing);
      if (found.closest(".conversation-body[hidden]")) {
        maximize(undefined);
        setRevealing(wanted);
        return;
      }
      // Inside a subagent the person folded it is still the thing asked
      // for: every fold around it opens, which the subagent records as the
      // person's own choice.
      for (
        let fold = found.parentElement?.closest("details");
        fold;
        fold = fold.parentElement?.closest("details")
      ) {
        fold.open = true;
      }
      const focused = wanted.open?.(found) ?? found;
      const view = found.closest(".conversation-scroll");
      if (view) markScrollIntent(view);
      found.scrollIntoView({ block: "center" });
      focused.focus();
    },
    [maximize],
  );

  useLayoutEffect(() => {
    if (revealing === undefined) return;
    setRevealing(undefined);
    reveal(revealing);
  }, [revealing, reveal]);

  const showFirstRequest = useCallback(
    () =>
      reveal({
        selector: ".conversation-request",
        missing:
          "requests are waiting, but no request card is drawn for any of them",
      }),
    [reveal],
  );

  // A background task's call, opened: a subagent fills the pane, in a narrow
  // pane and a wide one alike; any other call is opened where it is drawn.
  const openTask = useCallback(
    (call: EntryId) => {
      if (subagents.all.some((each) => each.id === call)) {
        maximize(call);
        return;
      }
      reveal({
        selector: `[data-entry-id="${CSS.escape(call)}"]`,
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
    [subagents.all, maximize, reveal],
  );

  const topLevel = tree.children.get(null) ?? NO_ENTRIES;
  return (
    <ConversationActionsProvider value={actions}>
      <FocusComposerProvider value={focusComposer}>
        <RequestHandoverProvider value={handover}>
          <RewindMessageProvider value={rewindMessage}>
            <AgentCwdProvider value={transcript.session.cwd}>
              <SkillWordsProvider commands={transcript.session.commands}>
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
                          >
                            <div className="conversation-views">
                              <div className="conversation-main">
                                {finding ? (
                                  <FindBar
                                    ref={findBar}
                                    root={findRoot}
                                    scope={findScope}
                                    revision={transcript}
                                    onClose={closeFind}
                                  />
                                ) : null}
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
                                    empty conversation: the activity line
                                    says it is being read. */}
                                    {topLevel.length === 0 &&
                                    transcript.sending.length === 0 &&
                                    tree.unattached.length === 0 &&
                                    !isRestoring(transcript) ? (
                                      <EmptyTranscript />
                                    ) : null}
                                    {/* Clips what a follow's glide moves past
                                    the end (`followGlide.ts`). */}
                                    <div className="conversation-follow">
                                      <div
                                        className="conversation-transcript conversation-selectable"
                                        ref={content}
                                      >
                                        <ChunkedEntries entries={topLevel} />
                                        {transcript.sending.map((message) => (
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
                                        <ActivityLine transcript={transcript} />
                                        <QueuedMessages
                                          pending={transcript.pending}
                                          state={transcript.state}
                                          reportEdit={reportEdit}
                                          flushDraft={flushDraft}
                                          sending={sending}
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
                                    tree={tree}
                                  />
                                ) : null}
                                {/* The composer and what stands on it, floating
                                over the transcript's last lines. */}
                                <div className="conversation-dock">
                                  {ended ?? null}
                                  {ended === undefined &&
                                  transcript.requests.length > 0 ? (
                                    <button
                                      type="button"
                                      className="mac-button conversation-waiting"
                                      data-size="small"
                                      onClick={showFirstRequest}
                                    >
                                      <span
                                        className="conversation-waiting-mark"
                                        aria-hidden="true"
                                      />
                                      {waitingSentence(
                                        transcript.requests.length,
                                      )}
                                      <ArrowUpIcon />
                                    </button>
                                  ) : null}
                                  {ended === undefined ? (
                                    <GoalBar
                                      goal={transcript.goal}
                                      controls={transcript.session.goals}
                                    />
                                  ) : null}
                                  {ended === undefined ? (
                                    <Composer
                                      state={transcript.state}
                                      session={transcript.session}
                                      pending={transcript.pending}
                                      backgroundTasks={
                                        transcript.backgroundTasks
                                      }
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
                                      composerSend={composerSend}
                                      sending={sending}
                                      onSend={jumpToLatest}
                                    />
                                  ) : null}
                                </div>
                              </div>
                              <SubagentColumn tree={tree} />
                            </div>
                          </section>
                        </SubagentLayoutProvider>
                      </EntryTreeContext.Provider>
                    </IssueHistoryProvider>
                  </IssuePlaceProvider>
                </PathLinksProvider>
              </SkillWordsProvider>
            </AgentCwdProvider>
          </RewindMessageProvider>
        </RequestHandoverProvider>
      </FocusComposerProvider>
    </ConversationActionsProvider>
  );
}
