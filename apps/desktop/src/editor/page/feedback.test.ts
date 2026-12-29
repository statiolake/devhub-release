import { coded, uncoded, vimError } from "../../model/vimErrors";
import { describe, expect, it } from "vitest";
import { feedbackOf } from "./feedback";

describe("where an error a command said goes", () => {
  it("a key that cannot do anything does nothing: no match, no mark, the change list's end", () => {
    for (const error of [
      vimError.notFound("zzz"),
      vimError.notFoundToTheEnd("zzz"),
      vimError.noPreviousPattern,
      vimError.markNotSet,
      vimError.changesEnd,
      vimError.noFold,
      vimError.interrupted,
    ])
      expect(feedbackOf(error, "keys")).toEqual({ kind: "none" });
    // a search line that finds nothing: its field said 0/0 already
    expect(feedbackOf(coded("E486", "見つかりません: zzz"), "/")).toEqual({
      kind: "none",
    });
  });

  it("a command line that failed says why at the line", () => {
    expect(
      feedbackOf(coded("E492", "frob というコマンドはありません"), ":"),
    ).toEqual({
      kind: "line",
      text: "frob というコマンドはありません",
    });
    // a `:` line says even what a key would not: it was typed to do it
    expect(feedbackOf(coded("E486", "見つかりません: x"), ":")).toEqual({
      kind: "line",
      text: "見つかりません: x",
    });
    expect(
      feedbackOf(coded("E383", "検索パターンが正しくありません: ( (x)"), "/"),
    ).toEqual({
      kind: "line",
      text: "検索パターンが正しくありません: ( (x)",
    });
  });

  it("a key that cannot do what it asks says so at the cursor", () => {
    expect(
      feedbackOf(
        uncoded("rust の言語サーバーはどれもホバーを提供していません"),
        "keys",
      ),
    ).toEqual({
      kind: "cursor",
      text: "rust の言語サーバーはどれもホバーを提供していません",
    });
  });
});

it("says of an error its first line that says something", () => {
  for (const words of ["no answer \nat all", "\nno answer\nat all"])
    expect(feedbackOf({ code: "E5108", words }, ":")).toEqual({
      kind: "line",
      text: "no answer",
    });
});
