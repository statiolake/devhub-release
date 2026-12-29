import { describe, expect, it } from "vitest";
import { draftMayShow } from "./drafts.js";
import type { Escalation } from "./escalations.js";
import {
  aTrouble,
  anEscalation,
  taskMoment,
  type Said,
} from "./taskMoment.testKit.js";

const draft = anEscalation({ draft: {} } as Partial<Escalation>);
const AT_REST = { memberBusy: false, promptWaits: false };
const shows = (said: Said = {}, at: Partial<typeof AT_REST> = {}) =>
  draftMayShow(draft, taskMoment({ escalations: [draft], ...said }), {
    ...AT_REST,
    ...at,
  });

describe("whether a draft goes before the person (draftMayShow)", () => {
  it("does on a task at rest with nothing else standing", () => {
    expect(shows()).toBe(true);
  });

  it("waits while another escalation or a trouble stands", () => {
    expect(shows({ escalations: [draft, anEscalation()] })).toBe(false);
    expect(shows({ troubles: [aTrouble()] })).toBe(false);
  });

  it("waits for its member's run, a CLI's prompt not raised yet, and a leader turn about the task", () => {
    expect(shows({}, { memberBusy: true })).toBe(false);
    expect(shows({}, { promptWaits: true })).toBe(false);
    expect(shows({ leaderTurn: "going" })).toBe(false);
  });
});
