/** A command's output buffer (`output.ts`, `docs/editor.md` "Command output"). */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { oneWindow } from "../core/tree.testKit";
import {
  bufferName,
  bufferOf,
  currentWindow,
  type Session,
  type SessionStep,
} from "./model";
import { openPath } from "./open";
import { outputBuffer, refreshOutput, showOutput } from "./output";
import { closeWindows, openWindow } from "./windows";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function withFile(): Session {
  return must(openPath(oneWindow(), { file: machineFile("main.go") }));
}

/** The pane command that shows output buffer `buffer` of `lines` lines below window 1. */
const below = (buffer: number, lines: number) => ({
  type: "pane",
  words: [
    "split",
    "down",
    "--of",
    "editor:1",
    "--kind",
    "editor",
    "--buffer",
    String(buffer),
    "--size",
    String(lines + 1),
  ],
});

/** The tree made the output's window (not given the keyboard). */
function shownIn(s: Session, buffer: number): Session {
  return must(openWindow(s, { buffer, from: 1 }).step);
}

describe("a command's output buffer", () => {
  it("opens in a place below the current window's, read-only and named by its command, the keyboard where it was", () => {
    const s = withFile();
    const step = showOutput(s, {
      command: ":lsp info",
      text: "a\nb",
      about: 1,
    });
    const t = must(step);
    const buffer = outputBuffer(t, ":lsp info")!;
    const entry = bufferOf(t, buffer);
    expect(entry).toMatchObject({
      kind: "list",
      readOnly: true,
      list: { title: ":lsp info", text: "a\nb", output: ":lsp info", about: 1 },
    });
    expect(bufferName(t, entry)).toBe(":lsp info");
    // No --focus: the keyboard stays.
    expect(step.effects).toContainEqual(below(buffer, 2));
    expect(currentWindow(t).id).toBe(1);
  });

  it("is one buffer per command: run again, its text is replaced where it is shown, no second place", () => {
    const s = withFile();
    const first = must(showOutput(s, { command: ":ls", text: "1\n2" }));
    const buffer = outputBuffer(first, ":ls")!;
    const shown = shownIn(first, buffer);
    const step = showOutput(shown, { command: ":ls", text: "1\n2\n3" });
    const again = must(step);
    expect(outputBuffer(again, ":ls")).toBe(buffer);
    expect(bufferOf(again, buffer).list?.text).toBe("1\n2\n3");
    expect(step.effects).toEqual([{ type: "listText", buffer }]);
    // Another command's output is its own buffer.
    const other = must(showOutput(again, { command: ":reg", text: "x\ny" }));
    expect(outputBuffer(other, ":reg")).not.toBe(buffer);
  });

  it("is shown again below when its window was closed, on the same buffer", () => {
    const s = withFile();
    const first = must(showOutput(s, { command: ":ls", text: "1\n2" }));
    const buffer = outputBuffer(first, ":ls")!;
    const shown = shownIn(first, buffer);
    const closed = must(closeWindows(shown, [2], false));
    const step = showOutput(closed, { command: ":ls", text: "1\n2" });
    expect(outputBuffer(must(step), ":ls")).toBe(buffer);
    expect(step.effects).toContainEqual(below(buffer, 2));
  });

  it("is refreshed in place, live, and left alone when nothing changed or it is gone", () => {
    const s = withFile();
    const shown = must(showOutput(s, { command: ":lsp info", text: "a\nb" }));
    const buffer = outputBuffer(shown, ":lsp info")!;
    const step = refreshOutput(shown, ":lsp info", "a\nc");
    expect(bufferOf(must(step), buffer).list?.text).toBe("a\nc");
    expect(currentWindow(must(step)).id).toBe(currentWindow(s).id);
    expect(refreshOutput(must(step), ":lsp info", "a\nc").session).toBe(
      must(step),
    );
    expect(refreshOutput(s, ":lsp info", "x").session).toBe(s);
  });
});
