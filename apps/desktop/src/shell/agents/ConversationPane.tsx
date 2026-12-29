/**
 * A GUI Agent's pane: its conversation, attached and drawn.
 *
 * The counterpart of `TerminalSurface`'s attachment. It asks main for the
 * conversation once, folds every event after it with the same fold main
 * folded them with (`TranscriptFold`), and hands the result to
 * `ConversationSurface`, which draws and does nothing else. The calls the
 * surface makes go to the bridge, already bound to this one Agent, and a call
 * that fails goes to the page's root like every other failure on the page. A
 * conversation that cannot be attached is said in its own place, with what
 * attaches it again.
 */

import { RESUME_SESSION_LABEL } from "../../model/noticeWords";
import { repositoryOf } from "../../model/workspaceRepository";
import type { AgentId, WorkspaceId } from "../../model/ids";
import type { CredentialAnswer } from "../../ipc/secretQuestions";
import { STOPPED_WORD } from "../../model/stoppedAgent";
import { useStatusItems } from "../statusBar/registry";
import { usePageNotices } from "../pageNotices/registry";
import {
  apiAskNotice,
  apiBillingNotice,
  limitResumeNotice,
} from "./conversationNotices";
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AgentWire } from "../../ipc/appShell";
import type { AgentFailureNotice } from "../../model/agentFailureNotice";
import type { Stopped } from "../components/shell/AgentStopped";
import {
  DIRECT_TALK_MODE,
  DIRECT_TALK_STATE,
  HOLDS_THE_REST,
} from "../../model/directTalk";
import { ComposerFooterExtra } from "../conversation/BackgroundTasks";
import { CredentialQuestions } from "../conversation/CredentialQuestionCard";
import { StatusMark } from "../components/StatusMark";
import {
  ConversationSurface,
  type NotStarted,
  type Unread,
} from "../conversation/ConversationSurface";
import type { CameBack, ComposerSend } from "../conversation/Composer";
import { SourceClock } from "../conversation/sourceClock";
import { isRestoring } from "../conversation/activity";
import { EndedBar, endedActions } from "../conversation/ended";
import { endedTranscript } from "../../model/transcriptFold";
import { issuePlaceOf } from "../conversation/issueLinks";
import { McpPanel, type McpPanelActions } from "../conversation/McpPanel";
import {
  SessionPicker,
  type SessionSource,
} from "../components/shell/SessionPicker";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { useSettingsRevision } from "../model/settingsRevision";
import { agentCalls } from "./agentCalls";
import { useShownHere, type ShownAgent, type ShownWork } from "./childAgents";
import { SubagentMessageBox } from "../conversation/SubagentMessage";
import { useConversation } from "./useConversation";

/**
 * The conversation's switch for direct talk (`setAgentDirect`), in the
 * window's status bar and the phone's status sheet: its name, and what it
 * does on and off.
 */
const DIRECT_TALK_ON_TITLE = `${DIRECT_TALK_MODE}: ${HOLDS_THE_REST}。オフにすると、入力欄の文があればそれを先に送り、保留していた指示を送る。`;
const DIRECT_TALK_OFF_TITLE = `${DIRECT_TALK_MODE}: 直接入力すると自動でオンになり、Orchestrator からの指示を保留する。`;

/**
 * Direct talk said where the person types: under the composer, the one
 * status mark in the accent. The switch
 * itself stays the status bar's.
 */
const DIRECT_TALK_LINE = (
  <div className="conversation-footer-row conversation-direct">
    <StatusMark
      status="direct"
      word={`${DIRECT_TALK_STATE}: ${HOLDS_THE_REST}`}
      worded
    />
  </div>
);

export function ConversationPane({
  agentId,
  workspaceId,
  label,
  cli,
  hidden,
  ownsNotices,
  apiBilling,
  apiAsk,
  credentialQuestions,
  filesHere = false,
  notStarted,
  failure,
  shown,
  inside,
  ended = false,
}: {
  readonly agentId: AgentId;
  /** The Agent's Workspace: whose GitHub repository a bare `#12` is in. */
  readonly workspaceId: WorkspaceId;
  readonly label: string;
  /** The CLI's name, for what `/resume` says about its sessions. */
  readonly cli: string;
  readonly hidden: boolean;
  /**
   * Its pane is this Agent's page (`AgentPane`'s `page`), in view or not:
   * it declares its page notices. Another Agent of the pane's pool withdraws
   * them.
   */
  readonly ownsNotices: boolean;
  /**
   * Its session is billed to an API key, and why (`AgentWire.billingVia`):
   * its page's notice for as long as it is, between turns too.
   */
  readonly apiBilling?: AgentWire["billingVia"];
  /** Claude's 5-hour limit stopped it, and DevHub asks whether to go on with the API key. */
  readonly apiAsk?: AgentWire["apiAsk"];
  /** DevHub's questions about a secret this Agent asked to use: cards in its conversation. */
  readonly credentialQuestions?: AgentWire["credentialQuestions"];
  /**
   * Its Workspace is on this Mac, so a link to an HTML file it writes also
   * opens in a browser (`model/fileOpeners.ts`); on another machine, not.
   */
  readonly filesHere?: boolean;
  /** It has not started (`NotStarted`); absent: it has. The same object while it says the same. */
  readonly notStarted?: NotStarted | undefined;
  /** Its failure, as its page's notice says it; absent: none. The same object while it says the same. */
  readonly failure?: AgentFailureNotice | undefined;
  /**
   * The Agents shown in this conversation as its subagents, and what waits
   * to be one (`childAgents.tsx`). The same object while it says the same.
   */
  readonly shown?: ShownWork | undefined;
  /**
   * It is one of those itself, drawn in a subagent's place: a message box
   * stands where the composer would, and this is what `ConversationSurface`
   * fills for the conversation around it.
   */
  readonly inside?: RefObject<(() => void) | undefined>;
  /**
   * Its Agent has ended while the person reads it there: what this page
   * holds of it stays, read-only (`conversation/ended.tsx`), and main is
   * asked nothing more of it.
   */
  readonly ended?: boolean;
}) {
  // Parts, not the whole: a change of one draws only its readers.
  const reportAppFailure = useAgentsPart("reportFailure");
  const repositoryStatus = useAgentsPart("repositoryStatus");
  const board = useAgentsPart("board");
  // A page with no board (a pane drawn alone): none.
  const orchestration = board?.agentStates[agentId];
  const reportFailure = useLiveFailure(reportAppFailure);
  const row = repositoryOf(repositoryStatus, workspaceId);
  const issues = useMemo(
    () => issuePlaceOf(row, repositoryStatus.workspaces),
    [row, repositoryStatus.workspaces],
  );
  const kept = `conversation:${agentId}`;
  const gone = useRef(ended);
  gone.current = ended;
  const held = useConversation(
    agentId,
    workspaceId,
    reportFailure,
    hidden,
    kept,
    ended,
    gone,
  );
  const { outbox, draft, clockLead } = held;
  const transcript = useMemo(
    () => (ended ? endedTranscript(held.transcript) : held.transcript),
    [ended, held.transcript],
  );
  // What was still to be read when it ended is not waited for: it does not
  // come.
  const cutShort =
    ended &&
    (held.unread !== undefined || isRestoring(held.transcript, held.partial));
  const unread = useMemo(
    (): Unread | undefined =>
      cutShort
        ? {
            reason: `${label} は、会話を読み込み終える前に停止しました。ここにない部分はもう読めません。`,
          }
        : held.unread,
    [cutShort, label, held.unread],
  );
  const answerFailure = useAgentsPart("answerAgentFailure");
  const failedRun = useMemo(
    (): Stopped | undefined =>
      failure === undefined
        ? undefined
        : {
            ...failure,
            answer: (remedy) => {
              answerFailure(agentId, remedy).catch(reportFailure);
            },
          },
    [failure, answerFailure, agentId, reportFailure],
  );
  const live = useMemo(
    () =>
      agentCalls({
        agentId,
        outbox,
        filesHere,
        gone,
        reportFailure,
        openResume: () => setResuming(true),
        openMcp: () => setManagingMcp(true),
      }),
    [agentId, reportFailure, filesHere, outbox],
  );
  const settingsRevision = useSettingsRevision();
  const actions = useMemo(
    () =>
      ended
        ? {
            ...endedActions(label, reportFailure),
            // The same ones: what is drawn from their answers (a link, a
            // picture) is asked about again when they are others.
            resolvePaths: live.resolvePaths,
            readEmbedFile: live.readEmbedFile,
          }
        : // Over the same calls: only what follows from the settings is
          // asked again when they move.
          { ...live, settingsRevision },
    [ended, label, reportFailure, live, settingsRevision],
  );
  const [resuming, setResuming] = useState(false);
  /** The words left unsent in the session gone on with. */
  const [cameBack, setCameBack] = useState<CameBack | undefined>(undefined);
  const [managingMcp, setManagingMcp] = useState(false);
  const mcpActions: McpPanelActions = useMemo(() => {
    const bridge = shellBridge();
    return {
      refresh: () => bridge.conversation.mcp(agentId, { action: "refresh" }),
      act: (action, server) =>
        bridge.conversation.mcp(agentId, { action, server }),
      signIn: (server) => bridge.conversation.signIn(agentId, server),
      signInInput: (text) => bridge.conversation.signInInput(agentId, text),
      cancelSignIn: () => bridge.conversation.cancelSignIn(agentId),
      dismissSignIn: () => bridge.conversation.dismissSignIn(agentId),
      openLink: (url) => bridge.openLink(url, { agentId }),
      reportFailure,
    };
  }, [agentId, reportFailure]);
  const sessions: SessionSource = useMemo(() => {
    const bridge = shellBridge().conversation;
    return {
      list: (scope) => bridge.listSessions(agentId, scope),
      preview: (session, cwd) => bridge.previewSession(agentId, session, cwd),
    };
  }, [agentId]);
  // The same element while none of its props changed, so React does not
  // render the conversation again when only the page around it did: the
  // Agents page renders every pane for each snapshot of the app, and a long
  // transcript's render was most of the page's time, hidden or not.
  // The clock's value, kept while it says the same: a new one with each
  // delta had React look through the whole transcript for its readers.
  const clock = useMemo(
    () => ({ lead: clockLead, shown: !hidden }),
    [clockLead, hidden],
  );
  // What the composer holds goes first when direct talk ends.
  const composerSend = useRef<ComposerSend>(() => undefined);
  const drawShown = useCallback(
    (
      child: ShownAgent,
      unseen: boolean,
      over: boolean,
      showRequest: RefObject<(() => void) | undefined>,
    ) => (
      <ConversationPane
        key={child.id}
        agentId={child.id}
        workspaceId={child.workspaceId}
        label={child.title}
        cli={child.cli}
        // Asked on this conversation's page, whether it is drawn or not.
        apiAsk={undefined}
        hidden={unseen}
        ownsNotices={ownsNotices}
        filesHere={child.filesHere}
        inside={showRequest}
        ended={over}
        // What was so of it, and is of nothing once it has ended.
        {...(over
          ? {}
          : {
              apiBilling: child.billingVia,
              credentialQuestions: child.credentialQuestions,
              notStarted: child.notStarted,
              failure: child.notice,
            })}
      />
    ),
    [ownsNotices],
  );
  const shownHere = useShownHere(agentId, shown, drawShown);
  const surface = useMemo(
    () => (
      <SourceClock.Provider value={clock}>
        <ConversationSurface
          transcript={transcript}
          partial={held.partial && !ended}
          actions={actions}
          hidden={hidden}
          label={label}
          savedDraft={draft}
          issues={issues}
          notStarted={notStarted}
          unread={unread}
          stopped={failedRun}
          composerSend={composerSend}
          kept={kept}
          cameBack={cameBack}
          shownHere={shownHere}
          {...(inside === undefined
            ? {}
            : {
                inside,
                instead: ended ? (
                  <EndedBar words={`${label} は${STOPPED_WORD}です。`} />
                ) : (
                  <SubagentMessageBox
                    name={label}
                    part={{ kind: "agent" }}
                    send={(line, left) => actions.send(line, [], left)}
                  />
                ),
              })}
        />
      </SourceClock.Provider>
    ),
    [
      transcript,
      actions,
      hidden,
      label,
      draft,
      issues,
      clock,
      kept,
      cameBack,
      notStarted,
      unread,
      failedRun,
      shownHere,
      inside,
      ended,
      held.partial,
    ],
  );
  // What the conversation's switches are, in the window's status bar: on
  // the right, quiet at rest, lit while on. The Workspace's terminal and
  // browser access stand where those surfaces have the keys, not here
  // (`statusBar/agentAccess.tsx`).
  const canDirectTalk = orchestration?.canDirectTalk === true;
  const direct = orchestration?.direct === true;
  useStatusItems(`conversation:${agentId}`, [
    ...(canDirectTalk && !hidden
      ? [
          {
            id: "conversation.direct",
            side: "right" as const,
            order: 1,
            text: DIRECT_TALK_MODE,
            on: direct,
            tooltip: direct ? DIRECT_TALK_ON_TITLE : DIRECT_TALK_OFF_TITLE,
            // Off, with words in the composer: they are sent first, while
            // the talk is still direct, and then the held instructions go —
            // in that order. A send that fails leaves the talk direct.
            press: () => {
              const sent = direct ? composerSend.current() : undefined;
              void (sent ?? Promise.resolve())
                .then(() => shellBridge().setAgentDirect(agentId, !direct))
                .catch(reportFailure);
            },
          },
        ]
      : []),
  ]);
  // What is wrong with this conversation, or stands about it: its page's
  // notices (`conversationNotices.ts`), for as long as its pane is its page,
  // in view or not. One of a pool whose page is another Agent's withdraws
  // them; its page again, they return as they were, not as new.
  const limitResume = transcript.limitResume;
  const credentialCards = useMemo(
    () =>
      credentialQuestions === undefined
        ? undefined
        : {
            questions: credentialQuestions,
            answer: (id: string, answer: CredentialAnswer) =>
              shellBridge().answerCredentialQuestion(id, answer),
            reportFailure,
          },
    [credentialQuestions, reportFailure],
  );
  // Of an Agent shown here too: it has no page of its own to ask on, and one
  // answer covers every Agent stopped at the limit.
  const stopped = [
    { id: agentId, apiAsk },
    ...(shown?.agents ?? []).map((one) => one.agent),
  ].find((one) => one.apiAsk !== undefined);
  usePageNotices(
    `conversation:${agentId}`,
    [
      ...(apiBilling === undefined ? [] : [apiBillingNotice(apiBilling)]),
      ...(stopped?.apiAsk === undefined
        ? []
        : [
            apiAskNotice(
              stopped.apiAsk,
              (choice) => {
                shellBridge()
                  .conversation.answerApiAsk(stopped.id, choice)
                  .catch(reportFailure);
              },
              (ref) => {
                shellBridge()
                  .registerSecret({ ref, apiAsk: stopped.id })
                  .catch(reportFailure);
              },
              () => {
                shellBridge().readApiKeyAgain().catch(reportFailure);
              },
            ),
          ]),
      ...(limitResume === undefined
        ? []
        : [
            limitResumeNotice(limitResume, Date.now(), () => {
              actions.cancelLimitResume().catch(reportFailure);
            }),
          ]),
      // On another conversation's page: named, and apart from its own.
    ].map((notice) =>
      inside === undefined
        ? notice
        : {
            ...notice,
            key: `${notice.key}:${agentId}`,
            summary: `${label}: ${notice.summary}`,
          },
    ),
    ownsNotices,
  );
  return (
    <>
      <CredentialQuestions.Provider value={credentialCards}>
        <ComposerFooterExtra.Provider
          value={canDirectTalk && direct ? DIRECT_TALK_LINE : null}
        >
          {surface}
        </ComposerFooterExtra.Provider>
      </CredentialQuestions.Provider>
      {/* `/mcp`: the Agent's MCP servers, and what can be done about each. */}
      {managingMcp && !hidden ? (
        <McpPanel
          label={label}
          mcp={transcript.mcp}
          signIn={transcript.mcpSignIn}
          actions={mcpActions}
          onClose={() => setManagingMcp(false)}
        />
      ) : null}
      {/* `/resume`: the Workspace's earlier sessions, one of which this
          Agent then goes on with in place of the one it is in. */}
      {resuming && !hidden ? (
        <SessionPicker
          title={RESUME_SESSION_LABEL}
          question={`${label} はどの以前のセッションを続けますか？ 現在のセッションはそのまま残ります。`}
          cli={cli}
          source={sessions}
          current={transcript.session.sessionId}
          onChoose={(session) => {
            void shellBridge()
              .conversation.resumeSession(agentId, session)
              .then(
                ({ words, pictures }) => {
                  setResuming(false);
                  if (words !== "" || pictures.length > 0)
                    setCameBack({
                      id: `resumed ${session}`,
                      text: words,
                      images: [],
                      pictures,
                    });
                },
                (error: unknown) => {
                  setResuming(false);
                  reportFailure(error);
                },
              );
          }}
          // Another worktree's session goes on there, in a new Agent; this
          // one is left as it is.
          onChooseElsewhere={(session) => {
            void shellBridge()
              .conversation.resumeSessionElsewhere(agentId, session)
              .then(
                () => setResuming(false),
                (error: unknown) => {
                  setResuming(false);
                  reportFailure(error);
                },
              );
          }}
          onCancel={() => setResuming(false)}
        />
      ) : null}
    </>
  );
}

/**
 * `report`, for as long as the pane is mounted, and nothing after.
 *
 * Closing an Agent unmounts its pane while requests about it are still in
 * flight — the attachment of a conversation that is still starting (a Codex
 * app-server takes a while), the detach, the draft flushed on the way out.
 * main answers those with "there is no Agent …", a failure about a pane that
 * no longer exists, which the page would draw as an app-wide failure over the
 * Agent the person just closed. A failure that lands after its pane is gone has no one to tell, so it is dropped.
 */
export function useLiveFailure(
  report: (error: unknown) => void,
): (error: unknown) => void {
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  return useCallback(
    (error: unknown) => {
      if (live.current) report(error);
    },
    [report],
  );
}
