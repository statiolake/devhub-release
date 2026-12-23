/** The Markdown preview's window (`docs/editor.md` "Markdown preview"). */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { deleteBuffers, listBuffers } from "./buffers";
import { oneWindow } from "../core/tree.testKit";
import {
  bufferName,
  bufferOf,
  currentWindow,
  paneOf,
  type Session,
  type SessionStep,
} from "./model";
import { openPath } from "./open";
import { parseSession, serializeSession } from "./persist";
import { previewOf, previewWindow, togglePreview } from "./preview";
import { closeWindows, openWindow } from "./windows";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function withReadme(): Session {
  return must(openPath(oneWindow(), { file: machineFile("docs/README.md") }));
}

/** The tree made the preview's place: a window on `buffer`, not given the keyboard. */
function shownIn(s: Session, buffer: number): Session {
  return must(openWindow(s, { buffer, from: 1 }).step);
}

/** The buffer the current window of `withReadme` shows. */
const readme = (s: Session) => currentWindow(s).buffer;

/** The one `preview` buffer of the session. */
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
      previewOf: 1,
    });
    expect(bufferName(t, entry)).toBe("Markdown プレビュー");
    // Right of the window it was asked from and bound to it, the keys
    // still there (no --focus).
    expect(step.effects).toContainEqual({
      type: "pane",
      words: [
        "split",
        "right",
        "--of",
        "editor:1",
        "--kind",
        "editor",
        "--buffer",
        String(buffer),
        "--bound",
      ],
    });
    expect(currentWindow(t).id).toBe(1);
    expect(step.effects).toContainEqual({ type: "loadBuffer", buffer });
  });

  it("is turned off from either window by closing its pane alone, so the window it was bound to stays", () => {
    const s = withReadme();
    const made = must(togglePreview(s));
    const opened = shownIn(made, previewBuffer(made));
    const window = previewWindow(opened, 1)!;
    const off = togglePreview(opened);
    expect(off.effects).toEqual([
      { type: "pane", words: ["close", paneOf(window), "--alone"] },
    ]);
    // The tree closes the pane, which ends the window (the Editor's port).
    const closed = must(closeWindows(must(off), [window], false));
    expect(closed.windows.has(1)).toBe(true);
    expect(previewWindow(closed, 1)).toBeUndefined();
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
      previewOf: 1,
    });
    expect(previewWindow(r, 1)).toBe(previewWindow(s, 1));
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
    expect(previewOf(other, preview)).toBe(1);
    expect(previewWindow(other, 1)).toBe(previewWindow(shown, 1));
    // The first Markdown buffer wiped: nothing of the preview closes.
    const step = deleteBuffers(other, { buffers: [of], wipe: true });
    expect(step.error).toBeUndefined();
    expect(step.effects.some((e) => e.type === "pane")).toBe(false);
    expect(previewWindow(step.session, 1)).toBe(previewWindow(shown, 1));
  });
});
