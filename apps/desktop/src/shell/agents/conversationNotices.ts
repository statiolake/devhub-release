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

import { planWindowName } from "../../model/usage";
import {
  NO_KEY_REGISTERED,
  WAIT_FOR_RESET_LABEL,
  GO_ON_BY_API_LABEL,
  CLAUDE_KEY_VARIABLES,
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
          "Claude のサブスクリプションの枠が埋まっています: リセットされるまで、このエージェントは同じセッションのまま API キーで動きます。",
      }
    : {
        key: "api-billing",
        level: "info",
        summary: "プロファイルが渡す API キーで実行中",
        detail: `このエージェントのプロファイルは CLI に API キーを渡しています（環境変数 ${CLAUDE_KEY_VARIABLES.join(" か ")}）: このセッションのすべてのターンは Claude のサブスクリプションではなくそのキーに課金されます。`,
      };
}

/**
 * Claude's 5-hour limit stopped this Agent (`[claude] api_switch_five_hour =
 * "ask"`): go on with the API key now, or wait for the reset. One answer
 * covers every Agent stopped at that limit; unanswered, it goes at the
 * reset. Waiting is its own answer, the last. With no key registered, the
 * answer that goes on is registering one: the Agents go on once it is. With
 * one that could not be read, it is reading it once more (`readAgain`), after
 * which the question offers the key.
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
  const missing = ask.noKey?.register;
  const noKey =
    ask.noKey === undefined
      ? undefined
      : (ask.noKey.hint ??
        `${NO_KEY_REGISTERED}。登録すると API キーで続け、登録しなければリセットを待ちます。`);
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

/** The line's words, its level, and what its button says. */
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
