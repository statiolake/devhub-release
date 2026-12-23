/** What a reset deletes that the person made (`settingsGone.ts`). */

import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig } from "./config.js";
import { goneByReset } from "./settingsGone.js";

describe("what a reset deletes that no default stands in for", () => {
  it("is nothing of what DevHub comes with", () => {
    expect(goneByReset(defaultConfig())).toEqual([]);
  });

  it("is each thing the person made, by its header and what it is called", () => {
    const config = parseConfig(`version = 4
[general]
notify_sound = false
[[agent_profiles]]
id = "claude"
display_name = "Claude"
kind = "claude"
command = "/opt/claude"
[[agent_profiles]]
id = "mine"
display_name = "Claude"
kind = "claude"
command = "/opt/mine"
[extensions."owner/repo"]
version = "1.0.0"
[agent_actions.issue.implement]
display_name = "Implement"
template = "Do it"
`);
    expect(goneByReset(config)).toEqual([
      {
        path: ["extensions", "owner/repo"],
        line: '[extensions."owner/repo"]',
      },
      {
        path: ["agent_actions", "issue", "implement"],
        line: "[agent_actions.issue.implement] Implement",
      },
      { path: ["agent_profiles"], line: "[[agent_profiles]] Claude" },
    ]);
  });
});
