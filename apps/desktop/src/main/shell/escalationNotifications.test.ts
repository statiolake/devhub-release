import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEBOUNCE_MS } from "./agentNotifications.js";
import {
	EscalationNotifier,
	type EscalationNotification,
} from "./escalationNotifications.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type {
	EscalationWire,
	OrchestratorBoardWire,
	TaskWire,
} from "../../ipc/contract.js";

type State = EscalationWire["state"];

let onTask: Map<number, State>;
let tracking: Map<number, State>;
let focused = false;
let enabled = true;
let selection: AppSnapshotWire["selection"]["context"] = {
	kind: "workspace",
	workspaceId: "w1",
};
let view: { kind: "graph"; popover?: string } | { kind: "task"; id: number } = {
	kind: "graph",
};
const sent: EscalationNotification[] = [];

function escalation(id: number, state: State, taskId: number): EscalationWire {
	return {
		id,
		taskId,
		title: `question ${String(id)}`,
		state,
		question: { markdown: "Merge\n  **now**?", at: 0 },
		links: [],
		origin: "member",
		kind: "question",
		createdAt: 0,
	};
}

function board(): OrchestratorBoardWire {
	const task = (id: number, title: string, on: Map<number, State>) =>
		({
			id,
			title,
			escalations: [...on].map(([one, state]) => escalation(one, state, id)),
		}) as unknown as TaskWire;
	return {
		answer: [task(7, "Fix the login", onTask)],
		inProgress: [task(8, "DevHub の不具合: x を追跡", tracking)],
		waiting: [],
	} as unknown as OrchestratorBoardWire;
}

function snap(): AppSnapshotWire {
	return {
		selection: { context: selection },
		orchestratorView: { view, seq: 0, arrived: "open" },
		workspaces: [],
	} as unknown as AppSnapshotWire;
}

function make(): EscalationNotifier {
	return new EscalationNotifier({
		settings: () => ({ enabled, sound: true }),
		windowFocused: () => focused,
		snapshot: snap,
		board,
		notify: (n) => sent.push(n),
		setTimer: (fn, ms) => setTimeout(fn, ms),
		clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
	});
}

function step(n: EscalationNotifier, ms = DEBOUNCE_MS + 1): void {
	n.observe(board());
	vi.advanceTimersByTime(ms);
}

beforeEach(() => {
	vi.useFakeTimers();
	onTask = new Map();
	tracking = new Map();
	focused = false;
	enabled = true;
	selection = { kind: "workspace", workspaceId: "w1" };
	view = { kind: "graph" };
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
				escalationId: 1,
				title: "!1 question 1",
				body: "Fix the login: Merge **now**?",
				sound: true,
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
		expect(sent.map((one) => one.escalationId)).toEqual([1]);
	});

	it("names a tracking task's title for DevHub's own", () => {
		const n = make();
		step(n);
		tracking.set(3, "open");
		step(n);
		expect(sent[0]?.body).toBe("DevHub の不具合: x を追跡: Merge **now**?");
	});

	it("does not notify a withdrawal, and notifies its reraise again", () => {
		const n = make();
		step(n);
		onTask.set(1, "open");
		step(n);
		onTask.set(1, "withdrawn");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual([1]);
		// A reraise is a new escalation (a new number): a draft until published.
		onTask.set(2, "draft");
		step(n);
		onTask.set(2, "open");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual([1, 2]);
	});

	it("is debounced: one closed within it reached nobody", () => {
		const n = make();
		step(n);
		onTask.set(1, "open");
		step(n, DEBOUNCE_MS / 2);
		onTask.set(1, "answered");
		step(n);
		expect(sent).toHaveLength(0);
	});

	it("is quiet when focused on that escalation, loud elsewhere", () => {
		const n = make();
		step(n);
		focused = true;
		selection = { kind: "orchestrator" };
		view = { kind: "task", id: 7 };
		onTask.set(1, "open");
		step(n);
		expect(sent).toHaveLength(0);
		view = { kind: "graph", popover: "t7" };
		onTask.set(2, "open");
		step(n);
		expect(sent).toHaveLength(0);
		// Another task's page, the bare graph, not focused: not looking.
		tracking.set(3, "open");
		step(n);
		view = { kind: "graph" };
		onTask.set(4, "open");
		step(n);
		focused = false;
		view = { kind: "task", id: 7 };
		onTask.set(5, "open");
		step(n);
		expect(sent.map((one) => one.escalationId)).toEqual([3, 4, 5]);
	});

	it("respects the setting", () => {
		const n = make();
		step(n);
		enabled = false;
		onTask.set(1, "open");
		step(n);
		expect(sent).toHaveLength(0);
	});
});
