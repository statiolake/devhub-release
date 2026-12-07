/**
 * A GUI Agent's pane: its conversation, attached and drawn.
 *
 * The counterpart of `TerminalSurface`'s attachment. It asks main for the
 * conversation once, folds every event after it with the same fold main
 * folded them with (`TranscriptFold`), and hands the result to
 * `ConversationSurface`, which draws and does nothing else. The calls the
 * surface makes go to the bridge, already bound to this one Agent, and a call
 * that fails goes to the page's root like every other failure on the page.
 */

import { startupMark } from "../startupMarks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentWire, AppAppearance } from "../../ipc/appShell";
import type {
  ContextMenuRequestWire,
  RichClipboardWire,
  SlideImagesRequestWire,
  SlidesPdfRequestWire,
} from "../../ipc/contract";
import type { FileRange } from "../../ipc/conversation";
import {
  EMPTY_TRANSCRIPT,
  TranscriptFold,
  type ConversationEvent,
  type RequestAnswer,
  type EntryId,
  type ImageRef,
  type PendingId,
  type RequestId,
  type Transcript,
} from "../../model/conversation";
import { foldForkReports, withoutForkReports } from "../../model/forkReports";
import { ConversationSurface } from "../conversation/ConversationSurface";
import { issueRepositoryOf } from "../conversation/issueLinks";
import { McpPanel, type McpPanelActions } from "../conversation/McpPanel";
import {
  SessionPicker,
  type SessionSource,
} from "../components/shell/SessionPicker";
import { useAgents } from "./AgentsContext";
import { devhub } from "./client";
import { perfProbe } from "../perfProbe";

export function ConversationPane({
  agentId,
  workspaceId,
  label,
  cli,
  appearance,
  hidden,
  apiBilling,
  apiAsk,
  leader = false,
}: {
  readonly agentId: string;
  /** The Agent's Workspace: whose GitHub repository a bare `#12` is in. */
  readonly workspaceId: string;
  readonly label: string;
  /** The CLI's name, for what `/resume` says about its sessions. */
  readonly cli: string;
  readonly appearance: AppAppearance | undefined;
  readonly hidden: boolean;
  /**
   * Its session is billed to an API key, and why (`AgentWire.billingVia`):
   * said at the top for as long as it is, between turns too.
   */
  readonly apiBilling?: AgentWire["billingVia"];
  /** Claude's 5-hour limit stopped it, and DevHub asks whether to go on with the API key. */
  readonly apiAsk?: AgentWire["apiAsk"];
  /**
   * It is the main leader (the Orchestrator row's agent): its conversation
   * has the band that hides the delivery leaders' reports (`ForkReportsBanner`).
   */
  readonly leader?: boolean;
}) {
  const {
    reportFailure: reportAppFailure,
    repositoryStatus,
    board,
  } = useAgents();
  // A page with no board (a pane drawn alone): none.
  const orchestration = board?.agentStates[agentId];
  const reportFailure = useLiveFailure(reportAppFailure);
  const row = repositoryStatus.workspaces.find(
    (entry) => entry.workspaceId === workspaceId,
  );
  const issueRepository = useMemo(() => issueRepositoryOf(row), [row]);
  const { transcript, draft } = useConversation(agentId, reportFailure, hidden);
  // The delivery leaders' reports and the bare 「了解」 to each, left out of
  // what is drawn while the person says so (`model/forkReports.ts`).
  const [hidingReports, setHidingReports] = useHideForkReports();
  const folding = useMemo(
    () => foldForkReports(transcript.entries),
    [transcript.entries],
  );
  const drawnTranscript = useMemo(
    () =>
      hidingReports ? withoutForkReports(transcript, folding) : transcript,
    [hidingReports, transcript, folding],
  );
  const reportsBand = leader || folding.reports > 0;
  // Not declared as `ConversationActions`: that interface grows with the
  // surface (the composer, the header), and what this pane binds is every
  // call the bridge can make for one Agent — the surface takes what it uses.
  const actions = useMemo(() => {
    const bridge = devhub();
    return {
      writeClipboard: (text: string) => bridge.writeClipboard(text),
      copyText: (text: string) => bridge.copyText(text),
      writeClipboardImage: (png: Uint8Array) => bridge.writeClipboardImage(png),
      writeClipboardRich: (content: RichClipboardWire) =>
        bridge.writeClipboardRich(content),
      saveSlidesPdf: (request: SlidesPdfRequestWire) =>
        bridge.saveSlidesPdf(request),
      saveSlideImages: (request: SlideImagesRequestWire) =>
        bridge.saveSlideImages(request),
      showContextMenu: (request: ContextMenuRequestWire) =>
        bridge.showContextMenu(request),
      openLink: (url: string) => bridge.openLink(url, { agentId }),
      send: (text: string, images: readonly ImageRef[]) =>
        bridge.conversation.send(agentId, text, images),
      startEditingPending: (pending: PendingId) =>
        bridge.conversation.startEditingPending(agentId, pending),
      stopEditingPending: (pending: PendingId) =>
        bridge.conversation.stopEditingPending(agentId, pending),
      editPending: (pending: PendingId, text: string) =>
        bridge.conversation.editPending(agentId, pending, text),
      removePending: (pending: PendingId) =>
        bridge.conversation.removePending(agentId, pending),
      sendPendingNow: (pending: PendingId) =>
        bridge.conversation.sendPendingNow(agentId, pending),
      instruct: (subagent: EntryId, text: string) =>
        bridge.conversation.instruct(agentId, subagent, text),
      rewind: (message: EntryId) =>
        bridge.conversation.rewind(agentId, message),
      interrupt: () => bridge.conversation.interrupt(agentId),
      cancelLimitResume: () => bridge.conversation.cancelLimitResume(agentId),
      stopTask: (task: string) => bridge.conversation.stopTask(agentId, task),
      runInBackground: (call: EntryId | undefined) =>
        bridge.conversation.runInBackground(agentId, call),
      answer: (request: RequestId, answer: RequestAnswer) =>
        bridge.conversation.answer(agentId, request, answer),
      setSetting: (setting: "model" | "effort" | "mode", id: string) =>
        bridge.conversation.setSetting(agentId, setting, id),
      cliDefaults: () => bridge.conversation.cliDefaults(agentId),
      setCliDefault: (setting: "model" | "effort", value: string) =>
        bridge.conversation.setCliDefault(agentId, setting, value),
      openResume: () => setResuming(true),
      openMcp: () => setManagingMcp(true),
      restart: () => bridge.conversation.restartSession(agentId),
      saveDraft: (text: string) => bridge.conversation.saveDraft(agentId, text),
      resolvePaths: (cwd: string | undefined, paths: readonly string[]) =>
        bridge.conversation.resolvePaths(agentId, cwd, paths),
      readEmbedFile: (path: string) =>
        bridge.conversation.readEmbedFile(agentId, path),
      embedSignature: (path: string) =>
        bridge.conversation.embedSignature(agentId, path),
      openFile: (path: string, range: FileRange | undefined) =>
        bridge.conversation.openFile(agentId, path, range),
      reportFailure,
      voice: bridge.voice,
    };
  }, [agentId, reportFailure]);
  const [resuming, setResuming] = useState(false);
  const [managingMcp, setManagingMcp] = useState(false);
  const mcpActions: McpPanelActions = useMemo(() => {
    const bridge = devhub();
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
    const bridge = devhub().conversation;
    return {
      list: (scope) => bridge.listSessions(agentId, scope),
      preview: (session, cwd) => bridge.previewSession(agentId, session, cwd),
    };
  }, [agentId]);
  // The same element while none of its props changed, so React does not
  // render the conversation again when only the page around it did: the
  // Agents page renders every pane for each snapshot of the app, and a long
  // transcript's render was most of the page's time, hidden or not.
  const surface = useMemo(
    () => (
      <ConversationSurface
        transcript={drawnTranscript}
        actions={actions}
        appearance={appearance}
        hidden={hidden}
        label={label}
        savedDraft={draft}
        issueRepository={issueRepository}
      />
    ),
    [
      drawnTranscript,
      actions,
      appearance,
      hidden,
      label,
      draft,
      issueRepository,
    ],
  );
  return (
    <>
      {apiAsk !== undefined && !hidden ? (
        <ApiAskBanner
          ask={apiAsk}
          answer={(choice) =>
            devhub()
              .conversation.answerApiAsk(agentId, choice)
              .catch(reportFailure)
          }
        />
      ) : null}
      {orchestration?.orchestrated === true && !hidden ? (
        <DirectTalkBanner
          direct={orchestration.direct === true}
          toggle={(on) =>
            devhub().setAgentDirect(agentId, on).catch(reportFailure)
          }
        />
      ) : null}
      {reportsBand && !hidden ? (
        <ForkReportsBanner
          hiding={hidingReports}
          reports={folding.reports}
          acks={folding.acks}
          toggle={setHidingReports}
        />
      ) : null}
      {apiBilling !== undefined && !hidden ? (
        <ApiBillingBand via={apiBilling} />
      ) : null}
      {surface}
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
          title="Resume a Session"
          question={`Which earlier session should ${label} go on with? The one it is in now is left as it is.`}
          cli={cli}
          source={sessions}
          onChoose={(session) => {
            void devhub()
              .conversation.resumeSession(agentId, session)
              .then(
                () => setResuming(false),
                (error: unknown) => {
                  setResuming(false);
                  reportFailure(error);
                },
              );
          }}
          // Another worktree's session goes on there, in a new Agent; this
          // one is left as it is.
          onChooseElsewhere={(session) => {
            void devhub()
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
 * no longer exists, which the page would draw as the app-wide "The native app
 * shell is unavailable." over the Agent the person just closed. A failure
 * that lands after its pane is gone has no one to tell, so it is dropped.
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

/**
 * The Agent's transcript as main holds it, kept current.
 *
 * With it, the unsent draft main kept for this Agent, `undefined` until the
 * attachment answers.
 *
 * Until the attachment answers it is the empty transcript, which is
 * `connecting` — exactly what the Agent is to this page until then. Events
 * that arrive before the answer are held and folded after it; an event the
 * snapshot already holds is dropped by its revision, and a gap in the
 * revisions is a broken promise of main's, reported rather than folded over.
 *
 * Every event is folded the moment it arrives, so an event the fold refuses
 * is refused at that event and not a frame later. What is drawn is published
 * at most once per animation frame: a streaming answer sends a delta per
 * token, and drawing each of them would redraw the transcript many times
 * inside one frame for a picture only the last of them is on.
 *
 * **A hidden pane draws nothing.** Every Agent's pane is mounted in this one
 * page, and the terminals of the other Agents are drawn by the same renderer:
 * two GUI Agents streaming behind a terminal Agent kept it redrawing their
 * transcripts every frame, and the keys typed in the terminal waited a second
 * and more for it (docs/process-model.md). So while the pane is hidden the
 * fold goes on and nothing is published; coming on screen publishes what the
 * fold holds then, in the same render.
 */
function useConversation(
  agentId: string,
  reportFailure: (error: unknown) => void,
  hidden: boolean,
): {
  readonly transcript: Transcript;
  readonly draft: string | undefined;
} {
  const [transcript, setTranscript] = useState<Transcript>(EMPTY_TRANSCRIPT);
  const [draft, setDraft] = useState<string | undefined>(undefined);
  /** Bumped when the engine holding the conversation is replaced: attached afresh. */
  const [attachments, setAttachments] = useState(0);
  const hiddenRef = useRef(hidden);
  const publishRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    hiddenRef.current = hidden;
    if (!hidden) publishRef.current();
  }, [hidden]);
  useEffect(() => {
    const bridge = devhub();
    /**
     * The fold of the attachment and every event since: changed in place
     * between frames, its snapshot what React is handed (`TranscriptFold`).
     */
    let current: { fold: TranscriptFold; revision: number } | undefined;
    let broken = false;
    let frame: number | undefined;
    /** The transcript last handed to React, so coming on screen redraws only what changed. */
    let drawn: Transcript | undefined;
    const draw = () => {
      if (current === undefined || current.fold.current === drawn) return;
      drawn = current.fold.snapshot();
      setTranscript(drawn);
    };
    const publish = () => {
      if (frame !== undefined || hiddenRef.current) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        draw();
      });
    };
    publishRef.current = draw;
    const early: [number, ConversationEvent][] = [];
    const fold = (revision: number, event: ConversationEvent) => {
      if (broken) return;
      if (current === undefined) {
        early.push([revision, event]);
        return;
      }
      if (revision <= current.revision) return;
      try {
        if (revision !== current.revision + 1) {
          throw new Error(
            `the conversation of Agent ${agentId} skipped from event ${current.revision} to ${revision}`,
          );
        }
        current.fold.apply(event);
        current.revision = revision;
        perfProbe("conversation-event", agentId);
        startupMark("conversation:first-event");
      } catch (error: unknown) {
        // What is drawn stops where it was still true.
        broken = true;
        reportFailure(error);
        return;
      }
      publish();
    };
    let attached = true;
    bridge.conversation
      .attach(agentId, fold, () => {
        if (attached) setAttachments((count) => count + 1);
      })
      .then((attachment) => {
        if (!attached) return;
        current = {
          fold: new TranscriptFold(attachment.transcript),
          revision: attachment.revision,
        };
        drawn = attachment.transcript;
        setTranscript(attachment.transcript);
        setDraft(attachment.draft);
        for (const [revision, event] of early.splice(0)) fold(revision, event);
      })
      .catch((error: unknown) => {
        if (attached) reportFailure(error);
      });
    return () => {
      attached = false;
      broken = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      publishRef.current = () => undefined;
      // A detach that fails has nothing left to tell: the Agent may already
      // be gone, and main lets go of the page's attachments by itself.
      bridge.conversation.detach(agentId).catch(() => undefined);
    };
  }, [agentId, reportFailure, attachments]);
  return { transcript, draft };
}

/**
 * The one-line band over a conversation whose session is billed to an API
 * key (`AgentWire.billing`): there for as long as it is, whatever its turns
 * are doing, and saying why — DevHub's switch while the subscription is out,
 * or a key its profile hands the CLI.
 */
export function ApiBillingBand({
  via,
}: {
  readonly via: NonNullable<AgentWire["billingVia"]>;
}) {
  const [note, title] =
    via === "api_switch"
      ? [
          "On the API key until Claude's subscription resets",
          "Claude's subscription window is full: this Agent runs on its Agent SDK backend with the API key until it resets, on the same session.",
        ]
      : [
          "On the API key its profile gives it",
          "This Agent's profile hands its CLI an API key (ANTHROPIC_API_KEY in the profile's secrets): every turn of this session is billed to that key, not to Claude's subscription.",
        ];
  return (
    <div className="conversation-billing" title={title}>
      <span className="billing-tag">API</span>
      <span className="billing-note">{note}</span>
    </div>
  );
}

/**
 * Claude's 5-hour limit stopped this Agent (`[claude] api_switch_five_hour =
 * "ask"`): go on with the API key now, or wait for the reset. One answer
 * covers every Agent stopped at that limit. Ordinary buttons, so Tab reaches
 * them and Return or Space presses them; unanswered, it goes at the reset.
 */
export function ApiAskBanner({
  ask,
  answer,
}: {
  readonly ask: NonNullable<AgentWire["apiAsk"]>;
  readonly answer: (choice: "api" | "wait") => void;
}) {
  const until =
    ask.resetsAt === undefined
      ? "its reset"
      : new Date(ask.resetsAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
  const others = ask.agents.length - 1;
  return (
    <div
      className="conversation-billing conversation-api-ask"
      role="group"
      aria-label="Claude's 5-hour limit"
    >
      <span>
        Claude&apos;s 5-hour limit until {until}
        {others > 0
          ? ` — the answer covers ${String(others)} more Agent${others === 1 ? "" : "s"}`
          : ""}
        .
      </span>
      {ask.noKey === undefined ? (
        <button
          type="button"
          className="mac-button"
          title="Switch every Agent stopped at this limit to the API key (Agent SDK) and go on"
          onClick={() => answer("api")}
        >
          API で続ける
        </button>
      ) : (
        <span className="conversation-api-no-key">
          No API key is registered, so it waits for the reset.
          {ask.noKey.hint === undefined ? null : (
            <>
              {" "}
              To add one: <code>{ask.noKey.hint}</code>
            </>
          )}
        </span>
      )}
      <button
        type="button"
        className="mac-button"
        title="Wait for the reset: the subscription's own resume goes on then"
        onClick={() => answer("wait")}
      >
        待つ
      </button>
    </div>
  );
}

/**
 * A band at the top of a conversation: a few words, cut with an ellipsis in
 * a narrow pane, and a switch at its end. Shared by the direct-talk band and
 * the leaders' reports band, so the two look and work alike: the switch is a
 * button (`role="switch"`), reached with Tab and pressed with Space or Return.
 */
function ConversationBand({
  on,
  note,
  label,
  title,
  toggle,
  kind,
}: {
  readonly on: boolean;
  readonly note: string;
  readonly label: string;
  readonly title: string;
  readonly toggle: (on: boolean) => void;
  /** Which band, for its tests and styles. */
  readonly kind: string;
}) {
  return (
    <div className="conversation-direct" data-direct={on} data-band={kind}>
      <span className="direct-note">{note}</span>
      <button
        type="button"
        role="switch"
        className="direct-switch"
        aria-checked={on}
        title={title}
        onClick={() => toggle(!on)}
      >
        <span className="direct-switch-track">
          <span className="direct-switch-thumb" />
        </span>
        {label}
      </button>
    </div>
  );
}

/**
 * An Agent the orchestrator manages: said at the top of its conversation,
 * with the switch for direct talk (`OrchestratorService.setDirectTalk`). On —
 * switched, or by writing to it — the orchestrator may not cut in and the
 * task is 直接対話中; off (here, or End direct talk on the board), it goes on
 * and the leader catches up.
 */
export function DirectTalkBanner({
  direct,
  toggle,
}: {
  readonly direct: boolean;
  readonly toggle: (on: boolean) => void;
}) {
  return (
    <ConversationBand
      kind="direct"
      on={direct}
      note={
        direct
          ? "Direct talk: instructions from the orchestrator are held back."
          : "This agent is managed by the orchestrator."
      }
      label="Hold back the orchestrator’s instructions"
      title={
        direct
          ? "Turning it off ends direct talk: the held instructions go, and the leader catches up on the conversation. End direct talk on the board does the same."
          : "Turning it on holds the orchestrator's instructions to this agent while you talk with it. Typing to it directly turns it on automatically."
      }
      toggle={toggle}
    />
  );
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * The main leader's band (statiolake/project-items#130): the switch that
 * hides the delivery leaders' reports and the bare 「了解」 to each
 * (`model/forkReports.ts`), and, while they are hidden, how many are. The
 * same band as direct talk's (`ConversationBand`). Display only: the
 * conversation, the leader's context and the notifications are untouched.
 */
export function ForkReportsBanner({
  hiding,
  reports,
  acks,
  toggle,
}: {
  readonly hiding: boolean;
  readonly reports: number;
  readonly acks: number;
  readonly toggle: (on: boolean) => void;
}) {
  return (
    <ConversationBand
      kind="fork-reports"
      on={hiding}
      note={
        hiding
          ? `Hiding ${plural(reports, "leader report", "leader reports")} and ${plural(acks, "bare 「了解」 reply", "bare 「了解」 replies")}.`
          : "The delivery leaders’ reports are shown."
      }
      label="Hide the leaders’ reports"
      title={
        hiding
          ? "Turning it off shows the delivery leaders' reports and the bare 「了解」 replies again."
          : "Turning it on hides the delivery leaders' reports and the main leader's bare 「了解」 to each, so your own talk with it is easy to follow. A reply that says more stays. Nothing is removed from the conversation."
      }
      toggle={toggle}
    />
  );
}

/**
 * Whether the leaders' reports are hidden: the person's choice, kept for
 * this profile in the page's `localStorage` (a per-viewer convenience, as the
 * dictation language is; each profile has its own user-data folder, and so
 * its own storage). Shown when there is no storage to read.
 */
export const HIDE_FORK_REPORTS_KEY = "devhub.conversation.hideForkReports";

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function useHideForkReports(): readonly [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return storage()?.getItem(HIDE_FORK_REPORTS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const set = useCallback((next: boolean) => {
    setOn(next);
    try {
      storage()?.setItem(HIDE_FORK_REPORTS_KEY, next ? "1" : "0");
    } catch {
      // Not kept: it holds for as long as the page is open.
    }
  }, []);
  return [on, set] as const;
}
