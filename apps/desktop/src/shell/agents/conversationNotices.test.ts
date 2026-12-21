/**
 * What a GUI Agent's page says about itself (`conversationNotices.ts`): the
 * API billing while it lasts, the 5-hour limit's question, and what DevHub
 * will do about the usage limit — page notices, said as DevHub's notices
 * (`docs/page-notices.md`).
 */

import { describe, expect, it, vi } from "vitest";
import {
  apiAskNotice,
  apiBillingNotice,
  limitResumeLine,
  limitResumeNotice,
} from "./conversationNotices";

describe("the API billing notice", () => {
  it("says why: DevHub's switch until the reset, or the profile's key", () => {
    expect(apiBillingNotice("api_switch").summary).toBe(
      "Claude のサブスクリプションがリセットされるまで API キーで実行中",
    );
    expect(apiBillingNotice("profile").summary).toBe(
      "プロファイルが渡す API キーで実行中",
    );
    expect(apiBillingNotice("profile").close).toBeUndefined();
  });
});

describe("the 5-hour limit's question", () => {
  it("offers both answers as buttons, and says how many Agents it covers", () => {
    const answer = vi.fn();
    const notice = apiAskNotice(
      {
        resetsAt: Date.UTC(2026, 10, 21, 15, 0),
        agents: ["a", "b", "c"],
      },
      answer,
    );
    expect(notice.actions?.map((one) => one.label)).toEqual([
      "API で続ける",
      "待つ",
    ]);
    expect(notice.detail).toContain("ほかのエージェント 2 件にも適用");
    for (const action of notice.actions ?? []) action.run();
    expect(answer.mock.calls).toEqual([["api"], ["wait"]]);
  });

  it("offers no 「API で続ける」 without a key, and says how to add one", () => {
    const notice = apiAskNotice(
      {
        agents: ["a"],
        noKey: {
          hint: "pbpaste | devhub --tell secrets set devhub://local/anthropic-api-key",
        },
      },
      vi.fn(),
    );
    expect(notice.actions?.map((one) => one.label)).toEqual(["待つ"]);
    expect(notice.detail).toContain("API キーが登録されていない");
    expect(notice.detail).toContain(
      "pbpaste | devhub --tell secrets set devhub://local/anthropic-api-key",
    );
  });
});

describe("the usage limit's resume", () => {
  it("says when it goes on, with Cancel", () => {
    const cancel = vi.fn();
    const now = new Date(2026, 8, 29, 9, 0).getTime();
    const notice = limitResumeNotice(
      {
        kind: "scheduled",
        at: new Date(2026, 8, 29, 16, 50).getTime(),
      },
      now,
      cancel,
    );
    expect(notice.summary).toBe("レート制限中 — 16:50 に再開");
    expect(notice.actions?.map((one) => one.label)).toEqual(["キャンセル"]);
    notice.actions?.[0]?.run();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("gives a resume a day off its date as well", () => {
    const now = new Date(2026, 8, 29, 9, 0).getTime();
    expect(
      limitResumeLine(
        { kind: "scheduled", at: new Date(2026, 9, 3, 16, 50).getTime() },
        now,
      )[0],
    ).toMatch(/^レート制限中 — \S+ 16:50 に再開$/);
  });

  it("says why nothing will be written, and a failure as an error, each dismissed", () => {
    expect(
      limitResumeLine(
        { kind: "unscheduled", reason: "the CLI did not say" },
        0,
      ),
    ).toEqual([
      "レート制限中 — 自動では再開しない: the CLI did not say",
      "info",
      "閉じる",
    ]);
    expect(
      limitResumeLine({ kind: "failed", failure: "the host has ended" }, 0),
    ).toEqual([
      "レート制限中 — 再開できませんでした: the host has ended",
      "error",
      "閉じる",
    ]);
  });
});
