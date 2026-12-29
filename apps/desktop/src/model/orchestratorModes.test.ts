import { describe, expect, it } from "vitest";
import {
  FORK_CAP,
  leaderTurnCap,
  runningCap,
  SAVING_FORK_CAP,
  SAVING_MAX_RUNNING,
} from "./orchestratorModes.js";

describe("what a mode lets run at once", () => {
  it("saving runs fewer leader turns, but for what the master waits on", () => {
    expect(leaderTurnCap("full", false)).toBe(FORK_CAP);
    expect(leaderTurnCap("saving", false)).toBe(SAVING_FORK_CAP);
    expect(leaderTurnCap("saving", true)).toBe(FORK_CAP);
  });

  it("full runs `max_running` tasks, any other mode no more than saving's", () => {
    expect(runningCap("full", 8)).toBe(8);
    expect(runningCap("saving", 8)).toBe(SAVING_MAX_RUNNING);
    expect(runningCap("off", 1)).toBe(1);
  });
});
