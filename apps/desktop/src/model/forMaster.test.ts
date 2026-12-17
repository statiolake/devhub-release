import { describe, expect, it } from "vitest";
import type { Trouble } from "./troubles.js";
import {
  escalationState,
  isDraft,
  isHeld,
  isOpen,
  isPending,
  holdEscalation,
  RETIRED_STOP_NOTE,
  type Escalation,
  type EscalationKind,
} from "./escalations.js";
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
import { readTasksFile } from "./taskMigration.js";
import { EMPTY_TASKS, createTask, type TasksFile } from "./tasks.js";

function fileWith(count: number): TasksFile {
  const tasks = Array.from({ length: count }, (_, index) =>
    createTask(index + 1, { title: `task ${String(index + 1)}` }, 0),
  );
  return { ...EMPTY_TASKS, nextTask: count + 1, tasks };
}

/** `file` with the leader's escalation of `kind` shown on task `taskId`. */
function shownOn(
  file: TasksFile,
  taskId: number,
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
  taskId: number,
  patch: Partial<Trouble> = {},
): Trouble {
  return {
    id,
    taskId,
    blocking: true,
    origin: "agent",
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
          Array.from({ length: troubles }, (_, index) => `b${String(index)}`),
        );
        expect(stands.troubles).toEqual(troubles > 0 ? ["b0"] : []);
        expect(stands.escalations).toEqual(
          troubles > 0 || escalations === 0 ? [] : [0],
        );
        expect(
          stands.troubles.length > 0 && stands.escalations.length > 0,
        ).toBe(false);
      }
  });

  it("of two open reports on a task the older stands and the later waits; the earlier handled, the later stands", () => {
    const later = report(9, 1);
    const earlier = report(4, 1);
    expect(forMaster(1, [], [later, earlier]).troubles).toEqual([earlier]);
    expect(
      forMaster(
        1,
        [],
        [later, { ...earlier, handled: { at: 30, how: "close" } }],
      ).troubles,
    ).toEqual([later]);
  });

  it("reads a task's own: its open reports (blocking on it, or a separate one on its own task) — never one handled, nor a separate one about it from its own task", () => {
    const { file, escalation } = shownOn(fileWith(2), 1);
    expect(forMaster(1, file.escalations, []).escalations).toEqual([
      escalation,
    ]);
    // A separate report lives on its own task (2), naming task 1: task 1's
    // escalation stands; task 2 has the report.
    const separate = report(1, 2, { blocking: false, about: 1 });
    expect(forMaster(1, file.escalations, [separate])).toEqual({
      troubles: [],
      escalations: [escalation],
    });
    expect(forMaster(2, file.escalations, [separate]).troubles).toEqual([
      separate,
    ]);
    // Handled, it stands no more.
    const handled = report(2, 1, { handled: { at: 20, how: "close" } });
    expect(forMaster(1, file.escalations, [handled]).escalations).toEqual([
      escalation,
    ]);
    // Blocking on task 1: the report alone.
    const blocking = report(3, 1);
    expect(forMaster(1, file.escalations, [blocking])).toEqual({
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
      const { escalation } = shownOn(fileWith(1), 1, kind);
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [report(7, 1)],
          running: false,
        }),
      ).toEqual({ by: "held", under: { trouble: 7 } });
      // Running withdraws what it withdraws, a report or not.
      expect(
        overrideOf(escalation, {
          escalations: [escalation],
          troubles: [report(7, 1)],
          running: true,
        }),
      ).toEqual(
        kind === "suppress_event"
          ? { by: "held", under: { trouble: 7 } }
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
            report(8, 2),
            report(9, 1, { handled: { at: 20, how: "retry" } }),
          ],
          running: false,
        }),
      ).toBe(undefined);
      // Held, a report changes nothing more; running withdraws it as it
      // would have shown.
      const held = holdEscalation(escalation, { trouble: 7 }, 30);
      expect(isHeld(held)).toBe(true);
      expect(
        overrideOf(held, {
          escalations: [held],
          troubles: [report(7, 1)],
          running: false,
        }),
      ).toBe(undefined);
      expect(
        overrideOf(held, {
          escalations: [held],
          troubles: [report(7, 1)],
          running: true,
        }),
      ).toEqual(kind === "suppress_event" ? undefined : { by: "running" });
    }
    // DevHub's live requests (a prompt, a browser ask) too.
    for (const kind of ["permission", "browser_handover"]) {
      const raised = raiseByDevhub(
        fileWith(1),
        {
          taskId: 1,
          condition: { subject: "task 1", kind, marks: "agent=a1" },
          title: "DevHub",
          markdown: "待っている",
        },
        1,
        20,
      ).raised.escalation;
      expect(
        overrideOf(raised, {
          escalations: [raised],
          troubles: [report(7, 1)],
          running: false,
        }),
      ).toEqual({ by: "held", under: { trouble: 7 } });
    }
    expect(RUNNING_NOTE).toBe("メンバーが動き出したので取り下げ");
  });

  it("one in the leader's screening is held too, and comes back to screening by the draft's promotion; released, it comes back to the board as released", () => {
    const raised = raiseEscalation(
      fileWith(1),
      {
        taskId: 1,
        title: "q",
        markdown: "本文",
        origin: "member",
        kind: "question",
        screeningBy: "w",
      },
      10,
    );
    const screening = promoteDraft(raised.file, raised.escalation.id, 11);
    expect(escalationState(screening.escalation)).toBe("screening");
    expect(
      overrideOf(screening.escalation, {
        escalations: [screening.escalation],
        troubles: [report(7, 1)],
        running: false,
      }),
    ).toEqual({ by: "held", under: { trouble: 7 } });
    expect(
      overrideOf(screening.escalation, {
        escalations: [screening.escalation],
        troubles: [],
        running: true,
      }),
    ).toEqual({ by: "running" });
    const heldFile = applyPrecedence(
      { ...screening.file, troubles: [report(7, 1)] },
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
            taskId: 1,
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
        troubles: [report(7, 1)],
        running: false,
      }),
    ).toEqual({ by: "held", under: { trouble: 7 } });
    const back = promoteDraft(
      {
        ...released.file,
        escalations: [holdEscalation(released.escalation, { trouble: 7 }, 41)],
      },
      released.escalation.id,
      51,
    ).escalation;
    expect(escalationState(back)).toBe("open");
    expect(back.screened).toEqual(released.escalation.screened);
  });

  it("DevHub's raise on a task where a trouble stands is never made beside it: a DevHub bug, thrown (its caller holds it)", () => {
    const file = { ...fileWith(1), troubles: [report(1, 1)] };
    expect(() =>
      raiseByDevhub(
        file,
        {
          taskId: 1,
          condition: { subject: "task 1", kind: "permission", marks: "a" },
          title: "DevHub",
          markdown: "待っている",
        },
        1,
        20,
      ),
    ).toThrow(/DevHub bug: .*trouble 1 stands: never both/u);
  });
});

describe("stored with both on one task (before the owner's ruling)", () => {
  const both = (): TasksFile => {
    const first = shownOn(fileWith(3), 1);
    const second = shownOn(first.file, 2);
    return {
      ...second.file,
      troubles: [
        report(1, 1),
        // Separate, on task 3, about task 2: task 2's escalation stands.
        report(2, 3, { blocking: false, about: 2 }),
      ],
      nextTrouble: 3,
    };
  };

  it("is normalised once on load: the escalation shown beside a report put back to its task's draft (held, never withdrawn), said in a line; the rest as it was", () => {
    const { file, said, aside } = readTasksFile(
      JSON.parse(JSON.stringify(both())),
      "/d/tasks.json",
      99,
    );
    const one = file.escalations.find((each) => each.taskId === 1)!;
    expect(one.withdrawn).toBeUndefined();
    expect(one.draft).toEqual({ held: { at: 99, trouble: 1 } });
    expect(file.escalations.filter(isOpen).map((each) => each.taskId)).toEqual([
      2,
    ]);
    expect(said).toEqual([
      `!${String(one.id)}「q on 1」 (approval) on %1 was put back to its task's draft: trouble 1 stands on that task, and a task shows one thing at a time; it is shown again once that is over.`,
    ]);
    expect(aside).toBe(`/d/tasks.json.v${String(file.version)}.migrated`);
    for (const task of [1, 2, 3])
      expect(
        forMaster(task, file.escalations, file.troubles ?? []).troubles.length >
          0 &&
          file.escalations.some(
            (each) => each.taskId === task && isPending(each),
          ),
      ).toBe(false);
    // Read back again (its held draft round-trips), nothing more is said.
    const again = readTasksFile(
      JSON.parse(JSON.stringify(file)),
      "/d/tasks.json",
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

describe("escalations stored under the kinds of before #194: read as what they are now, in one place", () => {
  it("a proceed naming a step is its approval; one naming none, a blocked_by_mechanism and an observed are questions; a member's stop still pending is withdrawn (a trouble now), said", () => {
    let file = fileWith(5);
    for (const [task, kind] of [
      [1, "approval"],
      [2, "question"],
      [3, "question"],
      [4, "question"],
      [5, "question"],
    ] as const)
      file = shownOn(file, task, kind).file;
    const stored = JSON.parse(JSON.stringify(file)) as {
      escalations: Record<string, unknown>[];
    };
    const on = (task: number) =>
      stored.escalations.find((one) => one["taskId"] === task)!;
    on(1)["kind"] = "proceed"; // its step kept
    on(2)["kind"] = "proceed";
    on(3)["kind"] = "blocked_by_mechanism";
    on(4)["kind"] = "observed";
    Object.assign(on(5), {
      kind: "sign_in",
      origin: "devhub",
      condition: { subject: "task 5", kind: "sign_in", marks: "a1" },
    });
    const { file: read, said } = readTasksFile(stored, "/d/tasks.json", 99);
    const of = (task: number) =>
      read.escalations.find((one) => one.taskId === task)!;
    expect([1, 2, 3, 4, 5].map((task) => of(task).kind)).toEqual([
      "approval",
      "question",
      "question",
      "question",
      "question",
    ]);
    expect(of(1).step).toBe("publish");
    expect(of(2).step).toBeUndefined();
    // Their buttons as they were raised.
    expect(of(1).question.options).toEqual(["すすめてよい", "直してほしい"]);
    expect([1, 2, 3, 4].map((task) => isOpen(of(task)))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(of(5).withdrawn).toEqual({ at: 99, note: RETIRED_STOP_NOTE });
    expect(said).toEqual([
      expect.stringContaining("(a member's stop, sign_in) was withdrawn"),
    ]);
    // Read again, nothing more is said, nothing changes.
    const again = readTasksFile(
      JSON.parse(JSON.stringify(read)),
      "/d/tasks.json",
      100,
    );
    expect(again.said).toEqual([]);
    expect(again.file.escalations).toEqual(read.escalations);
  });
});

/** `file` with DevHub's live request (a CLI's prompt of `agent`) raised on task `taskId`, as raised. */
function liveOn(
  file: TasksFile,
  taskId: number,
  agent: string,
  now = 20,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const { file: next, raised } = raiseByDevhub(
    file,
    {
      taskId,
      condition: {
        subject: `task ${String(taskId)}`,
        kind: "permission",
        marks: `agent=${agent}`,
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
      (file.troubles ?? []).filter(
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
      const shown = shownOn(fileWith(1), 1, kind);
      const live = liveOn(shown.file, 1, "a1");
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
        held: { at: 21, escalation: live.escalation.id },
      });
      expect(said).toEqual([
        `!${String(ask.id)}「q on 1」 (${kind}) on %1 was put back to its task's draft: !${String(live.escalation.id)} stands on that task, and a task shows one thing at a time; it is shown again once that is over.`,
      ]);
      expect(forMaster(1, file.escalations, []).escalations).toEqual([
        live.escalation,
      ]);
      expect(
        overrideOf(shown.escalation, {
          escalations: live.file.escalations,
          troubles: [],
          running: false,
        }),
      ).toEqual({ by: "held", under: { escalation: live.escalation.id } });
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
        { ...file, troubles: [report(1, 1)] },
        30,
      ).file;
      expect(standingCounts(reported)).toEqual([1]);
      expect(
        reported.escalations.find((one) => one.id === live.escalation.id)
          ?.draft,
      ).toEqual({ held: { at: 30, trouble: 1 } });
    }
  });

  it("a live request raised where an older one is shown waits held under it; of the drafts, the live request comes back before the ask", () => {
    const shown = shownOn(fileWith(1), 1);
    const first = liveOn(shown.file, 1, "a1", 20);
    const second = liveOn(applyPrecedence(first.file, 20).file, 1, "a2", 25);
    const { file } = applyPrecedence(second.file, 25);
    expect(standingCounts(file)).toEqual([1]);
    expect(forMaster(1, file.escalations, []).escalations[0]?.id).toBe(
      first.escalation.id,
    );
    const held = file.escalations.find(
      (one) => one.id === second.escalation.id,
    )!;
    expect(held.draft).toEqual({
      held: { at: 25, escalation: first.escalation.id },
    });
    // Its condition still stands: not raised twice.
    expect(
      raiseByDevhub(
        file,
        {
          taskId: 1,
          condition: second.escalation.condition!,
          title: "again",
          markdown: "again",
        },
        1,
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
        taskId: 1,
        title: "q",
        markdown: "本文",
        origin: "member",
        kind: "question",
        screeningBy: "w",
      },
      10,
    );
    const screening = promoteDraft(raised.file, raised.escalation.id, 11);
    const live = liveOn(screening.file, 1, "w");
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

describe("stored with two escalations shown on one task (before the owner's ruling)", () => {
  it("is normalised once on load: the outranked one held under the one that stands, said; read again, nothing more", () => {
    const shown = shownOn(fileWith(1), 1);
    const live = liveOn(shown.file, 1, "a1");
    const { file, said } = readTasksFile(
      JSON.parse(JSON.stringify(live.file)),
      "/d/tasks.json",
      99,
    );
    expect(standingCounts(file)).toEqual([1]);
    expect(
      file.escalations.find((one) => one.id === shown.escalation.id)?.draft,
    ).toEqual({ held: { at: 99, escalation: live.escalation.id } });
    expect(said).toHaveLength(1);
    const again = readTasksFile(
      JSON.parse(JSON.stringify(file)),
      "/d/tasks.json",
      100,
    );
    expect(again.said).toEqual([]);
    expect(again.file.escalations).toEqual(file.escalations);
  });
});
