/** The Markdown preview's window (`docs/editor.md` "Markdown preview"). */

import { describe, expect, it } from "vitest";
import { listBuffers } from "./buffers";
import { windowsOf } from "./layout";
import {
  bufferName,
  bufferOf,
  currentTabPage,
  currentWindow,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { parseSession, serializeSession } from "./persist";
import { previewBuffer, previewWindow, togglePreview } from "./preview";
import { goToWindow } from "./windows";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function withReadme(): Session {
  return must(
    openPath(emptySession("/work").session, { path: "docs/README.md" }),
  );
}

describe("the Markdown preview's window", () => {
  it("opens right of the current window, which keeps the keys, on one read-only buffer", () => {
    const s = withReadme();
    const from = currentWindow(s).id;
    const step = togglePreview(s);
    const t = must(step);
    const buffer = previewBuffer(t);
    expect(buffer).toBeDefined();
    const entry = bufferOf(t, buffer!);
    expect(entry).toMatchObject({
      kind: "preview",
      readOnly: true,
      loaded: true,
      modified: false,
    });
    expect(bufferName(t, entry)).toBe("Markdown Preview");
    // Right of the window it was asked from, the keys still there.
    const window = previewWindow(t)!;
    expect(windowsOf(currentTabPage(t).layout)).toEqual([from, window]);
    expect(currentWindow(t).id).toBe(from);
    expect(step.effects).toContainEqual({ type: "loadBuffer", buffer });
  });

  it("closes again from either window, and opens on the same buffer", () => {
    const s = withReadme();
    const opened = must(togglePreview(s));
    const buffer = previewBuffer(opened);
    const closed = must(togglePreview(opened));
    expect(previewWindow(closed)).toBeUndefined();
    expect(windowsOf(currentTabPage(closed).layout)).toHaveLength(1);
    const again = must(togglePreview(closed));
    expect(previewBuffer(again)).toBe(buffer);
    // From the preview's own window.
    const inside = must(goToWindow(again, previewWindow(again)!));
    const gone = must(togglePreview(inside));
    expect(previewWindow(gone)).toBeUndefined();
    expect(bufferOf(gone, currentWindow(gone).buffer).path).toBe(
      "/work/docs/README.md",
    );
  });

  it("is per tab page: another tab page opens its own window on the buffer", () => {
    const s = must(togglePreview(withReadme()));
    const tab = must(openPath(s, { path: "b.md", tab: true }));
    expect(previewWindow(tab)).toBeUndefined();
    const there = must(togglePreview(tab));
    expect(previewWindow(there)).toBeDefined();
    expect(previewBuffer(there)).toBe(previewBuffer(s));
  });

  it("survives a round trip, read-only, named as it was", () => {
    const s = must(togglePreview(withReadme()));
    const r = parseSession(serializeSession(s), "/work").session;
    const buffer = previewBuffer(r)!;
    expect(bufferOf(r, buffer)).toMatchObject({
      kind: "preview",
      readOnly: true,
    });
    expect(previewWindow(r)).toBe(previewWindow(s));
    expect(listBuffers(r).map((entry) => bufferName(r, entry))).toContain(
      "Markdown Preview",
    );
  });
});
