/**
 * What the tasks file keeps of an agent, under the id it goes by now. A resume
 * gives a task's agent another id (`TaskAgent.ranAs`), and what named the agent
 * means it still: a question it raised, the gate that waits on it, the usage
 * limit it stopped at. Each is written anew at every write and as the file is
 * read (`settled`), so one agent has one id in the file, and a reader compares
 * ids as they are.
 *
 * What names one run of its program keeps the id of that run: a request the
 * program made (`AskOf`; a CLI counts its requests afresh in every run, so
 * under another id it would be another request), an ask for the person's
 * browser or a secret, a stop or a wait of that run. It ends with the run.
 */

import type { AgentId } from "./ids.js";
import { mapped } from "./mapped.js";
import type { Condition } from "./condition.js";
import type { Gate } from "./plan.js";
import type { RungTold } from "./row.js";
import type { Reported } from "./screening.js";
import { earlierIds } from "./taskAgents.js";
import { withConditions, type TasksFile } from "./tasksFile.js";
import type { Task } from "./tasks.js";

type Names = ReadonlyMap<AgentId, AgentId>;

function named<T extends { readonly agentId?: AgentId }>(
  names: Names,
  one: T,
): T {
  const now = one.agentId && names.get(one.agentId);
  return now === undefined ? one : { ...one, agentId: now };
}

function conditionNamed<C extends Condition>(names: Names, one: C): C {
  if (one.kind !== "usage_limit") return one;
  const marks = named(names, one.marks);
  return marks === one.marks ? one : { ...one, marks };
}

/**
 * What was taken off the file of `tasks` before something waited may name an
 * agent resumed since.
 */
export function conditionNow<C extends Condition>(
  tasks: TasksFile["tasks"],
  one: C,
): C {
  return conditionNamed(earlierIds(tasks), one);
}

/**
 * `others`: the ids of agents of no task of the file, a closed task's, which a
 * gate may still wait on (`TaskStore.followAgents`).
 */
export function withAgentsNow(
  file: TasksFile,
  others: Names = new Map(),
): TasksFile {
  const names = new Map([...others, ...earlierIds(file.tasks)]);
  if (names.size === 0) return file;
  const now = (id: AgentId): AgentId => names.get(id) ?? id;
  const raised = <T extends Pick<Reported, "raisedBy">>(one: T): T => {
    const raisedBy = one.raisedBy && now(one.raisedBy);
    return raisedBy === one.raisedBy ? one : { ...one, raisedBy };
  };
  const task = (one: Task): Task => {
    const answers =
      one.escalationAnswers &&
      mapped(one.escalationAnswers, (answer) => {
        const contactId = answer.contactId && now(answer.contactId);
        return contactId === answer.contactId || contactId === undefined
          ? answer
          : { ...answer, contactId };
      });
    return answers === one.escalationAnswers || answers === undefined
      ? one
      : { ...one, escalationAnswers: answers };
  };
  const gate = (one: Gate): Gate => {
    if (one.by.kind !== "agent") return one;
    const by = named(names, one.by);
    return by === one.by ? one : { ...one, by };
  };

  const tasks = mapped(file.tasks, task);
  const gates = mapped(file.gates, gate);
  const escalations = mapped(file.escalations, (one) =>
    raised(named(names, one)),
  );
  const troubles = mapped(file.troubles, raised);
  const rows = mapped(file.rows, (one) => {
    const rungs =
      one.rungs && mapped<RungTold>(one.rungs, (rung) => named(names, rung));
    return rungs === one.rungs || rungs === undefined ? one : { ...one, rungs };
  });
  return withConditions(
    tasks === file.tasks &&
      gates === file.gates &&
      escalations === file.escalations &&
      troubles === file.troubles &&
      rows === file.rows
      ? file
      : { ...file, tasks, gates, escalations, troubles, rows },
    (one) => conditionNamed(names, one),
  );
}
