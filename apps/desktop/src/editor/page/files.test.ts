import { describe, expect, it } from "vitest";
import { bufferText, writtenText } from "./files";

/** Read, then written back with Vim's defaults ('fixeol'), or with 'nofixeol'. */
function roundTrip(file: string, fixeol = true): string {
  const read = bufferText(file);
  const lineEnd = file.includes("\r\n") ? "\r\n" : "\n";
  return writtenText(read.text, lineEnd, read, fixeol);
}

describe("a file's final line end, as Vim's 'eol' and 'fixeol'", () => {
  it("ends the last line: it is not a line of the buffer", () => {
    expect(bufferText("a\nb\n")).toEqual({
      text: "a\nb",
      eol: true,
      empty: false,
    });
    // A last empty line is a line: only the final line end comes off.
    expect(bufferText("a\n\n").text).toBe("a\n");
    expect(bufferText("a\r\nb\r\n").text).toBe("a\r\nb");
    expect(bufferText("\n")).toEqual({ text: "", eol: true, empty: false });
    expect(bufferText("")).toEqual({ text: "", eol: true, empty: true });
  });

  it("is written back as it was read", () => {
    for (const file of ["a\nb\n", "a\n\n", "a\r\nb\r\n", "\n", ""])
      expect(roundTrip(file)).toBe(file);
  });

  it("is added to a file that had none ('fixeol'), and kept off with 'nofixeol'", () => {
    expect(bufferText("a\nb")).toEqual({
      text: "a\nb",
      eol: false,
      empty: false,
    });
    expect(roundTrip("a\nb")).toBe("a\nb\n");
    expect(roundTrip("a\nb", false)).toBe("a\nb");
    expect(roundTrip("a\nb\n", false)).toBe("a\nb\n");
  });

  it("ends a line added after the last one: `o` and text, then :w", () => {
    const read = bufferText("one\ntwo\n");
    expect(writtenText(`${read.text}\nthree`, "\n", read, true)).toBe(
      "one\ntwo\nthree\n",
    );
  });

  it("writes nothing for a buffer read as no lines and left empty", () => {
    expect(writtenText("", "\n", { eol: true, empty: true }, true)).toBe("");
    expect(writtenText("x", "\n", { eol: true, empty: true }, true)).toBe(
      "x\n",
    );
  });
});
