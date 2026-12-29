/**
 * What a GUI Agent's page says about itself (`conversationNotices.ts`): the
 * API billing while it lasts, the 5-hour limit's question, and what DevHub
 * will do about the usage limit — page notices, said as DevHub's notices
 * (`docs/page-notices.md`).
 */

import { anAgentId } from "../../model/ids.testKit";
import { describe, expect, it, vi } from "vitest";
import {
  apiAskNotice,
  apiBillingNotice,
  limitResumeLine,
  limitResumeNotice,
} from "./conversationNotices";
import { RETRY_LABEL } from "../../model/noticeWords";
import { DEFAULT_API_KEY, REGISTER_SECRET } from "../../model/secretRef";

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
        agents: [anAgentId("a"), anAgentId("b"), anAgentId("c")],
      },
      answer,
      vi.fn(),
      vi.fn(),
    );
    expect(notice.actions?.map((one) => one.label)).toEqual([
      "API で続ける",
      "待つ",
    ]);
    expect(notice.detail).toContain("ほかのエージェント 2 件にも適用");
    for (const action of notice.actions ?? []) action.run();
    expect(answer.mock.calls).toEqual([["api"], ["wait"]]);
  });

  it("offers to register the key where there is none, in place of 「API で続ける」", () => {
    const register = vi.fn();
    const notice = apiAskNotice(
      { agents: [anAgentId("a")], noKey: { register: DEFAULT_API_KEY } },
      vi.fn(),
      register,
      vi.fn(),
    );
    expect(notice.actions?.map((one) => one.label)).toEqual([
      REGISTER_SECRET,
      "待つ",
    ]);
    notice.actions?.[0]?.run();
    expect(register).toHaveBeenCalledWith(DEFAULT_API_KEY);
    expect(notice.detail).not.toContain("devhub --tell");
  });

  it("says why a key could not be read, and offers to read it once more", () => {
    const readAgain = vi.fn();
    const notice = apiAskNotice(
      {
        agents: [anAgentId("a")],
        noKey: { hint: "1Password を確かめてください" },
      },
      vi.fn(),
      vi.fn(),
      readAgain,
    );
    expect(notice.actions?.map((one) => one.label)).toEqual([
      RETRY_LABEL,
      "待つ",
    ]);
    notice.actions?.[0]?.run();
    expect(readAgain).toHaveBeenCalledOnce();
    expect(notice.detail).toContain("1Password を確かめてください");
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
    expect(notice.summary).toBe("使用上限に到達 — 16:50 に再開");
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
    ).toMatch(/^使用上限に到達 — \S+ 16:50 に再開$/);
  });

  it("says that a task's member goes on when the Orchestrator says so", () => {
    expect(limitResumeLine({ kind: "told" }, 0)).toEqual([
      "使用上限に到達 — リセット後、タスクの担当として Orchestrator が再開",
      "info",
      "閉じる",
    ]);
  });

  it("says why nothing will be written, and a failure as an error, each dismissed", () => {
    expect(
      limitResumeLine(
        { kind: "unscheduled", reason: "the CLI did not say" },
        0,
      ),
    ).toEqual([
      "使用上限に到達 — 自動では再開しない: the CLI did not say",
      "info",
      "閉じる",
    ]);
    expect(
      limitResumeLine({ kind: "failed", failure: "the host has ended" }, 0),
    ).toEqual([
      "使用上限に到達 — 再開できませんでした: the host has ended",
      "error",
      "閉じる",
    ]);
  });
});
