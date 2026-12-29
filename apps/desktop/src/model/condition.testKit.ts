/** Marks of every kind of condition, for tests. */

import type { MarksOf } from "./condition.js";
import { entryId, requestId } from "./conversation.js";
import { linkId } from "./github.js";
import { anAgentId } from "./ids.testKit.js";
import { escalationId, taskId } from "./orchestrationIds.js";

const AGENT = anAgentId("a1");
const PULL = linkId("https://github.com/acme/app/pull/9");
const ISSUE = linkId("https://github.com/acme/app/issues/2");

export const SOME_MARKS: MarksOf = {
  start_member: null,
  no_progress: "0c3f",
  start_failed: "beside a member",
  wait_unrecorded: { state: "In progress" },
  workflow_unmatched: {
    from: "Plan review",
    breach: "leave",
    state: "Implement",
    placement: { lane: "Doing", assignees: ["alice"] },
    issue: "open",
  },
  cleanup_leftovers: "9ab1",
  gate_overdue: 1_700_000_000_000,
  direct_talk: 1_700_000_000_001,
  report_withdrawn: 1_700_000_000_002,
  card_held: 1_700_000_000_003,
  screening: escalationId(12),
  question: { agentId: AGENT, request: requestId("q1") },
  untracked_issue: null,
  shared_issue: { issue: ISSUE, tasks: [taskId(1), taskId(3)] },
  dependency_sync: { kind: "untracked", blocker: ISSUE, before: taskId(1) },
  illegal_wait: "77de",
  usage_limit: { agentId: AGENT, cli: "claude", entry: entryId("e 1") },
  agent_untasked: null,
  gate_check: 2,
  gate_removed: "gate=3 を %1 から外した",
  links_changed: "- %1「A」: リンクのラベルを外した (1 件)",
  workflow_reset: "%1 を最初の状態へ戻した",
  emitted: { type: "custom.deploy", text: "staging OK" },
  ci_failing: { card: PULL, head: "abc1234" },
  review_comments: PULL,
  pr_under_closed_issue: { card: PULL, issue: ISSUE },
  comment: ISSUE,
  conflict: PULL,
  mention: { card: ISSUE, at: "2026-12-01T00:00:00Z" },
  pr_closed: { card: PULL, state: "merged" },
  issue_closed: ISSUE,
  review_approved: PULL,
  changes_requested: PULL,
  cards_closed: [
    { card: ISSUE, state: "closed" },
    { card: PULL, state: "merged" },
  ],
  permission: { agentId: AGENT, request: requestId("r 1") },
  question_untasked: requestId("r1"),
  member_stopped: AGENT,
  browser_handover: { agentId: AGENT, since: 5 },
  credential_question: { agentId: AGENT, question: "q3", since: 5 },
  words_untaken: AGENT,
  interrupt_failed: AGENT,
  wait_again: AGENT,
  leader_wait: AGENT,
  task_stalled: { kind: "failed", act: "leader_turn" },
  shared_cause: { kind: "no_profile" },
  unseen_words: "unclear",
  trouble_same: "failed",
};
