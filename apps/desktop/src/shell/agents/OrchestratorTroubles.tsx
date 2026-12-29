/**
 * A task's open troubles (`docs/orchestrator.md`, "困りごと"), each in
 * the format every raised thing has (`ReportCard`, kind `trouble`). The
 * buttons it offers (`troubleButtons`), each done in main by
 * rule (`handleTrouble`), are its quick replies, where
 * an escalation's 「完了」 / 「直してほしい」 are: the row over the composer
 * under it. The master's words about a report
 * have no field of their own: that composer's field is the task's bar, as
 * every instruction is.
 */

import { RUNG_WORDS } from "../../model/row.js";
import { taskMark } from "../../model/orchestrationIds";
import { OUTSIDE_RAISER } from "../../model/screening.js";
import type { ReactNode } from "react";
import type { TroubleWire } from "../../ipc/orchestratorBoard";
import { withoutStop } from "../../model/cutText";
import {
  CLOSES_BY_ITSELF,
  TROUBLE_BUTTONS,
  troubleButtons,
  RAN_OUT,
  heldTogether,
} from "../../model/troubles";
import { dateTime } from "../../model/clockTime";
import { Fold } from "../components/Fold";
import { shellBridge } from "../window/bridge";
import { ReportCard, type SpecialAction } from "./OrchestratorReport";
import type { ReportPlace } from "./OrchestratorReport";
import { QuestionBody } from "./QuestionReport";
import type { ThreadPlaces } from "./orchestratorRichText";
import type { LinkTarget } from "../../ipc/links";

/** Who raised it, as an escalation's 起票者 says it. */
const TROUBLE_RAISERS: Readonly<Record<TroubleWire["origin"], string>> = {
  member: RUNG_WORDS.member,
  leader: RUNG_WORDS.leader,
  devhub: "DevHub（自分の失敗）",
};

/** Where a report came from and what it holds: the card's small cause line. */
function TroubleCause({ report }: { readonly report: TroubleWire }) {
  const together = heldTogether(report);
  return (
    <p className="orchestrator-cause" data-cause={report.origin}>
      {report.blocking
        ? together === undefined
          ? "このタスクを止めています"
          : `同じ原因で ${together.map(taskMark).join("、")} を止めています`
        : report.about === undefined
          ? "別タスク"
          : `別タスク（${taskMark(report.about)} から）`}
      {" · "}
      {report.ranOut === true
        ? `ルール（${RAN_OUT}）`
        : TROUBLE_RAISERS[report.origin]}
      {report.seen === undefined
        ? null
        : ` · 知らせは止めてあります（${withoutStop(CLOSES_BY_ITSELF)}）`}
      {(report.revised ?? []).map(
        (one) =>
          ` · 改訂 ${one.by === "person" ? RUNG_WORDS.master : one.by === "leader" ? RUNG_WORDS.leader : one.by === "outside" ? OUTSIDE_RAISER : (one.name ?? "エージェント")} ${dateTime(one.at)}`,
      )}
    </p>
  );
}

export function Troubles({
  reports,
  now,
  place,
  places,
  linkTarget,
  children,
}: {
  readonly reports: readonly TroubleWire[];
  readonly now: number;
  readonly place: ReportPlace;
  readonly places: ThreadPlaces;
  /** Where a report's links open: its task's Workspace. */
  readonly linkTarget: LinkTarget | undefined;
  /** What follows each, as an escalation's composer follows it. */
  readonly children?: (report: TroubleWire) => ReactNode;
}) {
  // As an escalation's.
  const body = (markdown: string) => (
    <QuestionBody markdown={markdown} places={places} linkTarget={linkTarget} />
  );
  return (
    <>
      {reports.map((report) => (
        <ReportCard
          key={report.id}
          raised={{ kind: "trouble", id: report.id }}
          title={report.title}
          place={place}
          at={report.at}
          now={now}
          blocking={report.blocking}
          cause={<TroubleCause report={report} />}
          body={
            <>
              {body(report.markdown)}
              {report.record === undefined ? null : (
                <details className="conversation-notice-folded">
                  <Fold>詳細</Fold>
                  {body(report.record)}
                </details>
              )}
            </>
          }
        >
          {children?.(report)}
        </ReportCard>
      ))}
    </>
  );
}

/** The buttons report `report` offers (`troubleButtons`). */
export function troubleActions(report: TroubleWire): readonly SpecialAction[] {
  return troubleButtons(report).map((how) => ({
    label: TROUBLE_BUTTONS[how],
    run: () => shellBridge().handleTrouble(report.id, how),
  }));
}
