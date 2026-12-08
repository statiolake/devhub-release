/**
 * The token report's own words in Japanese, for the Token Manager.
 *
 * `model/tokenReport.ts` builds one report for the Token Manager and for
 * `devhub --tell usage`, whose text stays English (the CLI's output); the
 * page turns the report's fixed words into the UI's language as it draws
 * them. Names (a folder, an Agent, a task) pass through as they are.
 */
const EXACT: Readonly<Record<string, string>> = {
  "5-hour window": "5 時間枠",
  Today: "今日",
  "Weekly window": "週間枠",
  "Last 7 days": "過去 7 日",
  Custom: "カスタム",
  "Claude's window": "Claude の枠",
  "Since Claude's window reset": "Claude の枠のリセット以降",
  "Since local midnight": "ローカル時刻の 0 時以降",
  "The last 7 × 24 hours": "直近 7 × 24 時間",
  "As asked, from as far back as the index keeps (35 days)":
    "指定どおり（インデックスが保持する最大 35 日前から）",
  "As asked": "指定どおり",
  Orchestrator: "Orchestrator",
  "Managed Agents": "管理対象のエージェント",
  "Unmanaged Agents": "管理対象外のエージェント",
  "Outside DevHub": "DevHub の外",
  "Unknown folder": "不明なフォルダ",
  "No task": "タスクなし",
  "Main conversation": "メインの会話",
};

const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /^The last (5 hours|7 days): Claude's window has not been read$/u,
    "直近 $1: Claude の枠を読み取れていない",
  ],
  [/^Session (\S+)$/u, "セッション $1"],
  [/^Subagent (\S+)$/u, "サブエージェント $1"],
  [/^Outside DevHub · /u, "DevHub の外 · "],
  [/^Not open in DevHub/u, "DevHub で開いていない"],
  [/ on ([^ ·]+)( · |$)/u, "（$1）$2"],
];

const SPANS: Readonly<Record<string, string>> = {
  "5 hours": "5 時間",
  "7 days": "7 日",
};

/** `text` from the report, in Japanese where it is one of the report's own words. */
export function reportWords(text: string): string {
  const exact = EXACT[text];
  if (exact !== undefined) return exact;
  let out = text;
  for (const [pattern, to] of PATTERNS) out = out.replace(pattern, to);
  return out.replace(
    /直近 (5 hours|7 days)/u,
    (_, span: string) => `直近 ${SPANS[span] ?? span}`,
  );
}
