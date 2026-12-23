/**
 * "Close this workspace?", "Stop this agent?" and "Continue this agent in a
 * terminal?", drawn on the modal layer.
 *
 * The question is raised by whatever the person clicked in the App Shell page,
 * answered here, and carried out by main. The sheet adopts the confirmation
 * into this page's own model client, so the retry-on-failure and
 * replaced-confirmation rules are the ones the provider already has rather
 * than a second copy of them living in a component.
 *
 * A dialog (`Dialog.tsx`): the answer destroys something, so Return is
 * Cancel's, as Escape is, and the answer is taken by its own button. A
 * Workspace whose unsaved files can all be written has 保存して閉じる beside
 * it, as a pane has, and Return takes that where nothing else is lost.
 *
 * What it says of a close, and its answers, are `model/closing.ts`'s: the
 * same as of a close of panes.
 *
 * A close that fails is not swallowed: the page's root says it
 * (`confirmPending`), and the provider keeps the confirmation, because a
 * failed request has not consumed main's one-shot operation.
 */

import { useEffect, useState } from "react";
import { usePicker } from "./PickerContext";
import { Dialog } from "../components/shell/Dialog";
import { Facts } from "../components/shell/Facts";
import type { AgentWire } from "../../ipc/appShell";
import { agentById } from "../../model/snapshotReading";
import { interruptsNothing } from "../../model/agent";
import {
  agentStops,
  CLOSE_ANSWERS,
  closeAnswers,
  type Closes,
  closeFacts,
  closeSays,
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

/** The row that does the thing being asked about. */
const CONFIRM = "devhub:confirm";
/** The same, with the unsaved files written first. */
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
   * pending confirmation, and reading that as "somebody answered it" made
   * every confirmation close its own modal the instant it opened — the layer
   * stayed up for a moment with nothing drawn on it and the question was
   * gone (`.spike/agents-09-stop-confirmation.png`).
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
  /**
   * Every Agent there is, or nothing when this page does not know yet.
   *
   * The picker's projection can still be in flight while the sheet mounts
   * (a window's document drawn again after a crash, say). "I have not been told" is not "the
   * Agent is gone", and only the second of those may settle a question.
   */
  const snapshot = state.status === "ready" ? state.snapshot : undefined;
  const agent = snapshot && agentById(snapshot, agentId);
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
          (state.status === "ready"
            ? state.snapshot.workspaces.find(
                ({ id }) => id === purpose.inspection.workspaceId,
              )?.agents
            : undefined) ?? [],
        )
      : purpose.kind === "agent_close"
        ? agentCloses(agent)
        : undefined;
  const says = closes === undefined ? restartSays(agent) : closeSays(closes);
  const facts = closes === undefined ? [] : closeFacts(closes);
  const { saves, close } =
    closes === undefined
      ? { saves: false as const, close: "セッションを再起動" }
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
      // Answered is over, done or failed: the effect above takes the modal
      // off screen once the confirmation is gone, and a failure is the
      // page's root's to say (`confirmPending`).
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
      : agentStops({
          status: agent.drawn.status,
          interruptsNothing: interruptsNothing({
            status: agent.drawn.status,
            failure: agent.failure,
            launch: agent.launch,
          }),
          ongoing: agent,
        });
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
