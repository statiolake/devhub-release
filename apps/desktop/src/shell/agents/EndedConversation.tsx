/**
 * A task's ended Agent's conversation: its
 * transcript, read from its CLI's stored session without starting the CLI
 * (`readEndedConversation`), drawn by the surface a live one is drawn by,
 * over the Orchestrator's pane. Where the composer would be, it says the
 * Agent has stopped and whether it can go on, and offers 「再開」 —
 * the task's resume (`resumeAgent`), the pill's own path — or, with nothing
 * to go on with, a new Agent in its Workspace while that is open. What cannot be
 * read without the CLI is said, never drawn as an empty conversation.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { TaskAgentWire } from "../../ipc/orchestratorBoard";
import { TranscriptFold } from "../../model/transcriptFold";
import type { Transcript } from "../../model/conversation";
import { READING_CONVERSATION } from "../conversation/activity";
import {
  ConversationSurface,
  UnreadConversation,
} from "../conversation/ConversationSurface";
import { EndedBar, endedActions } from "../conversation/ended";
import { BusyGlyph } from "../components/BusyGlyph";
import { shellBridge } from "../window/bridge";
import { useAgentsPart } from "./AgentsContext";
import { BackButton } from "./BackButton";
import {
  STOPPED_WORD,
  resumeOffered,
  stoppedSaid,
} from "../../model/stoppedAgent";
import { issuePlaceOf } from "../conversation/issueLinks";
import { Waiting } from "../components/shell/SurfaceState";
import { failureWords } from "../failure";

/** No Workspace to resolve a bare `#12` against: the Agent has ended. */
const NO_ISSUES = issuePlaceOf(undefined, []);

type Read =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly transcript: Transcript }
  /** It has none to show, as main says. */
  | { readonly kind: "unreadable"; readonly reason: string }
  /** The reading itself failed: another may not. */
  | { readonly kind: "failed"; readonly reason: string };

export function EndedConversation({
  agent,
  under,
  onClose,
  onResumed,
}: {
  readonly agent: TaskAgentWire;
  /** What it is over, by name: the diagram, or a task's page. */
  readonly under: string;
  /** Back to it (Escape, the back button). */
  readonly onClose: () => void;
  /** Resumed: main shows the running Agent. */
  readonly onResumed: () => void;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const [read, setRead] = useState<Read>({ kind: "reading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setRead({ kind: "reading" });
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
          if (current) setRead({ kind: "failed", reason: failureWords(error) });
        },
      );
    return () => {
      current = false;
    };
  }, [agent.agentId, attempt]);

  const [resuming, setResuming] = useState(false);
  const busy = useRef(false);
  const resume = () => {
    if (busy.current) return;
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
  const actions = useMemo(
    () => endedActions(name, reportFailure),
    [name, reportFailure],
  );

  const { workspaceId } = agent;
  const bar = (
    <EndedBar words={stoppedSaid(name, agent).sentence}>
      {resumeOffered(agent) ? (
        // What is in the way may be gone by now: the press asks again.
        <button
          type="button"
          className="mac-button"
          data-kind="primary"
          data-busy={resuming ? "" : undefined}
          aria-busy={resuming || undefined}
          onClick={resume}
        >
          <BusyGlyph>再開</BusyGlyph>
        </button>
      ) : workspaceId === undefined ? null : (
        <button
          type="button"
          className="mac-button"
          data-kind="primary"
          onClick={() => {
            shellBridge()
              .openModal({ kind: "agent-picker", workspaceId })
              .catch(reportFailure);
          }}
        >
          新しいエージェント…
        </button>
      )}
    </EndedBar>
  );

  return (
    <section
      className="ended-conversation"
      aria-label={`${name} の会話（${STOPPED_WORD}）`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="ended-conversation-head">
        <BackButton to={under} keys="⎋" onBack={onClose} autoFocus />
        <span className="ended-conversation-title">{name}</span>
        <span className="ended-conversation-state">{STOPPED_WORD}</span>
      </header>
      {read.kind === "read" ? (
        <ConversationSurface
          transcript={read.transcript}
          actions={actions}
          hidden={false}
          label={name}
          savedDraft=""
          issues={NO_ISSUES}
          instead={bar}
        />
      ) : (
        <div className="ended-conversation-body">
          {read.kind === "reading" ? (
            <Waiting label={READING_CONVERSATION} />
          ) : read.kind === "failed" ? (
            <UnreadConversation
              reason={read.reason}
              again={() => {
                setAttempt((n) => n + 1);
              }}
            />
          ) : (
            <p className="ended-conversation-note">{read.reason}</p>
          )}
          {bar}
        </div>
      )}
    </section>
  );
}
