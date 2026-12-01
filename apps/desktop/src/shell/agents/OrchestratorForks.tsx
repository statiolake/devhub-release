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
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "../conversation/icons";
import { StatusMark } from "../conversation/StatusMark";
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
      return fork.held === undefined ? "Queued" : `Queued: ${fork.held}`;
    case "starting":
      return "Starting";
    case "working":
      return fork.activity ?? "Working";
    case "done":
      return "Done";
    case "failed":
      return fork.dropped === true
        ? `Cancelled: ${fork.failure ?? ""}`
        : fork.routed === true
          ? `Failed (handed to the main leader): ${fork.failure ?? ""}`
          : `Failed: ${fork.failure ?? ""}`;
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
    working === 1 ? "1 leader working" : `${String(working)} leaders working`,
  ];
  if (queued > 0) parts.push(`${String(queued)} queued`);
  if (failed > 0) parts.push(`${String(failed)} failed`);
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
          aria-label={`Leaders: ${sentence}`}
          onClick={() => setFolded((was) => !was)}
        >
          {shown ? <ChevronDownIcon /> : <ChevronRightIcon />}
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
          aria-label="Leaders handling deliveries"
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
      <StatusMark state={MARK[fork.state]} />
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
        title={
          fork.startedAt === undefined
            ? "How long it has waited"
            : "How long it has run"
        }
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
          className="conversation-background-line"
          title="Open its transcript"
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
            className="conversation-background-line"
            aria-expanded={open}
            aria-controls={detail}
            title={fork.state === "done" ? "Show its summary" : "Show why"}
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
      className="orchestrator-fork-route"
      aria-label={`Cancelled: ${fork.label}`}
      title={
        fork.person === true
          ? "Drop this delivery: your own words, asked before it goes"
          : "Drop this delivery: it goes nowhere, logged as dropped"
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
      className="orchestrator-fork-route"
      title="Send what this leader was handling to the main leader, now"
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
      aria-label="Leader handling a delivery"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          back();
        }
      }}
    >
      <button
        type="button"
        className="orchestrator-fork-back"
        aria-label="Back to the main leader"
        title="Back to the main leader (Escape)"
        // The header is where the keys are once a fork is opened.
        autoFocus
        onClick={back}
      >
        <ArrowLeftIcon />
        <span>Main leader</span>
      </button>
      {fork === undefined ? null : (
        <>
          <StatusMark state={MARK[fork.state]} />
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
