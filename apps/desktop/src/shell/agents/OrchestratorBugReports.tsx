/**
 * A task's open bug reports (`docs/orchestrator.md`, "Bug reports"), each in
 * the format every raised thing has (`ReportCard`, kind `bug`). Its special
 * actions — each done in main by rule, nothing sent to an agent
 * (`handleBugReport`): 「再試行」 (one with something to try again),
 * 「閉じる」 (any: closed quietly), 「既知: 通知しない」 (one raised on an
 * event), 「別タスクに移す」 (a blocking one) — are its quick replies, where
 * an escalation's 「完了」 / 「直してほしい」 are: the row over the composer
 * under it (statiolake/project-items#191). The master's words about a report
 * have no field of their own: that composer's field is the task's bar, as
 * every instruction is.
 */

import type { ReactNode } from "react";
import type { BugReportWire } from "../../ipc/contract";
import { BUG_BUTTONS, bugButtons } from "../../model/bugReports";
import { devhub } from "./client";
import { ReportCard, type SpecialAction } from "./OrchestratorReport";

/** Who raised it, as an escalation's 起票者 says it. */
export const BUG_RAISERS: Readonly<Record<BugReportWire["origin"], string>> = {
  rule: "ルール (メンバーとリーダーで片づかなかった通知)",
  agent: "エージェント",
  devhub: "DevHub (自分の失敗)",
};

/** Where a report came from and what it holds: the card's small cause line. */
export function BugCause({ report }: { readonly report: BugReportWire }) {
  return (
    <p className="orchestrator-cause" data-cause={report.origin}>
      {report.blocking
        ? "このタスクを止めています"
        : report.about === undefined
          ? "別タスク"
          : `別タスク (%${String(report.about)} から)`}
      {" · "}
      {BUG_RAISERS[report.origin]}
      {report.event === undefined ? "" : ` · ${report.event}`}
    </p>
  );
}

export function BugReports({
  reports,
  now,
  place,
  body,
  children,
}: {
  readonly reports: readonly BugReportWire[];
  readonly now: number;
  readonly place: "popover" | "page";
  /** A report's body, drawn as an escalation's is. */
  readonly body: (markdown: string) => ReactNode;
  /** What follows each, as an escalation's composer follows it. */
  readonly children?: (report: BugReportWire) => ReactNode;
}) {
  return (
    <>
      {reports.map((report) => (
        <ReportCard
          key={report.id}
          kind="bug"
          id={report.id}
          title={report.title}
          place={place}
          at={report.at}
          now={now}
          blocking={report.blocking}
          cause={<BugCause report={report} />}
          body={body(report.markdown)}
        >
          {children?.(report)}
        </ReportCard>
      ))}
    </>
  );
}

/** Report `report`'s special actions, where each has something to do (`bugButtons`). */
export function bugActions(report: BugReportWire): readonly SpecialAction[] {
  return bugButtons(report).map((how) => ({
    label: BUG_BUTTONS[how],
    run: () => devhub().handleBugReport(report.id, how),
  }));
}
