/**
 * What a GUI Agent's page says about itself (`docs/page-notices.md`):
 * the conversation's own troubles and standing conditions, each a page
 * notice derived from the facts (`docs/page-notices.md`).
 *
 * - The session billed to an API key (`AgentWire.billingVia`): there for as
 *   long as it is, whatever its turns are doing, and saying why.
 * - Claude's 5-hour limit stopped it and DevHub asks whether to go on with
 *   the API key (`AgentWire.apiAsk`).
 * - What DevHub will do about the usage limit the conversation stopped at
 *   (`Transcript.limitResume`), with the one thing that can be done about it.
 */

import type { AgentWire } from "../../ipc/appShell";
import { clockTime } from "../../model/clockTime";
import type { LimitResume } from "../../model/conversation";
import type { PageNotice } from "../pageNotices/registry";

/** The session billed to an API key, and why. */
export function apiBillingNotice(
  via: NonNullable<AgentWire["billingVia"]>,
): PageNotice {
  return via === "api_switch"
    ? {
        key: "api-billing",
        level: "info",
        summary:
          "Claude のサブスクリプションがリセットされるまで API キーで実行中",
        detail:
          "Claude のサブスクリプションの枠が埋まっています: リセットされるまで、このエージェントは同じセッションのまま API キーを使う Agent SDK バックエンドで動きます。",
      }
    : {
        key: "api-billing",
        level: "info",
        summary: "プロファイルが渡す API キーで実行中",
        detail:
          "このエージェントのプロファイルは CLI に API キーを渡しています（プロファイルの secrets の ANTHROPIC_API_KEY）: このセッションのすべてのターンは Claude のサブスクリプションではなくそのキーに課金されます。",
      };
}

/**
 * Claude's 5-hour limit stopped this Agent (`[claude] api_switch_five_hour =
 * "ask"`): go on with the API key now, or wait for the reset. One answer
 * covers every Agent stopped at that limit; unanswered, it goes at the
 * reset. Waiting is its own answer, the last.
 */
export function apiAskNotice(
  ask: NonNullable<AgentWire["apiAsk"]>,
  answer: (choice: "api" | "wait") => void,
): PageNotice {
  const until =
    ask.resetsAt === undefined
      ? "リセット"
      : new Date(ask.resetsAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
  const others = ask.agents.length - 1;
  const wait = { label: "待つ", run: () => answer("wait") };
  const noKey =
    ask.noKey === undefined
      ? undefined
      : `API キーが登録されていないため、リセットを待ちます。${
          ask.noKey.hint === undefined ? "" : `追加するには: ${ask.noKey.hint}`
        }`;
  return {
    key: "api-ask",
    level: "info",
    summary: `Claude の 5 時間の上限: ${until}まで止まっています。`,
    detail: [
      noKey ?? "API キー（Agent SDK）に切り替えて続けるか、リセットを待つ。",
      others > 0
        ? `この回答はほかのエージェント ${String(others)} 件にも適用されます。`
        : undefined,
    ]
      .filter((one) => one !== undefined)
      .join("\n"),
    actions:
      ask.noKey === undefined
        ? [{ label: "API で続ける", run: () => answer("api") }, wait]
        : [wait],
  };
}

/** The line's words, its level, and what its button says. */
export function limitResumeLine(
  resume: LimitResume,
  now: number,
): readonly [string, "info" | "error", "キャンセル" | "閉じる"] {
  switch (resume.kind) {
    case "scheduled":
      return [
        `レート制限中 — ${clockTime(resume.at, now)} に再開`,
        "info",
        "キャンセル",
      ];
    case "unscheduled":
      return [
        `レート制限中 — 自動では再開しない: ${resume.reason}`,
        "info",
        "閉じる",
      ];
    case "failed":
      return [
        `レート制限中 — 再開できませんでした: ${resume.failure}`,
        "error",
        "閉じる",
      ];
  }
}

/**
 * What DevHub will do about the usage limit: Cancel the message that is to
 * go on, or Dismiss the notice that says why none will — the same call.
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
