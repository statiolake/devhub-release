/**
 * The question before a Workspace or an Agent is closed, or an Agent's session
 * restarted. What it says of a close, and its answers, are
 * `model/closing.ts`'s.
 *
 * The sheet takes the confirmation on into this page's own model client
 * (`adoptConfirmation`), so an answer that fails and a confirmation main
 * replaces are the provider's to handle, as for one raised in the page.
 */

import { RESTART_SESSION_LABEL } from "../../model/noticeWords";
import { useEffect, useState } from "react";
import { usePicker } from "./PickerContext";
import { Dialog } from "../components/shell/Dialog";
import { Facts } from "../components/shell/Facts";
import { type AgentWire } from "../../ipc/appShell";
import {
  snapshotIn,
  agentById,
  workspaceById,
} from "../../ipc/snapshotReading";
import {
  agentStops,
  CLOSE_ANSWERS,
  closeAnswers,
  type Closes,
  closeFacts,
  closeSays,
  forceSays,
} from "../../model/closing";
import { turnReadable } from "../../model/turns";
import type { ModalRequest } from "../../ipc/modals";
import {
  closesOfInspection,
  confirmationHeading,
} from "../../model/closeInspection";

export type CloseConfirmationRequest = Extract<
  ModalRequest,
  { kind: "close-confirmation" }
>;

const CONFIRM = "devhub:confirm";
const SAVE = "devhub:save";

export interface CloseConfirmationProps {
  readonly request: CloseConfirmationRequest;
  readonly onDismiss: () => void;
}

export function CloseConfirmation({
  request,
  onDismiss,
}: CloseConfirmationProps) {
  const {
    state,
    pendingConfirmation,
    confirmPending,
    dismissCloseConfirmation,
    adoptConfirmation,
  } = usePicker();

  /**
   * Whether this page's model client has taken the confirmation on yet.
   *
   * Adoption is a state change in the provider, so it cannot be visible in the
   * commit that asks for it: on the frame this sheet mounts there is no
   * pending confirmation, and that is not "somebody answered it".
   */
  const [taken, setTaken] = useState(false);

  useEffect(() => {
    adoptConfirmation({
      confirmationId: request.confirmationId,
      purpose: request.purpose,
    });
    setTaken(true);
  }, [adoptConfirmation, request]);

  // The confirmation is gone — answered, or replaced by main — so the modal
  // that exists to ask it is gone too. One rule, wherever it was settled.
  useEffect(() => {
    if (taken && !pendingConfirmation) onDismiss();
  }, [onDismiss, pendingConfirmation, taken]);

  // One purpose, and everything about the question comes out of it. The
  // provider's copy wins while it has one, because main can replace a
  // confirmation while this sheet stands and the replacement is the current
  // question; the request is what to draw on the frame before adoption lands.
  const purpose = pendingConfirmation?.purpose ?? request.purpose;
  const agentId =
    purpose.kind === "workspace_close" ? undefined : purpose.agentId;
  const snapshot = snapshotIn(state);
  const agent = agentById(snapshot, agentId);
  const agentGone = agentId !== undefined && snapshot !== undefined && !agent;

  // An Agent that exits on its own takes its confirmation with it in main.
  // The question stops being asked the moment its subject is gone.
  useEffect(() => {
    if (agentGone) dismissCloseConfirmation();
  }, [agentGone, dismissCloseConfirmation]);

  if (agentGone) return null;

  const closes: Closes | undefined =
    purpose.kind === "workspace_close"
      ? closesOfInspection(
          purpose.inspection,
          purpose.worktree,
          workspaceById(snapshot, purpose.inspection.workspaceId)?.agents ?? [],
        )
      : purpose.kind === "agent_close"
        ? agentCloses(agent)
        : undefined;
  const failed = purpose.kind === "agent_restart" ? undefined : purpose.failed;
  if (failed !== undefined)
    return (
      <Dialog
        key={pendingConfirmation?.confirmationId}
        title={confirmationHeading(purpose, agent?.name)}
        question={
          purpose.kind === "workspace_close"
            ? forceSays("workspace", {
                removesFolder: purpose.worktree !== "keep",
              })
            : forceSays("agent", { removesFolder: false })
        }
        problem={failed}
        answers={{ destructive: { id: CONFIRM, label: CLOSE_ANSWERS.force } }}
        onChoose={() => void confirmPending()}
        onCancel={dismissCloseConfirmation}
      />
    );
  const says = closes === undefined ? restartSays(agent) : closeSays(closes);
  const facts = closes === undefined ? [] : closeFacts(closes);
  const { saves, close } =
    closes === undefined
      ? { saves: false as const, close: RESTART_SESSION_LABEL }
      : closeAnswers(closes);
  const destructive = { id: CONFIRM, label: close };
  const save = { id: SAVE, label: CLOSE_ANSWERS.save };

  return (
    <Dialog
      // The Agent's name as soon as it is known: waiting for it would mean
      // drawing nothing at all on the frame the layer goes up.
      title={confirmationHeading(purpose, agent?.name)}
      question={says === "" ? undefined : says}
      answers={
        saves === false
          ? { destructive }
          : saves === "default"
            ? { default: save, destructive }
            : { alternative: save, destructive }
      }
      onChoose={(id) => void confirmPending(id === SAVE)}
      onCancel={dismissCloseConfirmation}
    >
      {facts.length === 0 ? null : <Facts facts={facts} />}
    </Dialog>
  );
}

/** All that closing an Agent does; undefined: it is not known yet. */
function agentCloses(agent: AgentWire | undefined): Closes {
  const stops =
    agent === undefined
      ? undefined
      : agentStops(
          {
            status: agent.drawn.status,
            failure: agent.failure,
            launch: agent.launch,
          },
          agent,
        );
  return {
    lost: [],
    stops: stops === undefined ? [] : [stops.shown],
    agents: agent === undefined ? [] : [agent],
  };
}

/** What restarting an Agent's session does. */
function restartSays(agent: AgentWire | undefined): string {
  // The person's own command: DevHub knows neither whether it is at
  // work nor how to go on where it was.
  return agent !== undefined && !turnReadable(agent)
    ? "動いているコマンドを止めて、同じコマンドを同じターミナルで始めから動かします。コマンドがしていたことはそこで止まり、続きからにはなりません。"
    : "このエージェントは作業中です。再起動すると、実行中のターン、回答待ちの質問、起動したサブエージェントやバックグラウンドタスクは停止します。会話は残ります。";
}
