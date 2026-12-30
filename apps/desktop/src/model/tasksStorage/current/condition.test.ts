import {
  aNumberedAgentId,
  anEscalationId,
  aTaskId,
} from "../../ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  CONDITION_KINDS,
  type ConditionKind,
  conditionOn,
  type MarksOf,
} from "../../condition.js";
import { SOME_MARKS } from "../../condition.testKit.js";
import { linkId } from "../../github.js";
import { taskSubject } from "../../subject.js";
import { conditionFrom, conditionJson } from "./condition.js";

const AGENT = aNumberedAgentId(1);
const PR = "https://github.com/acme/app/pull/9";
const ISSUE = "https://github.com/acme/app/issues/2";

/** The marks of each kind as the tasks files hold them; a pull request by either of its pages. */
const STORED: Record<ConditionKind, string> = {
  start_member: "none",
  no_progress: "0c3f",
  start_failed: "beside a member",
  wait_unrecorded: '[["wait_unrecorded",1],["workflow In progress",1]]',
  workflow_unmatched:
    '["guard","Plan review","leave","Implement",{"lane":"Doing","assignees":["alice"]},"open"]',
  cleanup_leftovers: "9ab1",
  gate_overdue: "1700000000000",
  direct_talk: "1700000000001",
  report_withdrawn: "1700000000002",
  card_held: "1700000000003",
  screening: `escalation ${anEscalationId(12)}`,
  question: `member_question agent=${AGENT} request=q1`,
  untracked_issue: "",
  shared_issue: `${ISSUE} ${aTaskId(1)} ${aTaskId(3)}`,
  dependency_sync: `untracked blocker ${ISSUE} ${aTaskId(1)}`,
  illegal_wait: "77de",
  usage_limit: `agent=${AGENT} cli=claude entry=e 1`,
  agent_untasked: "untasked",
  gate_check: "slot 2",
  gate_removed: "gate=3 を %1 から外した",
  links_changed: "- %1「A」: リンクのラベルを外した (1 件)",
  workflow_reset: "%1 を最初の状態へ戻した",
  emitted: "custom.deploy staging OK",
  ci_failing: `${PR}@abc1234`,
  review_comments: PR,
  pr_under_closed_issue: `${PR} ${ISSUE}`,
  comment: ISSUE,
  conflict: PR,
  mention: `${ISSUE}@2026-12-01T00:00:00Z`,
  pr_closed: `${PR} merged`,
  issue_closed: ISSUE,
  review_approved: PR,
  changes_requested: PR,
  cards_closed: `${ISSUE} closed,${PR} merged`,
  permission: `agent=${AGENT} request=r 1`,
  question_untasked: "r1",
  member_stopped: `agent=${AGENT}`,
  browser_handover: `agent=${AGENT} since=5`,
  credential_question: `agent=${AGENT} question=q3 since=5`,
  words_untaken: `agent=${AGENT}`,
  interrupt_failed: `agent=${AGENT}`,
  wait_again: `agent=${AGENT}`,
  leader_wait: `agent=${AGENT}`,
  task_stalled: "failed leader_turn",
  shared_cause: "no_profile",
  unseen_words: "unclear",
  trouble_same: "failed",
};

const subject = taskSubject(aTaskId(1));

function other<K extends ConditionKind>(
  kind: K,
  marks: MarksOf[K],
  text: string,
) {
  return [kind, conditionOn(subject, kind, marks), text] as const;
}

describe("a condition as the tasks file keeps it", () => {
  it.each(CONDITION_KINDS)("%s: reads, and is written the same", (kind) => {
    const stored = { subject: `task ${aTaskId(1)}`, kind, marks: STORED[kind] };
    const read = conditionFrom(stored);
    expect(read).toEqual({ subject, kind, marks: SOME_MARKS[kind] });
    expect(conditionJson(read!)).toEqual({
      ...stored,
      marks: stored.marks.replaceAll(PR, linkId(PR)),
    });
  });

  it.each([
    other("start_failed", "failing", "failing"),
    other("wait_unrecorded", {}, '[["wait_unrecorded",1]]'),
    other("workflow_unmatched", null, '[["workflow_unmatched",1]]'),
    other("dependency_sync", { kind: "refused" }, "blockedBy refused"),
    other("dependency_sync", { kind: "cycle", line: "%1 → %2" }, "%1 → %2"),
    other("ci_failing", { card: linkId(PR) }, `${linkId(PR)}@?`),
    other(
      "task_stalled",
      { kind: "stood", step: "closing" },
      "stood wait closing",
    ),
    other(
      "task_stalled",
      { kind: "tell", event: "ci_failing", rung: "member" },
      "stood tell ci_failing member",
    ),
    other("shared_cause", { kind: "github" }, "github"),
    other(
      "shared_cause",
      { kind: "card", key: linkId(ISSUE) },
      `card ${ISSUE}`,
    ),
  ])("%s: its other marks read, and are written the same", (_, one, text) => {
    expect(conditionJson(one).marks).toBe(text);
    expect(conditionFrom({ ...conditionJson(one), marks: text })).toEqual(one);
  });

  it("does not read where its marks are not its kind's", () => {
    for (const [kind, marks] of [
      ["permission", "purpose=member"],
      ["usage_limit", `agent=${AGENT} cli=gone entry=e`],
      ["screening", "x"],
      ["gate_overdue", '[["gate_overdue g1",1]]'],
      ["task_stalled", "failed something_else"],
      ["unseen_words", "x"],
      ["ci_failing", ""],
    ] as const)
      expect(
        conditionFrom({ subject: "devhub", kind, marks }),
        kind,
      ).toBeUndefined();
  });
});
