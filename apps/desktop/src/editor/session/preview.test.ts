import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { deleteBuffers, listBuffers } from "./buffers";
import {
  shownIn,
  must,
  oneWindow,
  splitWords,
  aWindow,
} from "../core/tree.testKit";
import {
  bufferName,
  bufferOf,
  currentWindow,
  paneOf,
  type Session,
} from "./model";
import { openPath } from "./open";
import { parseSession, serializeSession } from "./persist";
import { previewOf, previewWindow, togglePreview } from "./preview";
import { closeWindows } from "./windows";

function withReadme(): Session {
  return oneWindow("docs/README.md");
}

const readme = (s: Session) => currentWindow(s).bufferId;

const previewBuffer = (s: Session) =>
  [...s.buffers.values()].find((entry) => entry.kind === "preview")!.number;

describe("the Markdown preview's window", () => {
  it("opens right of the current window, bound to it, which keeps the keys, on one read-only buffer", () => {
    const s = withReadme();
    const step = togglePreview(s);
    const t = must(step);
    const buffer = previewBuffer(t);
    const entry = bufferOf(t, buffer);
    expect(entry).toMatchObject({
      kind: "preview",
      readOnly: true,
      loaded: true,
      previewOf: aWindow(1),
    });
    expect(bufferName(t, entry)).toBe("Markdown プレビュー");
    expect(step.effects).toContainEqual({
      type: "pane",
      words: splitWords("right", buffer, ["--bound"]),
    });
    expect(currentWindow(t).id).toBe(aWindow(1));
    expect(step.effects).toContainEqual({
      type: "loadBuffer",
      bufferId: buffer,
    });
  });

  it("is turned off from either window by closing its pane alone, so the window it was bound to stays", () => {
    const s = withReadme();
    const made = must(togglePreview(s));
    const opened = shownIn(made, previewBuffer(made));
    const windowId = previewWindow(opened, aWindow(1))!;
    const off = togglePreview(opened);
    expect(off.effects).toEqual([
      { type: "pane", words: ["close", paneOf(windowId), "--alone"] },
    ]);
    // The tree closes the pane, which ends the window (the Editor's port).
    const closed = must(closeWindows(must(off), [windowId], false));
    expect(closed.windows.has(aWindow(1))).toBe(true);
    expect(previewWindow(closed, aWindow(1))).toBeUndefined();
    // Opened again: the same buffer is taken, bound again.
    const again = togglePreview(closed);
    expect(previewBuffer(must(again))).toBe(previewBuffer(opened));
    expect(again.effects.some((e) => e.type === "pane")).toBe(true);
  });

  it("survives a round trip, read-only, named as it was, bound to the same window", () => {
    const s0 = must(togglePreview(withReadme()));
    const s = shownIn(s0, previewBuffer(s0));
    const r = parseSession(serializeSession(s), "/work").session;
    const buffer = previewBuffer(r);
    expect(bufferOf(r, buffer)).toMatchObject({
      kind: "preview",
      readOnly: true,
      previewOf: aWindow(1),
    });
    expect(previewWindow(r, aWindow(1))).toBe(previewWindow(s, aWindow(1)));
    expect(listBuffers(r).map((entry) => bufferName(r, entry))).toContain(
      "Markdown プレビュー",
    );
  });

  it("is bound to its window, not to a buffer: it follows the window to another file and does not end with a buffer", () => {
    const s = withReadme();
    const of = readme(s);
    const first = must(togglePreview(s));
    const preview = previewBuffer(first);
    const shown = shownIn(first, preview);
    // Another file in the same window: the same preview, the same window.
    const other = must(openPath(shown, { file: machineFile("docs/NOTES.md") }));
    expect(previewOf(other, preview)).toBe(aWindow(1));
    expect(previewWindow(other, aWindow(1))).toBe(
      previewWindow(shown, aWindow(1)),
    );
    // The first Markdown buffer wiped: nothing of the preview closes.
    const step = deleteBuffers(other, { buffers: [of], wipe: true });
    expect(step.error).toBeUndefined();
    expect(step.effects.some((e) => e.type === "pane")).toBe(false);
    expect(previewWindow(step.session, aWindow(1))).toBe(
      previewWindow(shown, aWindow(1)),
    );
  });
});
