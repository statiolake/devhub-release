// @vitest-environment jsdom
/** The marks beside a file's changed lines, and what git is asked for them. */

import { describe, expect, it, vi } from "vitest";
import type { GitChanges } from "../../model/gitChanges";
import { editor, pageUnderJsdom, type TestEditor } from "./controller.testKit";

pageUnderJsdom();

const A = "/w/a.txt";

const said = (files: GitChanges["files"], head = "h1") =>
  ({ kind: "changes", top: "/w", head, files }) as const;

const marks = (e: TestEditor) => {
  const model = e.controller.windows.current!.model;
  return model
    .getAllDecorations()
    .flatMap(({ range, options }) =>
      options.linesDecorationsClassName?.includes("devhub-git-mark") === true
        ? [
            `${options.linesDecorationsClassName.split("-").at(-1)!} ${String(range.startLineNumber)}-${String(range.endLineNumber)}`,
          ]
        : [],
    );
};

const changed = [{ path: "a.txt", state: "changed", index: "b1" }] as const;

describe("a file's changes beside its lines", () => {
  it("are marked of a file git lists, against the index's text", async () => {
    const e = await editor();
    expect(e.gitFollowed).toBe(true);
    e.gitBase = "one\nthree\n";
    e.controller.git.heard(said(changed));
    await vi.waitFor(() => {
      expect(marks(e)).toEqual(["added 2-2"]);
    });
    expect(e.gitAsked).toEqual([A]);
    // The same reading again asks for nothing.
    e.controller.git.heard(said(changed));
    expect(e.gitAsked).toEqual([A]);
  });

  it("are of a file whose own text came before the index's", async () => {
    const e = await editor();
    e.write("/w/b.txt", "one\ntwo\nthree\n");
    e.gitBase = "one\nthree\n";
    e.reads.hold();
    e.gitReads.hold();
    e.line("e b.txt");
    e.controller.git.heard(
      said([{ path: "b.txt", state: "changed", index: "b2" }]),
    );
    expect(e.gitAsked).toEqual(["/w/b.txt"]);
    e.reads.release();
    await vi.waitFor(() => {
      expect(e.text).toBe("one\ntwo\nthree");
    });
    e.gitReads.release();
    await vi.waitFor(() => {
      expect(marks(e)).toEqual(["added 2-2"]);
    });
  });

  it("ask nothing of a file as it was committed until it is typed in, then follow the text", async () => {
    const e = await editor();
    e.gitBase = "one\ntwo\nthree\n";
    e.controller.git.heard(said([]));
    expect(e.gitAsked).toEqual([]);
    e.keys("x");
    await vi.waitFor(() => {
      expect(marks(e)).toEqual(["changed 1-1"]);
    });
    e.keys("Gdd");
    await vi.waitFor(() => {
      expect(marks(e)).toEqual(["changed 1-1", "removed 2-2"]);
    });
    // `do` goes by the text as it is, before the marks have caught up.
    e.keys("ggdo");
    expect(e.text).toBe("one\ntwo");
    expect(e.gitAsked).toEqual([A]);
  });

  it("are none of a file in a merge's conflict, which the status says, nor outside a repository", async () => {
    const e = await editor();
    e.gitBase = "";
    e.controller.git.heard(said([{ path: "a.txt", state: "conflict" }]));
    expect(e.gitAsked).toEqual([]);
    const status = () =>
      e.controller.chrome.now().windows.map((one) => one.status.flags);
    expect(status()).toEqual([["マージが衝突"]]);
    e.keys("]c");
    expect(e.controller.windows.current!.engine.message?.text).toContain(
      "git add",
    );
    e.controller.git.heard({ kind: "none" });
    expect(status()).toEqual([[]]);
    e.keys("]c");
    expect(e.controller.windows.current!.engine.message?.text).toContain(
      "リポジトリ",
    );
  });
});
