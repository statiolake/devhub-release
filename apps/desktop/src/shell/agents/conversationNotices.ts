/**
 * What a GUI Agent's page says about itself: its conversation's own troubles
 * and standing conditions, as page notices (`docs/page-notices.md`).
 */

import { planWindowName } from "../../model/usage";
import {
  BILLED_BECAUSE,
  NO_KEY_REGISTERED,
  WAIT_FOR_RESET_LABEL,
  GO_ON_BY_API_LABEL,
  CLAUDE_KEY_VARIABLES,
  UNTIL_THE_RESET,
} from "../../model/apiKey";
import type { ApiAsk } from "../../model/apiKey";
import type { AgentWire } from "../../ipc/appShell";
import { clockTime } from "../../model/clockTime";
import type { LimitResume } from "../../model/conversation";
import { RETRY_LABEL } from "../../model/noticeWords";
import { REGISTER_SECRET } from "../../model/secretRef";
import type { PageNotice } from "../pageNotices/registry";
import type { NoticeLevel } from "../../model/notice";
import type { ApiAnswer } from "../../ipc/conversation";

export function apiBillingNotice(
  via: NonNullable<AgentWire["billingVia"]>,
): PageNotice {
  return via === "api_switch"
    ? {
        key: "api-billing",
        level: "info",
        summary: `${UNTIL_THE_RESET}実行中`,
        detail: `${BILLED_BECAUSE.api_switch}ため、リセットされるまで、このエージェントは同じセッションのまま API キーで動きます。`,
      }
    : {
        key: "api-billing",
        level: "info",
        summary: "プロファイルが渡す API キーで実行中",
        detail: `このエージェントの${BILLED_BECAUSE.profile}（環境変数 ${CLAUDE_KEY_VARIABLES.join(" か ")}）ため、このセッションのすべてのターンは Claude のサブスクリプションではなくそのキーに課金されます。`,
      };
}

/**
 * The question of `docs/claude-billing.md`. With a key that could not be read,
 * the answer that goes on reads it once more (`readAgain`), after which the
 * question offers the key.
 */
export function apiAskNotice(
  ask: ApiAsk,
  answer: (choice: ApiAnswer) => void,
  register: (ref: string) => void,
  readAgain: () => void,
): PageNotice {
  const until =
    ask.resetsAt === undefined
      ? "リセット"
      : clockTime(ask.resetsAt, Date.now());
  const others = ask.agents.length - 1;
  const wait = { label: WAIT_FOR_RESET_LABEL, run: () => answer("wait") };
  const missing = ask.noKey?.kind === "register" ? ask.noKey.at : undefined;
  const noKey =
    ask.noKey === undefined
      ? undefined
      : ask.noKey.kind === "hint"
        ? ask.noKey.words
        : `${NO_KEY_REGISTERED}。登録すると API キーで続け、登録しなければリセットを待ちます。`;
  return {
    key: "api-ask",
    level: "info",
    summary: `Claude の ${planWindowName("five-hour")}を使い切りました: ${until}まで止まっています。`,
    detail: [
      noKey ?? "API キーに切り替えて続けるか、リセットを待つ。",
      others > 0
        ? `この回答はほかのエージェント ${String(others)} 件にも適用されます。`
        : undefined,
    ]
      .filter((one) => one !== undefined)
      .join("\n"),
    actions:
      ask.noKey === undefined
        ? [{ label: GO_ON_BY_API_LABEL, run: () => answer("api") }, wait]
        : missing === undefined
          ? [{ label: RETRY_LABEL, run: readAgain }, wait]
          : [{ label: REGISTER_SECRET, run: () => register(missing) }, wait],
  };
}

export function limitResumeLine(
  resume: LimitResume,
  now: number,
): readonly [string, NoticeLevel, "キャンセル" | "閉じる"] {
  switch (resume.kind) {
    case "scheduled":
      return [
        `使用上限に到達 — ${clockTime(resume.at, now)} に再開`,
        "info",
        "キャンセル",
      ];
    case "unscheduled":
      return [
        `使用上限に到達 — 自動では再開しない: ${resume.reason}`,
        "info",
        "閉じる",
      ];
    case "told":
      return [
        "使用上限に到達 — リセット後、タスクの担当として Orchestrator が再開",
        "info",
        "閉じる",
      ];
    case "failed":
      return [
        `使用上限に到達 — 再開できませんでした: ${resume.failure}`,
        "error",
        "閉じる",
      ];
  }
}

/**
 * `cancel` cancels the message that is to go on, and dismisses the notice that
 * says why none will: the same call.
 */
export function limitResumeNotice(
  resume: LimitResume,
  now: number,
  cancel: () => void,
): PageNotice {
  const [summary, level, label] = limitResumeLine(resume, now);
  return {
    key: "limit-resume",
    level,
    summary,
    actions: [{ label, run: cancel }],
  };
}
