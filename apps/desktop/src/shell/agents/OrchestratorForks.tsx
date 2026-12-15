/**
 * DevHub's forks of the orchestrator's session (`main/orchestrator/forks.ts`),
 * drawn the way the orchestrator's own background work is: a line in its
 * composer's footer, beside the background tasks, that opens into one row per
 * fork.
 *
 * A fork is the orchestrator's background work, not a turn of its
 * conversation — the router never sees the delivery, only the summaries
 * later — so it is pinned by the composer, as a background subagent is, and
 * not put into the timeline. Each row is the fork's state as the glyph a
 * tool call's row has, ⑂ and what it handles (「!12 の対応」), what it is
 * doing (the call it runs, or its last line), and how long it has run,
 * ticking. A working fork opens its transcript: its own conversation, live,
 * filling the pane as a maximized subagent does (`ForkPaneHeader` is the way
 * back). One that is done says its summary. One that failed says why, and
 * offers to send its delivery to the orchestrator itself now rather than
 * when its hold runs out.
 */

import { useId, useState } from "react";
import type { OrchestratorForkWire } from "../../ipc/contract";
import type { WorkState } from "../../model/conversation";
import { elapsedText, useTickingNow } from "../conversation/BackgroundTasks";
import { ArrowLeftIcon } from "../conversation/icons";
import { StatusMark, workStatus } from "../components/StatusMark";
import { RefWords } from "./orchestratorTitles";

/** The glyph each state wears: a tool call's. */
const MARK: Readonly<Record<OrchestratorForkWire["state"], WorkState>> = {
  queued: "idle",
  starting: "running",
  working: "running",
  done: "succeeded",
  failed: "failed",
};

/** What a fork is up to, in words, by its state. */
export function forkWords(fork: OrchestratorForkWire): string {
  switch (fork.state) {
    case "queued":
      return fork.held === undefined
        ? "キュー待ち"
        : `キュー待ち: ${fork.held}`;
    case "starting":
      return "開始中";
    case "working":
      return fork.activity ?? "処理中";
    case "done":
      return "完了";
    case "failed":
      return fork.dropped === true
        ? `キャンセル: ${fork.failure ?? ""}`
        : fork.routed === true
          ? `失敗（メインリーダーに引き継ぎ）: ${fork.failure ?? ""}`
          : `失敗: ${fork.failure ?? ""}`;
  }
}

/**
 * The footer's line: how many forks are at work (started or starting), how
 * many deliveries wait for one, and how many failed — each its own count.
 */
export function forkSentence(forks: readonly OrchestratorForkWire[]): string {
  const working = forks.filter(
    (one) => one.state === "working" || one.state === "starting",
  ).length;
  const queued = forks.filter((one) => one.state === "queued").length;
  const failed = forks.filter(
    (one) => one.state === "failed" && one.routed !== true,
  ).length;
  const parts = [
    working === 1
      ? "リーダー 1 件処理中"
      : `リーダー ${String(working)} 件処理中`,
  ];
  if (queued > 0) parts.push(`${String(queued)} 件キュー待ち`);
  if (failed > 0) parts.push(`${String(failed)} 件失敗`);
  return parts.join(" · ");
}

/** How long a fork has run (or ran), from its start, or how long it has waited. */
function elapsedOf(fork: OrchestratorForkWire, now: number): string {
  const from = fork.startedAt ?? fork.queuedAt;
  return elapsedText((fork.endedAt ?? now) - from);
}

export function ForkGroup({
  forks,
  openFork,
  routeFork,
  dropFork,
}: {
  readonly forks: readonly OrchestratorForkWire[];
  /** Show fork agent `agentId`'s transcript in the pane. */
  readonly openFork: (agentId: string) => void;
  /** Send failed fork `key`'s delivery to the orchestrator itself. */
  readonly routeFork: (key: string) => void;
  /** Cancelled: drop a waiting delivery, or a failed one held. */
  readonly dropFork?: (key: string) => void;
}) {
  // Open while one is at work: the person sees what runs without a click.
  const [folded, setFolded] = useState(false);
  const list = useId();
  const live = forks.some(
    (one) =>
      one.state === "working" ||
      one.state === "starting" ||
      one.state === "queued",
  );
  const now = useTickingNow(live && !folded);
  if (forks.length === 0) return null;
  const sentence = forkSentence(forks);
  const shown = !folded;
  return (
    <div className="orchestrator-forks">
      <div className="conversation-footer-row">
        <button
          type="button"
          className="conversation-background-toggle"
          aria-expanded={shown}
          aria-controls={list}
          aria-label={`リーダー: ${sentence}`}
          onClick={() => setFolded((was) => !was)}
        >
          <span className="mac-twisty" aria-hidden="true" />
          <span className="orchestrator-fork-glyph" aria-hidden="true">
            ⑂
          </span>
          <span className="conversation-background-count">{sentence}</span>
          {shown ? null : (
            <span className="conversation-background-titles" aria-hidden="true">
              {forks
                .filter((one) => one.state !== "done")
                .map((one) => one.label)
                .join(", ")}
            </span>
          )}
        </button>
      </div>
      {shown ? (
        <ul
          id={list}
          className="conversation-background-list"
          aria-label="配信を処理中のリーダー"
        >
          {forks.map((fork) => (
            <li key={fork.key} className="conversation-background-task">
              <ForkLine
                fork={fork}
                now={now}
                openFork={openFork}
                routeFork={routeFork}
                {...(dropFork === undefined ? {} : { dropFork })}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ForkLine({
  fork,
  now,
  openFork,
  routeFork,
  dropFork,
}: {
  readonly fork: OrchestratorForkWire;
  readonly dropFork?: (key: string) => void;
  readonly now: number;
  readonly openFork: (agentId: string) => void;
  readonly routeFork: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const detail = useId();
  const words = (
    <>
      <StatusMark status={workStatus(MARK[fork.state])} />
      <span className="conversation-background-title">
        ⑂ <RefWords text={fork.label} />
      </span>
      {fork.model === undefined ? null : (
        <span className="conversation-background-kind orchestrator-fork-model">
          {fork.model}
        </span>
      )}
      <span className="conversation-background-kind orchestrator-fork-words">
        {forkWords(fork)}
      </span>
      <span
        className="conversation-background-elapsed"
        title={fork.startedAt === undefined ? "待機時間" : "実行時間"}
      >
        {elapsedOf(fork, now)}
      </span>
    </>
  );
  const agentId = fork.agentId;
  // At work, or broken with its row still there: its transcript.
  if (fork.state !== "done" && agentId !== undefined) {
    return (
      <div className="conversation-background-row">
        <button
          type="button"
          className="mac-hit conversation-background-line"
          title="トランスクリプトを開く"
          onClick={() => openFork(agentId)}
        >
          {words}
        </button>
        {fork.state === "failed" && fork.routed !== true ? (
          <RouteButton onRoute={() => routeFork(fork.key)} />
        ) : null}
        {fork.state === "failed" && fork.routed !== true && dropFork ? (
          <DropButton fork={fork} onDrop={() => dropFork(fork.key)} />
        ) : null}
      </div>
    );
  }
  if (fork.state === "done" || fork.state === "failed") {
    const text = fork.state === "done" ? fork.summary : fork.failure;
    return (
      <>
        <div className="conversation-background-row">
          <button
            type="button"
            className="mac-hit conversation-background-line"
            aria-expanded={open}
            aria-controls={detail}
            title={fork.state === "done" ? "要約を表示" : "理由を表示"}
            onClick={() => setOpen((was) => !was)}
          >
            {words}
          </button>
          {fork.state === "failed" && fork.routed !== true ? (
            <RouteButton onRoute={() => routeFork(fork.key)} />
          ) : null}
          {fork.state === "failed" && fork.routed !== true && dropFork ? (
            <DropButton fork={fork} onDrop={() => dropFork(fork.key)} />
          ) : null}
        </div>
        {open ? (
          <p id={detail} className="orchestrator-fork-summary">
            {text}
          </p>
        ) : null}
      </>
    );
  }
  if (fork.state === "queued" && dropFork)
    return (
      <div className="conversation-background-row">
        <span className="conversation-background-line">{words}</span>
        <DropButton fork={fork} onDrop={() => dropFork(fork.key)} />
      </div>
    );
  return <span className="conversation-background-line">{words}</span>;
}

/** Cancelled: this delivery goes nowhere (the person's words asked first, by main). */
function DropButton({
  fork,
  onDrop,
}: {
  readonly fork: OrchestratorForkWire;
  readonly onDrop: () => void;
}) {
  return (
    <button
      type="button"
      className="mac-button"
      data-size="small"
      aria-label={`キャンセル: ${fork.label}`}
      title={
        fork.person === true
          ? "この配信を取り下げる: あなたの言葉なので、取り下げる前に確認する"
          : "この配信を取り下げる: どこにも送らず、取り下げとして記録する"
      }
      onClick={onDrop}
    >
      取り消し
    </button>
  );
}

function RouteButton({ onRoute }: { readonly onRoute: () => void }) {
  return (
    <button
      type="button"
      className="mac-button"
      data-size="small"
      title="このリーダーが処理していたものを今すぐメインリーダーに送る"
      onClick={onRoute}
    >
      メインリーダーに渡す
    </button>
  );
}

/**
 * Over a fork's transcript while it fills the Orchestrator's pane: what it
 * is, and the way back to the orchestrator's conversation (as a maximized
 * subagent's header has). Escape goes back too.
 */
export function ForkPaneHeader({
  fork,
  back,
}: {
  readonly fork: OrchestratorForkWire | undefined;
  readonly back: () => void;
}) {
  const now = useTickingNow(fork?.state === "working");
  return (
    <div
      className="orchestrator-fork-header"
      role="group"
      aria-label="配信を処理中のリーダー"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          back();
        }
      }}
    >
      <button
        type="button"
        className="mac-button orchestrator-fork-back"
        data-kind="quiet"
        data-size="small"
        aria-label="メインリーダーに戻る"
        title="メインリーダーに戻る (Escape)"
        // The header is where the keys are once a fork is opened.
        autoFocus
        onClick={back}
      >
        <ArrowLeftIcon />
        <span>メインリーダー</span>
      </button>
      {fork === undefined ? null : (
        <>
          <StatusMark status={workStatus(MARK[fork.state])} />
          <span className="orchestrator-fork-header-label">
            ⑂ <RefWords text={fork.label} linked />
          </span>
          <span className="orchestrator-fork-words">{forkWords(fork)}</span>
          <span className="conversation-background-elapsed">
            {elapsedOf(fork, now)}
          </span>
        </>
      )}
    </div>
  );
}
