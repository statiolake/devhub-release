/**
 * Boards whose plan has something to show, for the tests of the diagram and of
 * the popovers over it.
 */

import { anAgentId } from "../../model/ids.testKit";
import { knownItem } from "../../model/github.testKit";
import { taskId, gateId } from "../../model/orchestrationIds";
import {
  regrouped,
  tasksIn,
  aPlanNodeWire,
  aGateWire,
} from "../../ipc/orchestratorBoard.testKit";
import type {
  OrchestratorBoardWire,
  TaskAgentWire,
} from "../../ipc/orchestratorBoard";
import { taskWire } from "./task.fixture";
import { BOARD } from "./orchestratorBoard.testKit";

export const PLAN: OrchestratorBoardWire = {
  ...BOARD,
  tasks: regrouped(BOARD, {
    waiting: [
      taskWire({
        id: taskId(3),
        title: "リリース",
        state: "waiting",
        plan: {
          after: [
            aPlanNodeWire({
              ref: "t2",
              kind: "task",
              short: "%2 の後",
              words: "%2",
            }),
            aPlanNodeWire({
              ref: "g1",
              kind: "gate",
              short: "#9",
              words: "gate=1",
            }),
          ],
          before: [],
          risk: "late",
        },
      }),
    ],
  }),
  plan: {
    gates: [
      aGateWire({
        id: gateId(1),
        ref: "g1",
        state: "open",
        conditions: [
          {
            words: "changed acme/app#9",
            short: "#9 が変わったら",
            full: "#9 が変わったら (changed acme/app#9)",
            urls: ["https://github.com/acme/app/pull/9"],
          },
        ],
        by: "upstream maintainer",
        before: ["t3"],
        stalled: true,
      }),
    ],
  },
};

/** PLAN with question #1's contact agent `a1`, its task's member, in the state given, and a link. */
export function contactPlan(
  agent: Partial<TaskAgentWire>,
): OrchestratorBoardWire {
  const task = tasksIn(PLAN, "answer")[0]!;
  return {
    ...PLAN,
    tasks: regrouped(PLAN, {
      answer: [
        {
          ...task,
          agents: [{ ...task.agents[0]!, ...agent }],
          memberAgentId: anAgentId("a1"),
          escalations: [
            {
              ...task.escalations[0]!,
              agentId: anAgentId("a1"),
              links: ["https://github.com/acme/app/issues/5"],
            },
          ],
        },
      ],
    }),
  };
}

/** A question of a realistic length on a task with an Issue and PRs. */
export function richQuestion(): OrchestratorBoardWire {
  const board = contactPlan({ live: true });
  const asking = tasksIn(board, "answer")[0]!;
  const pull = (number: number) =>
    knownItem(`https://github.com/acme/app/pull/${String(number)}`, {
      title: `PR ${String(number)}`,
    });
  return {
    ...board,
    tasks: regrouped(board, {
      answer: [
        {
          ...asking,
          issue: knownItem("https://github.com/acme/app/issues/5", {
            title: "移行の Issue",
          }),
          pulls: [pull(11), pull(12), pull(13)],
          escalations: asking.escalations.map((one) => ({
            ...one,
            question: {
              ...one.question,
              markdown: [
                "## 背景",
                "本番の `orders` テーブルに列を追加するマイグレーションを、今夜のメンテナンス枠で実行したい。",
                "ステージングでは 3 回流して問題なし。所要は約 4 分、その間は書き込みが止まる。",
                "## 選択肢",
                "1. 今夜実行する（推奨）",
                "2. 来週の枠まで待つ",
                "## 影響",
                ...Array.from(
                  { length: 8 },
                  (_, at) =>
                    `- 影響 ${String(at + 1)}: 下流の集計ジョブは再実行が必要になる。`,
                ),
                "```sql",
                "ALTER TABLE orders ADD COLUMN settled_at timestamptz;",
                "```",
              ].join("\n"),
            },
          })),
          workflow: {
            project: "acme/1",
            reading: { kind: "matched", state: { name: "Review", when: [] } },
          },
        },
      ],
    }),
  } as OrchestratorBoardWire;
}
