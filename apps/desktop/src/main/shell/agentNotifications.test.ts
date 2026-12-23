import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AgentNotifier,
	NOTIFICATION_DEBOUNCE_MS,
	snippet,
	type AgentNotification,
} from "./agentNotifications.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import type { AppModel } from "../../model/appModel.js";
import {
	type AgentId,
	agentId,
	agentProfileId,
	workspaceId,
} from "../../model/ids.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	type AgentRoundReading,
	NO_INJECTION,
} from "../../model/agentReading.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import { allPanes } from "../../model/layoutShape.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { WAIT_CHECK_MS } from "../../model/waitVerdict.js";

const FOLDER = "/src/repo";
const W1 = workspaceId("550e8400-e29b-41d4-a716-4466554400d0");
const A1 = agentId("550e8400-e29b-41d4-a716-4466554400e0");
const A2 = agentId("550e8400-e29b-41d4-a716-4466554400e1");
const claude = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);

let model: AppModel;
let maintenance = false;
let cut = false;
let direct = false;
const sent: AgentNotification[] = [];

/** One Agent of the person's own, the window behind another app. */
function theModel(): AppModel {
	const made = scratchModel();
	made.addWorkspace(localWorkspace(FOLDER, W1));
	addRunningAgent(made, W1, A1, claude, "none");
	made.setWindowFocused(false);
	return made;
}

function make(): AgentNotifier {
	return new AgentNotifier({
		model: () => model,
		directOf: () => direct,
		notify: (n) => sent.push(n),
		clock: SYSTEM_CLOCK,
	});
}

/** A round read the Agent: `status`, and what stands of `maintenance` and `cut`. */
function reads(status: AgentStatus, id: AgentId = A1): void {
	const reading: AgentRoundReading = {
		activity: " did\n it ",
		injection: NO_INJECTION,
		...(maintenance
			? { standing: { at: "turn" as const, turnFor: "upkeep" as const } }
			: {}),
		...(cut
			? {
					asleep: true as const,
					lastTurn: {
						outcome: "interrupted" as const,
						stopped: { kind: "cut" as const },
					},
				}
			: {}),
	};
	model.agent(id)!.observe(reading);
	model.setAgentStatus(id, status);
}

const manage = () => model.agent(A1)!.setManaged(true);

beforeEach(() => {
	vi.useFakeTimers();
	model = theModel();
	maintenance = false;
	cut = false;
	direct = false;
	sent.length = 0;
});
afterEach(() => vi.useRealTimers());

function go(
	n: AgentNotifier,
	next: AgentStatus,
	ms = NOTIFICATION_DEBOUNCE_MS + 1,
): void {
	reads(next);
	n.observe();
	vi.advanceTimersByTime(ms);
}

describe("agent notifications", () => {
	it("says nothing of a managed agent finishing unless the person talks with it", () => {
		manage();
		const n = make();
		go(n, "working");
		go(n, "idle");
		expect(sent).toHaveLength(0);
		direct = true;
		go(n, "working");
		go(n, "idle");
		expect(sent.map((one) => one.kind)).toEqual(["finished"]);
	});

	it("does not say finished after a compaction or keep-warm /compact turn", () => {
		const n = make();
		go(n, "idle");
		maintenance = true;
		go(n, "working");
		maintenance = false;
		go(n, "idle");
		expect(sent).toHaveLength(0);
		// A real turn after it still does.
		go(n, "working");
		go(n, "idle");
		expect(sent.map((one) => one.kind)).toEqual(["finished"]);
	});

	it("says a turn the program ended in the middle of was cut, not finished", () => {
		const n = make();
		go(n, "working");
		cut = true;
		go(n, "idle");
		expect(sent).toMatchObject([
			{
				kind: "cut",
				body: "ターンの途中でプログラムが終了しました。会話の「続ける」か次のメッセージで、続きから始まります。",
			},
		]);
	});

	it("does not fire for the initial state", () => {
		const n = make();
		go(n, "idle");
		go(n, "waiting");
		expect(sent).toHaveLength(0);
	});

	it("fires once for working -> idle, with a snippet", () => {
		const n = make();
		go(n, "working");
		go(n, "idle");
		go(n, "idle");
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			kind: "finished",
			title: "Claude — repo",
			body: "完了: did it",
		});
	});

	it("does not say finished while background work runs, and says it once at idle", () => {
		const n = make();
		go(n, "working");
		go(n, "background");
		go(n, "background", 60_000);
		expect(sent).toHaveLength(0);
		go(n, "idle");
		go(n, "idle");
		expect(sent.map((one) => one.kind)).toEqual(["finished"]);
	});

	it("says once for a turn that what it left in the background is still going", () => {
		const n = make();
		go(n, "working");
		go(n, "background", WAIT_CHECK_MS - 1);
		// Read again meanwhile: counted from the first reading.
		go(n, "background", 0);
		expect(sent).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(sent.map((one) => one.kind)).toEqual(["background"]);
		// What is left is the activity's to say, running or only ended.
		expect(sent[0]?.body).toContain("片づいていません: did it。");
		expect(sent[0]?.body).not.toContain("動き続け");
		go(n, "background", 3 * WAIT_CHECK_MS);
		expect(sent).toHaveLength(1);
		// An idle that goes back to it is no end.
		go(n, "idle", 500);
		go(n, "background");
		expect(sent).toHaveLength(1);
		// Its end is still said, and the next turn's is counted afresh.
		go(n, "idle");
		go(n, "working");
		go(n, "background", WAIT_CHECK_MS);
		expect(sent.map((one) => one.kind)).toEqual([
			"background",
			"finished",
			"background",
		]);
	});

	it("leaves what a managed agent left in the background to the orchestrator's watch", () => {
		manage();
		const n = make();
		go(n, "working");
		go(n, "background", 2 * WAIT_CHECK_MS);
		expect(sent).toHaveLength(0);
	});

	it("says finished after background → working → idle, once", () => {
		const n = make();
		go(n, "idle");
		go(n, "background");
		go(n, "working");
		go(n, "idle");
		expect(sent.map((one) => one.kind)).toEqual(["finished"]);
	});

	it("debounces an idle that goes back to background", () => {
		const n = make();
		go(n, "working");
		go(n, "idle", 500);
		go(n, "background");
		vi.advanceTimersByTime(5000);
		expect(sent).toHaveLength(0);
	});

	it("labels waiting differently", () => {
		const n = make();
		go(n, "working");
		go(n, "waiting");
		expect(sent[0]?.body.startsWith("回答待ち")).toBe(true);
	});

	it("debounces a flap back to working", () => {
		const n = make();
		go(n, "working");
		go(n, "idle", 500);
		go(n, "working");
		vi.advanceTimersByTime(5000);
		expect(sent).toHaveLength(0);
	});

	it("is quiet when focused on that agent, loud when focused elsewhere", () => {
		const n = make();
		model.setWindowFocused(true);
		model.selectContext({ kind: "agent", agentId: A1 });
		go(n, "working");
		go(n, "idle");
		expect(sent).toHaveLength(0);
		model.selectContext({
			kind: "workspace",
			workspaceId: model.snapshot().scratchWorkspaceId,
		});
		go(n, "working");
		go(n, "idle");
		expect(sent).toHaveLength(1);
	});

	it("is quiet of an agent on screen beside the one with the keys, which is not unread either", () => {
		addRunningAgent(model, W1, A2, claude, "none");
		const [one, two] = allPanes(model.terminalLayout(W1)!);
		model.setTerminalLayout(W1, {
			active: 0,
			tabs: [
				{
					focused: two!.id,
					root: {
						kind: "split",
						axis: "row",
						children: [
							{ node: one!, weight: 1 },
							{ node: two!, weight: 1 },
						],
					},
				},
			],
		});
		model.selectContext({ kind: "agent", agentId: A2 });
		model.setWindowFocused(true);
		const n = make();
		go(n, "working");
		go(n, "idle");
		expect(sent).toHaveLength(0);
		expect(model.agent(A1)!.unread).toBeUndefined();
		// Behind another app it is both.
		model.setWindowFocused(false);
		go(n, "working");
		go(n, "idle");
		expect(sent.map((one) => one.agentId)).toEqual([A1]);
		expect(model.agent(A1)!.unread).toBe("idle");
	});

	it("goes by the agents shown in its conversation too, as its row does", () => {
		addRunningAgent(
			model,
			W1,
			A2,
			claude,
			"none",
			undefined,
			undefined,
			ownSessionMeta("delivery", A1),
		);
		expect(model.parentOf(A2)).toBe(A1);
		const n = make();
		reads("working", A2);
		go(n, "working");
		// Its own turn is over; its child is still at work.
		go(n, "idle");
		expect(sent).toHaveLength(0);
		reads("waiting", A2);
		go(n, "idle");
		expect(sent).toContainEqual(
			expect.objectContaining({ agentId: A1, kind: "waiting" }),
		);
	});

	it("says nothing of an agent gone meanwhile", () => {
		const n = make();
		go(n, "working");
		go(n, "idle", 0);
		model.agentExited(A1);
		n.observe();
		vi.advanceTimersByTime(5000);
		expect(sent).toHaveLength(0);
	});

	it("snippet collapses and truncates", () => {
		expect(snippet("a\n b")).toBe("a b");
		expect(snippet("x".repeat(200)).length).toBe(100);
		expect(snippet(undefined)).toBe("");
	});
	it("says nothing of an agent the orchestrator manages", () => {
		const n = make();
		manage();
		go(n, "working");
		go(n, "idle");
		go(n, "working");
		go(n, "waiting");
		expect(sent).toHaveLength(0);
	});

	it("says nothing of the orchestrator, its forks and leader turns", () => {
		const n = make();
		model.setOrchestratorRoot(FOLDER);
		go(n, "working");
		go(n, "idle");
		go(n, "working");
		go(n, "waiting");
		expect(sent).toHaveLength(0);
	});

	it("drops a turn armed before the orchestrator took the agent", () => {
		const n = make();
		go(n, "working");
		manage();
		go(n, "idle");
		expect(sent).toHaveLength(0);
	});

	it("still notifies for the person's own agent, and one in direct talk", () => {
		const n = make();
		model.setOrchestratorRoot("/src/orchestrator");
		go(n, "working");
		go(n, "idle");
		manage();
		direct = true;
		go(n, "working");
		go(n, "idle");
		expect(sent.map((one) => one.kind)).toEqual(["finished", "finished"]);
	});
});
