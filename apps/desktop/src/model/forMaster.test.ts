import { describe, expect, it } from "vitest";
import type { BugReport } from "./bugReports.js";
import {
  escalationState,
  isOpen,
  isPending,
  type Escalation,
  type EscalationKind,
} from "./escalations.js";
import {
  promoteDraft,
  raiseByDevhub,
  raiseEscalation,
  releaseScreened,
} from "./escalationRules.js";
import {
  forMaster,
  overrideNote,
  overrideOf,
  whatStands,
  withPrecedence,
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
  kind: EscalationKind = "proceed",
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const raised = raiseEscalation(
    file,
    {
      taskId,
      title: `q on ${String(taskId)}`,
      markdown: "本文",
      origin: "leader",
      kind,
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
  patch: Partial<BugReport> = {},
): BugReport {
  return {
    id,
    taskId,
    blocking: true,
    origin: "agent",
    title: `bug ${String(id)}`,
    markdown: "壊れた",
    at: 5,
    ...patch,
  };
}

describe("what stands on a task for the master (`forMaster`): never an escalation and a bug report both", () => {
  it("is the bug reports alone when one stands, else the escalations — over every mix of them", () => {
    for (const escalations of [0, 1, 2])
      for (const bugs of [0, 1, 2]) {
        const stands = whatStands(
          Array.from({ length: escalations }, (_, index) => index),
          Array.from({ length: bugs }, (_, index) => `b${String(index)}`),
        );
        expect(stands.bugs).toHaveLength(bugs);
        expect(stands.escalations).toHaveLength(bugs > 0 ? 0 : escalations);
        expect(stands.bugs.length > 0 && stands.escalations.length > 0).toBe(
          false,
        );
      }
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
      bugs: [],
      escalations: [escalation],
    });
    expect(forMaster(2, file.escalations, [separate]).bugs).toEqual([separate]);
    // Handled, it stands no more.
    const handled = report(2, 1, { handled: { at: 20, how: "close" } });
    expect(forMaster(1, file.escalations, [handled]).escalations).toEqual([
      escalation,
    ]);
    // Blocking on task 1: the report alone.
    const blocking = report(3, 1);
    expect(forMaster(1, file.escalations, [blocking])).toEqual({
      bugs: [blocking],
      escalations: [],
    });
  });
});

describe("the precedence rule (`overrideOf`): what is shown gives way to something stronger on its task", () => {
  it("a bug report overrides every kind shown, those that stand through a running member included; running overrides only those whose premise a run changes", () => {
    for (const kind of [
      "proceed",
      "blocked_by_mechanism",
      "done",
      "suppress_event",
    ] as const) {
      const { escalation } = shownOn(fileWith(1), 1, kind);
      expect(
        overrideOf(escalation, { bugs: [report(7, 1)], running: false }),
      ).toEqual({ by: "bug", bug: 7 });
      // The report is the stronger of the two.
      expect(
        overrideOf(escalation, { bugs: [report(7, 1)], running: true }),
      ).toEqual({ by: "bug", bug: 7 });
      expect(overrideOf(escalation, { bugs: [], running: true })).toEqual(
        kind === "suppress_event" ? undefined : { by: "running" },
      );
      expect(overrideOf(escalation, { bugs: [], running: false })).toBe(
        undefined,
      );
      // A report on another task, or handled, overrides nothing here.
      expect(
        overrideOf(escalation, {
          bugs: [
            report(8, 2),
            report(9, 1, { handled: { at: 20, how: "retry" } }),
          ],
          running: false,
        }),
      ).toBe(undefined);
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
        overrideOf(raised, { bugs: [report(7, 1)], running: false }),
      ).toEqual({ by: "bug", bug: 7 });
    }
    expect(overrideNote({ by: "bug", bug: 7 })).toBe(
      "不具合報告 bug 7 が立ったので取り下げ",
    );
    expect(overrideNote({ by: "running" })).toBe(
      "メンバーが動き出したので取り下げ",
    );
  });

  it("one in the leader's screening is not before the master yet: it waits under a bug report (running still withdraws it)", () => {
    const raised = raiseEscalation(
      fileWith(1),
      {
        taskId: 1,
        title: "q",
        markdown: "本文",
        origin: "member",
        kind: "proceed",
        screeningBy: "w",
      },
      10,
    );
    const screening = promoteDraft(raised.file, raised.escalation.id, 11);
    expect(escalationState(screening.escalation)).toBe("screening");
    expect(
      overrideOf(screening.escalation, {
        bugs: [report(7, 1)],
        running: false,
      }),
    ).toBe(undefined);
    expect(
      overrideOf(screening.escalation, { bugs: [], running: true }),
    ).toEqual({ by: "running" });
    // Its member running still withdraws it, a bug report or not.
    expect(
      overrideOf(screening.escalation, { bugs: [report(7, 1)], running: true }),
    ).toEqual({ by: "running" });
    // Released to the board, it is shown: the report overrides it.
    const released = releaseScreened(
      screening.file,
      screening.escalation.id,
      "leader",
      "マスターにしか決められない",
      12,
    );
    expect(
      overrideOf(released.escalation, { bugs: [report(7, 1)], running: false }),
    ).toEqual({ by: "bug", bug: 7 });
  });

  it("DevHub's raise on a task where a bug report stands is never made beside it: a DevHub bug, thrown (its caller holds it)", () => {
    const file = { ...fileWith(1), bugReports: [report(1, 1)] };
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
    ).toThrow(/DevHub bug: .*bug 1 stands: never both/u);
  });
});

describe("stored with both on one task (before the owner's ruling)", () => {
  const both = (): TasksFile => {
    const first = shownOn(fileWith(3), 1);
    const second = shownOn(first.file, 2);
    return {
      ...second.file,
      bugReports: [
        report(1, 1),
        // Separate, on task 3, about task 2: task 2's escalation stands.
        report(2, 3, { blocking: false, about: 2 }),
      ],
      nextBugReport: 3,
    };
  };

  it("is normalised once on load: the escalation shown beside a report withdrawn as overridden, said in a line; the rest as it was", () => {
    const { file, said, aside } = readTasksFile(
      JSON.parse(JSON.stringify(both())),
      "/d/tasks.json",
      99,
    );
    const one = file.escalations.find((each) => each.taskId === 1)!;
    expect(one.withdrawn).toEqual({
      at: 99,
      note: "不具合報告 bug 1 が立ったので取り下げ",
    });
    expect(file.escalations.filter(isOpen).map((each) => each.taskId)).toEqual([
      2,
    ]);
    expect(said).toEqual([
      `!${String(one.id)}「q on 1」 on %1 was withdrawn: bug 1 stands on that task, and a bug report overrides an escalation there (never both); its raiser raises it again if it still needs the master.`,
    ]);
    expect(aside).toBe(`/d/tasks.json.v${String(file.version)}.migrated`);
    for (const task of [1, 2, 3])
      expect(
        forMaster(task, file.escalations, file.bugReports ?? []).bugs.length >
          0 &&
          file.escalations.some(
            (each) => each.taskId === task && isPending(each),
          ),
      ).toBe(false);
  });

  it("is applied once: read again, nothing changes and nothing is said", () => {
    const once = withPrecedence(both(), 99).file;
    const again = withPrecedence(once, 100);
    expect(again.said).toEqual([]);
    expect(again.file).toBe(once);
  });
});
