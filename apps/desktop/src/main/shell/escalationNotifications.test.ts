import {
	anEscalationId,
	aNode,
	aTaskId,
	numberOf,
} from "../../model/ids.testKit.js";
import type { EscalationId, TaskId } from "../../model/ids.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_DEBOUNCE_MS } from "./agentNotifications.js";
import {
	EscalationNotifier,
	type EscalationNotification,
	type EscalationRecords,
} from "./escalationNotifications.js";
import type { AppModel } from "../../model/appModel.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import {
	type Escalation,
	type EscalationState,
	escalationState,
} from "../../model/escalations.js";
import type { Task } from "../../model/tasks.js";
import { fakeOf } from "../../model/fake.testKit.js";

type State = EscalationState;

let onTask: Map<number, State>;
let tracking: Map<number, State>;
let model: AppModel;
const sent: EscalationNotification[] = [];

const RECORDED: Readonly<Record<State, Partial<Escalation>>> = {
	open: {},
	draft: { draft: {} },
	screening: { screening: {} },
	answered: { answer: { at: 0, markdown: "" } },
	withdrawn: { withdrawn: { at: 0 } },
};

function escalation(
	id: EscalationId,
	state: State,
	taskId: TaskId,
): Escalation {
	const one: Escalation = {
		id,
		number: numberOf(id),
		taskId,
		title: `question ${String(numberOf(id))}`,
		question: { markdown: "Merge\n  **now**?", at: 0 },
		links: [],
		origin: "member",
		kind: "question",
		createdAt: 0,
		...RECORDED[state],
	};
	expect(escalationState(one)).toBe(state);
	return one;
}

const TASKS = [
	{ id: aTaskId(7), title: "Fix the login" },
	{ id: aTaskId(8), title: "困りごと: x を追跡" },
] as readonly Pick<Task, "id" | "title">[] as readonly Task[];

const store = fakeOf<EscalationRecords>("TaskStore", {
	tasks: () => TASKS,
	task: (id: TaskId) => TASKS.find((one) => one.id === id),
	troubles: () => [],
	escalations: () =>
		[[aTaskId(7), onTask] as const, [aTaskId(8), tracking] as const].flatMap(
			([id, on]) =>
				[...on].map(([one, state]) =>
					escalation(anEscalationId(one), state, id),
				),
		),
});

function make(): EscalationNotifier {
	return new EscalationNotifier({
		model: () => model,
		store: () => store,
		notify: (n) => sent.push(n),
		clock: SYSTEM_CLOCK,
	});
}

function step(n: EscalationNotifier, ms = NOTIFICATION_DEBOUNCE_MS + 1): void {
	n.observe();
	vi.advanceTimersByTime(ms);
}

beforeEach(() => {
	vi.useFakeTimers();
	onTask = new Map();
	tracking = new Map();
	model = scratchModel();
	model.addWorkspace(localWorkspace("/src/orchestrator"));
	model.setOrchestrator({ root: "/src/orchestrator" });
	model.setWindowFocused(false);
	sent.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("escalation notifications", () => {
	it("says nothing of what is open at first sight (a restart's replay)", () => {
		const n = make();
		onTask.set(1, "open");
		tracking.set(2, "open");
		step(n);
		step(n);
		expect(sent).toHaveLength(0);
	});

	it("notifies a publish once, with its task and the question", () => {
		const n = make();
		step(n);
		onTask.set(1, "draft");
		step(n);
		expect(sent).toHaveLength(0);
		onTask.set(1, "open");
		step(n);
		step(n);
		expect(sent).toEqual([
			{
				escalationId: anEscalationId(1),
				number: 1,
				title: "!1 question 1",
				body: "Fix the login: Merge **now**?",
			},
		]);
	});

	it("notifies a screened one when it is released, not while screened", () => {
		const n = make();
		step(n);
		onTask.set(1, "screening");
		step(n);
		expect(sent).toHaveLength(0);
		onTask.set(1, "open");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual(
			[1].map(anEscalationId),
		);
	});

	it("names a tracking task's title for DevHub's own", () => {
		const n = make();
		step(n);
		tracking.set(3, "open");
		step(n);
		expect(sent[0]?.body).toBe("困りごと: x を追跡: Merge **now**?");
	});

	it("does not notify a withdrawal, and notifies its reraise again", () => {
		const n = make();
		step(n);
		onTask.set(1, "open");
		step(n);
		onTask.set(1, "withdrawn");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual(
			[1].map(anEscalationId),
		);
		onTask.set(2, "draft");
		step(n);
		onTask.set(2, "open");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual(
			[1, 2].map(anEscalationId),
		);
	});

	it("notifies the one waiting on a task once the one before it is answered", () => {
		const n = make();
		step(n);
		onTask.set(1, "open");
		onTask.set(2, "open");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual(
			[1].map(anEscalationId),
		);
		onTask.set(1, "answered");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual(
			[1, 2].map(anEscalationId),
		);
	});

	it("is debounced: one closed within it reached nobody", () => {
		const n = make();
		step(n);
		onTask.set(1, "open");
		step(n, NOTIFICATION_DEBOUNCE_MS / 2);
		onTask.set(1, "answered");
		step(n);
		expect(sent).toHaveLength(0);
	});

	it("is quiet when focused on that escalation, loud elsewhere", () => {
		const n = make();
		step(n);
		model.setWindowFocused(true);
		model.showOrchestratorView({ kind: "task", id: aTaskId(7) }, "explicit");
		expect(model.selection.context).toEqual({ kind: "orchestrator" });
		onTask.set(1, "open");
		step(n);
		expect(sent).toHaveLength(0);
		model.showOrchestratorView({ kind: "graph", popover: aNode("t7") });
		onTask.clear();
		onTask.set(2, "open");
		step(n);
		expect(sent).toHaveLength(0);
		onTask.clear();
		tracking.set(3, "open");
		step(n);
		model.showOrchestratorView({ kind: "graph" });
		onTask.set(4, "open");
		step(n);
		onTask.clear();
		model.setWindowFocused(false);
		model.showOrchestratorView({ kind: "task", id: aTaskId(7) });
		onTask.set(5, "open");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual(
			[3, 4, 5].map(anEscalationId),
		);
	});
});
