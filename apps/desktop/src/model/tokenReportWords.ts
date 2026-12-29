/**
 * The token report's own words, each in both languages it is read in: the
 * Token Manager's Japanese, and the English of `devhub --tell usage`.
 *
 * A report (`tokenReport.ts`) carries a word by its key, and a name (a folder,
 * an Agent, a task) as it is; whoever draws the report says it by
 * `reportText`.
 */
import { FIVE_HOUR_MINUTES, planWindowName, WEEK_MINUTES } from "./usage.js";
import type { FigureLanguage } from "./amounts.js";
import { ORCHESTRATOR_NAME } from "./windowTitles.js";

/** The lengths of the plan's two windows, as a sentence counts them. */
const WINDOW_HOURS = String(FIVE_HOUR_MINUTES / 60);
const WINDOW_DAYS = String(WEEK_MINUTES / (24 * 60));

type Said = string | ((...of: readonly string[]) => string);

const WORDS = {
  window5h: { en: "5-hour window", ja: planWindowName("five-hour") },
  today: { en: "Today", ja: "今日" },
  week: { en: "Weekly window", ja: planWindowName("weekly") },
  days7: { en: "Last 7 days", ja: "過去 7 日" },
  custom: { en: "Custom", ja: "カスタム" },

  planWindow: { en: "Claude's window", ja: "Claude の枠" },
  sinceReset: {
    en: "Since Claude's window reset",
    ja: "Claude の枠のリセット以降",
  },
  unread5h: {
    en: `The last ${WINDOW_HOURS} hours: Claude's window has not been read`,
    ja: `直近 ${WINDOW_HOURS} 時間: Claude の枠を読み取れていない`,
  },
  unreadWeek: {
    en: `The last ${WINDOW_DAYS} days: Claude's window has not been read`,
    ja: `直近 ${WINDOW_DAYS} 日: Claude の枠を読み取れていない`,
  },
  sinceMidnight: {
    en: "Since local midnight",
    ja: "ローカル時刻の 0 時以降",
  },
  hours168: { en: "The last 7 × 24 hours", ja: "直近 7 × 24 時間" },
  asked: { en: "As asked", ja: "指定どおり" },

  orchestrator: { en: ORCHESTRATOR_NAME, ja: ORCHESTRATOR_NAME },
  worker: { en: "Managed Agents", ja: "管理対象のエージェント" },
  unmanaged: { en: "Unmanaged Agents", ja: "管理対象外のエージェント" },
  outside: { en: "Outside DevHub", ja: "DevHub の外" },

  session: { en: (id) => `Session ${id}`, ja: (id) => `セッション ${id}` },
  mainConversation: { en: "Main conversation", ja: "メインの会話" },
  subagent: { en: "subagent", ja: "サブエージェント" },
  subagentNamed: {
    en: (id) => `Subagent ${id}`,
    ja: (id) => `サブエージェント ${id}`,
  },
  cliOn: {
    en: (cli, machine) => `${cli} on ${machine}`,
    ja: (cli, machine) => `${cli}（${machine}）`,
  },
  unknownFolder: { en: "Unknown folder", ja: "不明なフォルダ" },
  notOpen: { en: "Not open in DevHub", ja: "DevHub で開いていない" },
  notOpenOn: {
    en: (machine) => `Not open in DevHub on ${machine}`,
    ja: (machine) => `DevHub で開いていない（${machine}）`,
  },
  noTask: { en: "No task", ja: "タスクなし" },
} as const satisfies Readonly<
  Record<string, Readonly<Record<FigureLanguage, Said>>>
>;

export type ReportWord = keyof typeof WORDS;

/** A text of the report: a name as it is, or a word of the report's own and what it is of. */
export type ReportText =
  | string
  | { readonly word: ReportWord; readonly of?: readonly string[] };

/** `text` in `language`; several are the parts of one line. */
export function reportText(
  text: ReportText | readonly ReportText[],
  language: FigureLanguage,
): string {
  if (typeof text === "string") return text;
  if (!("word" in text))
    return text.map((part) => reportText(part, language)).join(" · ");
  const said: Said = WORDS[text.word][language];
  return typeof said === "string" ? said : said(...(text.of ?? []));
}
