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

import { useState } from "react";
import { timeLength, tokenCount } from "../../model/amounts";
import { useSourceNow } from "./sourceClock";
import {
  WORKFLOW_AGENT_WORDS,
  WORK_STATE_WORDS,
  type WorkflowAgent,
  type WorkflowRun,
} from "../../model/conversation";
import {
  StatusMark,
  workMark,
  type SaidStatus,
  type Status,
} from "../components/StatusMark";

const AGENT_SHAPES: Readonly<Record<WorkflowAgent["state"], Status>> = {
  queued: "idle",
  running: "working",
  done: "done",
  failed: "failed",
  skipped: "interrupted",
  unknown: "unknown",
};

/** An agent's mark, and a phase's: a phase stands as its agents do together. */
function agentMark(state: WorkflowAgent["state"]): SaidStatus {
  return { status: AGENT_SHAPES[state], word: WORKFLOW_AGENT_WORDS[state] };
}

export function WorkflowCard({ run }: { readonly run: WorkflowRun }) {
  const now = useSourceNow(run.state === "running");
  const counts = tally(run.agents);
  const finished = counts.done + counts.failed + counts.skipped;
  const total = run.agents.length;
  const groups = phaseGroups(run);
  return (
    <section
      className="mac-card conversation-workflow"
      data-state={run.state}
      aria-label={`ワークフロー ${run.name ?? ""}`.trim()}
    >
      <header className="conversation-workflow-head">
        <StatusMark {...workMark(run.state)} />
        <span className="conversation-workflow-name">
          {run.name ?? "ワークフロー"}
        </span>
        <span className="conversation-workflow-facts">
          {[
            run.state === "running" ? undefined : WORK_STATE_WORDS[run.state],
            total === 0 ? undefined : `エージェント ${finished}/${total}`,
            elapsed(run.durationMs, run.startedAt, run.state, now),
            run.tokens === undefined
              ? undefined
              : `${tokenCount(run.tokens)} トークン`,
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
  const state: WorkflowAgent["state"] =
    counts.failed > 0
      ? "failed"
      : counts.running > 0
        ? "running"
        : counts.unknown > 0
          ? "unknown"
          : group.agents.length > 0 && counts.queued === 0
            ? "done"
            : "queued";
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const shown = open ?? (counts.running > 0 || counts.failed > 0);
  return (
    <details
      className="conversation-workflow-phase"
      open={shown}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="mac-list-row conversation-workflow-phase-summary">
        <StatusMark {...agentMark(state)} />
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
      ? timeLength(agent.durationMs, { running: true })
      : agent.state === "running" && agent.startedAt !== undefined
        ? timeLength(now - agent.startedAt, { running: true })
        : undefined;
  const detail = agent.error ?? agent.result;
  return (
    <details className="conversation-workflow-agent" data-state={agent.state}>
      <summary className="mac-list-row conversation-workflow-agent-summary">
        <StatusMark {...agentMark(agent.state)} />
        <span className="conversation-workflow-agent-label">{agent.label}</span>
        <span className="conversation-workflow-agent-activity">
          {agentSays(agent)}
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
            agent.tokens === undefined
              ? undefined
              : `${tokenCount(agent.tokens)} トークン`,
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

/** What an agent's row says after its label: what the mark alone does not. */
function agentSays(agent: WorkflowAgent): string | undefined {
  switch (agent.state) {
    case "queued":
    case "skipped":
      return WORKFLOW_AGENT_WORDS[agent.state];
    case "failed":
      return agent.error?.split("\n")[0] ?? WORKFLOW_AGENT_WORDS.failed;
    case "running":
      return agent.activity;
    case "done":
    case "unknown":
      return undefined;
  }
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

type Counts = Readonly<Record<WorkflowAgent["state"], number>>;

function tally(agents: readonly WorkflowAgent[]): Counts {
  const counts = {
    queued: 0,
    running: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    unknown: 0,
  };
  for (const agent of agents) counts[agent.state] += 1;
  return counts;
}

/** The order a phase's counts are said in: what goes first. */
const COUNTED: readonly WorkflowAgent["state"][] = [
  "running",
  "queued",
  "done",
  "failed",
  "skipped",
  "unknown",
];

function countWords(counts: Counts): string {
  const words = COUNTED.filter((state) => counts[state] > 0).map(
    (state) => `${WORKFLOW_AGENT_WORDS[state]} ${String(counts[state])}`,
  );
  return words.length === 0 ? "未開始" : words.join(" · ");
}

function elapsed(
  durationMs: number | undefined,
  startedAt: number | undefined,
  state: WorkflowRun["state"],
  now: number,
): string | undefined {
  if (state === "running" && startedAt !== undefined)
    return timeLength(Math.max(now - startedAt, durationMs ?? 0), {
      running: true,
    });
  return durationMs === undefined
    ? undefined
    : timeLength(durationMs, { running: true });
}
