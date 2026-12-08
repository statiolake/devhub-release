/**
 * What became of a message DevHub was asked to type into an Agent.
 *
 * Assigning an Issue and the Agent actions sheet (`Cmd+Q Shift+A`) do not type
 * anything when they are used: they queue a sentence (`main/agent/
 * injection.ts`), which waits until the wording is agreed and the Agent's
 * screen has settled. So the only honest place to read what happened to it is
 * the queue, and this is where the pane says it — in the corner, over the
 * Agent it is about, only while there is something to say.
 *
 * One line for what is waiting, and one for how the last one ended, replaced
 * by the next one and cleared when something new is queued — a rule that does
 * not depend on which ending it is, so a new kind of ending cannot arrive with
 * nobody having chosen to show it. A failure is an alert, in the failure ink.
 *
 * The corner says only what the pane does not already show. A GUI Agent's
 * transcript draws a message DevHub delivered — where it went among the
 * Agent's replies, marked as a template's — so there "sent" is not said
 * again; what waits, a cancel and a failure are nowhere else, and are. A
 * terminal shows nothing of the kind, so it hears every ending.
 *
 * It is a status, not a control: words on a plain ground that reads over a
 * terminal of any colour, with nothing about it that looks pressable.
 */

import type { AgentSnapshot } from "../../../ipc/appShell";

/** Why the message on the front of the queue has not gone yet, in words. */
function waitingNote(injection: AgentSnapshot["injection"]): string {
  const many =
    injection.queued === 1 ? "" : `（${String(injection.queued)} 件待機中）`;
  switch (injection.waitingFor) {
    case "awaiting_review":
      return `文面の確認待ち${many}`;
    case "agent_busy":
      return `エージェントのターン終了待ち${many}`;
    case "agent_asking":
      return `エージェントが質問中。そこには何も入力しない${many}`;
    case "agent_unreadable":
      return `DevHub がこのエージェントの画面を読み取れない${many}`;
    default:
      return `送信できるプロンプト待ち${many}`;
  }
}

/** How the last one ended. */
function resultNote(
  result: NonNullable<AgentSnapshot["injection"]["lastResult"]>,
): string {
  switch (result.kind) {
    case "sent":
      return "エージェントに送信しました。";
    case "cancelled":
      return "キャンセルしました — 何も送信していません。";
    default:
      return result.reason;
  }
}

export function InjectionStatus({ agent }: { readonly agent: AgentSnapshot }) {
  const { queued } = agent.injection;
  const lastResult =
    agent.presentation === "gui" && agent.injection.lastResult?.kind === "sent"
      ? undefined
      : agent.injection.lastResult;
  if (queued === 0 && lastResult === undefined) return null;
  return (
    <div className="agent-injection-status">
      {queued > 0 ? (
        <p className="agent-injection-note" role="status">
          {waitingNote(agent.injection)}
        </p>
      ) : null}
      {lastResult ? (
        <p
          className={
            lastResult.kind === "failed"
              ? "agent-injection-failure"
              : "agent-injection-note"
          }
          role={lastResult.kind === "failed" ? "alert" : "status"}
        >
          {resultNote(lastResult)}
        </p>
      ) : null}
    </div>
  );
}
