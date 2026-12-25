/**
 * What an older build wrote that no version number tells: converted or
 * dropped in a file of any version, each thing said.
 */

import { isNumbered, type GateId, gateId } from "../../orchestrationIds.js";
import { isRecord } from "../../escalationChecks.js";
import { screenedKind } from "../../escalationKinds.js";
import { onTheBoard } from "../../escalationRules.js";
import { escalationState } from "../../escalations.js";
import { unreleased } from "../../screening.js";
import { termWords } from "../../gateTerms.js";
import { withoutGate } from "../../gateRules.js";
import { gateRef, isTaskRef, refId } from "../../plan.js";
import { withOneOffs } from "../../row.js";
import type { TasksFile } from "../../tasksFile.js";
import { conditionFrom, edgeFrom } from "../current/plan.js";
import { eachOf, itemRef, list, type Stored } from "./values.js";
import { withGuessedSatisfier } from "./versions1to5.js";

/** A task's keys an older build kept that nothing reads now, and what each was. */
const RETIRED_TASK_KEYS: Readonly<Record<string, string>> = {
  lastReview: "the retired 完了 review",
  queuedStart: "the retired run queue's start",
  lastNeedsHandling: "the retired reminder's last reading",
  masterCommentRun:
    "the retired master's comment's run (a viewer's comment is no master's words)",
};

/**
 * Stored bug report `one` with a handling of 「直した・読み直して」 (`reread`,
 * gone) as what it did: `retry` on a report raised on an event, else
 * `close`; said in `said`. Any other report as it is.
 */
function rereadConverted(
  one: Record<string, unknown>,
  said: string[],
): Record<string, unknown> {
  const handled = one["handled"];
  if (!isRecord(handled) || handled["how"] !== "reread") return one;
  const how = isRecord(one["condition"]) ? "retry" : "close";
  said.push(
    `bug ${String(one["id"])}, handled 「直した・読み直して」 (gone), is recorded as handled by ${how === "retry" ? "「再試行」" : "「閉じる」"}, which is what it did.`,
  );
  return { ...one, handled: { ...handled, how } };
}

/** What taking a leftover out had to say, gathered over the steps. */
interface Told {
  /** A line for the log each: the file is copied aside and written again. */
  readonly said: string[];
  /** A line for the main leader each, by the one-off row it goes on. */
  readonly notices: Record<"links_changed" | "gate_removed", string[]>;
  /** The gates to take off the plan once the file is read. */
  readonly gates: GateId[];
}

/** What only a conversion or an older build wrote, a step each. */
const LEFTOVERS: readonly ((value: Stored, told: Told) => Stored)[] = [
  withoutLinkChecks,
  withoutRetiredKeys,
  withoutGateMarks,
  withoutGoneGates,
  withoutLeadersWords,
  withoutMastersRungs,
];

/**
 * The tasks file `value`, of any version, without its leftovers
 * (`LEFTOVERS`), and what is left to do and say about them once it is read
 * (`withLeftoversTold`).
 */
export function withoutLeftovers(value: Stored): {
  readonly value: Stored;
  readonly told: Told;
} {
  const told: Told = {
    said: [],
    notices: { links_changed: [], gate_removed: [] },
    gates: [],
  };
  return {
    value: LEFTOVERS.reduce((one, step) => step(one, told), value),
    told,
  };
}

/** `file` with the gates the leftovers named taken off, and the main leader's lines on its rows. */
export function withLeftoversTold(
  file: TasksFile,
  { gates, notices }: Told,
  now: number,
): TasksFile {
  let out = gates.reduce((one, id) => withoutGate(one, id, now), file);
  for (const kind of ["links_changed", "gate_removed"] as const)
    if (notices[kind].length > 0)
      out = {
        ...out,
        rows: withOneOffs(out.rows, kind, notices[kind], now),
      };
  return out;
}

/**
 * The pull requests waiting on a link check (`linkChecks`: from before one
 * controlling Issue; written from version 6 on), dropped. An open task with
 * an Issue keeps its pull requests, settled against GitHub by the ordinary
 * pull-request sync; a task with no Issue held none meanwhile, so the
 * check's are dropped, each said and the main leader told. The key present
 * at all is said, an empty list too.
 */
function withoutLinkChecks(value: Stored, { said, notices }: Told): Stored {
  if (!("linkChecks" in value)) return value;
  const { linkChecks, ...rest } = value;
  const tasks = list(value["tasks"]).filter(isRecord);
  const checks = list(linkChecks);
  if (checks.length === 0)
    said.push(
      `an empty list of link checks (linkChecks) was dropped: nothing waits on GitHub apart from the pull-request sync.`,
    );
  for (const check of checks) {
    if (!isRecord(check) || typeof check["task"] !== "number") {
      said.push(
        `a link check that did not read was dropped: ${JSON.stringify(check)}.`,
      );
      continue;
    }
    const id = check["task"];
    const task = tasks.find((one) => one["id"] === id);
    const pulls = list(check["pulls"]).filter(
      (one): one is string => typeof one === "string",
    );
    if (
      task !== undefined &&
      !isRecord(task["done"]) &&
      typeof task["issue"] === "string"
    ) {
      said.push(
        `%${String(id)}'s link check was dropped: its pull requests stay under its Issue and are settled against GitHub by the pull-request sync.`,
      );
      continue;
    }
    const why =
      task === undefined
        ? "the task is gone"
        : isRecord(task["done"])
          ? "the task is done"
          : "the task has no Issue, and which Issue the pull request closes is no longer read from GitHub for a conversion";
    if (pulls.length === 0)
      said.push(
        `%${String(id)}'s link check, with no pull request, was dropped: ${why}.`,
      );
    for (const pr of pulls)
      said.push(
        `%${String(id)}'s pull request ${pr}, waiting on a link check, was dropped: ${why}; the task starts with no pull requests.`,
      );
    if (task !== undefined && !isRecord(task["done"]) && pulls.length > 0)
      notices.links_changed.push(
        `- %${String(id)}「${String(task["title"])}」: PR ${pulls.map((one) => itemRef(one) ?? one).join(", ")} を外した: PR が閉じる Issue は変換のために GitHub から読まなくなった。このタスクは Issue なし`,
      );
  }
  return rest;
}

/** A task's keys nothing reads now (`RETIRED_TASK_KEYS`), dropped, a line each. */
function withoutRetiredKeys(value: Stored, { said }: Told): Stored {
  return eachOf(value, "tasks", (one) => {
    const kept: Stored = { ...one };
    for (const [key, what] of Object.entries(RETIRED_TASK_KEYS)) {
      if (!(key in kept)) continue;
      said.push(
        `%${String(one["id"])}'s ${key} (${what}) was dropped: nothing reads it now.`,
      );
      delete kept[key];
    }
    return kept;
  });
}

/**
 * A gate's own cadence (`checkEveryMs`: one cadence now), dropped; and its
 * mark "made from a wait" (`migrated`), said in its note instead when its
 * satisfier is a party, and so a guess (`withGuessedSatisfier`).
 */
function withoutGateMarks(value: Stored, { said }: Told): Stored {
  return eachOf(value, "gates", (one) => {
    const { migrated, checkEveryMs, ...gate } = one;
    if ("checkEveryMs" in one)
      said.push(
        `gate=${String(gate["id"])}'s own check cadence (checkEveryMs ${JSON.stringify(checkEveryMs)}) was dropped: every gate is checked on one cadence now.`,
      );
    if (!("migrated" in one)) return gate;
    const party =
      migrated === true &&
      isRecord(gate["by"]) &&
      gate["by"]["kind"] === "party";
    said.push(
      party
        ? `gate=${String(gate["id"])}'s mark "made from a wait" was dropped: its note says the satisfier was a guess now.`
        : `gate=${String(gate["id"])}'s mark "made from a wait" was dropped: its satisfier (not a party) was not a guess.`,
    );
    return party
      ? {
          ...gate,
          note: withGuessedSatisfier(
            typeof gate["note"] === "string" ? gate["note"] : undefined,
          ),
        }
      : gate;
  });
}

/**
 * The conditions a gate no longer takes: on a pull request's checks (they are
 * told, never waited on), and a command DevHub ran by itself.
 */
const GONE_TERMS: readonly unknown[] = [
  "checks-passed",
  "checks-failed",
  "cmd",
];

/**
 * A gate with one of `GONE_TERMS` among its conditions, taken off whole: said,
 * and the main leader told. Read as on the item's change (a command, as its
 * words) until the file is a `TasksFile`, and taken off there as a gate is
 * (`withoutGate`). One kept met (`satisfied`, to version 5) is only read so:
 * its record is its conversion's. A 待機 task of version 1 waiting on one
 * waits no more.
 */
function withoutGoneGates(value: Stored, told: Told): Stored {
  const gone = (conditions: unknown) =>
    list(conditions).find(
      (one): one is Stored => isRecord(one) && GONE_TERMS.includes(one["kind"]),
    );
  const takenOff = (what: string, conditions: unknown, from: string) => {
    const words = list(conditions).map((one) => {
      if (isRecord(one) && one["kind"] === "cmd")
        return `cmd '${String(one["command"])}'`;
      if (isRecord(one) && GONE_TERMS.includes(one["kind"]))
        return `${String(one["kind"])} ${itemRef(String(one["item"])) ?? String(one["item"])}`;
      const read = conditionFrom(one);
      return read === undefined ? JSON.stringify(one) : termWords(read);
    });
    const line = `${what} (${words.join("; ")}) を ${from} から外しました (${String(gone(conditions)?.["kind"])}: は廃止された種類のゲート)`;
    told.said.push(line);
    told.notices.gate_removed.push(line);
  };
  // A gate met was kept to version 5; none is since.
  const met = Number(value["version"]) <= 5;
  const waits = eachOf(value, "tasks", (one) => {
    if (gone(one["until"]) === undefined) return one;
    const { until, waitNote, checkAt, ...rest } = one;
    void waitNote;
    void checkAt;
    if (!isRecord(one["done"]) && one["wakeMet"] === undefined)
      takenOff("待ち", until, `%${String(one["id"])}`);
    return rest;
  });
  return eachOf(waits, "gates", (one) => {
    if (gone(one["conditions"]) === undefined) return one;
    if (!(met && isRecord(one["satisfied"])) && isNumbered(one["id"])) {
      const id = gateId(one["id"]);
      const held = list(value["edges"]).flatMap((edge) => {
        const { from, to } = edgeFrom(edge) ?? {};
        return from === gateRef(id) && to !== undefined && isTaskRef(to)
          ? [`%${String(refId(to))}`]
          : [];
      });
      takenOff(
        `gate=${String(id)}`,
        one["conditions"],
        held.join(", ") || "計画",
      );
      told.gates.push(id);
    }
    return {
      ...one,
      conditions: list(one["conditions"]).map((each) =>
        !isRecord(each) || !GONE_TERMS.includes(each["kind"])
          ? each
          : each["kind"] === "cmd"
            ? { kind: "external", what: String(each["command"]) }
            : { kind: "changed", item: each["item"] },
      ),
    };
  });
}

/**
 * A trouble's words for the leader (`answer`, handled `words`: the master's
 * words go by the task's own bar now): an open report's are dropped, said
 * with the words, and the report stays open; a report handled by them
 * leaves the kept handled reports, said. One handled 「直した・読み直して」 is
 * recorded as what it did (`rereadConverted`). `bugReports` up to version
 * 10, `troubles` since.
 */
function withoutLeadersWords(value: Stored, { said }: Told): Stored {
  const key = "troubles" in value ? "troubles" : "bugReports";
  return eachOf(value, key, (one) => {
    const ref = `bug ${String(one["id"])}`;
    if (isRecord(one["handled"]) && one["handled"]["how"] === "words") {
      said.push(
        `${ref}, handled by words for the leader, was dropped from the handled reports: that handling is gone.`,
      );
      return undefined;
    }
    if (!("answer" in one)) return rereadConverted(one, said);
    const { answer, ...kept } = one;
    const report = rereadConverted(kept, said);
    const words = isRecord(answer) ? answer : {};
    said.push(
      `${ref}'s words for the leader (「${String(words["markdown"])}」, at ${typeof words["at"] === "number" ? new Date(words["at"]).toISOString() : "an unknown time"}) were dropped: the master's words go by the task's own bar now; ${isRecord(one["handled"]) ? `the report stays handled (${String(one["handled"]["how"])})` : "the report stays open"}.`,
    );
    return report;
  });
}

/**
 * A ledger row told on the master's rung by a trouble's 「閉じる」
 * (`closedOnMastersRung`): its rungs dropped, so its ladder starts again
 * from its first responder, as a report closed now leaves it.
 */
function withoutMastersRungs(value: Stored, { said }: Told): Stored {
  return eachOf(value, "standings", (one) => {
    if (!closedOnMastersRung(one)) return one;
    const { rungs: _rungs, ...rest } = one;
    void _rungs;
    said.push(
      `the ledger's ${String(rest["kind"])} on ${String(rest["subject"])} (${String(rest["marks"])}), kept told on the master's rung since its trouble was closed, starts its ladder again from its first responder: 「閉じる」 makes a report as if it had never been raised.`,
    );
    return rest;
  });
}

/**
 * Whether stored ledger row `one` was left told on the master's rung by
 * its trouble's 「閉じる」 (as it once did): no rung of
 * the master's is recorded any more (`RungTold`).
 */
function closedOnMastersRung(one: Stored): boolean {
  return (
    Array.isArray(one["rungs"]) &&
    one["rungs"].some((rung) => isRecord(rung) && rung["to"] === "master")
  );
}

/**
 * The tasks file `value`, of any version, with each escalation DevHub raised
 * on a member's stop before a stop was a trouble (`RETIRED_STOP_CONDITIONS`)
 * withdrawn while open, each said: the pass raises the stop as a trouble if
 * it still reads.
 */
export function retireStopEscalations(
  value: Stored,
  now: number,
): { readonly value: Stored; readonly said: readonly string[] } {
  const said: string[] = [];
  return {
    value: eachOf(value, "escalations", (one) => {
      const { condition } = one;
      const kind = isRecord(condition) ? condition["kind"] : undefined;
      if (
        typeof kind !== "string" ||
        !RETIRED_STOP_CONDITIONS.includes(kind) ||
        "answer" in one ||
        "withdrawn" in one
      )
        return one;
      said.push(
        `!${String(one["id"])}「${String(one["title"])}」 on %${String(one["taskId"])} (a member's stop, ${kind}) was withdrawn: a member's stop is a trouble now, raised again by the pass while the stop still reads.`,
      );
      const { draft: _draft, ...rest } = one;
      void _draft;
      return { ...rest, withdrawn: { at: now, note: RETIRED_STOP_NOTE } };
    }),
    said,
  };
}

/**
 * `file` with each escalation held for screening whose kind is never
 * screened now (`screenedKind`: a step's approval)
 * put on the board as one raised now is (`onTheBoard`): its screening and
 * the screener's verdict dropped, its kind's buttons. Each said.
 */
export function unscreenApprovals(file: TasksFile): {
  readonly file: TasksFile;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const escalations = file.escalations.map((one) => {
    if (!unreleased(one) || screenedKind(one.kind)) return one;
    said.push(
      `!${String(one.id)}「${one.title}」 on %${String(one.taskId)} (a step's approval held for screening) was put on the board: a step's approval goes straight to the master now.`,
    );
    const { screening: _screening, screener: _screener, ...rest } = one;
    void _screening;
    void _screener;
    return onTheBoard(rest);
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}

/**
 * `file` with each of the leader's drafts never shown yet (not held: a held
 * one was on the board, or past its screening, before) of a kind screened
 * now (`screenedKind`) and not held for screening marked so
 * (`Escalation.screening`): shown, the screener reads it on its way to the
 * master, as one raised now. DevHub's (a condition) are no agent's. Each said.
 */
export function screenLeaderDrafts(file: TasksFile): {
  readonly file: TasksFile;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const escalations = file.escalations.map((one) => {
    if (
      one.origin !== "leader" ||
      one.condition !== undefined ||
      one.draft === undefined ||
      one.draft.held !== undefined ||
      one.screening !== undefined ||
      escalationState(one) !== "draft" ||
      !screenedKind(one.kind)
    )
      return one;
    said.push(
      `!${String(one.id)}「${one.title}」 on %${String(one.taskId)} (the leader's draft) is held for screening once shown: every agent's escalation is screened on its way up now.`,
    );
    return { ...one, screening: {} };
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}

/**
 * The conditions DevHub raised a member's stop on as an escalation before
 * a stop was a trouble (`sign_in`, `member_failed`): one still open on
 * load is withdrawn (`retireStopEscalations`), and the pass raises the
 * stop as a trouble if it still reads.
 */
export const RETIRED_STOP_CONDITIONS: readonly string[] = [
  "sign_in",
  "member_failed",
];

/** The note on a member's stop escalation withdrawn on load. */
export const RETIRED_STOP_NOTE =
  "メンバーの停止は困りごとで上がるようになったので取り下げ (止まったままなら困りごととして上がる)";
