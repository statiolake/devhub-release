import { describe, expect, it } from "vitest";
import { taskRef } from "../../model/plan.js";
import { world, MIN } from "./orchestratorWorld.testKit.js";

describe("the nightly switch to off (auto_off)", () => {
	const at = (hour: number, minute = 0, day = 17) =>
		new Date(2026, 10, day, hour, minute).getTime();
	const ON = { enabled: true, from: "20:00", until: "05:00" };

	it("turns it off at the window's first hour, by the same path as the person choosing off", () => {
		const run = world({ autoOff: ON, start: at(19, 10) });
		expect(run.service.modes.mode).toBe("full");
		expect(run.service.board.wire().autoOff).toEqual({ nextAt: at(20) });
		run.pass(at(19, 59) + 30_000 - run.clock.now());
		expect(run.service.modes.mode).toBe("full");
		run.pass(at(20) + 30_000 - run.clock.now());
		expect(run.service.modes.mode).toBe("off");
		expect(run.service.board.wire()).toMatchObject({
			mode: "off",
			autoOff: { at: at(20) },
		});
		// Listed with the events, never delivered.
		const note = run.service.lines
			.eventLog(50)
			.find((one) => one.type === "mode.auto_off")!;
		expect(note).toMatchObject({ fate: "noted", event: { from: "full" } });
		expect(note.line).toContain("20:00 に夜間の自動 Off");
	});

	it("turns it off again at the next hour when the person turns it back on, and never on", () => {
		const run = world({ autoOff: ON, start: at(20) + 5_000 });
		// Launched in the 20:00 hour: that hour counts as done.
		expect(run.service.modes.mode).toBe("full");
		run.pass(at(21) + 1_000 - run.clock.now());
		expect(run.service.modes.mode).toBe("off");
		run.pass(at(21, 30) - run.clock.now());
		run.service.modes.setMode("full");
		// The note goes with the person's choice.
		expect(run.service.board.wire().autoOff?.at).toBeUndefined();
		run.pass(at(21, 59) - run.clock.now());
		expect(run.service.modes.mode).toBe("full");
		run.pass(at(22) + 1_000 - run.clock.now());
		expect(run.service.modes.mode).toBe("off");
		// Through the rest of the night and the morning it stays off: nothing
		// turns it on.
		run.pass(at(9, 0, 18) - run.clock.now());
		expect(run.service.modes.mode).toBe("off");
	});

	it("goes through the hours up to the window's end, not included, across midnight", () => {
		const run = world({ autoOff: ON, start: at(23, 30) });
		const offs: number[] = [];
		for (let hour = 0; hour <= 6; hour += 1) {
			run.service.modes.setMode("full");
			run.pass(at(hour, 0, 18) + 1_000 - run.clock.now());
			if (run.service.modes.mode === "off") offs.push(hour);
		}
		expect(offs).toEqual([0, 1, 2, 3, 4]);
	});

	it("does nothing when disabled", () => {
		const run = world({
			autoOff: { ...ON, enabled: false },
			start: at(19, 30),
		});
		run.pass(at(23) - run.clock.now());
		expect(run.service.modes.mode).toBe("full");
		expect(run.service.board.wire().autoOff).toEqual({});
	});

	it("switches at a wake inside the window when the hour passed in the sleep, not after it", () => {
		// No timers: a sleeping machine's timer has not run.
		const run = world({ autoOff: ON, start: at(19, 50) });
		run.clock.jump(at(22, 40) - run.clock.now());
		run.service.modes.wake();
		expect(run.service.modes.mode).toBe("off");
		// Woken after the window: nothing to switch.
		const late = world({ autoOff: ON, start: at(19, 50) });
		late.clock.jump(at(5, 20, 18) - late.clock.now());
		late.service.modes.wake();
		expect(late.service.modes.mode).toBe("full");
	});
});

describe("off: the notices held, a pinned task's go as in full", () => {
	it("holds every task line, gate.check and the plan review with no pin; the person's words still go", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "upstream" },
			before: [taskRef(task.id)],
		});
		const free = run.service.tasks.newTask({ title: "B" });
		run.service.modes.setMode("off");
		run.sent.length = 0;
		for (let step = 0; step < 6; step += 1) {
			run.pass(30 * MIN);
			run.later(0);
		}
		const told = run.sent.join("\n");
		expect(told).not.toContain(`%${String(free.number)}`);
		expect(told).not.toContain("[gate.check]");
		expect(told).not.toContain("[timer.review_plan]");
		run.service.leaderTurns.request("ログを見て");
		expect(run.sent.join("\n")).toContain("ログを見て");
	});

	it("with a pin, delivers the pinned task's notices and gate.check for its gates — and nothing of the rest, the plan review included", () => {
		const run = world();
		const pinned = run.service.tasks.newTask({ title: "A" });
		run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "upstream" },
			before: [taskRef(pinned.id)],
		});
		const other = run.service.tasks.newTask({ title: "B" });
		run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Carol" }],
			by: { kind: "party", name: "upstream" },
			before: [taskRef(other.id)],
		});
		const rest = run.service.tasks.newTask({ title: "C" });
		run.service.modes.setMode("off");
		run.sent.length = 0;
		const pinnedFree = run.service.tasks.newTask({ title: "A2" });
		run.service.tasks.setPinned(pinned.id, true);
		run.service.tasks.setPinned(pinnedFree.id, true);
		for (let step = 0; step < 6; step += 1) {
			run.pass(30 * MIN);
			run.later(0);
		}
		const told = run.sent.join("\n");
		// Pinned, it goes as in full: the leader is asked for its member.
		expect(told).toContain(`[task.notice] %${String(pinnedFree.number)}`);
		expect(told).toContain("[gate.check]");
		// The check carries the pinned task's gates only.
		const checks = run.sent.filter((one) => one.startsWith("[gate.check]"));
		expect(checks.join("\n")).toContain("Bob");
		expect(checks.join("\n")).not.toContain("Carol");
		expect(told).not.toContain(`[task.notice] %${String(rest.number)}`);
		expect(run.service.states.all().get(rest.id)).toEqual({
			kind: "waiting",
			on: { kind: "off" },
		});
		// The review is the whole plan's: not the pinned tasks'.
		expect(told).not.toContain("[timer.review_plan]");
	});
});
