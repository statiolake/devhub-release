import { linkId } from "./github.js";
import { describe, expect, it } from "vitest";
import {
  ACT_WORDS,
  failedAct,
  type FailedAct,
  isTaskAct,
  needsNetwork,
  needsPerson,
  networkBack,
  REPORT_AFTER_MS,
  REPORT_AFTER_TRIES,
  RETRY_AFTER_MS,
  retryMark,
  retryWords,
  shownFailure,
  type TaskAct,
  triedNow,
  withFailure,
  withoutFailures,
} from "./failedAct.js";
import { failedActsFrom } from "./tasksStorage/current/failure.js";
import { bothRead } from "./refusal.js";

const start = new Date(2026, 0, 5, 12, 0).getTime();
const ACTS: readonly TaskAct[] = Object.keys(ACT_WORDS).filter(isTaskAct);

/** `act` failed `times` times in a row, each try made at its time and failing at once. */
function failing(act: TaskAct, times: number): readonly FailedAct[] {
  let failed: readonly FailedAct[] = [];
  let at = start;
  for (let n = 0; n < times; n += 1) {
    failed = withFailure(failed, act, bothRead(`理由 ${String(n + 1)}`), at);
    at = failedAct(failed, act)!.next;
  }
  return failed;
}

const one = (act: TaskAct, tries: number): FailedAct =>
  failedAct(failing(act, tries), act)!;

describe("an act that failed", () => {
  it("is tried again wider and wider apart, up to half an hour, without a limit", () => {
    let failed: readonly FailedAct[] | undefined;
    let at = start;
    for (let n = 1; n <= 200; n += 1) {
      failed = withFailure(failed, "cleanup", bothRead("x"), at);
      const now = failedAct(failed, "cleanup")!;
      expect(now.tries).toBe(n);
      expect(now.next - at).toBe(
        RETRY_AFTER_MS[Math.min(n, RETRY_AFTER_MS.length) - 1],
      );
      at = now.next;
    }
    expect([...RETRY_AFTER_MS].sort((a, b) => a - b)).toEqual(RETRY_AFTER_MS);
    expect(RETRY_AFTER_MS.at(-1)).toBe(30 * 60_000);
  });

  it("keeps the last failure's words, and is one per act", () => {
    const failed = withFailure(
      failing("send", 2),
      "read",
      bothRead("502"),
      start,
    );
    expect(
      failed.map((each) => [each.act, each.tries, each.reason.shown]),
    ).toEqual([
      ["send", 2, "理由 2"],
      ["read", 1, "502"],
    ]);
  });

  it("is tried at the time given, where something else carries it on then", () => {
    expect(
      withFailure(undefined, "leader_turn", bothRead("x"), start, {
        next: start + 7,
      })[0]!.next,
    ).toBe(start + 7);
  });

  it("is gone once over, and nothing is left of the last one", () => {
    const failed = withFailure(
      failing("send", 2),
      "read",
      bothRead("502"),
      start,
    );
    expect(
      withoutFailures(failed, (each) => each.act === "send")?.map(
        (each) => each.act,
      ),
    ).toEqual(["read"]);
    expect(withoutFailures(failed, () => true)).toBeUndefined();
    expect(withoutFailures(undefined, () => true)).toBeUndefined();
  });
});

describe("when the person is needed", () => {
  it.each(ACTS)("%s: after its failures in a row", (act) => {
    const after = act === "words" ? 1 : REPORT_AFTER_TRIES;
    for (let tries = 1; tries < 6; tries += 1)
      expect(needsPerson(one(act, tries)), String(tries)).toBe(tries >= after);
  });

  it("on the second failure, when it took ten minutes to fail again", () => {
    const first = withFailure(undefined, "leader_turn", bothRead("x"), start);
    expect(needsPerson(first[0]!)).toBe(false);
    const again = (at: number) =>
      needsPerson(withFailure(first, "leader_turn", bothRead("x"), at)[0]!);
    expect(again(start + REPORT_AFTER_MS - 1)).toBe(false);
    expect(again(start + REPORT_AFTER_MS)).toBe(true);
  });

  it.each(ACTS)(
    "%s tried at once on the person's word: due now, not said meanwhile, and said again when it fails once more",
    (act) => {
      const now = start + 9 * 60 * 60_000;
      const tried = triedNow(one(act, 9), now);
      expect(tried.next).toBe(now);
      expect(needsPerson(tried)).toBe(false);
      expect(
        needsPerson(withFailure([tried], act, bothRead("x"), now)[0]!),
      ).toBe(true);
    },
  );
});

describe("what the network's absence did", () => {
  it.each(ACTS)("%s: is kept and tried again, never counted", (act) => {
    let failed: readonly FailedAct[] | undefined;
    for (let n = 0; n < 20; n += 1) {
      failed = withFailure(
        failed,
        act,
        bothRead("ENOTFOUND"),
        start + n * 60 * 60_000,
        {
          counted: false,
        },
      );
      const now = failedAct(failed, act)!;
      expect(now.tries).toBe(0);
      expect(needsPerson(now)).toBe(false);
      expect(now.next - now.at).toBe(RETRY_AFTER_MS[0]);
    }
    // The first that counts is the first.
    const real = failedAct(
      withFailure(failed, act, bothRead("x"), start + 1),
      act,
    )!;
    expect([real.tries, real.since]).toEqual([1, start + 1]);
  });

  it("keeps the count of before", () => {
    const failed = withFailure(
      failing("read", 2),
      "read",
      bothRead("x"),
      start,
      {
        counted: false,
      },
    );
    expect(failedAct(failed, "read")?.tries).toBe(2);
  });

  it("is no time of failing: once back, ten minutes are counted from there", () => {
    const back = start + 9 * 60 * 60_000;
    const was = networkBack(one("send", 1), back);
    expect(
      needsPerson(withFailure([was], "send", bothRead("x"), back + 1)[0]!),
    ).toBe(false);
    expect(networkBack({ ...was, since: back + 5 }, back).since).toBe(back + 5);
  });

  it("is not waited for by what this computer does itself", () => {
    expect(ACTS.filter((act) => !needsNetwork(act)).sort()).toEqual([
      "cleanup",
      "words",
    ]);
  });

  it("is said of the act, with no count", () => {
    const [failed] = withFailure(
      undefined,
      "send",
      bothRead("ENOTFOUND"),
      start,
      {
        counted: false,
      },
    );
    expect(retryWords(failed!, start, "shown")).toContain(
      "ネットワークが切れていたあいだにできませんでした",
    );
  });
});

describe("the failure a task shows", () => {
  it("is the one the person is told of, else the one that failed most, the latest of them", () => {
    const words = one("words", 1);
    const read = one("read", 2);
    const send: FailedAct = { ...one("send", 2), at: read.at + 1 };
    expect(shownFailure([read, words, send])).toBe(words);
    expect(shownFailure([read, send])).toBe(send);
    expect(shownFailure([one("question", 1), read])?.act).toBe("read");
    expect(shownFailure([])).toBeUndefined();
    expect(shownFailure(undefined)).toBeUndefined();
  });

  it("says when it is tried again, and why it failed", () => {
    const failed: FailedAct = {
      act: "cleanup",
      reason: {
        message: "git could not remove the worktree:\nPermission denied",
        shown: "ワークツリーを消せない:\n権限がありません",
      },
      tries: 2,
      since: start - 60_000,
      at: start,
      next: start + 60_000,
    };
    expect(retryMark(failed, start)).toBe("再試行 12:01");
    const when = "後片付けが 2 回続けて失敗しました。12:01 にまた試します: ";
    expect(retryWords(failed, start, "shown")).toBe(
      `${when}ワークツリーを消せない: 権限がありません`,
    );
    expect(retryWords(failed, start, "message")).toBe(
      `${when}git could not remove the worktree: Permission denied`,
    );
    expect(retryMark(failed, failed.next)).toBe("再試行待ち");
    expect(retryWords(failed, failed.next, "shown")).toContain(
      "次の巡回でまた試します: ",
    );
  });

  it("held by the mode, names no time: it goes again once on, and what to do", () => {
    const held = { ...one("leader_turn", 1), held: true as const };
    for (const now of [held.at, held.next, held.next + 60 * 60_000]) {
      expect(retryMark(held, now)).toBe("オンで再試行");
      const words = retryWords(held, now, "shown");
      expect(words).toContain(
        "リーダーへの伝達が 1 回続けて失敗しました。オンにすると、また伝えます: ",
      );
      expect(words).toContain("Orchestrator を開いて、");
      expect(words).not.toMatch(/\d\d:\d\d|次の巡回/u);
    }
  });
});

describe("the failed acts read back", () => {
  it("are as they were written", () => {
    const failed = withFailure(
      failing("send", 2),
      "read",
      bothRead("502"),
      start,
      {
        card: linkId("example/app#7"),
      },
    );
    expect(failedActsFrom(JSON.parse(JSON.stringify(failed)))).toEqual({
      failedActs: failed,
    });
  });

  it("drop what does not read: it is tried afresh", () => {
    const [good] = failing("send", 1);
    const { since: _since, ...short } = good!;
    expect(
      failedActsFrom([
        good,
        short,
        { ...good, act: "gone_act" },
        { ...good, next: "12:00" },
        { ...good, card: 7 },
        { ...good, reason: { message: "502" } },
        null,
        "send",
      ]),
    ).toEqual({ failedActs: [good] });
    for (const value of [undefined, null, {}, "x", [], [null]])
      expect(failedActsFrom(value)).toEqual({});
  });
});
