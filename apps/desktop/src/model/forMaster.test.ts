import { SOME_MARKS } from "./condition.testKit.js";
import { taskCondition } from "./condition.js";
import { requestId } from "./conversation.js";
import { taskSubject } from "./subject.js";
import { tasksJson, TASKS_FILE_VERSION } from "./tasksStorage/current/file.js";
import { anAgentId } from "./ids.testKit.js";
import type { AgentId } from "./ids.js";
import { troubleId, taskId, type TaskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import type { Trouble } from "./troubles.js";
import {
  escalationState,
  isDraft,
  isHeld,
  isOpen,
  isPending,
  holdEscalation,
  type Escalation,
} from "./escalations.js";
import type { EscalationKind } from "./escalationKinds.js";
import {
  editDraft,
  promoteDraft,
  raiseByDevhub,
  raiseEscalation,
  releaseScreened,
} from "./escalationRules.js";
import {
  forMaster,
  RUNNING_NOTE,
  overrideOf,
  PRECEDENCE,
  applyPrecedence,
  isLiveRequest,
  precedes,
  whatStands,
} from "./forMaster.js";
import { readTasksFile } from "./tasksStorage/read.js";
import type { TasksFile } from "./tasksFile.js";
import { fileWith } from "./tasks.testKit.js";

/** `file` with the leader's escalation of `kind` shown on task `taskId`. */
function shownOn(
  file: TasksFile,
  taskId: TaskId,
  kind: EscalationKind = "approval",
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const raised = raiseEscalation(
    file,
    {
      taskId,
      title: `q on ${String(taskId)}`,
      markdown: "本文",
      origin: "leader",
      kind,
      ...(kind === "approval" ? { step: "publish" } : {}),
      ...(kind === "suppress_event"
        ? { suppress: { event: "ci_failing" as const, subject: "" } }
        : {}),
    },
    10,
  );
  return promoteDraft(raised.file, raised.escalation.id, 11);
}

function report(
  id: number,
  taskId: TaskId,
  patch: Partial<Trouble> = {},
): Trouble {
  return {
    id: troubleId(id),
    taskId,
    blocking: true,
    origin: "member",
    title: `trouble ${String(id)}`,
    markdown: "壊れた",
    at: 5,
    ...patch,
  };
}

describe("what stands on a task for the master (`forMaster`): at most one thing — an escalation or a trouble, never both, never two", () => {
  it("is the oldest trouble alone when one stands, else the strongest escalation alone — over every mix of them", () => {
    for (const escalations of [0, 1, 2])
      for (const troubles of [0, 1, 2]) {
        const stands = whatStands(
          Array.from({ length: escalations }, (_, index) => index),
          Array.from({ length: troubles }, (_, index) =>
            report(index + 1, taskId(1)),
          ),
        );
        expect(stands.troubles).toEqual(
          troubles > 0 ? [report(1, taskId(1))] : [],
        );
        expect(stands.escalations).toEqual(
          troubles > 0 || escalations === 0 ? [] : [0],
        );
        expect(
          stands.troubles.length > 0 && stands.escalations.length > 0,
        ).toBe(false);
      }
  });

  it("is no trouble the person said they know of: what it held back stands", () => {
    const seen = report(1, taskId(1), { seen: { at: 1 } });
    const unseen = report(2, taskId(1));
    expect(whatStands([7], [seen])).toEqual({
      troubles: [],
      escalations: [7],
    });
    expect(whatStands([7], [seen, unseen])).toEqual({
      troubles: [unseen],
      escalations: [],
    });
  });

  it("of two open reports on a task the older stands and the later waits; the earlier handled, the later stands", () => {
    const later = report(9, taskId(1));
    const earlier = report(4, taskId(1));
    expect(forMaster(taskId(1), [], [later, earlier]).troubles).toEqual([
      earlier,
    ]);
    expect(
      forMaster(
        taskId(1),
        [],
        [later, { ...earlier, handled: { at: 30, how: "close" } }],
      ).troubles,
    ).toEqual([later]);
  });

  it("reads a task's own: its open reports (blocking on it, or a separate one on its own task) — never one handled, nor a separate one about it from its own task", () => {
    const { file, escalation } = shownOn(fileWith(2), taskId(1));
    expect(forMaster(taskId(1), file.escalations, []).escalations).toEqual([
      escalation,
    ]);
    // A separate report lives on its own task (2), naming task 1: task 1's
    // escalation stands; task 2 has the report.
    const separate = report(1, taskId(2), {
      blocking: false,
      about: taskId(1),
    });
    expect(forMaster(taskId(1), file.escalations, [separate])).toEqual({
      troubles: [],
      escalations: [escalation],
    });
    expect(forMaster(taskId(2), file.escalations, [separate]).troubles).toEqual(
      [separate],
    );
    // Handled, it stands no more.
    const handled = report(2, taskId(1), { handled: { at: 20, how: "close" } });
    expect(
      forMaster(taskId(1), file.escalations, [handled]).escalations,
    ).toEqual([escalation]);
    // Blocking on task 1: the report alone.
    const blocking = report(3, taskId(1));
    expect(forMaster(taskId(1), file.escalations, [blocking])).toEqual({
      troubles: [blocking],
      escalations: [],
    });
  });
});

describe("the precedence rule (`overrideOf`): what is shown gives way to something stronger on its task", () => {
  it("a trouble holds every kind shown — back to its draft — those that stand through a running member included; running withdraws only those whose premise a run changes, and first", () => {
    for (const kind of [
      "approval",
      "question",
      "done",
      "suppress_event",
    ] as const) {
      const { escalation } = shownOn(fileWith(1), taskId(1), kind);
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [report(7, taskId(1))],
          running: false,
        }),
      ).toEqual({ by: "held", under: { kind: "trouble", id: 7 } });
      // Running withdraws what it withdraws, a report or not.
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [report(7, taskId(1))],
          running: true,
        }),
      ).toEqual(
        kind === "suppress_event"
          ? { by: "held", under: { kind: "trouble", id: 7 } }
          : { by: "running" },
      );
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [],
          running: true,
        }),
      ).toEqual(kind === "suppress_event" ? undefined : { by: "running" });
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [],
          running: false,
        }),
      ).toBe(undefined);
      // A report on another task, or handled, overrides nothing here.
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [
            report(8, taskId(2)),
            report(9, taskId(1), { handled: { at: 20, how: "retry" } }),
          ],
          running: false,
        }),
      ).toBe(undefined);
      // Held, a report changes nothing more; running withdraws it as it
      // would have shown.
      const held = holdEscalation(
        escalation,
        { kind: "trouble", id: troubleId(7) },
        30,
      );
      expect(isHeld(held)).toBe(true);
      expect(
        overrideOf(held, {
          escalations: [held],
          troubles: [report(7, taskId(1))],
          running: false,
        }),
      ).toBe(undefined);
      expect(
        overrideOf(held, {
          escalations: [held],
          troubles: [report(7, taskId(1))],
          running: true,
        }),
      ).toEqual(kind === "suppress_event" ? undefined : { by: "running" });
    }
    // DevHub's live requests (a prompt, a browser ask) too.
    for (const kind of [
      "permission",
      "browser_handover",
      "credential_question",
    ] as const) {
      const raised = raiseByDevhub(
        fileWith(1),
        {
          taskId: taskId(1),
          condition: taskCondition(kind, taskId(1), SOME_MARKS[kind]),
          title: "DevHub",
          markdown: "待っている",
        },
        taskId(1),
        20,
      ).raised.escalation;
      expect(
        overrideOf(raised, {
          escalations: [raised],
          troubles: [report(7, taskId(1))],
          running: false,
        }),
      ).toEqual({ by: "held", under: { kind: "trouble", id: 7 } });
    }
    expect(RUNNING_NOTE).toBe("メンバーが動き出したので取り下げ");
  });

  it("one in the leader's screening is held too, and comes back to screening by the draft's promotion; released, it comes back to the board as released", () => {
    const raised = raiseEscalation(
      fileWith(1),
      {
        taskId: taskId(1),
        title: "q",
        markdown: "本文",
        origin: "member",
        kind: "question",
        raisedBy: anAgentId("w"),
        screening: {},
      },
      10,
    );
    const screening = promoteDraft(raised.file, raised.escalation.id, 11);
    expect(escalationState(screening.escalation)).toBe("screening");
    expect(
      overrideOf(screening.escalation, {
        escalations: [screening.escalation],
        troubles: [report(7, taskId(1))],
        running: false,
      }),
    ).toEqual({ by: "held", under: { kind: "trouble", id: 7 } });
    expect(
      overrideOf(screening.escalation, {
        escalations: [screening.escalation],
        troubles: [],
        running: true,
      }),
    ).toEqual({ by: "running" });
    const heldFile = applyPrecedence(
      { ...screening.file, troubles: [report(7, taskId(1))] },
      40,
    ).file;
    const held = heldFile.escalations[0]!;
    expect(isDraft(held) && isHeld(held)).toBe(true);
    expect(
      escalationState(promoteDraft(heldFile, held.id, 50).escalation),
    ).toBe("screening");
    // Not amended while held: the person may have read it.
    expect(() =>
      editDraft(heldFile, held.id, undefined, { title: "x" }),
    ).toThrow(/いまは trouble 7 の下で待っている/u);
    // A second raise is never refused: it is another draft beside it.
    expect(
      escalationState(
        raiseEscalation(
          heldFile,
          {
            taskId: taskId(1),
            title: "q2",
            markdown: "本文",
            origin: "leader",
            kind: "question",
          },
          60,
        ).escalation,
      ),
    ).toBe("draft");
    const released = releaseScreened(
      screening.file,
      screening.escalation.id,
      "leader",
      "マスターにしか決められない",
      12,
    );
    expect(
      overrideOf(released.escalation, {
        escalations: [released.escalation],
        troubles: [report(7, taskId(1))],
        running: false,
      }),
    ).toEqual({ by: "held", under: { kind: "trouble", id: 7 } });
    const back = promoteDraft(
      {
        ...released.file,
        escalations: [
          holdEscalation(
            released.escalation,
            { kind: "trouble", id: troubleId(7) },
            41,
          ),
        ],
      },
      released.escalation.id,
      51,
    ).escalation;
    expect(escalationState(back)).toBe("open");
    expect(back.screening).toEqual(released.escalation.screening);
  });

  it("DevHub's raise on a task where a trouble stands is never made beside it: a DevHub bug, thrown (its caller holds it)", () => {
    const file = { ...fileWith(1), troubles: [report(1, taskId(1))] };
    expect(() =>
      raiseByDevhub(
        file,
        {
          taskId: taskId(1),
          condition: {
            subject: taskSubject(taskId(1)),
            kind: "permission",
            marks: { agentId: anAgentId("a"), request: requestId("r1") },
          },
          title: "DevHub",
          markdown: "待っている",
        },
        taskId(1),
        20,
      ),
    ).toThrow(/DevHub bug: .*trouble 1 stands: never both/u);
  });
});

describe("stored with both on one task (before the rule of one)", () => {
  const both = (): TasksFile => {
    const first = shownOn(fileWith(3), taskId(1));
    const second = shownOn(first.file, taskId(2));
    return {
      ...second.file,
      troubles: [
        report(1, taskId(1)),
        // Separate, on task 3, about task 2: task 2's escalation stands.
        report(2, taskId(3), { blocking: false, about: taskId(2) }),
      ],
      nextTrouble: 3,
    };
  };

  it("is normalised once on load: the escalation shown beside a report put back to its task's draft (held, never withdrawn), said in a line; the rest as it was", () => {
    const { file, said, from } = readTasksFile(
      JSON.parse(JSON.stringify(tasksJson(both()))),
      99,
    );
    const one = file.escalations.find((each) => each.taskId === 1)!;
    expect(one.withdrawn).toBeUndefined();
    expect(one.draft).toEqual({
      held: { at: 99, under: { kind: "trouble", id: 1 } },
    });
    expect(file.escalations.filter(isOpen).map((each) => each.taskId)).toEqual([
      2,
    ]);
    expect(said).toEqual([
      `!${String(one.id)}「q on 1」 (approval) on %1 was put back to its task's draft: trouble 1 stands on that task, and a task shows one thing at a time; it is shown again once that is over.`,
    ]);
    expect(from).toBe(TASKS_FILE_VERSION);
    for (const task of [1, 2, 3])
      expect(
        forMaster(taskId(task), file.escalations, file.troubles).troubles
          .length > 0 &&
          file.escalations.some(
            (each) => each.taskId === task && isPending(each),
          ),
      ).toBe(false);
    // Read back again (its held draft round-trips), nothing more is said.
    const again = readTasksFile(
      JSON.parse(JSON.stringify(tasksJson(file))),
      100,
    );
    expect(again.said).toEqual([]);
    expect(again.file.escalations).toEqual(file.escalations);
  });

  it("is applied once: read again, nothing changes and nothing is said", () => {
    const once = applyPrecedence(both(), 99).file;
    const again = applyPrecedence(once, 100);
    expect(again.said).toEqual([]);
    expect(again.file).toBe(once);
  });
});

/** `file` with DevHub's live request (a CLI's prompt of `agent`) raised on task `taskId`, as raised. */
function liveOn(
  file: TasksFile,
  taskId: TaskId,
  agent: AgentId,
  now = 20,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const { file: next, raised } = raiseByDevhub(
    file,
    {
      taskId,
      condition: {
        subject: taskSubject(taskId),
        kind: "permission",
        marks: { agentId: agent, request: requestId("r1") },
      },
      title: `権限の確認: ${agent}`,
      markdown: "待っている",
      agentId: agent,
    },
    taskId,
    now,
  );
  if (raised.kind !== "raised") throw new Error("not raised");
  return { file: next, escalation: raised.escalation };
}

/** The pending escalations and open reports on each task of `file`: never more than one. */
function standingCounts(file: TasksFile): readonly number[] {
  return file.tasks.map(
    (task) =>
      file.escalations.filter((one) => one.taskId === task.id && isPending(one))
        .length +
      file.troubles.filter(
        (one) => one.taskId === task.id && one.handled === undefined,
      ).length,
  );
}

describe("the order on a task (`PRECEDENCE`): a trouble, a member's live request, any other escalation — of one rank the older; the rest held back to the task's draft", () => {
  it("is said once, in one place", () => {
    expect(PRECEDENCE).toEqual(["trouble", "live", "ask"]);
  });

  it("a member's live request raised where an ask is shown takes the task: the ask is held under it, never beside it, and comes back once the request is over", () => {
    for (const kind of [
      "approval",
      "question",
      "done",
      "suppress_event",
    ] as const) {
      const shown = shownOn(fileWith(1), taskId(1), kind);
      const live = liveOn(shown.file, taskId(1), anAgentId("a1"));
      expect(isLiveRequest(live.escalation)).toBe(true);
      expect(isLiveRequest(shown.escalation)).toBe(false);
      // What `raiseByDevhub` wrote has both pending; the precedence (every
      // write of the store) leaves one.
      const { file, said } = applyPrecedence(live.file, 21);
      expect(standingCounts(file)).toEqual([1]);
      const ask = file.escalations.find(
        (one) => one.id === shown.escalation.id,
      )!;
      expect(ask.draft).toEqual({
        held: { at: 21, under: { kind: "escalation", id: live.escalation.id } },
      });
      expect(said).toEqual([
        `!${String(ask.id)}「q on 1」 (${kind}) on %1 was put back to its task's draft: !${String(live.escalation.id)} stands on that task, and a task shows one thing at a time; it is shown again once that is over.`,
      ]);
      expect(forMaster(taskId(1), file.escalations, []).escalations).toEqual([
        live.escalation,
      ]);
      expect(
        overrideOf(shown.escalation, {
          escalations: live.file.escalations,
          troubles: [],
          running: false,
        }),
      ).toEqual({
        by: "held",
        under: { kind: "escalation", id: live.escalation.id },
      });
      expect(
        overrideOf(live.escalation, {
          escalations: live.file.escalations,
          troubles: [],
          running: false,
        }),
      ).toBe(undefined);
      // Held under it, not amended, named.
      expect(() => editDraft(file, ask.id, undefined, { title: "x" })).toThrow(
        new RegExp(
          `いまは !${String(live.escalation.id)} の下で待っている`,
          "u",
        ),
      );
      // A trouble outranks the live request in turn: it is held under
      // the report, the ask stays held.
      const reported = applyPrecedence(
        { ...file, troubles: [report(1, taskId(1))] },
        30,
      ).file;
      expect(standingCounts(reported)).toEqual([1]);
      expect(
        reported.escalations.find((one) => one.id === live.escalation.id)
          ?.draft,
      ).toEqual({ held: { at: 30, under: { kind: "trouble", id: 1 } } });
    }
  });

  it("a live request raised where an older one is shown waits held under it; of the drafts, the live request comes back before the ask", () => {
    const shown = shownOn(fileWith(1), taskId(1));
    const first = liveOn(shown.file, taskId(1), anAgentId("a1"), 20);
    const second = liveOn(
      applyPrecedence(first.file, 20).file,
      taskId(1),
      anAgentId("a2"),
      25,
    );
    const { file } = applyPrecedence(second.file, 25);
    expect(standingCounts(file)).toEqual([1]);
    expect(forMaster(taskId(1), file.escalations, []).escalations[0]?.id).toBe(
      first.escalation.id,
    );
    const held = file.escalations.find(
      (one) => one.id === second.escalation.id,
    )!;
    expect(held.draft).toEqual({
      held: { at: 25, under: { kind: "escalation", id: first.escalation.id } },
    });
    // Its condition still stands: not raised twice.
    expect(
      raiseByDevhub(
        file,
        {
          taskId: taskId(1),
          condition: second.escalation.condition!,
          title: "again",
          markdown: "again",
        },
        taskId(1),
        26,
      ).raised.kind,
    ).toBe("stands");
    // The drafts in the order they come back: the held live request, then
    // the ask (older, but outranked).
    expect(
      file.escalations
        .filter(isDraft)
        .sort(precedes)
        .map((one) => one.id),
    ).toEqual([second.escalation.id, shown.escalation.id]);
  });

  it("an ask in the leader's screening is held under a live request as under a report, and comes back to screening", () => {
    const raised = raiseEscalation(
      fileWith(1),
      {
        taskId: taskId(1),
        title: "q",
        markdown: "本文",
        origin: "member",
        kind: "question",
        raisedBy: anAgentId("w"),
        screening: {},
      },
      10,
    );
    const screening = promoteDraft(raised.file, raised.escalation.id, 11);
    const live = liveOn(screening.file, taskId(1), anAgentId("w"));
    const { file } = applyPrecedence(live.file, 21);
    const held = file.escalations.find(
      (one) => one.id === screening.escalation.id,
    )!;
    expect(isHeld(held)).toBe(true);
    expect(
      escalationState(
        promoteDraft(
          {
            ...file,
            escalations: file.escalations.filter(
              (one) => one.id !== live.escalation.id,
            ),
          },
          held.id,
          40,
        ).escalation,
      ),
    ).toBe("screening");
  });
});

describe("stored with two escalations shown on one task (before the rule of one)", () => {
  it("is normalised once on load: the outranked one held under the one that stands, said; read again, nothing more", () => {
    const shown = shownOn(fileWith(1), taskId(1));
    const live = liveOn(shown.file, taskId(1), anAgentId("a1"));
    const { file, said } = readTasksFile(
      JSON.parse(JSON.stringify(tasksJson(live.file))),
      99,
    );
    expect(standingCounts(file)).toEqual([1]);
    expect(
      file.escalations.find((one) => one.id === shown.escalation.id)?.draft,
    ).toEqual({
      held: { at: 99, under: { kind: "escalation", id: live.escalation.id } },
    });
    expect(said).toHaveLength(1);
    const again = readTasksFile(
      JSON.parse(JSON.stringify(tasksJson(file))),
      100,
    );
    expect(again.said).toEqual([]);
    expect(again.file.escalations).toEqual(file.escalations);
  });
});
