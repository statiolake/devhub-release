/** What DevHub says of a failure (`failure.ts`). */

import { describe, expect, it } from "vitest";
import {
  drawnFailure,
  errorWire,
  errorWireAt,
  failureAnswer,
  failureLine,
  failureStack,
  failureText,
  fileNotFound,
  NamedFailure,
  namedFailure,
  reasonOf,
  withDetail,
  withReason,
  withSummary,
} from "./failure.js";
import { APP_ERROR_SUMMARY } from "./failureCatalogue.js";
import { bothRead, Refusal } from "./refusal.js";
import { REDACTED } from "./secretShapes.js";

/**
 * A failure DevHub knows by name: one class, whose state is the wire it is
 * drawn as, and whose message is that wire serialised — Electron carries
 * only a message across IPC — so it reaches the page as itself however many
 * times main hands it on.
 */
describe("a named failure", () => {
  const wire = withDetail(
    errorWireAt("workspace_unavailable"),
    "the folder is gone",
  );

  it("is drawn as its own wire, title and detail", () => {
    expect(errorWire(new NamedFailure(wire))).toEqual(wire);
    expect(errorWire(new NamedFailure(wire))).toMatchObject({
      code: "workspace_unavailable",
      summary: "ワークスペースを使用できません。",
      detail: "the folder is gone",
    });
  });

  it("is the wire itself as its message, which the page unwraps", () => {
    expect(JSON.parse(new NamedFailure(wire).message)).toEqual(wire);
  });

  it("stays itself when a boundary hands it on again", () => {
    const failure = new NamedFailure(wire);
    expect(namedFailure(failure)).toBe(failure);
    expect(errorWire(namedFailure(namedFailure(failure)))).toEqual(wire);
    expect(
      errorWire(
        new NamedFailure(
          JSON.parse(new NamedFailure(wire).message) as typeof wire,
        ),
      ),
    ).toEqual(wire);
  });

  it("reads as its title and its detail where it is text", () => {
    expect(failureText(new NamedFailure(wire))).toBe(
      "ワークスペースを使用できません。the folder is gone",
    );
    expect(
      failureText(
        new NamedFailure(
          withSummary(errorWireAt("workspace_unavailable"), "fatal: no"),
        ),
      ),
    ).toBe("fatal: no");
  });
});

describe("a failure DevHub did not expect", () => {
  it("is the app shell's catch-all, its message kept as the program's word", () => {
    const wire = errorWire(new Error("boom"));
    expect(wire).toMatchObject({
      code: "unexpected_failure",
      summary: APP_ERROR_SUMMARY.unexpected_failure,
      detail: "boom",
    });
    expect(drawnFailure(wire)).toEqual({
      summary: APP_ERROR_SUMMARY.unexpected_failure,
      technical: "boom",
    });
    expect(failureLine(wire)).toBe(APP_ERROR_SUMMARY.unexpected_failure);
  });

  it("is titled by the operation that failed, where its caller names one", () => {
    expect(
      drawnFailure(errorWire(new Error("boom"), "GitHub の項目の更新")),
    ).toEqual({
      summary: "GitHub の項目の更新に失敗しました。",
      technical: "boom",
    });
  });

  it("becomes a named failure under that catch-all at a boundary", () => {
    expect(errorWire(namedFailure(new Error("boom")))).toMatchObject({
      code: "unexpected_failure",
      detail: "boom",
    });
  });

  it("reads as its own message where it is text", () => {
    expect(failureText(new Error("boom"))).toBe("boom");
    expect(failureText("boom")).toBe("boom");
  });
});

describe("a refusal", () => {
  const refusal = new Refusal(
    "pane %3 has a job: use --force",
    "このペーンでは処理が動いています。",
    { cause: new Error("EBUSY") },
  );

  it("is drawn by its sentence for the person, what it said to the asker kept apart", () => {
    const drawn = drawnFailure(errorWire(refusal));
    expect(drawn.summary).toBe(APP_ERROR_SUMMARY.request_refused);
    expect(drawn.detail).toBe("このペーンでは処理が動いています。");
    expect(drawn.technical).toContain("pane %3 has a job: use --force");
    expect(drawn.technical).toContain("EBUSY");
    expect(failureLine(errorWire(refusal))).toBe(
      "このペーンでは処理が動いています。",
    );
  });

  it("has nothing technical when it says no more to its asker", () => {
    expect(errorWire(new Refusal("できません。"))).not.toHaveProperty(
      "technical",
    );
  });

  it("is an operation that did not come about, where its caller names one", () => {
    expect(errorWire(refusal, "ペーンの移動")).toMatchObject({
      code: "operation_failed",
      summary: "ペーンの移動はできませんでした。",
      detail: "このペーンでは処理が動いています。",
    });
  });

  it("reaches the page whole, whoever hands it on", () => {
    const wire = JSON.parse(
      namedFailure(namedFailure(refusal)).message,
    ) as ReturnType<typeof errorWire>;
    expect(failureLine(wire)).toBe("このペーンでは処理が動いています。");
  });
});

describe("a failure answered to a command", () => {
  it("is a refusal's words to its asker, unchanged", () => {
    expect(
      failureAnswer(
        new Refusal("no such Agent: a3", "そのエージェントはいません。"),
      ),
    ).toBe("no such Agent: a3");
  });

  it("is a named failure's title and detail", () => {
    expect(
      failureAnswer(
        new NamedFailure(
          withDetail(errorWireAt("workspace_unavailable"), "fatal: no"),
        ),
      ),
    ).toBe("ワークスペースを使用できません。fatal: no");
  });

  it("says of what DevHub did not expect that it is DevHub's, and what it was", () => {
    expect(failureAnswer(new TypeError("x is undefined"))).toBe(
      `${APP_ERROR_SUMMARY.unexpected_failure}x is undefined`,
    );
  });
});

describe("a file that is not there to open", () => {
  it("is said as itself, not as the app shell's catch-all", () => {
    const failure = fileNotFound("/work/gone.ts", "It is no longer there.");
    expect(failure.wire).toMatchObject({
      code: "file_not_found",
      summary: "ファイルが見つかりません: /work/gone.ts",
      detail: "It is no longer there.",
      actions: [],
    });
    // Converted again on its way across IPC, it is still itself.
    expect(errorWire(namedFailure(failure)).code).toBe("file_not_found");
  });
});

/**
 * A failure that is kept rather than thrown — an Agent's failed start, a
 * task's step — has two readers, so it is written down as both.
 */
describe("a failure that is kept (reasonOf)", () => {
  it("is a refusal's two sentences, each to its reader", () => {
    expect(
      reasonOf(
        new Refusal("no pane %3; try --force", "ターミナルがありません。"),
      ),
    ).toEqual({
      message: "no pane %3; try --force",
      shown: "ターミナルがありません。",
    });
  });

  it("is a named failure whole for whoever asked, without the program's words for the person", () => {
    expect(
      reasonOf(
        new NamedFailure({
          ...withDetail(errorWireAt("workspace_unavailable"), "開けません。"),
          technical: "ENOTDIR",
        }),
      ),
    ).toEqual({
      message: "ワークスペースを使用できません。開けません。 (ENOTDIR)",
      shown: "ワークスペースを使用できません。開けません。",
    });
  });

  it("says what a file system said in plain words, and of the rest that it was DevHub's", () => {
    expect(reasonOf(new Error("ENOSPC: no space left on device"))).toEqual({
      message: "ENOSPC: no space left on device",
      shown: "ディスクに空きがありません",
    });
    expect(reasonOf(new Error("boom"))).toEqual({
      message: "boom",
      shown: APP_ERROR_SUMMARY.unexpected_failure,
    });
  });

  it("reads one text, kept from before there were two, as whoever asked's", () => {
    expect(reasonOf("the CLI did not answer")).toEqual({
      message: "the CLI did not answer",
      shown: APP_ERROR_SUMMARY.unexpected_failure,
    });
  });
});

describe("a kept reason on the wire (withReason)", () => {
  const wire = errorWireAt("request_refused");

  it("draws the person's sentence, and keeps what the asker was told where it says more", () => {
    expect(
      withReason(wire, { message: "no pane %3", shown: "ありません。" }),
    ).toEqual({ ...wire, detail: "ありません。", technical: "no pane %3" });
    expect(withReason(wire, bothRead("ありません。"))).toEqual({
      ...wire,
      detail: "ありません。",
    });
    expect(withReason(wire, undefined)).toBe(wire);
  });
});

describe("what is shaped as a secret in a failure", () => {
  /** No value a scan of this file takes for a real one. */
  const value = "a1".repeat(12);
  const own = "secret_env.OPENAI_API_KEY: 1Password はまだ読めません";

  it("is nothing DevHub wrote itself: its sentence is whole wherever it is read", () => {
    const refusal = new Refusal(own);
    const named = new NamedFailure(
      withDetail(errorWireAt("workspace_unavailable"), own),
    );
    for (const read of [
      failureText(refusal),
      failureStack(refusal),
      failureAnswer(refusal),
      reasonOf(refusal).message,
      reasonOf(refusal).shown,
      failureLine(errorWire(refusal)),
      failureText(new Error("not started", { cause: refusal })),
      errorWire(new Error("not started", { cause: refusal })).detail,
      failureText(named),
      failureLine(errorWire(named)),
      failureLine(withReason(errorWireAt("request_refused"), bothRead(own))),
    ])
      expect(read).toContain(own);
  });

  it("is cut out of any other's words, the key's name kept", () => {
    const words = `OPENAI_API_KEY: ${value}`;
    for (const read of [
      failureText(new Error(words)),
      failureText(words),
      failureText({ message: words }),
      failureStack(new Error(words)),
      reasonOf(new Error(words)).message,
      errorWire(new Error(words)).detail,
      failureText(new AggregateError([new Error(words)], "all failed")),
      failureText(new Refusal(own, own, { cause: new Error(words) })),
      failureStack(new Refusal(own, own, { cause: new Error(words) })),
      errorWire(new Refusal(own, own, { cause: new Error(words) })).technical,
    ]) {
      expect(read).toContain(`OPENAI_API_KEY: ${REDACTED}`);
      expect(read).not.toContain(value);
    }
    expect(
      failureText(new Refusal(own, own, { cause: new Error(words) })),
    ).toContain(own);
  });
});
