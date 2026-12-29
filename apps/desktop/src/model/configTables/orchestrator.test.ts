import { RETIRED_WORDS } from "../retiredWords.js";
import { describe, expect, it } from "vitest";
import { settingValueRefusal, settingsOf } from "./declare.js";
import { wrongIn } from "./fileValues.js";
import { ORCHESTRATOR } from "./orchestrator.js";
import { WORKFLOWS } from "./workflows.js";

describe("[orchestrator]", () => {
  it("takes its own defaults and examples", () => {
    for (const [path, one] of settingsOf(ORCHESTRATOR)) {
      // An entry's own name has no default: it is refused without one.
      expect(settingValueRefusal(one, one.default), path.join(".")).toEqual(
        one.required === undefined
          ? undefined
          : { code: "missing_required_field" },
      );
      expect(
        settingValueRefusal(one, one.example),
        path.join("."),
      ).toBeUndefined();
    }
  });

  it("refuses what the table refuses by the rule of the key alone, and names a retired event", () => {
    const { events, auto_off, github } = ORCHESTRATOR.keys;
    const code = "invalid_orchestrator";
    for (const [refusal, hint] of [
      [settingValueRefusal(github.keys.interval, "5s"), /30s 以上/u],
      [
        settingValueRefusal(auto_off.keys.from, "25:00"),
        /のような、このマシンの時刻です。$/u,
      ],
    ] as const)
      expect(refusal).toEqual({
        code,
        hint: expect.stringMatching(hint) as string,
      });
    // The end of the default window: that the two differ is not one's rule.
    expect(settingValueRefusal(auto_off.keys.from, "05:00")).toBeUndefined();
    const [retired] = Object.keys(RETIRED_WORDS["orchestrator.events"]);
    expect(settingValueRefusal(events, [`!${retired!}`])).toMatchObject({
      code,
      hint: expect.stringContaining(`"!${retired!}"`) as string,
    });
  });

  it("refuses what two keys or two entries say together, at the one to change", () => {
    const { auto_off, github, timers } = ORCHESTRATOR.keys;
    const states = WORKFLOWS.example["my-org/7"];
    for (const [part, value, at] of [
      [auto_off, { enabled: true, from: "20:00", until: "20:00" }, ["until"]],
      [
        github,
        {
          projects: ["my-org/8"],
          interval: "90s",
          workflows: { "my-org/7": states },
        },
        ["workflows", "my-org/7"],
      ],
      [
        github,
        {
          projects: ["my-org/7"],
          interval: "90s",
          workflows: { "my-org/7": states, "My-Org/7": states },
        },
        ["workflows", "My-Org/7"],
      ],
      [
        timers,
        [
          { name: "tick", interval: "5m" },
          { name: "tick", interval: "1h" },
        ],
        [1, "name"],
      ],
    ] as const)
      expect(wrongIn(part, value, [])?.refusal).toMatchObject({
        code: "invalid_orchestrator",
        at,
      });
  });
});
