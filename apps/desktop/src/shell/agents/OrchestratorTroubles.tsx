/**
 * A task's open troubles (`docs/orchestrator.md`, "困りごと"), each in
 * the format every raised thing has (`ReportCard`, kind `trouble`). Its two
 * buttons, every report's — 「再試行」 and 「閉じる」, each done in main by
 * rule (`handleTrouble`) — are its quick replies, where
 * an escalation's 「完了」 / 「直してほしい」 are: the row over the composer
 * under it (statiolake/project-items#191). The master's words about a report
 * have no field of their own: that composer's field is the task's bar, as
 * every instruction is.
 */

import type { ReactNode } from "react";
import type { TroubleWire } from "../../ipc/contract";
import { TROUBLE_ACTIONS, TROUBLE_BUTTONS } from "../../model/troubles";
import { shellBridge } from "../window/bridge";
import { ReportCard, type SpecialAction } from "./OrchestratorReport";

/** Who raised it, as an escalation's 起票者 says it. */
const TROUBLE_RAISERS: Readonly<Record<TroubleWire["origin"], string>> = {
  rule: "ルール (メンバーとリーダーで片づかなかった通知)",
  agent: "エージェント",
  devhub: "DevHub (自分の失敗)",
};

/** Where a report came from and what it holds: the card's small cause line. */
export function TroubleCause({ report }: { readonly report: TroubleWire }) {
  return (
    <p className="orchestrator-cause" data-cause={report.origin}>
      {report.blocking
        ? "このタスクを止めています"
        : report.about === undefined
          ? "別タスク"
          : `別タスク (%${String(report.about)} から)`}
      {" · "}
      {TROUBLE_RAISERS[report.origin]}
      {(report.revised ?? []).map(
        (one) =>
          ` · 改訂 ${one.by === "person" ? "マスター" : one.by} ${new Date(one.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
      )}
    </p>
  );
}

export function Troubles({
  reports,
  now,
  place,
  body,
  children,
}: {
  readonly reports: readonly TroubleWire[];
  readonly now: number;
  readonly place: "popover" | "page";
  /** A report's body, drawn as an escalation's is. */
  readonly body: (markdown: string) => ReactNode;
  /** What follows each, as an escalation's composer follows it. */
  readonly children?: (report: TroubleWire) => ReactNode;
}) {
  return (
    <>
      {reports.map((report) => (
        <ReportCard
          key={report.id}
          kind="trouble"
          id={report.id}
          title={report.title}
          place={place}
          at={report.at}
          now={now}
          blocking={report.blocking}
          cause={<TroubleCause report={report} />}
          body={body(report.markdown)}
        >
          {children?.(report)}
        </ReportCard>
      ))}
    </>
  );
}

/** Report `report`'s two buttons (`TROUBLE_ACTIONS`): 「再試行」, 「閉じる」. */
export function troubleActions(report: TroubleWire): readonly SpecialAction[] {
  return TROUBLE_ACTIONS.map((how) => ({
    label: TROUBLE_BUTTONS[how],
    run: () => shellBridge().handleTrouble(report.id, how),
  }));
}
