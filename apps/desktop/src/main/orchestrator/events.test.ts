import { dispatcherIn } from "./eventsFixture.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR_EVENTS } from "../../model/orchestratorSettings.js";
import { charterFor } from "./orchestratorCharter.js";
import { INJECTED_TEXTS } from "../../model/injectedTexts.js";
import {
	answerAbout,
	answerQuote,
	leaderCopyText,
	answeredNext,
	STATE_TYPES,
	stateTypeOf,
	eventLine,
	eventsMessage,
	personMessages,
	shortId,
	workspaceToken,
	type OrchestratorEvent,
} from "./events.js";

const AGENT = { id: "a1b2c3d4-0000-4000-8000-000000000000", name: "API fix" };
const ORCH = "0rc4e57r-0000";

function needsActionIssue(): OrchestratorEvent {
	return {
		type: "agent.untasked",
		subject: { kind: "agent", agent: AGENT },
		breach: { clause: "untasked" },
		conditions: [],
	};
}

function needsActionTask(): OrchestratorEvent {
	return {
		type: "gate.check",
		subject: { kind: "plan", node: "g7", key: "g7 check_due" },
		breach: { clause: "check_due" },
		conditions: [],
	};
}

const TASK = { id: 7, title: "ログイン修正" };

function world(
	options: {
		events?: readonly string[];
		event_prompt?: string;
		init_prompt?: string;
		interval?: string;
		/** `state_resend`; absent: off. */
		resend?: string;
		orchestrator?: () => string | undefined;
		mode?: "full" | "saving" | "off";
		/** Offered each delivery first (a fork); true: it took it. */
		forward?: (texts: readonly string[]) => boolean;
		/** Which events are about a pinned task. */
		pinned?: (event: OrchestratorEvent) => boolean;
	} = {},
) {
	const sent: string[] = [];
	/** The events handed to the leader's turns (`forward`), in order. */
	const handed: OrchestratorEvent[] = [];
	const state = { now: 1_000_000 };
	const dispatcher = dispatcherIn({
		orchestrator: options.orchestrator ?? (() => ORCH),
		settings: () => ({
			event_prompt: options.event_prompt ?? "handle: {EVENT}",
			init_prompt: options.init_prompt,
			events: options.events ?? DEFAULT_ORCHESTRATOR_EVENTS,
			...(options.resend === undefined ? {} : { state_resend: options.resend }),
		}),
		deliver: (_agent, text) => {
			sent.push(text);
			return {};
		},
		...(options.mode === undefined ? {} : { mode: options.mode }),
		forward: (_agent, texts, events) => {
			handed.push(...events);
			if (options.forward?.(texts) !== true) sent.push(...texts);
		},
		...(options.pinned === undefined ? {} : { pinned: options.pinned }),
		now: () => state.now,
	});
	/** Move the clock: nothing is armed, there is nothing to run. */
	const advance = (ms: number) => {
		state.now += ms;
	};
	return { dispatcher, sent, handed, state, advance };
}

describe("an event's line", () => {
	const now = Date.UTC(2026, 10, 5, 3, 0);
	it("names a task, an item and the clause it fails, no state", () => {
		expect(eventLine(needsActionIssue(), now)).toBe(
			"[agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
		);
		expect(eventLine(needsActionTask(), now)).toBe(
			"[gate.check] — 満たされていますか？",
		);
	});

	it("reads DevHub's own custom lines whole: every untracked Issue named, a script's line cut (F3)", () => {
		const issues = Array.from(
			{ length: 6 },
			(_, at) =>
				`https://github.com/acme/app/issues/${String(at + 1)} 長い題名のIssue ${String(at + 1)}`,
		);
		const line = eventLine(
			{
				type: "devhub.untracked_issues",
				text: ["担当になった未追跡の Issue。", ...issues].join("\n"),
			},
			now,
		);
		for (const one of issues) expect(line).toContain(one);
		const script = eventLine(
			{ type: "custom.deploy", text: "x".repeat(500) },
			now,
		);
		expect(script.length).toBeLessThan(400);
	});

	it("says a state by its type, its onset first: what a task needs the leader for is a rule kind, never a line", () => {
		expect(
			eventLine(
				{
					type: "agent.untasked",
					subject: { kind: "agent", agent: AGENT },
					breach: {
						clause: "untasked",
						onset: "%7 が完了した",
						detail: "どのタスクにも紐づいていない。…",
					},
					conditions: [],
				},
				now,
			),
		).toBe(
			"[agent.untasked] agent=a1b2c3d4 (API fix) — %7 が完了した。どのタスクにも紐づいていない。…",
		);
		// Every state is a type of its own, from its subject and clause.
		expect(STATE_TYPES).toEqual(["gate.check", "agent.untasked"]);
		expect(
			stateTypeOf({ kind: "agent", agent: AGENT }, { clause: "untasked" }),
		).toBe("agent.untasked");
	});

	it("an answer asks to apply the decision to the other open questions; a request, to fold into a task", () => {
		const [answer] = personMessages({
			type: "person.answered",
			task: TASK,
			escalationId: 12,
			title: "q",
			agents: [],
			answers: [{ text: "はい" }],
		});
		// The rule to apply it across is the charter's (6), not the message's.
		expect(answer).toBe(`!12 「はい」\n${answerAbout(TASK, 12, "q")}`);
		expect(charterFor("fork", "devhub")).toContain(
			"同じ判断で片づくものは、代理判断待ちならその番で代理回答し",
		);
		const [request] = personMessages({
			type: "person.new_request",
			task: { id: 3, title: "依頼" },
			text: "調べて",
		});
		// Folding it into a task is the charter's (6): task drop, never done.
		expect(request).toBe("%3 マスターからの依頼 (タスクを作成済み):\n調べて");
		expect(charterFor("fork", "devhub")).toContain(
			"既存のタスクへの指示として統合できるなら、そのエージェントに伝え、依頼のタスクは task drop で外す",
		);
	});

	it("lists the open gates in the plan review, with their age and condition, and asks whether each is still right", () => {
		const line = eventLine(
			{
				type: "timer.review_plan",
				open: 1,
				changed: ["%7 完了"],
				gates: [
					{
						id: 3,
						age: "2日",
						words: "#9 が変わったら, by carol, %7 の前",
					},
				],
			},
			now,
		);
		expect(line).toContain(
			" / ゲート: gate=3 (2日前から; #9 が変わったら, by carol, %7 の前)",
		);
		// The question to ask of each is the charter's (12).
		const charter = charterFor("fork", "devhub");
		expect(charter).toContain(
			"**開いているゲートは、満たされたかではなく、まだ適切かを問う**",
		);
		expect(charter).toContain("待つ相手は正しいか");
		expect(charter).toContain("古くなっていないか");
		expect(charter).toContain("外すか付け替える");
		// None open: no list.
		expect(
			eventLine({ type: "timer.review_plan", open: 1, changed: ["x"] }, now),
		).not.toContain("ゲート:");
	});

	it("names the plan order's inversions in the plan review, asking to reorder or explain; none, no order line", () => {
		const line = eventLine(
			{
				type: "timer.review_plan",
				open: 2,
				changed: ["x"],
				inversions: ["%1 (待機) が %3 (処理中) より上"],
			},
			now,
		);
		expect(line).toContain(" / 順番: %1 (待機) が %3 (処理中) より上");
		expect(charterFor("fork", "devhub")).toContain(
			"並べ替えるか、そのままでよい理由を書く",
		);
		expect(
			eventLine({ type: "timer.review_plan", open: 1, changed: ["x"] }, now),
		).not.toContain("順番:");
	});

	it("says the plan review short: why it is due, and to read the plan itself rather than carry it", () => {
		const line = eventLine(
			{
				type: "timer.review_plan",
				open: 3,
				changed: ["%7 完了", "マスターの行い 1 件"],
			},
			now,
		);
		expect(line).toBe(
			"[timer.review_plan] — 計画を見直してください (開いているタスク 3 件)。最後に「計画: …」と優先度順を書く。\n前回から: %7 完了、マスターの行い 1 件",
		);
		// How to review is the charter's (12), not restated in the line.
		const charter = charterFor("fork", "devhub");
		expect(charter).toContain("devhub --tell --json task plan");
		expect(charter).toContain(
			"「計画: <変えたこと>」か「計画: 変更なし — <短い理由>」と、優先度順を書く",
		);
		// The plan is not in the line (no queue, no risks): nothing to go stale.
		expect(line).not.toContain("待ち行列 task=");
		expect(line).not.toContain("期限が危ない:");
	});

	it("asks every gate whose check is due in one gate.check, a line each", () => {
		const lines = eventLine(
			{
				type: "gate.check",
				subject: { kind: "plan", node: "g5", key: "gate checks" },
				breach: {
					clause: "check_due",
					detail: "外のことを待つゲート 2 件は満たされていますか？ …",
				},
				lines: [
					"gate=5 「Bob の承認」 by human: Bob — …",
					"gate=6 「法務の OK」 by human: legal — …",
				],
				conditions: [],
			},
			now,
		).split("\n");
		expect(lines).toEqual([
			"[gate.check] — 外のことを待つゲート 2 件は満たされていますか？ …",
			"  gate=5 「Bob の承認」 by human: Bob — …",
			"  gate=6 「法務の OK」 by human: legal — …",
		]);
	});

	it("names ids the way --tell takes them", () => {
		expect(shortId(AGENT.id)).toBe("a1b2c3d4");
		expect(workspaceToken("api", "w-1")).toBe("api");
		expect(workspaceToken("my app", "w-1")).toBe("w-1");
	});
});

describe("the person's words", () => {
	it("go as their own message: the ids naming where from, then the text as typed", () => {
		const text = "公開は午後に\n\n> 引用も [type] もそのまま\n```\nfence\n```";
		// An option pressed with words written: both, the words as its supplement.
		expect(
			personMessages({
				type: "person.answered",
				task: TASK,
				escalationId: 12,
				title: "本番DB",
				agents: [AGENT],
				answers: [{ text, option: "すすめてよい" }],
			}),
		).toEqual([
			`!12 選択肢「すすめてよい」 補足「${text}」\n${answerAbout(TASK, 12, "本番DB")}`,
		]);
	});

	it("an answer is the escalation and the words: an option picked is its own text", () => {
		const answer = (answers?: { text: string; option?: string }[]) =>
			personMessages({
				type: "person.answered",
				task: TASK,
				escalationId: 12,
				title: "本番DBマイグレーション承認",
				agents: [AGENT],
				...(answers === undefined ? {} : { answers }),
			});
		const about = answerAbout(TASK, 12, "本番DBマイグレーション承認");
		expect(answer([{ text: "すすめてよい", option: "すすめてよい" }])).toEqual([
			`!12 「すすめてよい」\n${about}`,
		]);
		expect(answer([{ text: "月曜の朝に\n流して" }])).toEqual([
			`!12 「月曜の朝に\n流して」\n${about}`,
		]);
		expect(answer()).toEqual([
			`!12 にマスターが回答しました (escalation show 12)`,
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
			escalationId: 3,
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(sent).toEqual([`!3 「はい」\n${answerAbout(TASK, 3, "t")}`]);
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
				escalationId: 3,
				title: "t",
				agents: [],
				answers: [{ text }],
			});
		dispatcher.dispatch({
			type: "person.new_request",
			task: { id: 4, title: "依頼" },
			text: "依頼",
		});
		expect(sent).toEqual([
			`!3 「一つ目」\n${answerAbout(TASK, 3, "t")}`,
			`!3 「二つ目」\n${answerAbout(TASK, 3, "t")}`,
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
			breach: { clause: "untasked" },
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

describe("the message", () => {
	it("renders {EVENT_JSON} only when the template has it, and init_prompt for init", () => {
		const now = 0;
		const events: OrchestratorEvent[] = [{ type: "devhub.init" }];
		expect(
			eventsMessage(
				events,
				{ event_prompt: "e {EVENT_JSON}", init_prompt: undefined },
				now,
			),
		).toBe('e [{"type":"devhub.init"}]');
		expect(
			eventsMessage(
				events,
				{ event_prompt: "e {EVENT}", init_prompt: "i {EVENT}" },
				now,
			),
		).toMatch(/^i \[devhub\.init\]/u);
	});

	it("includes the version fact with a JSON-only or explicit startup prompt", () => {
		const init = { type: "devhub.init", upgraded: { to: "1.1" } } as const;
		const prompts = {
			event_prompt: "{EVENT}",
			init_prompt: "i {EVENT_JSON}",
		};
		const json = eventsMessage([init], prompts, 0);
		expect(json).toContain(
			'i [{"type":"devhub.init","upgraded":{"to":"1.1"}}]\n\n',
		);
		expect(json).toContain(
			"前回の DevHub のバージョンが記録されていません (現在 1.1)。",
		);

		const explicit = eventsMessage(
			[{ ...init, prompt: "start here" }],
			prompts,
			0,
		);
		expect(explicit).toMatch(/^start here\n\n/u);
		expect(explicit).toContain(
			"前回の DevHub のバージョンが記録されていません (現在 1.1)。",
		);
	});
});

describe("nothing waits", () => {
	const answer = (text: string): OrchestratorEvent => ({
		type: "person.answered",
		task: TASK,
		escalationId: 3,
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
		const running: { id?: string } = {};
		const { dispatcher, sent } = world({ orchestrator: () => running.id });
		expect(dispatcher.dispatch(answer("一つ目")).fate).toBe("dropped");
		expect(dispatcher.dispatch(needsActionIssue()).fate).toBe("dropped");
		running.id = ORCH;
		dispatcher.setMode("saving");
		dispatcher.setMode("full");
		expect(sent).toEqual([]);
		// The loop's turn is what gives the answer, once one runs.
		expect(dispatcher.turn(answer("一つ目"))).toBe(true);
		expect(sent).toEqual([`!3 「一つ目」\n${answerAbout(TASK, 3, "t")}`]);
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
		const running: { id?: string } = {};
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
			orchestrator: () => "orch",
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				events: ["*"],
			}),
			deliver: (_agent, text) => {
				raw.push(text);
				return {};
			},
		});
		dispatcher.dispatch({ type: "custom.x", text: "y" });
		dispatcher.dispatch({
			type: "person.answered",
			task: TASK,
			escalationId: 3,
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

describe("an answered escalation, for the main leader", () => {
	it("quotes the master's words exactly as written, an option with other words named first", () => {
		expect(answerQuote(12, { text: "B 案にして" })).toBe("!12 「B 案にして」");
		expect(
			answerQuote(12, { text: "すすめてよい", option: "すすめてよい" }),
		).toBe("!12 「すすめてよい」");
		expect(
			answerQuote(12, { text: "ただし金曜に", option: "すすめてよい" }),
		).toBe("!12 選択肢「すすめてよい」 補足「ただし金曜に」");
	});

	it("is one message: the escalation's part, then the master's words verbatim under their own heading, then what the main leader does with them (statiolake/project-items#293, #321)", () => {
		const text = leaderCopyText(12, "!12 (%3) にマスターが答えました。要約", [
			{ text: "B 案にして\n金曜までに" },
			{ text: "ただし金曜に", option: "すすめてよい" },
		]);
		expect(text).toBe(
			`!12 (%3) にマスターが答えました。要約\n\n${INJECTED_TEXTS.answered_words.text}\n!12 「B 案にして\n金曜までに」\n!12 選択肢「すすめてよい」 補足「ただし金曜に」\n\n${answeredNext(12)}`,
		);
		// No words recorded: said, never left blank.
		expect(leaderCopyText(12, "x", [])).toBe(
			`x\n\n${INJECTED_TEXTS.answered_words.text}\n(この記録に答えの言葉は残っていません)\n\n${answeredNext(12)}`,
		);
	});

	it("asks the main leader to apply the answer to the other open escalations, with the verbs, and nothing to record: the lesson is the light step's (statiolake/project-items#321, #329)", () => {
		const next = answeredNext(12);
		expect(next).toContain("devhub --tell escalation list");
		expect(next).toContain("devhub --tell escalation screen N answer");
		expect(next).toContain("devhub --tell escalation withdraw N");
		expect(next).toContain("!12 のマスターの答えと同じ理由");
		expect(next).not.toContain("基準");
	});
});
