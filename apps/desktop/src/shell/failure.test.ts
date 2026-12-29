/**
 * The page's one conversion of a failure: a refusal, main's as it crosses IPC
 * inside an `Error`'s message or the page's own, is shown in its words for
 * the person; what nobody worded is one sentence, its own words kept apart.
 */

import { anAppError } from "../model/appError.testKit";
import { describe, expect, it } from "vitest";
import type { AppError } from "../model/appError";
import { APP_ERROR_SUMMARY } from "../model/failureCatalogue";
import { failureText, drawnFailure, NamedFailure } from "../model/failure";
import { Refusal } from "../model/refusal";
import {
  failureHeadline,
  failureWords,
  operationFailed,
  spokenFailure,
  toAppError,
  worded,
} from "./failure";

const REFUSAL: AppError = anAppError({
  code: "conversation_not_resumable",
  summary: "このセッションを続けられません。",
  detail: "どのセッションを動かしているか分かりません。",
  module: "agent",
  timestampMs: 1,
  runtimeVersion: "0.1.0",
});

/** `wire` as Electron carries a handler's rejection. */
const carried = (wire: AppError) =>
  new Error(
    `Error invoking remote method 'conversation:continue-in-gui': NamedFailure: ${JSON.stringify(wire)}`,
  );

describe("a failure as the page shows it", () => {
  it("keeps the title main gave a refusal it knows by name, as Electron carries it", () => {
    expect(toAppError(carried(REFUSAL))).toEqual(REFUSAL);
  });

  it("is the catch-all for a failure nobody worded, whose own words are never drawn", () => {
    const wire = toAppError(new Error("boom"));
    expect(wire).toMatchObject({ code: "unexpected_failure", detail: "boom" });
    expect(drawnFailure(wire)).toEqual({
      summary: APP_ERROR_SUMMARY.unexpected_failure,
      technical: "boom",
    });
  });

  it("is a refusal of the page's own in its words for the person", () => {
    expect(
      drawnFailure(
        toAppError(
          new Refusal("pane %3 is gone", "そのペーンはもうありません。"),
        ),
      ),
    ).toEqual({
      summary: APP_ERROR_SUMMARY.request_refused,
      detail: "そのペーンはもうありません。",
      technical: "pane %3 is gone",
      level: "info",
    });
  });
});

describe("a failure as a line of text in place", () => {
  it("reads a failure main worded by its title and detail, not its wire", () => {
    expect(failureWords(carried(REFUSAL))).toBe(
      "このセッションを続けられません。どのセッションを動かしているか分かりません。",
    );
  });

  it("reads a refusal, main's or the page's, as its sentence alone", () => {
    const sentence = "このエージェントは終了しています。";
    const wire = toAppError(new Refusal(sentence));
    expect(failureWords(carried(wire))).toBe(sentence);
    expect(failureWords(new Error(JSON.stringify(wire)))).toBe(sentence);
    expect(failureWords(new Refusal(sentence))).toBe(sentence);
    expect(failureHeadline(new Refusal(sentence))).toBe(sentence);
  });

  it("reads what nobody worded as the one sentence, never its own words", () => {
    for (const failure of [
      new TypeError("Cannot read properties of undefined (reading 'x')"),
      "a string",
      carried(toAppError(new Error("ENOENT"))),
    ]) {
      expect(failureWords(failure)).toBe(APP_ERROR_SUMMARY.unexpected_failure);
      expect(spokenFailure(failure)).toBeUndefined();
    }
  });

  it("gives a notice's technical everything the program said", () => {
    expect(failureText(new Error("ENOENT"))).toBe("ENOENT");
    expect(failureText(carried(toAppError(new Error("ENOENT"))))).toBe(
      `${APP_ERROR_SUMMARY.unexpected_failure}ENOENT`,
    );
  });
});

describe("an operation of the page's that failed", () => {
  it("has a title and a reason of its own, and keeps the cause's words apart", () => {
    const failed = operationFailed(
      "コピーできませんでした",
      "もう一度コピーしてください。",
      {
        cause: new Error("NotAllowedError"),
      },
    );
    expect(drawnFailure(failed)).toEqual({
      summary: "コピーできませんでした",
      detail: "もう一度コピーしてください。",
      technical: "NotAllowedError",
    });
    expect(failureHeadline(new NamedFailure(failed))).toBe(
      "コピーできませんでした",
    );
  });

  it("is a refusal in the person's words for what is handed only a message", async () => {
    await expect(worded(Promise.reject(carried(REFUSAL)))).rejects.toThrow(
      "このセッションを続けられません。どのセッションを動かしているか分かりません。",
    );
  });
});
