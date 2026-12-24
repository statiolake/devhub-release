import { describe, expect, it } from "vitest";
import type { Range } from "../core/types";
import { ChangesSince, type ChangingText } from "./changesSince";

const at = (line: number, from: number, to = from): Range => ({
  startLineNumber: line,
  startColumn: from,
  endLineNumber: line,
  endColumn: to,
});

function model() {
  const listeners = new Set<
    Parameters<ChangingText["onDidChangeContent"]>[0]
  >();
  return {
    onDidChangeContent: (
      listener: Parameters<ChangingText["onDidChangeContent"]>[0],
    ) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    change: (range: Range, text: string) => {
      for (const listener of listeners)
        listener({ changes: [{ range, text }] });
    },
    listeners,
  };
}

/** Whether an edit at `edit` is displaced once `change` was made. */
function displaced(
  edit: Range,
  change: readonly [Range, string],
  shifted?: number,
): boolean {
  const text = model();
  const since = new ChangesSince(text);
  text.change(...change);
  return since.displace([{ range: edit, text: "import x;\n" }], shifted);
}

describe("edits made for a text that has changed since", () => {
  it("still go where they were meant while what changed is after them, or within a line above", () => {
    expect(displaced(at(1, 1), [at(5, 4), "f"])).toBe(false);
    expect(displaced(at(5, 4), [at(5, 4), "f"])).toBe(false);
    expect(displaced(at(9, 1), [at(5, 4), "f"])).toBe(false);
    expect(displaced(at(1, 1), [at(5, 4), "a\nb"])).toBe(false);
  });

  it("are displaced by lines come or gone above, a change before them in their line, and one over them", () => {
    expect(displaced(at(9, 1), [at(5, 4), "a\nb"])).toBe(true);
    expect(displaced(at(9, 1), [{ ...at(3, 1), endLineNumber: 4 }, ""])).toBe(
      true,
    );
    expect(displaced(at(5, 8, 9), [at(5, 4), "f"])).toBe(true);
    expect(displaced(at(5, 8, 9), [at(5, 4), "f"], 5)).toBe(false);
    expect(displaced(at(5, 2, 9), [at(5, 4), "f"])).toBe(true);
  });

  it("are followed on by a fork once the first is disposed", () => {
    const text = model();
    const since = new ChangesSince(text);
    text.change(at(5, 4), "f");
    const fork = since.fork();
    since.dispose();
    text.change(at(2, 1), "new\n");
    expect(fork.displace([{ range: at(4, 1), text: "" }])).toBe(true);
    fork.dispose();
    expect(text.listeners.size).toBe(0);
  });
});
