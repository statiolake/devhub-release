import { describe, expect, it } from "vitest";
import { subjectOf } from "../main/orchestrator/events.js";
import { parseSubject, subjectKey, type Subject } from "./subject.js";

describe("a subject", () => {
  it("is written by one function and read back whole", () => {
    const subjects: Subject[] = [
      { kind: "task", id: 12 },
      { kind: "agent", id: "a1b2c3d4-0000-4000-8000-000000000000" },
      { kind: "gate", id: 4 },
      { kind: "item", key: "acme/app#7" },
      { kind: "devhub" },
    ];
    for (const one of subjects)
      expect(parseSubject(subjectKey(one))).toEqual(one);
    expect(subjects.map(subjectKey)).toEqual([
      "task 12",
      "agent a1b2c3d4-0000-4000-8000-000000000000",
      "gate 4",
      "item acme/app#7",
      "devhub",
    ]);
  });

  it("reads nothing it did not write", () => {
    for (const key of [
      "",
      "task",
      "task x",
      "task 0",
      "task 01",
      "plan review",
      "gate -1",
      "item ",
    ])
      expect(parseSubject(key), key).toBeUndefined();
  });

  it("keeps the dispatcher's one line per subject as it was spelled (golden)", () => {
    const task = { id: 3, title: "t" };
    const agent = { id: "a1", name: "n" };
    const item = { repo: "acme/app", number: 9 };
    expect([
      subjectOf({ type: "task.notice", task, text: "", conditions: [] }),
      subjectOf({ type: "person.new_request", task, text: "" }),
      subjectOf({ type: "person.manage_agent", agent } as never),
      subjectOf({
        type: "agent.untasked",
        subject: { kind: "agent", agent },
        breach: { clause: "untasked" },
        conditions: [],
      }),
      subjectOf({
        type: "agent.untasked",
        subject: { kind: "pr", item },
        breach: { clause: "untasked" },
        conditions: [],
      }),
      subjectOf({
        type: "gate.check",
        subject: { kind: "plan", node: "g1", key: "gate checks" },
        breach: { clause: "check_due" },
        conditions: [],
      }),
      subjectOf({ type: "timer.review_plan", open: 1, changed: [] }),
      subjectOf({ type: "custom.x", text: "y" }),
    ]).toEqual([
      "task 3",
      "task 3",
      "agent a1",
      "agent a1",
      "item acme/app#9",
      "plan gate checks",
      "plan review",
      "custom.x y",
    ]);
  });
});
