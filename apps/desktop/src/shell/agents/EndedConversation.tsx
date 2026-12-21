/**
 * A task's ended Agent's conversation (statiolake/project-items#268): its
 * transcript, read from its CLI's stored session without starting the CLI
 * (`readEndedConversation`), drawn by the surface a live one is drawn by,
 * over the Orchestrator's pane. Where the composer would be, it says the
 * Agent has ended and that sending needs it resumed, and offers 「再開」 —
 * the task's resume (`resumeAgent`), the pill's own path. What cannot be
 * read without the CLI is said, never drawn as an empty conversation.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { TaskAgentWire } from "../../ipc/contract";
import { TranscriptFold, type Transcript } from "../../model/conversation";
import type { ConversationActions } from "../conversation/ConversationContext";
import { ConversationSurface } from "../conversation/ConversationSurface";
import { shellBridge } from "../window/bridge";
import { useAgentsPart } from "./AgentsContext";
import { obstacleSaid } from "../../model/resumeObstacle";
import { issuePlaceOf } from "../conversation/issueLinks";
import { Waiting } from "../components/shell/SurfaceState";

/** No Workspace to resolve a bare `#12` against: the Agent has ended. */
const NO_ISSUES = issuePlaceOf(undefined, []);

type Read =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly transcript: Transcript }
  | { readonly kind: "unreadable"; readonly why: string };

/** The ended Agent's refusal for whatever needs it running. */
function ended(name: string): Promise<never> {
  return Promise.reject(
    new Error(`${name} has ended: resume it to act on its conversation`),
  );
}

export function EndedConversation({
  agent,
  onClose,
  onResumed,
}: {
  readonly agent: TaskAgentWire;
  /** Back to the board (Escape, the back button). */
  readonly onClose: () => void;
  /** Resumed: main shows the running Agent. */
  readonly onResumed: () => void;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const [read, setRead] = useState<Read>({ kind: "reading" });
  useEffect(() => {
    let current = true;
    shellBridge()
      .readEndedConversation(agent.agentId)
      .then(
        (wire) => {
          if (!current) return;
          if (wire.kind === "unreadable") {
            setRead(wire);
            return;
          }
          const fold = new TranscriptFold();
          for (const event of wire.events) fold.apply(event);
          setRead({ kind: "read", transcript: fold.snapshot() });
        },
        (error: unknown) => {
          if (current) reportFailure(error);
        },
      );
    return () => {
      current = false;
    };
  }, [agent.agentId, reportFailure]);

  const [resuming, setResuming] = useState(false);
  const busy = useRef(false);
  const blocked = agent.obstacle !== undefined;
  const can = agent.resumable || blocked;
  const resume = () => {
    if (!can || busy.current) return;
    busy.current = true;
    setResuming(true);
    shellBridge()
      .resumeAgent(agent.agentId)
      .then(
        (running) => {
          // Refused (undefined): main said why, and this stays.
          if (running !== undefined) onResumed();
        },
        (error: unknown) => {
          reportFailure(error);
        },
      )
      .finally(() => {
        busy.current = false;
        setResuming(false);
      });
  };

  const name = agent.name;
  const actions: ConversationActions = useMemo(() => {
    const bridge = shellBridge();
    return {
      writeClipboard: (text) => bridge.writeClipboard(text),
      copyText: (text) => bridge.copyText(text),
      writeClipboardImage: (png) => bridge.writeClipboardImage(png),
      writeClipboardRich: (content) => bridge.writeClipboardRich(content),
      saveSlidesPdf: (request) => bridge.saveSlidesPdf(request),
      saveSlideImages: (request) => bridge.saveSlideImages(request),
      showContextMenu: (request) => bridge.showContextMenu(request),
      openLink: (url, where) => bridge.openLink(url, undefined, where),
      // What needs the Agent running: refused, saying it has ended.
      send: () => ended(name),
      startEditingPending: () => ended(name),
      editPending: () => ended(name),
      stopEditingPending: () => ended(name),
      removePending: () => ended(name),
      sendPendingNow: () => ended(name),
      instruct: () => ended(name),
      rewind: () => ended(name),
      cancelLimitResume: () => ended(name),
      interrupt: () => ended(name),
      stopTask: () => ended(name),
      goal: () => ended(name),
      runInBackground: () => ended(name),
      answer: () => ended(name),
      setSetting: () => ended(name),
      cliDefaults: () => Promise.resolve(undefined),
      setCliDefault: () => ended(name),
      profileChoices: () => Promise.resolve([]),
      switchProfile: () => ended(name),
      openResume: () => undefined,
      openMcp: () => undefined,
      restart: () => ended(name),
      saveDraft: () => Promise.resolve(),
      // Its files are where it ran, which only the running Agent reads:
      // no word is made a link.
      resolvePaths: (_cwd, paths) => Promise.resolve(paths.map(() => null)),
      readEmbedFile: () => Promise.resolve(null),
      embedSignature: () => Promise.resolve(null),
      openFile: () => ended(name),
      reportFailure,
    };
  }, [name, reportFailure]);

  const bar = (
    <div className="conversation-composer" role="status">
      <div className="conversation-ended">
        <span className="conversation-ended-words">
          {can
            ? `${name} は終了しています。メッセージを送るには再開してください。`
            : `${name} は終了していて、続けられる会話がありません。`}
          {blocked && agent.obstacle !== undefined
            ? ` 再開できない理由: ${obstacleSaid(agent.obstacle)}`
            : ""}
        </span>
        <button
          type="button"
          className="mac-button"
          data-variant="primary"
          disabled={!can || resuming}
          onClick={resume}
        >
          {resuming ? "再開中…" : "再開"}
        </button>
      </div>
    </div>
  );

  return (
    <section
      className="ended-conversation"
      aria-label={`${name} の会話（終了）`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="ended-conversation-head">
        <button
          type="button"
          className="mac-button"
          data-size="small"
          onClick={onClose}
          autoFocus
        >
          ‹ ボード
        </button>
        <span className="ended-conversation-title">{name}</span>
        <span className="ended-conversation-state">終了</span>
      </header>
      {read.kind === "read" ? (
        <ConversationSurface
          transcript={read.transcript}
          actions={actions}
          hidden={false}
          label={name}
          savedDraft=""
          issues={NO_ISSUES}
          ended={bar}
        />
      ) : (
        <div className="ended-conversation-body">
          {read.kind === "reading" ? (
            <Waiting label="会話を読み込み中…" late />
          ) : (
            <p className="ended-conversation-note">{read.why}</p>
          )}
          {bar}
        </div>
      )}
    </section>
  );
}
