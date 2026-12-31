/**
 * Version 12 of the tasks file, and the archive beside it, in today's form.
 * There who did something to a report was one string: an Agent's id, or a word
 * for somebody who is none; and a mute named the card it is of, `""` for all.
 */

import type { ToldTasks } from "../../tasksFile.js";
import { tasksFromJson } from "../current/file.js";
import { unparsedRows } from "../current/ledger.js";
import { unparsedMemory } from "../current/memory.js";
import { each, eachLine, moved, within } from "./byIds.js";
import type { Stored } from "./values.js";

const NO_AGENT: readonly unknown[] = [
  "outside",
  "screener",
  "devhub",
  "leader",
  "person",
];

const actorTagged = (by: unknown): unknown =>
  typeof by !== "string"
    ? by
    : NO_AGENT.includes(by)
      ? { kind: by }
      : { kind: "agent", agentId: by };

const actTagged = (act: Stored): Stored => moved(act, "by", "by", actorTagged);

/** A mute of every card was one of the card `""`. */
const muteOfCard = (mute: Stored): Stored => {
  const { subject, ...rest } = mute;
  return subject === "" ? rest : { ...rest, cardId: subject };
};

const taskMutes = (one: Stored): Stored =>
  moved(one, "suppressed", "suppressed", each(muteOfCard));

/** An escalation's record or a trouble's. */
function reportTagged(one: Stored): Stored {
  return [
    (of: Stored) =>
      moved(
        of,
        "screening",
        "screening",
        within((screening) =>
          moved(screening, "released", "released", within(actTagged)),
        ),
      ),
    (of: Stored) => moved(of, "suppress", "suppress", within(muteOfCard)),
    (of: Stored) => moved(of, "moved", "moved", within(actTagged)),
    (of: Stored) => moved(of, "revisions", "revisions", each(actTagged)),
  ].reduce((of, step) => step(of), one);
}

export function archiveV12(text: string): string {
  return eachLine(text, (one) =>
    one["kind"] === "escalation" || one["kind"] === "trouble"
      ? moved(one, "record", "record", within(reportTagged))
      : one["kind"] === "task"
        ? moved(one, "record", "record", within(taskMutes))
        : one,
  );
}

export function migrateTasksV12(value: Stored): ToldTasks {
  const v13 = [
    (of: Stored) => moved(of, "tasks", "tasks", each(taskMutes)),
    (of: Stored) => moved(of, "escalations", "escalations", each(reportTagged)),
    (of: Stored) => moved(of, "troubles", "troubles", each(reportTagged)),
  ].reduce((of, step) => step(of), { ...value, version: 13 } as Stored);
  return {
    file: tasksFromJson(v13),
    said: [...unparsedRows(v13), ...unparsedMemory(v13)],
  };
}
