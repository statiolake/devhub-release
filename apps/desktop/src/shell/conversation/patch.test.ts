import { describe, expect, it } from "vitest";
import { diffRows, isPatch, parsePatch, patchSides } from "./patch";

describe("a patch", () => {
  it("counts a removed `-- x` and an added `++ x` as lines of the hunk", () => {
    const rows = diffRows(
      "--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n one\n--- old\n+++ new",
    );
    expect(rows.map(({ kind, old, new: now }) => [kind, old, now])).toEqual([
      ["same", undefined, undefined],
      ["same", undefined, undefined],
      ["hunk", undefined, undefined],
      ["same", 1, 1],
      ["removed", 2, undefined],
      ["added", undefined, 2],
    ]);
  });

  it("numbers no line for diff's own word of a missing last line end", () => {
    const { rows, oldText, newText } = patchSides(
      "@@ -4 +4 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file",
    );
    expect(rows.map((row) => row.old ?? row.new)).toEqual([
      undefined,
      4,
      undefined,
      4,
      undefined,
    ]);
    expect([oldText, newText]).toEqual(["a", "b"]);
  });

  it("names a file changed with no line to show", () => {
    const text = [
      "diff --git a/empty b/empty",
      "new file mode 100644",
      "index 0000000..e69de29",
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git a/shot.png b/shot.png",
      "index 0000001..0000002 100644",
      "GIT binary patch",
      "literal 1",
    ].join("\n");
    expect(
      parsePatch(text).map(({ path, status, binary }) => [
        path,
        status,
        binary,
      ]),
    ).toEqual([
      ["empty", "added", false],
      ["run.sh", "modified", false],
      ["shot.png", "modified", true],
    ]);
    expect(isPatch(text)).toBe(true);
    expect(isPatch("--- a\nwords\n+++ b")).toBe(false);
  });

  it("keeps each file's own state when a name has a blank", () => {
    const files = parsePatch(
      [
        "diff --git a/one.txt b/one.txt",
        "--- a/one.txt",
        "+++ b/one.txt",
        "@@ -1 +1 @@",
        "-a",
        "+b",
        "diff --git a/my notes.bin b/my notes.bin",
        "new file mode 100644",
        "Binary files /dev/null and b/my notes.bin differ",
      ].join("\n"),
    );
    expect(
      files.map(({ path, status, binary }) => [path, status, binary]),
    ).toEqual([
      ["one.txt", "modified", false],
      ["my notes.bin", "added", true],
    ]);
  });
});
