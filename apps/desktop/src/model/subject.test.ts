import { linkId } from "./github.js";
import { anAgentId } from "./ids.testKit.js";
import { taskId, gateId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { subjectOf, turnSubjectKey } from "../main/orchestrator/events.js";
import { readSubject, subjectKey, type Subject } from "./subject.js";

describe("a subject", () => {
  it("is written by one function and read back whole", () => {
    const subjects: Subject[] = [
      { kind: "task", id: taskId(12) },
      { kind: "agent", id: anAgentId("a1b2c3d4-0000-4000-8000-000000000000") },
      { kind: "gate", id: gateId(4) },
      { kind: "item", key: linkId("acme/app#7") },
      { kind: "devhub" },
    ];
    for (const one of subjects) {
      expect(readSubject(subjectKey(one))).toEqual(one);
    }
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
    ]) {
      expect(readSubject(key), key).toBeUndefined();
    }
  });

  it("keeps the dispatcher's one line per subject as it was spelled (golden)", () => {
    const task = { id: taskId(3), title: "t" };
    const agent = { id: anAgentId("a1"), name: "n" };
    const said = [
      subjectOf({ type: "task.notice", task, text: "", conditions: [] }),
      subjectOf({ type: "person.new_request", task, text: "" }),
      subjectOf({
        type: "person.manage_agent",
        agent,
        ws: "w1",
        status: "idle",
      }),
      subjectOf({
        type: "agent.untasked",
        agent,
        text: "",
        conditions: [],
      }),
      subjectOf({
        type: "gate.check",
        text: "",
        conditions: [],
      }),
      subjectOf({ type: "timer.review_plan", open: 1, changed: [] }),
      subjectOf({ type: "custom.x", text: "y" }),
    ];
    expect(said.map(turnSubjectKey)).toEqual([
      "task 3",
      "task 3",
      "agent a1",
      "agent a1",
      "plan gate checks",
      "plan review",
      "custom.x y",
    ]);
  });
});
