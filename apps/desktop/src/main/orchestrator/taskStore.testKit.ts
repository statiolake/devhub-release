import { gateMark, taskMark } from "../../model/orchestrationNumbers.js";
import { escalationRef, troubleRef } from "../../model/raised.js";
import { reread } from "../../model/tasksStorage/stored.testKit.js";
import { textOrJson } from "../../model/jsonValue.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Marks, TaskStore } from "./taskStore.js";
import { gateRef, type NodeRef, taskRef } from "../../model/plan.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	aGateNumber,
	anEscalationNumber,
	aTaskNumber,
	aTroubleNumber,
	numberOf,
} from "../../model/ids.testKit.js";

export function folder(files: Record<string, unknown> = {}): string {
	const dir = makeTempDir("tasks-");
	for (const [name, value] of Object.entries(files))
		writeFileSync(join(dir, name), textOrJson(value));
	return dir;
}

/** As a restart of DevHub reads it back from its file. */
export const reloaded = (store: TaskStore): TaskStore =>
	TaskStore.inMemory(reread(store.file));

/**
 * The ids of what is open in `store`, by number: an id is minted, so a test
 * that did not keep what it made names it as a person does.
 */
export const idsIn = (
	store: Pick<
		TaskStore,
		"taskCalled" | "escalationCalled" | "troubleCalled" | "gateCalled"
	>,
) => ({
	task: (number: number) => store.taskCalled(aTaskNumber(number)).id,
	escalation: (number: number) =>
		store.escalationCalled(anEscalationNumber(number)).id,
	trouble: (number: number) => store.troubleCalled(aTroubleNumber(number)).id,
	gate: (number: number) => store.gateCalled(aGateNumber(number)).id,
});

/** `t1` is the first task the store made, `g2` its second gate. */
export const nodeIn =
	(store: Pick<TaskStore, "taskCalled" | "gateCalled">) =>
	(text: `${"t" | "g"}${number}`): NodeRef => {
		const number = Number(text.slice(1));
		return text.startsWith("t")
			? taskRef(store.taskCalled(aTaskNumber(number)).id)
			: gateRef(store.gateCalled(aGateNumber(number)).id);
	};

/** The marks of ids a test wrote (`numberOf`), with no store. */
export const kitMarks: Marks = {
	taskNumber: numberOf,
	escalationNumber: numberOf,
	gateNumber: numberOf,
	taskMark: (id) => taskMark(numberOf(id)),
	escalationMark: (id) => escalationRef(numberOf(id)),
	troubleMark: (id) => troubleRef(numberOf(id)),
	gateMark: (id) => gateMark(numberOf(id)),
};
