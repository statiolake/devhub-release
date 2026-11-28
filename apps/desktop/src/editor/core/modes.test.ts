import { describe, expect, it } from "vitest";
import { keymapMode, transition, type ModeEvent } from "./modes";
import type { Mode } from "./types";

const MODES: readonly Mode[] = [
  "normal",
  "insert",
  "replace",
  "visual",
  "visualLine",
  "visualBlock",
];

describe("the mode machine", () => {
  it("escape and done end in normal mode from every mode", () => {
    for (const mode of MODES) {
      expect(transition(mode, "escape")).toBe("normal");
      expect(transition(mode, "done")).toBe("normal");
    }
  });

  it("visual modes toggle and switch", () => {
    expect(transition("normal", "visual")).toBe("visual");
    expect(transition("visual", "visual")).toBe("normal");
    expect(transition("visual", "visualLine")).toBe("visualLine");
    expect(transition("visualLine", "visualBlock")).toBe("visualBlock");
    expect(transition("visualBlock", "visualBlock")).toBe("normal");
  });

  it("insert and replace are entered from normal and visual modes and switch", () => {
    for (const from of [
      "normal",
      "visual",
      "visualLine",
      "visualBlock",
    ] as const) {
      expect(transition(from, "insert")).toBe("insert");
    }
    expect(transition("insert", "replace")).toBe("replace");
    expect(transition("replace", "insert")).toBe("insert");
  });

  it("a transition the table does not have throws", () => {
    const bad: [Mode, ModeEvent][] = [
      ["insert", "visual"],
      ["replace", "visualLine"],
    ];
    for (const [mode, event] of bad) {
      expect(() => transition(mode, event)).toThrow(/no transition/u);
    }
  });

  it("the visual modes share one keymap", () => {
    expect(keymapMode("visualBlock")).toBe("visual");
    expect(keymapMode("visualLine")).toBe("visual");
    expect(keymapMode("insert")).toBe("insert");
  });
});
