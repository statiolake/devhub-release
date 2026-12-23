/**
 * The Editor page's half of an extension's `editor`, on a real
 * session with fake models: documents and versions, an edit refused for
 * another version and for a buffer not modifiable (E21), decorations' hovers
 * and diagnostics joined, and a list buffer appended to and closed.
 */

import { machineFile } from "../../model/workspaceFile";
import { oneWindow } from "../core/tree.testKit";
import { describe, expect, it } from "vitest";
import type { WorkspaceEdit } from "../../model/languageRequests";
import { appendList, updateBuffer } from "../session/buffers";
import {
  currentWindow,
  ok,
  type BufferNumber,
  type Session,
  type SessionStep,
} from "../session/model";
import { openPath } from "../session/open";
import { ExtensionDiagnostics } from "./diagnostics";
import { ExtensionEditor } from "./extensionEditor";

function world() {
  let session: Session = oneWindow();
  /** The pane commands sent, as their words. */
  const sent: string[][] = [];
  const apply = (step: SessionStep) => {
    expect(step.error).toBeUndefined();
    for (const effect of step.effects)
      if (effect.type === "pane") sent.push([...effect.words]);
    session = step.session;
  };
  apply(openPath(session, { file: machineFile("src/a.rs") }));
  const a = currentWindow(session).buffer;
  const texts = new Map<BufferNumber, string>([[a, "fn a() {}\n"]]);
  const versions = new Map<BufferNumber, number>([[a, 4]]);
  const applied: WorkspaceEdit[] = [];
  const appended: [BufferNumber, string][] = [];
  const bufferSettings: [BufferNumber, string, unknown][] = [];
  let changed = 0;
  const diagnostics = new ExtensionDiagnostics(() => (changed += 1));
  const editor = new ExtensionEditor({
    get session() {
      return session;
    },
    apply,
    text: (buffer) => {
      const text = texts.get(buffer);
      return text === undefined ? undefined : { text, languageId: "rust" };
    },
    version: (buffer) => versions.get(buffer),
    applyEdit: (edit) => {
      applied.push(edit);
      return Promise.resolve(undefined);
    },
    diagnostics,
    appendToList: (buffer, text) => {
      appended.push([buffer, text]);
      apply(ok(appendList(session, buffer, text)));
    },
    changed: () => (changed += 1),
    setInBuffer: (buffer, key, value) => {
      if (key === "copilot.nope") return "copilot.nope has no buffer value";
      bufferSettings.push([buffer, key, value]);
      return undefined;
    },
  });
  return {
    editor,
    a,
    sent,
    applied,
    appended,
    bufferSettings,
    diagnostics,
    get session() {
      return session;
    },
    setSession: (s: Session) => (session = s),
    changes: () => changed,
  };
}

/** The list buffer titled `title`. */
function listNamed(session: Session, title: string): BufferNumber {
  const entry = [...session.buffers.values()].find(
    (one) => one.list?.title === title,
  );
  if (entry === undefined) throw new Error(`no list ${title}`);
  return entry.number;
}

const range = {
  startLineNumber: 1,
  startColumn: 1,
  endLineNumber: 1,
  endColumn: 3,
};

describe("an extension's editor on the page", () => {
  it("lists the buffers the hosts have, with their versions, and reads one", () => {
    const { editor } = world();
    expect(editor.documents()).toEqual([
      {
        file: "/work/src/a.rs",
        languageId: "rust",
        version: 4,
        modified: false,
      },
    ]);
    expect(editor.read("/work/src/a.rs")).toEqual({
      text: "fn a() {}\n",
      version: 4,
    });
    expect(editor.read("/work/src/b.rs")).toBeNull();
  });

  it("sets an extension's setting as a file's buffer's own value (settings.set at a file), and refuses a file with no buffer and a refused scope", () => {
    const w = world();
    w.editor.setBufferSetting("/work/src/a.rs", "copilot.enabled", false);
    w.editor.setBufferSetting("/work/src/a.rs", "copilot.enabled", null);
    expect(w.bufferSettings).toEqual([
      [w.a, "copilot.enabled", false],
      [w.a, "copilot.enabled", undefined],
    ]);
    expect(() => {
      w.editor.setBufferSetting("/work/src/b.rs", "copilot.enabled", true);
    }).toThrow("E: /work/src/b.rs is not open in the Editor");
    expect(() => {
      w.editor.setBufferSetting("/work/src/a.rs", "copilot.nope", true);
    }).toThrow("E: copilot.nope has no buffer value");
  });

  it("edits at the version through the edit applier, and refuses another version, no buffer, and E21", async () => {
    const w = world();
    const edits = [{ range, text: "pub fn" }];
    await w.editor.edit("/work/src/a.rs", edits, 4);
    expect(w.applied).toEqual([
      [{ file: { on: "machine", path: "/work/src/a.rs" }, version: 4, edits }],
    ]);
    await expect(w.editor.edit("/work/src/a.rs", edits, 3)).rejects.toThrow(
      "E: /work/src/a.rs changed since the edit was made (version 3, now 4): nothing was changed",
    );
    await expect(w.editor.edit("/work/src/b.rs", edits, 1)).rejects.toThrow(
      "E: /work/src/b.rs is not open in the Editor",
    );
    w.setSession(updateBuffer(w.session, w.a, { readOnly: true }));
    await expect(w.editor.edit("/work/src/a.rs", edits, 4)).rejects.toThrow(
      "E21: 読み取り専用のため変更できません",
    );
    expect(w.applied).toHaveLength(1);
  });

  it("keeps each extension's decorations apart and answers their hovers at a position", () => {
    const { editor } = world();
    editor.setDecorations("me/one", "ns", "src/a.rs", [
      { range, role: "added", hover: "new here" },
    ]);
    editor.setDecorations("me/two", "ns", "/work/src/a.rs", [
      { range, role: "removed", after: "gone" },
    ]);
    expect(editor.decorationsOf("/work/src/a.rs")).toHaveLength(2);
    expect(editor.hasHovers("/work/src/a.rs")).toBe(true);
    expect(
      editor.hoversAt("/work/src/a.rs", { lineNumber: 1, column: 2 }),
    ).toEqual(["new here"]);
    expect(
      editor.hoversAt("/work/src/a.rs", { lineNumber: 2, column: 1 }),
    ).toEqual([]);
    editor.setDecorations("me/one", "ns", "/work/src/a.rs", []);
    expect(editor.decorationsOf("/work/src/a.rs")).toEqual([
      { range, role: "removed", after: "gone" },
    ]);
  });

  it("joins an extension's diagnostics with the servers', two extensions' same source apart", () => {
    const { editor, diagnostics } = world();
    editor.setDiagnostics("me/one", "lint", "/work/src/a.rs", [
      { range, severity: "warning", message: "one" },
    ]);
    editor.setDiagnostics("me/two", "lint", "/work/src/a.rs", [
      { range, severity: "error", message: "two" },
    ]);
    expect(
      diagnostics.join([], "/work/src/a.rs").map((d) => d.message),
    ).toEqual(["two", "one"]);
  });

  it("shows a list buffer in a place below the current window's, appends to it and wipes it", () => {
    const w = world();
    w.editor.listBuffer({
      id: "list-1",
      title: "Logs",
      text: "one\n",
      language: "log",
      follow: true,
    });
    const shown = { buffer: listNamed(w.session, "Logs") };
    expect(w.sent).toEqual([
      [
        "split",
        "down",
        "--of",
        "editor:1",
        "--kind",
        "editor",
        "--buffer",
        String(shown.buffer),
        "--focus",
      ],
    ]);
    const entry = w.session.buffers.get(shown.buffer);
    expect(entry?.list).toMatchObject({
      title: "Logs",
      text: "one\n",
      language: "log",
      follow: true,
    });
    w.editor.documentChanged({ on: "machine", path: "/x" }, 1, []);
    w.editor.closeList("list-1");
    expect(w.session.buffers.has(shown.buffer)).toBe(false);
    expect(() => w.editor.closeList("list-1")).toThrow("no list buffer list-1");
  });
});

describe("a list buffer with no window", () => {
  it("is shown in a tab of its own when no window has the keyboard", () => {
    const w = world();
    // The Editor's last window closed: none has the keyboard.
    const { current: _, ...rest } = w.session;
    w.setSession({ ...rest, windows: new Map() });
    w.editor.listBuffer({ id: "l", title: "Logs", text: "one\n" });
    const list = listNamed(w.session, "Logs");
    expect(w.sent).toEqual([
      ["tab", "new", "--kind", "editor", "--buffer", String(list), "--focus"],
    ]);
  });
});

describe("appendList", () => {
  it("adds text at a list buffer's end and leaves any other buffer", () => {
    const w = world();
    w.editor.listBuffer({ id: "l", title: "Logs", text: "one\n" });
    const list = listNamed(w.session, "Logs");
    const s = appendList(w.session, list, "two\n");
    expect(s.buffers.get(list)?.list?.text).toBe("one\ntwo\n");
    expect(appendList(s, w.a, "x")).toBe(s);
  });
});
