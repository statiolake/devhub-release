import { describe, expect, it } from "vitest";
import { clockTime } from "./clockTime.js";
import { forkWaitEnglish, forkWaitSaid, type ForkWait } from "./forkWait.js";

const NOW = Date.UTC(2026, 0, 5, 3);
const UNTIL = NOW + 3_600_000;

describe("what a delivery waits for", () => {
  it("is said with its counts and its time to each reader", () => {
    const slots: ForkWait = { kind: "slots_taken", running: 2, cap: 2 };
    expect(forkWaitEnglish(slots)).toBe("every leader slot is taken (2/2)");
    expect(forkWaitSaid(slots, NOW)).toBe("リーダーの空きがありません（2/2）");
    const until: ForkWait = { kind: "no_profile", until: UNTIL };
    // An instant to the Agent that reads it, the person's own clock to them.
    expect(forkWaitEnglish(until)).toContain(new Date(UNTIL).toISOString());
    expect(forkWaitSaid(until, NOW)).toContain(clockTime(UNTIL, NOW));
  });

  it("is never said to the person in the words of the command line", () => {
    for (const kind of [
      "mode_off",
      "no_network",
      "same_subject",
      "prompt_cache",
      "leader_init",
      "starting",
    ] as const)
      expect(forkWaitSaid({ kind }, NOW)).not.toBe(forkWaitEnglish({ kind }));
  });
});
