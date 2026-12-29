import { type AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { escalationId, taskId } from "../../model/orchestrationIds.js";
import { dispatcherIn } from "./events.fixture.js";
import { describe, expect, it } from "vitest";
import { answerAbout, eventLine, personMessages } from "./eventWords.js";
import type { OrchestratorEvent } from "./events.js";
import {
	TASK,
	AGENT,
	world,
	needsActionIssue,
	needsActionTask,
	ORCH,
} from "./events.testKit.js";

describe("the person's words", () => {
	it("go as their own message: the ids naming where from, then the text as typed", () => {
		const text = "公開は午後に\n\n> 引用も [type] もそのまま\n```\nfence\n```";
		// An option pressed with words written: both, the words as its supplement.
		expect(
			personMessages({
				type: "person.answered",
				task: TASK,
				escalationId: escalationId(12),
				title: "本番DB",
				agents: [AGENT],
				answers: [{ text, option: "すすめてよい" }],
			}),
		).toEqual([
			`!12 選択肢「すすめてよい」 補足「${text}」\n${answerAbout(TASK, escalationId(12), "本番DB")}`,
		]);
	});

	it("an answer is the escalation and the words: an option picked is its own text", () => {
		const answer = (answers: { text: string; option?: string }[]) =>
			personMessages({
				type: "person.answered",
				task: TASK,
				escalationId: escalationId(12),
				title: "本番DBマイグレーション承認",
				agents: [AGENT],
				answers,
			});
		const about = answerAbout(
			TASK,
			escalationId(12),
			"本番DBマイグレーション承認",
		);
		expect(answer([{ text: "すすめてよい", option: "すすめてよい" }])).toEqual([
			`!12 「すすめてよい」\n${about}`,
		]);
		expect(answer([{ text: "月曜の朝に\n流して" }])).toEqual([
			`!12 「月曜の朝に\n流して」\n${about}`,
		]);
	});

	it("are sent at once, whatever else came while off, and never in the template", () => {
		const { dispatcher, sent, handed } = world({
			mode: "off",
		});
		dispatcher.dispatch(needsActionIssue());
		dispatcher.dispatch({
			type: "person.answered",
			task: TASK,
			escalationId: escalationId(3),
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(sent).toEqual([
			`!3 「はい」\n${answerAbout(TASK, escalationId(3), "t")}`,
		]);
		expect(handed.map((one) => one.type)).toEqual(["person.answered"]);
		// The line before it was dropped, not kept behind it: nothing waits.
		expect(dispatcher.recent(2).map((one) => one.fate)).toEqual([
			"dropped",
			"delivered",
		]);
	});

	it("go while off, each alone, as in full — a request too; the rest is dropped, and resume sends nothing of it", async () => {
		const { dispatcher, sent } = world();
		dispatcher.pause();
		dispatcher.dispatch(needsActionIssue());
		for (const text of ["一つ目", "二つ目"])
			dispatcher.dispatch({
				type: "person.answered",
				task: TASK,
				escalationId: escalationId(3),
				title: "t",
				agents: [],
				answers: [{ text }],
			});
		dispatcher.dispatch({
			type: "person.new_request",
			task: { id: taskId(4), title: "依頼" },
			text: "依頼",
		});
		expect(sent).toEqual([
			`!3 「一つ目」\n${answerAbout(TASK, escalationId(3), "t")}`,
			`!3 「二つ目」\n${answerAbout(TASK, escalationId(3), "t")}`,
			expect.stringMatching(/^%4 マスターからの依頼 .*\n依頼$/u),
		]);
		dispatcher.resume();
		// What still stands is the ledger's to say again (the service's
		// pass on the mode change), never the dispatcher's from a queue.
		expect(sent.slice(3)).toEqual([]);
	});
});

describe("full: every delivery goes the moment it is queued", () => {
	it("sends at once, with no batch window, no interval and no wait after the last delivery", () => {
		const { dispatcher, sent } = world({ interval: "5m" });
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		expect(sent).toHaveLength(1);
		// Right after another delivery: at once.
		dispatcher.dispatch({ type: "custom.b", text: "b" });
		dispatcher.dispatch(needsActionIssue());
		expect(sent).toHaveLength(3);
	});
});

describe("the dispatcher", () => {
	it("keeps nothing: what comes while off is dropped with its reason, and turning on sends none of it", () => {
		const { dispatcher, sent } = world({
			mode: "off",
		});
		const kept = dispatcher.dispatch({
			...needsActionTask(),
			text: "どのタスクにも紐づいていない",
		} as OrchestratorEvent);
		dispatcher.dispatch({ type: "custom.x", text: "y" });
		expect(kept).toMatchObject({ fate: "dropped", reason: "off" });
		expect(
			dispatcher.recent(2).map((entry) => [entry.fate, entry.reason]),
		).toEqual([
			["dropped", "off"],
			["dropped", "off"],
		]);
		dispatcher.setMode("full");
		expect(sent).toEqual([]);
	});

	it("sends each line at once as it is dispatched, the same subject twice too: nothing merges or goes stale in between", () => {
		const { dispatcher, sent } = world();
		const first = dispatcher.dispatch({
			type: "timer.elapsed",
			name: "t",
			interval: "5m",
		});
		dispatcher.dispatch({ type: "timer.elapsed", name: "t", interval: "5m" });
		expect(first).toMatchObject({ fate: "delivered" });
		expect(first.settledAt).toBe(first.at);
		expect(sent).toHaveLength(2);
		expect(sent.every((one) => one.includes("[timer.elapsed] t"))).toBe(true);
	});

	it("applies the events filter", () => {
		const { dispatcher, sent, advance } = world({
			events: ["*", "!timer.*"],
		});
		dispatcher.dispatch({ type: "timer.elapsed", name: "t", interval: "5m" });
		dispatcher.dispatch(needsActionIssue());
		advance(300);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toContain("timer.elapsed");
	});

	// A pending line past a cap was once spliced out and marked `overflow`:
	// lost for good (a worker's screening line among them). With no queue
	// there is no cap to fall past: a burst goes whole, each its own.
	it("sends a burst whole, each line its own delivery: no cap, nothing left for a next look", () => {
		const { dispatcher, sent } = world();
		for (let index = 0; index < 25; index += 1)
			dispatcher.dispatch({
				type: "devhub.gate_removed",
				text: `!${String(index + 1)} screen it`,
			});
		expect(sent).toHaveLength(25);
		expect(sent.every((one) => one.split("\n").length === 1)).toBe(true);
		expect(sent.at(-1)).toContain("!25 ");
	});

	it("drops events with nobody to tell", () => {
		const dispatcher = dispatcherIn({
			orchestrator: () => undefined,
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				permissions: [],
				events: ["*"],
			}),
			deliver: () => {
				throw new Error("nobody to tell");
			},
		});
		expect(dispatcher.dispatch(needsActionIssue()).fate).toBe("dropped");
	});
});

describe("one event, one fork", () => {
	const lines = (mode: "full" | "saving") => {
		const forked: string[][] = [];
		const run = world({
			mode,
			forward: (texts) => {
				forked.push([...texts]);
				return true;
			},
		});
		run.dispatcher.dispatch({ type: "custom.deploy", text: "staging" });
		run.dispatcher.dispatch(needsActionIssue());
		run.dispatcher.dispatch(needsActionTask());
		run.advance(300);
		return { forked, run };
	};

	it("in full, hands each line to a fork of its own: nothing reaches the router", () => {
		const { forked, run } = lines("full");
		expect(forked).toEqual([
			[
				"handle: [custom.deploy] — スクリプトか別のツールが送った知らせ (custom.deploy): staging",
			],
			[
				"handle: [agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
			],
			["handle: [gate.check] — 満たされていますか？"],
		]);
		expect(run.sent).toEqual([]);
	});

	it("sends the router what no fork takes, as one message, and logs a line a fork dropped as stale", () => {
		const run = world({
			forward: (texts) => !texts[0]!.includes("agent.untasked"),
		});
		run.dispatcher.dispatch(needsActionIssue());
		run.dispatcher.dispatch(needsActionTask());
		expect(run.sent).toEqual([
			"handle: [agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
		]);
		const [stalled] = run.dispatcher
			.recent(5)
			.filter((entry) => entry.event.type === "gate.check");
		run.dispatcher.dropped([stalled!.event], "stale");
		expect(run.dispatcher.recent(5).map((entry) => entry.fate)).toEqual([
			"delivered",
			"dropped-stale",
		]);
	});
});

describe("saving: the router's turn holding nothing", () => {
	it("hands each line to a handler of its own at once, no interval", () => {
		const forked: string[][] = [];
		const { dispatcher, sent, advance } = world({
			mode: "saving",
			forward: (texts) => {
				forked.push([...texts]);
				return true;
			},
		});
		dispatcher.dispatch(needsActionIssue());
		dispatcher.dispatch({ type: "custom.deploy", text: "staging" });
		expect(forked).toHaveLength(2);
		// A handler gets one line per delivery.
		expect(forked.every((texts) => texts.length === 1)).toBe(true);
		expect(forked.every(([text]) => text!.split("\n").length === 1)).toBe(true);
		advance(5 * 60_000);
		expect(forked).toHaveLength(2);
		expect(sent).toEqual([]);
	});

	it("sends devhub.init to the router at once", () => {
		const { dispatcher, sent } = world({ mode: "saving" });
		dispatcher.dispatch({ type: "custom.deploy", text: "staging" });
		dispatcher.dispatch({ type: "devhub.init" });
		expect(sent).toHaveLength(2);
		expect(sent[1]).toContain("devhub.init");
	});
});

describe("nothing waits", () => {
	const answer = (text: string): OrchestratorEvent => ({
		type: "person.answered",
		task: TASK,
		escalationId: escalationId(3),
		title: "t",
		agents: [],
		answers: [{ text }],
	});

	// The person's answers once waited here for an orchestrator to start, a
	// double of the task's `escalationAnswers` that the loop gives a leader
	// turn once one runs (`turn`). Nothing waits here now: with nobody to
	// tell, every line is dropped, the person's too, and one starting later
	// is sent nothing of it.
	it("with no orchestrator: every line is dropped, an answer too, and one running later gets none of it", () => {
		const running: { id?: AgentId } = {};
		const { dispatcher, sent } = world({ orchestrator: () => running.id });
		expect(dispatcher.dispatch(answer("一つ目")).fate).toBe("dropped");
		expect(dispatcher.dispatch(needsActionIssue()).fate).toBe("dropped");
		running.id = ORCH;
		dispatcher.setMode("saving");
		dispatcher.setMode("full");
		expect(sent).toEqual([]);
		// The loop's turn is what gives the answer, once one runs.
		expect(dispatcher.turn(answer("一つ目"))).toBe(true);
		expect(sent).toEqual([
			`!3 「一つ目」\n${answerAbout(TASK, escalationId(3), "t")}`,
		]);
	});
});

describe("a skill the template invokes", () => {
	it("is invoked with every delivery, init or not", () => {
		const { dispatcher, sent } = world({
			event_prompt: "/make-progress {EVENT}",
		});
		dispatcher.dispatch({ type: "devhub.init" });
		dispatcher.dispatch({ type: "custom.t", text: "a" });
		dispatcher.dispatch({ type: "custom.t", text: "b" });
		expect(sent).toEqual([
			expect.stringMatching(/^\/make-progress \[devhub\.init\]/u),
			"/make-progress [custom.t] — スクリプトか別のツールが送った知らせ (custom.t): a",
			"/make-progress [custom.t] — スクリプトか別のツールが送った知らせ (custom.t): b",
		]);
	});
});

describe("turning events on", () => {
	it("sends at once again once resumed; what came while off stays dropped", () => {
		const { dispatcher, sent } = world({ mode: "saving" });
		dispatcher.dispatch({ type: "devhub.init" });
		expect(sent).toHaveLength(1);
		dispatcher.pause();
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		dispatcher.dispatch(needsActionIssue());
		dispatcher.resume();
		expect(sent).toHaveLength(1);
		dispatcher.dispatch({ type: "custom.b", text: "b" });
		expect(sent).toEqual([
			expect.any(String),
			"handle: [custom.b] — スクリプトか別のツールが送った知らせ (custom.b): b",
		]);
	});

	it("off sends a pinned task's lines at once, as full does, and drops the rest; turning on sends nothing of either", () => {
		const { dispatcher, sent } = world({
			mode: "off",
			pinned: (event) => event.type === "gate.check",
		});
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		dispatcher.dispatch(needsActionIssue());
		dispatcher.dispatch(needsActionTask());
		expect(sent).toEqual(["handle: [gate.check] — 満たされていますか？"]);
		expect(dispatcher.recent(3).map((one) => one.fate)).toEqual([
			"dropped",
			"dropped",
			"delivered",
		]);
		sent.length = 0;
		dispatcher.resume();
		expect(sent).toEqual([]);
	});

	it("saving sends a pinned task's line at once, as everything else", () => {
		const { dispatcher, sent } = world({
			mode: "saving",
			pinned: (event) => event.type === "gate.check",
		});
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		dispatcher.dispatch(needsActionTask());
		expect(sent).toEqual([
			"handle: [custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
			"handle: [gate.check] — 満たされていますか？",
		]);
	});

	it("off sends nothing", () => {
		const { dispatcher, sent } = world({ mode: "saving" });
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		sent.length = 0;
		dispatcher.pause();
		dispatcher.dispatch({ type: "custom.b", text: "b" });
		dispatcher.dispatch(needsActionIssue());
		expect(sent).toEqual([]);
	});
});

describe("an agent the person hands over", () => {
	const handed: OrchestratorEvent = {
		type: "person.manage_agent",
		agent: AGENT,
		ws: "web",
		branch: "fix/login",
		status: "idle",
		request: "ログインの 500 を直して",
	};

	it("says who and where it is, its link, what it was doing, and to adopt it", () => {
		const [text] = personMessages(handed as never);
		expect(text).toBe(
			[
				`マスターが agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。agent read a1b2c3d4 で確かめ、タスクに task bind してください。devhub:agent/${AGENT.id}`,
				"状態: idle。最後の依頼:「ログインの 500 を直して」。",
			].join("\n"),
		);
		const [bound] = personMessages({ ...handed, task: TASK } as never);
		expect(bound).toContain("%7「ログイン修正」 に紐づき済み。");
		expect(bound).toContain("合わなければ別のタスクに task bind してください");
		expect(eventLine({ ...handed, task: TASK }, 0)).toBe(
			"[person.manage_agent] agent=a1b2c3d4 (API fix) ws=web %7「ログイン修正」 — マスターが管理下に移しました",
		);
	});

	it("goes at once as its own message, in full and in saving, never in a batch", () => {
		const { dispatcher, sent } = world();
		dispatcher.dispatch(handed);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toContain("handle:");
		dispatcher.setMode("saving");
		dispatcher.dispatch(handed);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toContain("管理下に移しました");
	});

	it("while off: goes at once, as in full (what the person did)", () => {
		const { dispatcher, sent } = world();
		dispatcher.pause();
		expect(dispatcher.dispatch(handed).fate).toBe("delivered");
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain("管理下に移しました");
	});

	it("with no orchestrator: has nobody, and waits for none", () => {
		const running: { id?: AgentId } = {};
		const { dispatcher, sent } = world({ orchestrator: () => running.id });
		expect(dispatcher.dispatch(handed).fate).toBe("dropped");
		running.id = ORCH;
		dispatcher.setMode("saving");
		expect(sent).toEqual([]);
	});
});

describe("the router's own deliveries", () => {
	it("end with the standing block, as every handler's message does; the person's words do not", () => {
		const raw: string[] = [];
		const dispatcher = dispatcherIn({
			orchestrator: () => anAgentId("orch"),
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				permissions: [],
				events: ["*"],
			}),
			deliver: (_agent, text) => {
				raw.push(text);
				return { kind: "written", written: 0 };
			},
		});
		dispatcher.dispatch({ type: "custom.x", text: "y" });
		dispatcher.dispatch({
			type: "person.answered",
			task: TASK,
			escalationId: escalationId(3),
			title: "q",
			agents: [],
			answers: [{ text: "はい" }],
		});
		const batch = raw.find((one) => one.startsWith("[custom.x]"))!;
		expect(batch).toBe(
			"[custom.x] — スクリプトか別のツールが送った知らせ (custom.x): y",
		);
	});
});
