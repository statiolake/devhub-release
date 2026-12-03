import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR_EVENTS } from "../../model/orchestratorSettings.js";
import {
	ANSWER_SPREAD,
	BOTH_TYPES,
	STATE_TYPES,
	EventDispatcher,
	stateTypeOf,
	MAX_DELIVERY_LINES,
	composeDelivery,
	eventLine,
	eventsMessage,
	humanMessages,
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
	};
}

function needsActionTask(): OrchestratorEvent {
	return {
		type: "task.needs_handling",
		subject: { kind: "task", task: { id: 7, title: "ログイン修正" } },
		ws: "web",
		breach: { clause: "needs_handling" },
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
		relevant?: (event: OrchestratorEvent) => boolean;
		standing?: () => readonly OrchestratorEvent[];
		edgeKey?: (event: OrchestratorEvent) => string | undefined;
		orchestrator?: () => string | undefined;
		mode?: "full" | "saving" | "off";
		/** Offered each delivery first (a fork); true: it took it. */
		forward?: (texts: readonly string[]) => boolean;
		/** Which events are about a pinned task. */
		pinned?: (event: OrchestratorEvent) => boolean;
	} = {},
) {
	const sent: string[] = [];
	const delivered: OrchestratorEvent[] = [];
	const state = { now: 1_000_000 };
	const timers: { at: number; run: () => void }[] = [];
	const dispatcher = new EventDispatcher({
		orchestrator: options.orchestrator ?? (() => ORCH),
		settings: () => ({
			event_prompt: options.event_prompt ?? "handle: {EVENT}",
			init_prompt: options.init_prompt,
			events: options.events ?? DEFAULT_ORCHESTRATOR_EVENTS,
			...(options.resend === undefined ? {} : { state_resend: options.resend }),
		}),
		deliver: (_agent, text) => {
			sent.push(text);
		},
		...(options.edgeKey === undefined ? {} : { edgeKey: options.edgeKey }),
		delivered: (events) => {
			delivered.push(...events);
		},
		...(options.mode === undefined ? {} : { mode: options.mode }),
		...(options.forward === undefined
			? {}
			: { forward: (_agent, texts) => options.forward!(texts) }),
		...(options.relevant === undefined ? {} : { relevant: options.relevant }),
		...(options.standing === undefined ? {} : { standing: options.standing }),
		...(options.pinned === undefined ? {} : { pinned: options.pinned }),
		now: () => state.now,
		setTimer: (ms, run) => {
			const timer = { at: state.now + ms, run };
			timers.push(timer);
			return {
				cancel: () => {
					timers.splice(timers.indexOf(timer), 1);
				},
			};
		},
	});
	/** Move the clock and run what is due. */
	const advance = (ms: number) => {
		state.now += ms;
		for (const timer of timers.filter((one) => one.at <= state.now)) {
			timers.splice(timers.indexOf(timer), 1);
			timer.run();
		}
	};
	return { dispatcher, sent, delivered, state, advance };
}

describe("an event's line", () => {
	const now = Date.UTC(2026, 10, 5, 3, 0);
	it("names a task, an item and the clause it fails, no state", () => {
		expect(eventLine(needsActionIssue(), now)).toBe(
			"[agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
		);
		expect(eventLine(needsActionTask(), now)).toBe(
			"[task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		);
	});

	it("names an agent with no task by the id --tell takes", () => {
		expect(
			eventLine(
				{
					type: "agent.untasked",
					subject: { kind: "agent", agent: AGENT },
					ws: "api",
					breach: { clause: "untasked" },
				},
				now,
			),
		).toBe(
			"[agent.untasked] agent=a1b2c3d4 (API fix) ws=api — どのタスクにも紐づいていない",
		);
	});

	it("says a task freed into its turn as the onset of task.idle, and leaves the onset off a re-send", () => {
		const event = {
			type: "task.needs_handling",
			subject: { kind: "task", task: { id: 12, title: "UI" } },
			breach: {
				clause: "needs_handling",
				detail: "実行できるのに担当のエージェントがいない。…",
				onset:
					"前に置いたものがすべて満たされて実行できるようになった (%7 完了)",
			},
		} as const;
		expect(eventLine(event, now)).toBe(
			"[task.needs_handling] %12「UI」 — 前に置いたものがすべて満たされて実行できるようになった (%7 完了)。実行できるのに担当のエージェントがいない。…",
		);
	});

	it("says a change by its type, its detail standing on its own: events, states and both", () => {
		expect(
			eventLine(
				{
					type: "task.needs_handling",
					subject: { kind: "task", task: TASK },
					breach: {
						clause: "needs_handling",
						reasons: ["ci_failing", "unresolved_comments"],
						onset: "自分の PR のチェックが失敗している (acme/app#9)",
						detail: "対応が必要 (ci_failing, unresolved_comments)。…",
					},
				},
				now,
			),
		).toBe(
			"[task.needs_handling[ci_failing,unresolved_comments]] %7「ログイン修正」 — 自分の PR のチェックが失敗している (acme/app#9)。対応が必要 (ci_failing, unresolved_comments)。…",
		);
		// Every state is a type of its own, from its subject and clause; one
		// is both an event (the onset, with its causes) and a state.
		expect(STATE_TYPES).toEqual([
			"task.needs_handling",
			"gate.check",
			"agent.untasked",
		]);
		expect(BOTH_TYPES).toEqual(["task.needs_handling"]);
		expect(
			stateTypeOf({ kind: "task", task: TASK }, { clause: "needs_handling" }),
		).toBe("task.needs_handling");
	});

	it("the ladder's retry says nothing moved, and to explain by escalation", () => {
		const line = eventLine(
			{
				type: "task.needs_handling",
				subject: { kind: "task", task: TASK },
				breach: {
					clause: "needs_handling",
					reasons: ["not_blocked"],
					detail: "…",
				},
				retry: true,
			},
			now,
		);
		expect(line).toContain(
			"前回の処理で何も起動・キューイングされなかった。止まっている理由を読み、どう進めるかを自分で決めて動かすこと (マスターに中継しない)",
		);
	});

	it("an answer asks to apply the decision to the other open questions; a request, to fold into a task", () => {
		const [answer] = humanMessages({
			type: "human.answered",
			task: TASK,
			escalationId: 12,
			title: "q",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(answer).toBe(
			"!12 「はい」\nこの判断が他の開いているエスカレーションにも当てはまらないか確認し、当てはまるものはマスターの代わりに同じように答える (escalation answer … --reason。レビューの差し戻し「直してほしい」も) か取り下げること (マスターに残るのは取り返しのつかないもの、レビューを「完了」と受け入れること、認証情報・機密情報の依頼だけ)",
		);
		const [request] = humanMessages({
			type: "human.new_request",
			task: { id: 3, title: "依頼" },
			text: "調べて",
		});
		expect(request).toContain(
			"既存のタスクへの指示として統合できるなら、そのエージェントに伝えたうえでこのタスクはすぐ完了にしてよい",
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
			"開いているゲート: gate=3 (2日前から; #9 が変わったら, by carol, %7 の前)。",
		);
		expect(line).toContain("満たされたかではなく、まだ待つのが正しいかを問う");
		expect(line).toContain("待つ相手は正しいか");
		expect(line).toContain("古くなっていないか");
		expect(line).toContain("外すか付け替える");
		// None open: no list, no prompt.
		expect(
			eventLine({ type: "timer.review_plan", open: 1, changed: ["x"] }, now),
		).not.toContain("開いているゲート");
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
		expect(line).toMatch(
			/^\[timer\.review_plan\] — 計画の見直しの時期 \(開いているタスク 3 件\)。前回から: %7 完了、マスターの行い 1 件。/u,
		);
		expect(line).toContain("devhub --tell --json task plan");
		expect(line).toContain("待機・ブロック中のタスクが上に居座っていないか");
		expect(line).not.toContain("--rev");
		expect(line).toContain(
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
				resendMs: 30 * 60_000,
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
		const text = "承認する\n\n> 引用も [type] もそのまま\n```\nfence\n```";
		expect(
			humanMessages({
				type: "human.answered",
				task: TASK,
				escalationId: 12,
				title: "本番DB",
				agents: [AGENT],
				answers: [{ text, option: "承認する" }],
			}),
		).toEqual([`!12 選択肢「承認する」 「${text}」\n${ANSWER_SPREAD}`]);
		// The gates the question took off its task, with how to put each back.
		expect(
			humanMessages({
				type: "human.answered",
				task: TASK,
				escalationId: 12,
				title: "本番DB",
				agents: [AGENT],
				answers: [{ text: "はい" }],
				gatesReleased: [
					{
						id: 5,
						words: "「Bob の承認」",
						until: `"external:'Bob の承認'"`,
						by: `"human: Bob"`,
						whole: true,
					},
					{ id: 6, words: "#130 が閉じたら", until: "", by: "", whole: false },
				],
			}),
		).toEqual([
			[
				"!12 「はい」",
				`この質問を出したときに %7 の前から外したゲート: gate=5 「Bob の承認」 (計画から外した。戻すなら task gate new --before 7 --until "external:'Bob の承認'")、gate=6 #130 が閉じたら (%7 の前から外した。戻すなら task after 7 g6)。答えを踏まえてまだ要るゲートだけ付け直す。`,
				ANSWER_SPREAD,
			].join("\n"),
		]);
	});

	it("an answer is the escalation and the words: an option picked is its own text", () => {
		const answer = (answers?: { text: string; option?: string }[]) =>
			humanMessages({
				type: "human.answered",
				task: TASK,
				escalationId: 12,
				title: "本番DBマイグレーション承認",
				agents: [AGENT],
				...(answers === undefined ? {} : { answers }),
			});
		expect(answer([{ text: "承認する", option: "承認する" }])).toEqual([
			`!12 「承認する」\n${ANSWER_SPREAD}`,
		]);
		expect(answer([{ text: "月曜の朝に\n流して" }])).toEqual([
			`!12 「月曜の朝に\n流して」\n${ANSWER_SPREAD}`,
		]);
		expect(answer()).toEqual([
			`!12 にマスターが回答しました (devhub --tell escalation show 12 で読む)\n${ANSWER_SPREAD}`,
		]);
	});

	it("are sent at once, whatever is pending, and never in the template", () => {
		const { dispatcher, sent, delivered } = world({
			mode: "off",
		});
		dispatcher.dispatch(needsActionIssue());
		dispatcher.dispatch({
			type: "human.answered",
			task: TASK,
			escalationId: 3,
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(sent).toEqual([`!3 「はい」\n${ANSWER_SPREAD}`]);
		expect(delivered.map((one) => one.type)).toEqual(["human.answered"]);
		expect(dispatcher.held()).toHaveLength(1);
	});

	it("go while off, each alone, as in full — a request too; the rest waits for resume", async () => {
		const { dispatcher, sent } = world();
		dispatcher.pause();
		dispatcher.dispatch(needsActionIssue());
		for (const text of ["一つ目", "二つ目"])
			dispatcher.dispatch({
				type: "human.answered",
				task: TASK,
				escalationId: 3,
				title: "t",
				agents: [],
				answers: [{ text }],
			});
		dispatcher.dispatch({
			type: "human.new_request",
			task: { id: 4, title: "依頼" },
			text: "依頼",
		});
		expect(sent).toEqual([
			`!3 「一つ目」\n${ANSWER_SPREAD}`,
			`!3 「二つ目」\n${ANSWER_SPREAD}`,
			expect.stringMatching(/^%4 マスターからの依頼 .*\n依頼$/u),
		]);
		await dispatcher.resume();
		expect(sent.slice(3)).toEqual([
			expect.stringContaining("[agent.untasked] agent=a1b2c3d4"),
		]);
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

	it("sends a state that comes due at the next look, with no 60 s gap", () => {
		const standing = { now: [] as OrchestratorEvent[] };
		const { dispatcher, sent } = world({ standing: () => standing.now });
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		expect(sent).toHaveLength(1);
		standing.now = [needsActionTask()];
		dispatcher.flush();
		expect(sent).toHaveLength(2);
		expect(sent[1]).toContain("[task.needs_handling] %7");
	});
});

describe("the dispatcher", () => {
	it("keeps one line per subject: the latest says how it stands", () => {
		const { dispatcher, sent } = world({
			mode: "off",
		});
		dispatcher.dispatch({
			...needsActionTask(),
			type: "task.needs_handling",
			breach: { clause: "untasked" },
		} as OrchestratorEvent);
		dispatcher.dispatch(needsActionTask());
		dispatcher.setMode("full");
		expect(sent).toEqual([
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
	});

	it("keeps one pending event per timer", () => {
		const { dispatcher, advance, sent } = world();
		dispatcher.dispatch({ type: "timer.elapsed", name: "t", interval: "5m" });
		dispatcher.dispatch({ type: "timer.elapsed", name: "t", interval: "5m" });
		advance(300);
		expect(sent[0]?.match(/\[timer\.elapsed\]/gu)).toHaveLength(1);
	});

	it("drops what no longer needs attention when it would go", () => {
		const { dispatcher, sent, advance } = world({ relevant: () => false });
		dispatcher.dispatch(needsActionIssue());
		advance(300);
		expect(sent).toEqual([]);
		expect(dispatcher.recent(1)[0]?.fate).toBe("dropped-stale");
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

	it("caps a backlog at one line per subject and counts the rest", () => {
		const { dispatcher, sent } = world({
			mode: "off",
		});
		for (let index = 0; index < MAX_DELIVERY_LINES + 3; index += 1)
			dispatcher.dispatch({
				type: "agent.untasked",
				subject: {
					kind: "agent",
					agent: { id: `${String(index).padStart(8, "0")}-0000`, name: "a" },
				},
				breach: { clause: "untasked" },
			});
		dispatcher.setMode("full");
		// Each line its own delivery, up to the cap a look; the rest next.
		expect(sent).toHaveLength(MAX_DELIVERY_LINES);
		expect(sent.every((one) => one.split("\n").length === 1)).toBe(true);
	});

	// A pending line past the cap was spliced out and marked `overflow`:
	// lost for good (a worker's screening line among them, its escalation
	// then never reached the leader).
	it("keeps the pending lines past the cap, and sends them at the next look", () => {
		const { dispatcher, sent, advance } = world({ mode: "off" });
		for (let index = 0; index < MAX_DELIVERY_LINES + 3; index += 1)
			dispatcher.dispatch({
				type: "custom.escalation_screening",
				text: `!${String(index + 1)} screen it`,
			});
		dispatcher.setMode("full");
		expect(sent).toHaveLength(MAX_DELIVERY_LINES);
		expect(dispatcher.queued()).toHaveLength(3);
		advance(0);
		expect(sent).toHaveLength(MAX_DELIVERY_LINES + 3);
		expect(sent.at(-1)).toContain(`!${String(MAX_DELIVERY_LINES + 3)} `);
		expect(dispatcher.queued()).toHaveLength(0);
		expect(
			dispatcher.recent(200).filter((one) => one.fate === "overflow"),
		).toHaveLength(0);
	});

	it("drops events with nobody to tell", () => {
		const dispatcher = new EventDispatcher({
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

describe("the standing lines (the changes)", () => {
	it("says what needs action once, on its onset, and never again on a clock", () => {
		const standing = { now: [needsActionIssue()] };
		const { dispatcher, sent, advance } = world({
			standing: () => standing.now,
		});
		dispatcher.flush();
		expect(sent).toEqual([
			"handle: [agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
		]);
		for (let hour = 0; hour < 6; hour++) {
			advance(3_600_000);
			dispatcher.flush();
		}
		expect(sent).toHaveLength(1);
	});

	it("re-sends a gate's check by its own interval, not state_resend", () => {
		const check: OrchestratorEvent = {
			type: "gate.check",
			subject: { kind: "plan", node: "g5", key: "gate checks" },
			breach: { clause: "check_due", detail: "…" },
			lines: ["gate=5 …"],
			resendMs: 60 * 60_000,
		};
		const { dispatcher, sent, advance } = world({
			resend: "30m",
			standing: () => [check],
		});
		dispatcher.flush();
		advance(30 * 60_000);
		expect(sent).toHaveLength(1);
		advance(30 * 60_000);
		expect(sent).toHaveLength(2);
	});

	it("held while off, many re-sends due go once a subject on turning on", () => {
		const { dispatcher, sent, advance } = world({
			resend: "30m",
			mode: "off",
			standing: () => [needsActionIssue(), needsActionTask()],
		});
		for (let hour = 0; hour < 5; hour++) {
			advance(3_600_000);
			dispatcher.flush();
		}
		expect(sent).toEqual([]);
		dispatcher.setMode("full");
		expect(sent).toEqual([
			"handle: [agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
	});

	it("with state_resend off, says a subject once, when it enters: never again while it stands", () => {
		const standing = { now: [needsActionIssue()] };
		const { dispatcher, sent, advance } = world({
			interval: "5m",
			standing: () => standing.now,
		});
		// No grace: the first look delivers.
		dispatcher.flush();
		expect(sent).toEqual([
			"handle: [agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
		]);
		// Standing for two days as it was told: nothing more, ever (no reminder).
		for (let hour = 0; hour < 48; hour++) {
			advance(3_600_000);
			dispatcher.flush();
		}
		expect(sent).toHaveLength(1);
		// Settled: nothing is sent either.
		standing.now = [];
		advance(300_000);
		dispatcher.flush();
		expect(sent).toHaveLength(1);
		expect(
			dispatcher.recent(10).map((entry) => [entry.event.type, entry.fate]),
		).toEqual([["agent.untasked", "delivered"]]);
	});

	it("says it again when its reason changes, and when it settles and comes back", () => {
		const task = (
			clause: "needs_handling" | "untasked",
		): OrchestratorEvent => ({
			type: "task.needs_handling",
			subject: { kind: "task", task: TASK },
			ws: "web",
			breach: { clause },
		});
		const standing = { now: [task("untasked")] };
		const { dispatcher, sent, advance } = world({
			interval: "5m",
			standing: () => standing.now,
		});
		const flushAfter = (ms: number) => {
			advance(ms);
			dispatcher.flush();
		};
		dispatcher.flush();
		expect(sent).toEqual([
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — どのタスクにも紐づいていない",
		]);
		flushAfter(600_000);
		expect(sent).toHaveLength(1);
		// The reason changed: a new edge.
		standing.now = [task("needs_handling")];
		flushAfter(600_000);
		expect(sent.at(-1)).toBe(
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		);
		flushAfter(600_000);
		expect(sent).toHaveLength(2);
		// Resolved (its agent works again), then idle again: a new edge too.
		standing.now = [];
		flushAfter(600_000);
		standing.now = [task("needs_handling")];
		flushAfter(600_000);
		expect(sent).toHaveLength(3);
		expect(sent.at(-1)).toBe(
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		);
	});

	it("reads re-entry off the edge key too, when the settling fell between two looks", () => {
		const since = { at: 1 };
		const { dispatcher, sent, advance } = world({
			standing: () => [needsActionTask()],
			edgeKey: () => `${String(since.at)} idle`,
		});
		dispatcher.flush();
		advance(600_000);
		dispatcher.flush();
		expect(sent).toHaveLength(1);
		since.at = 2;
		advance(600_000);
		dispatcher.flush();
		expect(sent).toHaveLength(2);
	});

	it("keeps an edge due until it goes: past off, and past the line cap", () => {
		const many = Array.from(
			{ length: MAX_DELIVERY_LINES + 3 },
			(_, index): OrchestratorEvent => ({
				type: "agent.untasked",
				subject: {
					kind: "agent",
					agent: {
						id: `${String(index + 1).padStart(8, "0")}-0000`,
						name: "a",
					},
				},
				breach: { clause: "untasked" },
			}),
		);
		const { dispatcher, sent, advance } = world({
			mode: "off",
			standing: () => many,
		});
		dispatcher.flush();
		advance(3_600_000);
		expect(sent).toEqual([]);
		dispatcher.setMode("full");
		expect(sent).toHaveLength(MAX_DELIVERY_LINES);
		// The three past the cap go at the next look, at once, each alone.
		advance(0);
		expect(sent).toHaveLength(MAX_DELIVERY_LINES + 3);
		advance(3_600_000);
		expect(sent).toHaveLength(MAX_DELIVERY_LINES + 3);
	});

	it("goes with what is pending, each its own message, when off ends", () => {
		const { dispatcher, sent, advance } = world({
			mode: "off",
			standing: () => [needsActionTask()],
		});
		dispatcher.dispatch({ type: "custom.t", text: "t" });
		advance(300);
		expect(sent).toEqual([]);
		dispatcher.setMode("full");
		expect(sent).toEqual([
			"handle: [custom.t] — スクリプトか別のツールが送った知らせ (custom.t): t",
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
	});

	it("is held by a pause, and goes on resume", async () => {
		const { dispatcher, sent } = world({
			standing: () => [needsActionIssue()],
		});
		dispatcher.pause();
		dispatcher.flush();
		expect(sent).toEqual([]);
		expect(await dispatcher.resume()).toBe(1);
		expect(sent).toHaveLength(1);
	});

	it("follows the events filter, each change by its own type", () => {
		const { dispatcher, sent } = world({
			events: ["*", "!agent.*"],
			standing: () => [needsActionIssue(), needsActionTask()],
		});
		dispatcher.flush();
		expect(sent).toEqual([
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
	});
});

describe("one event, one fork", () => {
	const lines = (mode: "full" | "saving") => {
		const forked: string[][] = [];
		const run = world({
			mode,
			standing: () => [needsActionIssue(), needsActionTask()],
			forward: (texts) => {
				forked.push([...texts]);
				return true;
			},
		});
		run.dispatcher.dispatch({ type: "custom.deploy", text: "staging" });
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
			["handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要"],
		]);
		expect(run.sent).toEqual([]);
	});

	it("sends the router what no fork takes, as one message, and logs a line a fork dropped as stale", () => {
		const run = world({
			standing: () => [needsActionIssue(), needsActionTask()],
			forward: (texts) => !texts[0]!.includes("agent.untasked"),
		});
		run.dispatcher.flush();
		expect(run.sent).toEqual([
			"handle: [agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない",
		]);
		const [stalled] = run.dispatcher
			.recent(5)
			.filter((entry) => entry.event.type === "task.needs_handling");
		run.dispatcher.droppedStale([stalled!.event]);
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
});

describe("the preview", () => {
	const answer = (text: string): OrchestratorEvent => ({
		type: "human.answered",
		task: TASK,
		escalationId: 3,
		title: "t",
		agents: [],
		answers: [{ text }],
	});

	it("is exactly what the next delivery sends, and changes nothing", () => {
		const standing: OrchestratorEvent[] = [];
		const { dispatcher, sent } = world({
			mode: "full",
			standing: () => standing,
			relevant: (event) => event.type !== "custom.gone",
		});
		dispatcher.dispatch({ type: "devhub.init" });
		dispatcher.pause();
		sent.length = 0;
		// A task that stops after the init: a new edge.
		standing.push(needsActionTask());
		dispatcher.dispatch({ type: "custom.t", text: "t" });
		dispatcher.dispatch({ type: "custom.gone", text: "t" });
		const log = dispatcher.recent(200).map((entry) => ({ ...entry }));
		const held = dispatcher.held();
		const preview = dispatcher.preview();
		// Nothing marked, logged or dropped by looking.
		expect(dispatcher.recent(200)).toEqual(log);
		expect(dispatcher.held()).toEqual(held);
		expect(dispatcher.preview()).toEqual(preview);
		expect(preview.human).toEqual([]);
		// Each line a delivery of its own: never gathered into one message.
		expect(preview.messages).toEqual([
			"handle: [custom.t] — スクリプトか別のツールが送った知らせ (custom.t): t",
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
		expect(preview.when).toEqual({ kind: "paused" });
		dispatcher.setMode("full");
		expect(sent).toEqual(preview.messages);
		// Told: the standing line is not on the next one.
		expect(dispatcher.preview().messages).toEqual([]);
	});

	it("says nothing to send, and no time, when nothing would go", () => {
		const { dispatcher } = world();
		expect(dispatcher.preview()).toEqual({
			human: [],
			events: [],
			more: 0,
			messages: [],
		});
	});

	it("while paused: the person's acts went already; the batch waits, as resume sends it", () => {
		const { dispatcher, sent } = world({
			standing: () => [needsActionIssue()],
		});
		dispatcher.pause();
		dispatcher.dispatch(answer("一つ目"));
		dispatcher.dispatch({
			type: "human.new_request",
			task: { id: 1, title: "依頼" },
			text: "一つ目",
		});
		expect(sent).toEqual([
			`!3 「一つ目」\n${ANSWER_SPREAD}`,
			expect.stringMatching(/^%1 マスターからの依頼 .*\n一つ目$/u),
		]);
		sent.length = 0;
		dispatcher.dispatch({ type: "custom.x", text: "y" });
		const preview = dispatcher.preview();
		expect(preview.when).toEqual({ kind: "paused" });
		expect(preview.human).toEqual([]);
		expect(sent).toEqual([]);
		dispatcher.resume();
		expect(sent).toEqual(preview.messages);
	});

	it("with no orchestrator: the person's answers each alone first, then the batch, once one runs", () => {
		const running: { id?: string } = {};
		const { dispatcher, sent } = world({ orchestrator: () => running.id });
		dispatcher.dispatch(answer("一つ目"));
		dispatcher.dispatch(answer("二つ目"));
		expect(dispatcher.preview().when).toEqual({ kind: "nobody" });
		expect(dispatcher.preview().human).toHaveLength(2);
		running.id = ORCH;
		dispatcher.flush();
		expect(sent).toEqual([
			`!3 「一つ目」\n${ANSWER_SPREAD}`,
			`!3 「二つ目」\n${ANSWER_SPREAD}`,
		]);
	});

	it("is composed by the delivery's own composer, cut at the cap", () => {
		const lines = Array.from(
			{ length: MAX_DELIVERY_LINES + 2 },
			(_, index): OrchestratorEvent => ({
				type: "custom.x",
				text: String(index),
			}),
		);
		const plan = composeDelivery(
			[],
			lines,
			{ event_prompt: "{EVENT}", init_prompt: undefined },
			0,
		);
		expect(plan.events).toHaveLength(MAX_DELIVERY_LINES);
		expect(plan.more).toBe(2);
		// One message per line, none carrying another.
		expect(plan.messages).toEqual(
			plan.events.map((event) =>
				event.type === "custom.x"
					? `[custom.x] — スクリプトか別のツールが送った知らせ (custom.x): ${event.text}`
					: "",
			),
		);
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
	it("delivers at once on resume", () => {
		const { dispatcher, sent } = world({ mode: "saving" });
		dispatcher.dispatch({ type: "devhub.init" });
		expect(sent).toHaveLength(1);
		dispatcher.pause();
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		expect(dispatcher.resume()).toBe(1);
		expect(sent).toEqual([
			expect.any(String),
			"handle: [custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
		]);
	});

	it("sends the needs_action edges that came while off at once, not what was told before", () => {
		const standing = { now: [needsActionIssue()] };
		const { dispatcher, sent } = world({ standing: () => standing.now });
		dispatcher.flush();
		sent.length = 0;
		dispatcher.pause();
		standing.now = [needsActionIssue(), needsActionTask()];
		dispatcher.flush();
		expect(sent).toEqual([]);
		dispatcher.resume();
		expect(sent).toEqual([
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
	});

	it("off sends a pinned task's lines at once, as full does, and holds the rest; turning on does not say them again", () => {
		const standing = { now: [] as OrchestratorEvent[] };
		const { dispatcher, sent } = world({
			mode: "off",
			standing: () => standing.now,
			pinned: (event) =>
				event.type === "task.needs_handling" &&
				event.subject.kind === "task" &&
				event.subject.task.id === 7,
		});
		standing.now = [needsActionIssue(), needsActionTask()];
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		expect(sent).toEqual([
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
		sent.length = 0;
		dispatcher.resume();
		expect(sent).toHaveLength(2);
		expect(sent[0]).toContain("custom.a");
		expect(sent[1]).toContain("agent.untasked");
		expect(sent.join("\n")).not.toContain("task.needs_handling");
	});

	it("saving sends a pinned task's line at once, as everything else", () => {
		const standing = { now: [needsActionIssue()] as OrchestratorEvent[] };
		const { dispatcher, sent } = world({
			mode: "saving",
			standing: () => standing.now,
			pinned: (event) =>
				event.type === "task.needs_handling" &&
				event.subject.kind === "task" &&
				event.subject.task.id === 7,
		});
		dispatcher.flush();
		expect(sent).toHaveLength(1);
		sent.length = 0;
		standing.now = [needsActionIssue(), needsActionTask()];
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		expect(sent).toEqual([
			"handle: [custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
			"handle: [task.needs_handling] %7「ログイン修正」 ws=web — 対応が必要",
		]);
	});

	it("off sends nothing", () => {
		const { dispatcher, sent } = world({
			mode: "saving",
			standing: () => [needsActionIssue()],
		});
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		sent.length = 0;
		dispatcher.pause();
		dispatcher.dispatch({ type: "custom.b", text: "b" });
		dispatcher.flush();
		expect(sent).toEqual([]);
	});
});

describe("an agent the person hands over, or takes back", () => {
	const handed: OrchestratorEvent = {
		type: "human.manage_agent",
		agent: AGENT,
		ws: "web",
		branch: "fix/login",
		status: "idle",
		request: "ログインの 500 を直して",
	};
	const taken: OrchestratorEvent = {
		type: "human.unmanage_agent",
		agent: AGENT,
		ws: "web",
		branch: "fix/login",
		status: "working",
		task: TASK,
	};

	it("says who and where it is, its link, what it was doing, and to adopt it", () => {
		const [text] = humanMessages(handed as never);
		expect(text).toBe(
			[
				`マスターがエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/${AGENT.id}`,
				"状態: idle。マスターからの最後の依頼:「ログインの 500 を直して」。どのタスクにも紐づいていません。",
				"引き取ってください: 中身を devhub --tell agent read a1b2c3d4 で確かめ、合う開いたタスクがあれば devhub --tell task bind <タスク> a1b2c3d4、なければ devhub --tell task new --title … で作って task bind a1b2c3d4 し、次の一手を決める。",
			].join("\n"),
		);
		const [bound] = humanMessages({ ...handed, task: TASK } as never);
		expect(bound).toContain("%7「ログイン修正」 に紐づいています");
		expect(bound).toContain("そのタスクのまま進めるか");
	});

	it("tells it to let go of one taken back: not to resume it, and to unbind its task", () => {
		const [text] = humanMessages(taken as never);
		expect(text).toContain(
			"マスターがエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理から外しました。マスターが自分で進めます。",
		);
		expect(text).toContain(`devhub:agent/${AGENT.id}`);
		expect(text).toContain("再開もしないでください");
		expect(text).toContain("devhub --tell task unbind 7 a1b2c3d4");
		expect(eventLine(taken, 0)).toBe(
			"[human.unmanage_agent] agent=a1b2c3d4 (API fix) ws=web %7「ログイン修正」 — マスターが管理から外しました",
		);
	});

	it("goes at once as its own message, in full and in saving, never in a batch", () => {
		const { dispatcher, sent } = world();
		dispatcher.dispatch(handed);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toContain("handle:");
		dispatcher.setMode("saving");
		dispatcher.dispatch(taken);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toContain("管理から外しました");
	});

	it("while off: both go at once, as in full (what the person did)", () => {
		const { dispatcher, sent } = world();
		dispatcher.pause();
		expect(dispatcher.dispatch(handed).fate).toBe("delivered");
		expect(dispatcher.dispatch(taken).fate).toBe("delivered");
		expect(sent).toHaveLength(2);
		expect(sent[0]).toContain("管理下に移しました");
		expect(sent[1]).toContain("管理から外しました");
	});

	it("with no orchestrator: one handed over has nobody, one taken back waits for one", () => {
		const running: { id?: string } = {};
		const { dispatcher, sent } = world({ orchestrator: () => running.id });
		expect(dispatcher.dispatch(handed).fate).toBe("dropped");
		dispatcher.dispatch(taken);
		expect(sent).toEqual([]);
		running.id = ORCH;
		dispatcher.flush();
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain("管理から外しました");
	});

	it("drops one taken back that was handed over again while it waited for an orchestrator", () => {
		let managed = false;
		const running: { id?: string } = {};
		const { dispatcher, sent } = world({
			orchestrator: () => running.id,
			relevant: (event) => event.type !== "human.unmanage_agent" || !managed,
		});
		const entry = dispatcher.dispatch(taken);
		managed = true;
		running.id = ORCH;
		dispatcher.flush();
		expect(sent).toEqual([]);
		expect(entry.fate).toBe("dropped-stale");
	});
});

describe("the router's own deliveries", () => {
	it("end with the standing block, as every handler's message does; the person's words do not", () => {
		const raw: string[] = [];
		const dispatcher = new EventDispatcher({
			orchestrator: () => "orch",
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				events: ["*"],
			}),
			deliver: (_agent, text) => raw.push(text),
		});
		dispatcher.dispatch({ type: "custom.x", text: "y" });
		dispatcher.dispatch({
			type: "human.answered",
			task: TASK,
			escalationId: 3,
			title: "q",
			agents: [],
			answers: [{ text: "はい" }],
		});
		dispatcher.flush();
		const batch = raw.find((one) => one.startsWith("[custom.x]"))!;
		expect(batch).toBe(
			"[custom.x] — スクリプトか別のツールが送った知らせ (custom.x): y",
		);
	});
});

describe("the sweep's enqueue (Issue #48)", () => {
	it("puts a line said before into the queue again, and sends it once", () => {
		const standing = [needsActionTask()];
		const run = world({ standing: () => standing });
		run.dispatcher.flush();
		expect(run.sent).toHaveLength(1);
		// Said: the standing line is not due again by itself.
		run.dispatcher.flush();
		expect(run.sent).toHaveLength(1);
		// The sweep finds the task 放置 and enqueues its line.
		expect(run.dispatcher.enqueue(standing)).toBe(1);
		expect(run.sent).toHaveLength(2);
		expect(run.sent[1]).toMatch(/\[task\.needs_handling\] %7/u);
		// Not doubled by the standing line.
		run.dispatcher.flush();
		expect(run.sent).toHaveLength(2);
	});

	it("holds the line while off, in the queue (確認待ち), and never drops it", () => {
		const run = world({ mode: "off" });
		expect(run.dispatcher.enqueue([needsActionTask()])).toBe(1);
		expect(run.sent).toHaveLength(0);
		expect(run.dispatcher.queued().map((event) => event.type)).toEqual([
			"task.needs_handling",
		]);
	});

	it("merges a second enqueue of the same subject into the line waiting", () => {
		const run = world({ mode: "off" });
		run.dispatcher.enqueue([needsActionTask()]);
		expect(run.dispatcher.enqueue([needsActionTask()])).toBe(0);
		expect(run.dispatcher.queued()).toHaveLength(1);
	});
});
