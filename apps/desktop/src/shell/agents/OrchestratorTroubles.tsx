/**
 * A task's open troubles (`docs/orchestrator.md`, "困りごと"), each in the
 * format every raised thing has (`ReportCard`).
 */

import { RUNG_WORDS } from "../../model/row.js";
import { taskMark } from "../../model/orchestrationNumbers";
import { OUTSIDE_RAISER } from "../../model/screening.js";
import type { ReactNode } from "react";
import type { TroubleWire } from "../../ipc/orchestratorBoard";
import { withoutStop } from "../../model/cutText";
import {
  CLOSES_BY_ITSELF,
  TROUBLE_BUTTONS,
  troubleButtons,
  RAN_OUT,
  holdsWords,
} from "../../model/troubles";
import { dateTime } from "../../model/clockTime";
import { Fold } from "../components/Fold";
import { shellBridge } from "../window/bridge";
import {
  ReportCard,
  type SpecialAction,
  type ReportPlace,
} from "./OrchestratorReport";
import { QuestionBody } from "./QuestionReport";
import type { ThreadPlaces } from "./orchestratorRichText";
import type { LinkTarget } from "../../ipc/links";

function reviserWords({
  by,
  name = "エージェント",
}: NonNullable<TroubleWire["revised"]>[number]): string {
  switch (by.kind) {
    case "person":
      return RUNG_WORDS.master;
    case "leader":
      return RUNG_WORDS.leader;
    case "outside":
      return OUTSIDE_RAISER;
    case "devhub":
    case "screener":
    case "agent":
      return name;
  }
}

const TROUBLE_RAISERS: Readonly<Record<TroubleWire["origin"], string>> = {
  member: RUNG_WORDS.member,
  leader: RUNG_WORDS.leader,
  devhub: "DevHub（自分の失敗）",
};

function TroubleCause({ report }: { readonly report: TroubleWire }) {
  return (
    <p className="orchestrator-cause" data-cause={report.origin}>
      {report.blocking
        ? holdsWords(report.together)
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
        (one) => ` · 改訂 ${reviserWords(one)} ${dateTime(one.at)}`,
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
  /** Its task's Workspace. */
  readonly linkTarget: LinkTarget | undefined;
  readonly children?: (report: TroubleWire) => ReactNode;
}) {
  const body = (markdown: string) => (
    <QuestionBody markdown={markdown} places={places} linkTarget={linkTarget} />
  );
  return (
    <>
      {reports.map((report) => (
        <ReportCard
          key={report.id}
          raised={{ kind: "trouble", id: report.id, number: report.number }}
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

export function troubleActions(report: TroubleWire): readonly SpecialAction[] {
  return troubleButtons(report).map((how) => ({
    label: TROUBLE_BUTTONS[how],
    run: () => shellBridge().handleTrouble(report.id, how),
  }));
}
