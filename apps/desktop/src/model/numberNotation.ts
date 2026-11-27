/**
 * DevHub's one notation for numbers, wherever it writes one and asks an
 * agent to: `%12` is a task, `!12` an escalation, `#12` (and
 * `owner/repo#12`) a GitHub Issue or pull request — as the board, the
 * Orchestrator screen, the CLI's output and every text DevHub hands an agent
 * write them (`docs/orchestrator.md`, Numbers). Drawn, each is a link to
 * what it names when the page knows it (`shell/conversation/RefLink.tsx`,
 * `issueLinks.tsx`); the explicit link is Markdown's,
 * `[%12 題名](devhub:task/12)` (`devhubLink.ts`).
 *
 * Pure.
 */

/**
 * The rule, as DevHub tells it to an agent (the charter, the skills): how to
 * write a number, and how to link one.
 */
export const NUMBER_NOTATION = `**番号の書き方** (DevHub の画面・CLI の出力と同じ): タスクは %12、エスカレーションは !12、GitHub の Issue / PR は #12 (別のリポジトリなら owner/repo#12)。task=12・esc=12・「タスク 12」とは書かない。リンクにするときは Markdown のリンクで: [%12 題名](devhub:task/12)、[!34 題名](devhub:escalation/34)、Issue / PR は URL。リンクにし忘れた %12 / !12 / #12 も、そのタスク・エスカレーション・Issue があれば画面ではリンクになる (コードの中は除く)。CLI の引数は番号だけでよい (task show 12、escalation show 34。%12 も通る)。`;
