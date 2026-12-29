/**
 * What the tasks file keeps of an agent, under the id it goes by now. A resume
 * gives a task's agent another id (`TaskAgent.ranAs`), and what named the agent
 * means it still: a question it raised, the gate that waits on it, the usage
 * limit it stopped at. Each of those is written anew under the id of now at
 * every write and as the file is read (`settled`), so one agent has one id in
 * the file, and a reader compares ids as they are.
 *
 * What names one run of its program keeps the id of that run: a request the
 * program made (`AskOf`; a CLI counts its requests afresh in every run, so
 * under another id it would be another request), an ask for the person's
 * browser or a secret, a stop or a wait of that run. It ends with the run.
 *
 * Pure.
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

/** `file` with what is kept of each agent under the id it goes by now; itself where nothing changed. */
export function withAgentsNow(file: TasksFile): TasksFile {
  const names = earlierIds(file.tasks);
  if (names.size === 0) return file;
  const now = (id: AgentId): AgentId => names.get(id) ?? id;
  const named = <T extends { readonly agentId?: AgentId }>(one: T): T => {
    const agentId = one.agentId && now(one.agentId);
    return agentId === one.agentId ? one : { ...one, agentId };
  };
  const raised = <T extends Pick<Reported, "raisedBy">>(one: T): T => {
    const raisedBy = one.raisedBy && now(one.raisedBy);
    return raisedBy === one.raisedBy ? one : { ...one, raisedBy };
  };
  const task = (one: Task): Task => {
    const answers =
      one.escalationAnswers &&
      mapped(one.escalationAnswers, (answer) => {
        const contact = answer.contact && now(answer.contact);
        return contact === answer.contact || contact === undefined
          ? answer
          : { ...answer, contact };
      });
    return answers === one.escalationAnswers || answers === undefined
      ? one
      : { ...one, escalationAnswers: answers };
  };
  const gate = (one: Gate): Gate => {
    if (one.by.kind !== "agent") return one;
    const by = named(one.by);
    return by === one.by ? one : { ...one, by };
  };
  const condition = <C extends Condition>(one: C): C => {
    if (one.kind !== "usage_limit") return one;
    const marks = named(one.marks);
    return marks === one.marks ? one : { ...one, marks };
  };

  const tasks = mapped(file.tasks, task);
  const gates = mapped(file.gates, gate);
  const escalations = mapped(file.escalations, (one) => raised(named(one)));
  const troubles = mapped(file.troubles, raised);
  const rows = mapped(file.rows, (one) => {
    const rungs = one.rungs && mapped<RungTold>(one.rungs, named);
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
    condition,
  );
}
