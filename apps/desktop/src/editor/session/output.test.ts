/** A command's output buffer (`output.ts`, `docs/editor.md` "Command output"). */

import { describe, expect, it } from "vitest";
import { windowsOf } from "./layout";
import {
  bufferName,
  bufferOf,
  currentTabPage,
  currentWindow,
  emptySession,
  windowOf,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { outputBuffer, refreshOutput, showOutput } from "./output";
import { closeWindow, splitWindow } from "./windows";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function withFile(): Session {
  return must(openPath(emptySession("/work").session, { path: "main.go" }));
}

describe("a command's output buffer", () => {
  it("opens below the current window, read-only and named by its command, the focus where it was", () => {
    const s = withFile();
    const from = currentWindow(s).id;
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
    const windows = windowsOf(currentTabPage(t).layout);
    expect(windows[0]).toBe(from);
    expect(windowOf(t, windows[1]!).buffer).toBe(buffer);
    // The focus never moves: the window, and CTRL-W p's window, as before.
    expect(currentWindow(t).id).toBe(from);
    expect(currentTabPage(t).previous).toBe(currentTabPage(s).previous);
  });

  it("keeps CTRL-W p's window as it was", () => {
    const s = must(splitWindow(withFile(), { side: "right" }));
    const before = currentTabPage(s);
    expect(before.previous).toBeDefined();
    const t = must(showOutput(s, { command: ":ls", text: "1\n2" }));
    expect(currentTabPage(t).current).toBe(before.current);
    expect(currentTabPage(t).previous).toBe(before.previous);
  });

  it("is one buffer per command: run again, its text is replaced where it is shown, no second window", () => {
    const s = withFile();
    const first = must(showOutput(s, { command: ":ls", text: "1\n2" }));
    const buffer = outputBuffer(first, ":ls")!;
    const loaded = {
      ...first,
      buffers: new Map(first.buffers).set(buffer, {
        ...bufferOf(first, buffer),
        loaded: true,
      }),
    };
    const step = showOutput(loaded, { command: ":ls", text: "1\n2\n3" });
    const again = must(step);
    expect(outputBuffer(again, ":ls")).toBe(buffer);
    expect(bufferOf(again, buffer).list?.text).toBe("1\n2\n3");
    expect(windowsOf(currentTabPage(again).layout)).toHaveLength(2);
    expect(step.effects).toContainEqual({ type: "listText", buffer });
    // Another command's output is its own buffer.
    const other = must(showOutput(again, { command: ":reg", text: "x\ny" }));
    expect(outputBuffer(other, ":reg")).not.toBe(buffer);
  });

  it("is shown again below when its window was closed, on the same buffer", () => {
    const s = withFile();
    const first = must(showOutput(s, { command: ":ls", text: "1\n2" }));
    const buffer = outputBuffer(first, ":ls")!;
    const [, shown] = windowsOf(currentTabPage(first).layout);
    const closed = must(closeWindow(first, { window: shown! }));
    const again = must(showOutput(closed, { command: ":ls", text: "1\n2" }));
    expect(outputBuffer(again, ":ls")).toBe(buffer);
    expect(windowsOf(currentTabPage(again).layout)).toHaveLength(2);
    expect(currentWindow(again).id).toBe(currentWindow(s).id);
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
