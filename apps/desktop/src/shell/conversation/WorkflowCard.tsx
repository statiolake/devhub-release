/**
 * A workflow a call runs (Claude's Workflow tool), drawn inline under its
 * call: its name and errand, how far it has got, and each phase with its
 * agents, as the CLI last reported them. It updates with every report, and a
 * resumed session draws the run as it ended (`claude/workflow.ts`).
 *
 * A phase is a fold, open while it has agents at work or failed; an agent is
 * a row — its mark, label, what it last did and how long it has run — that
 * unfolds to what it was asked and what it returned.
 */

import { useEffect, useState } from "react";
import type {
  WorkState,
  WorkflowAgent,
  WorkflowRun,
} from "../../model/conversation";
import { StatusMark } from "./StatusMark";

const AGENT_MARK: Readonly<Record<WorkflowAgent["state"], WorkState>> = {
  queued: "idle",
  running: "running",
  done: "succeeded",
  failed: "failed",
  skipped: "interrupted",
};

const RUN_MARK: Readonly<Record<WorkflowRun["state"], WorkState>> = {
  running: "running",
  completed: "succeeded",
  failed: "failed",
  stopped: "interrupted",
};

const RUN_WORD: Readonly<Record<WorkflowRun["state"], string>> = {
  running: "実行中",
  completed: "完了",
  failed: "失敗",
  stopped: "停止",
};

export function WorkflowCard({ run }: { readonly run: WorkflowRun }) {
  const now = useNow(run.state === "running");
  const counts = tally(run.agents);
  const finished = counts.done + counts.failed + counts.skipped;
  const total = run.agents.length;
  const groups = phaseGroups(run);
  return (
    <section
      className="conversation-workflow"
      data-state={run.state}
      aria-label={`ワークフロー ${run.name ?? ""}`.trim()}
    >
      <header className="conversation-workflow-head">
        <StatusMark state={RUN_MARK[run.state]} />
        <span className="conversation-workflow-name">
          {run.name ?? "ワークフロー"}
        </span>
        <span className="conversation-workflow-facts">
          {[
            run.state === "running" ? undefined : RUN_WORD[run.state],
            total === 0 ? undefined : `エージェント ${finished}/${total}`,
            elapsed(run.durationMs, run.startedAt, run.state, now),
            run.tokens === undefined ? undefined : tokens(run.tokens),
          ]
            .filter((each) => each !== undefined)
            .join(" · ")}
        </span>
      </header>
      {run.description ? (
        <p className="conversation-workflow-description">{run.description}</p>
      ) : null}
      {total > 0 ? (
        <div
          className="conversation-workflow-meter"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={finished}
          aria-label="完了したエージェント"
        >
          <span
            className="conversation-workflow-meter-done"
            style={{ width: `${(100 * counts.done) / total}%` }}
          />
          <span
            className="conversation-workflow-meter-failed"
            style={{ width: `${(100 * counts.failed) / total}%` }}
          />
          <span
            className="conversation-workflow-meter-running"
            style={{ width: `${(100 * counts.running) / total}%` }}
          />
        </div>
      ) : null}
      {groups.map((group) => (
        <PhaseFold key={group.key} group={group} now={now} />
      ))}
      {run.state !== "running" && run.summary ? (
        <p className="conversation-workflow-summary">{run.summary}</p>
      ) : null}
    </section>
  );
}

interface PhaseGroup {
  readonly key: string;
  readonly title: string;
  readonly agents: readonly WorkflowAgent[];
}

function PhaseFold({
  group,
  now,
}: {
  readonly group: PhaseGroup;
  readonly now: number;
}) {
  const counts = tally(group.agents);
  const state: WorkState =
    counts.failed > 0
      ? "failed"
      : counts.running > 0
        ? "running"
        : group.agents.length > 0 && counts.queued === 0
          ? "succeeded"
          : "idle";
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const shown = open ?? (counts.running > 0 || counts.failed > 0);
  return (
    <details
      className="conversation-workflow-phase"
      open={shown}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="conversation-workflow-phase-summary">
        <StatusMark state={state} />
        <span className="conversation-workflow-phase-title">{group.title}</span>
        <span className="conversation-workflow-facts">
          {countWords(counts)}
        </span>
      </summary>
      <ul className="conversation-workflow-agents">
        {group.agents.map((agent) => (
          <li key={agent.index}>
            <AgentRow agent={agent} now={now} />
          </li>
        ))}
      </ul>
    </details>
  );
}

function AgentRow({
  agent,
  now,
}: {
  readonly agent: WorkflowAgent;
  readonly now: number;
}) {
  const time =
    agent.durationMs !== undefined
      ? duration(agent.durationMs)
      : agent.state === "running" && agent.startedAt !== undefined
        ? duration(now - agent.startedAt)
        : undefined;
  const detail = agent.error ?? agent.result;
  return (
    <details className="conversation-workflow-agent" data-state={agent.state}>
      <summary className="conversation-workflow-agent-summary">
        <StatusMark state={AGENT_MARK[agent.state]} />
        <span className="conversation-workflow-agent-label">{agent.label}</span>
        <span className="conversation-workflow-agent-activity">
          {agent.state === "queued"
            ? "待機中"
            : agent.state === "skipped"
              ? "スキップ"
              : agent.state === "failed"
                ? (agent.error?.split("\n")[0] ?? "失敗")
                : agent.state === "running"
                  ? agent.activity
                  : undefined}
        </span>
        {time ? (
          <span className="conversation-workflow-agent-time">{time}</span>
        ) : null}
      </summary>
      <div className="conversation-workflow-agent-body">
        {agent.prompt ? (
          <p className="conversation-workflow-agent-prompt">{agent.prompt}</p>
        ) : null}
        {detail ? (
          <pre
            className="conversation-workflow-agent-result"
            data-error={agent.error === undefined ? undefined : ""}
          >
            {detail}
          </pre>
        ) : null}
        <p className="conversation-workflow-facts">
          {[
            agent.model,
            agent.tokens === undefined ? undefined : tokens(agent.tokens),
            agent.toolCalls === undefined || agent.toolCalls === 0
              ? undefined
              : `${agent.toolCalls} ツール ${agent.toolCalls === 1 ? "call" : "calls"}`,
          ]
            .filter((each) => each !== undefined)
            .join(" · ")}
        </p>
      </div>
    </details>
  );
}

/** The run's agents by phase, in the script's order; agents of no phase last. */
function phaseGroups(run: WorkflowRun): readonly PhaseGroup[] {
  const groups: PhaseGroup[] = run.phases.map((phase) => ({
    key: `phase:${phase.index}`,
    title: phase.title,
    agents: run.agents.filter((agent) => agent.phase === phase.index),
  }));
  const known = new Set(run.phases.map((phase) => phase.index));
  const loose = run.agents.filter(
    (agent) => agent.phase === undefined || !known.has(agent.phase),
  );
  if (loose.length > 0)
    groups.push({ key: "loose", title: "エージェント", agents: loose });
  return groups;
}

interface Counts {
  readonly queued: number;
  readonly running: number;
  readonly done: number;
  readonly failed: number;
  readonly skipped: number;
}

function tally(agents: readonly WorkflowAgent[]): Counts {
  const counts = { queued: 0, running: 0, done: 0, failed: 0, skipped: 0 };
  for (const agent of agents) counts[agent.state] += 1;
  return counts;
}

function countWords(counts: Counts): string {
  const words = [
    counts.running > 0 ? `実行中 ${counts.running}` : undefined,
    counts.queued > 0 ? `待機中 ${counts.queued}` : undefined,
    counts.done > 0 ? `完了 ${counts.done}` : undefined,
    counts.failed > 0 ? `失敗 ${counts.failed}` : undefined,
    counts.skipped > 0 ? `スキップ ${counts.skipped}` : undefined,
  ].filter((each) => each !== undefined);
  return words.length === 0 ? "未開始" : words.join(" · ");
}

function elapsed(
  durationMs: number | undefined,
  startedAt: number | undefined,
  state: WorkflowRun["state"],
  now: number,
): string | undefined {
  if (state === "running" && startedAt !== undefined)
    return duration(Math.max(now - startedAt, durationMs ?? 0));
  return durationMs === undefined ? undefined : duration(durationMs);
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function tokens(count: number): string {
  return count < 1000
    ? `${count} トークン`
    : `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k トークン`;
}

/** The time, ticking each second while `live`. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return now;
}
