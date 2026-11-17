import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR_EVENTS } from "../../model/orchestratorSettings.js";
import {
	EventDispatcher,
	MAX_DELIVERY_LINES,
	composeDelivery,
	eventLine,
	eventsMessage,
	humanMessages,
	invokedSkill,
	skillPointer,
	merge,
	shortId,
	subjectOf,
	workspaceToken,
	type OrchestratorEvent,
} from "./events.js";

const AGENT = { id: "a1b2c3d4-0000-4000-8000-000000000000", name: "API fix" };
const ORCH = "0rc4e57r-0000";
const ISSUE = {
	repo: "acme/app",
	number: 123,
	title: "API整理",
	url: "https://github.com/acme/app/issues/123",
};

function needsActionIssue(): OrchestratorEvent {
	return {
		type: "needs_action",
		subject: { kind: "issue", item: ISSUE },
		breach: { clause: "no_task" },
	};
}

function needsActionTask(): OrchestratorEvent {
	return {
		type: "needs_action",
		subject: { kind: "task", task: { id: 7, title: "ログイン修正" } },
		ws: "web",
		breach: { clause: "idle" },
	};
}

const TASK = { id: 7, title: "ログイン修正" };

function world(
	options: {
		events?: readonly string[];
		event_prompt?: string;
		init_prompt?: string;
		busy?: boolean;
		interval?: string;
		relevant?: (event: OrchestratorEvent) => boolean;
		standing?: () => readonly OrchestratorEvent[];
		edgeKey?: (event: OrchestratorEvent) => string | undefined;
		reminder?: string;
		orchestrator?: () => string | undefined;
		context?: () => string | undefined;
		mode?: "full" | "saving" | "off";
		/** Offered each delivery first (a fork); true: it took it. */
		forward?: (texts: readonly string[]) => boolean;
	} = {},
) {
	const sent: string[] = [];
	const delivered: OrchestratorEvent[] = [];
	const state = { busy: options.busy ?? false, now: 1_000_000 };
	const timers: { at: number; run: () => void }[] = [];
	const dispatcher = new EventDispatcher({
		orchestrator: options.orchestrator ?? (() => ORCH),
		settings: () => ({
			event_prompt: options.event_prompt ?? "handle: {EVENT}",
			init_prompt: options.init_prompt,
			events: options.events ?? DEFAULT_ORCHESTRATOR_EVENTS,
			delivery_interval: options.interval ?? "5m",
			...(options.reminder === undefined
				? {}
				: { needs_action_reminder: options.reminder }),
		}),
		deliver: (_agent, text) => {
			sent.push(text);
		},
		...(options.edgeKey === undefined ? {} : { edgeKey: options.edgeKey }),
		delivered: (events) => {
			delivered.push(...events);
		},
		busy: () => state.busy,
		...(options.context === undefined
			? {}
			: { context: () => options.context?.() }),
		...(options.mode === undefined ? {} : { mode: options.mode }),
		...(options.forward === undefined
			? {}
			: { forward: (_agent, texts) => options.forward!(texts) }),
		...(options.relevant === undefined ? {} : { relevant: options.relevant }),
		...(options.standing === undefined ? {} : { standing: options.standing }),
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
			"[needs_action] issue=acme/app#123 — no_task",
		);
		expect(eventLine(needsActionTask(), now)).toBe(
			"[needs_action] task=7「ログイン修正」 ws=web — idle",
		);
		expect(
			eventLine(
				{
					type: "needs_action",
					subject: {
						kind: "pr",
						item: { ...ISSUE, number: 9, url: `${ISSUE.url}9` },
					},
					breach: { clause: "no_task" },
				},
				now,
			),
		).toBe("[needs_action] pr=acme/app#9 — no_task");
	});

	it("names an agent with no task by the id --tell takes", () => {
		expect(
			eventLine(
				{
					type: "needs_action",
					subject: { kind: "agent", agent: AGENT },
					ws: "api",
					breach: { clause: "no_task" },
				},
				now,
			),
		).toBe("[needs_action] agent=a1b2c3d4 (API fix) ws=api — no_task");
	});

	it("says which waiting task is runnable now and what freed it, merging two crossings into one", () => {
		const one = {
			type: "task.runnable",
			task: { id: 12, title: "UI" },
			via: ["task=7 完了"],
		} as const;
		expect(eventLine(one, now)).toBe(
			"[task.runnable] task=12「UI」 — 実行できる: task=7 完了。担当を付けて進める (agent new --task 12 / agent resume task=12)",
		);
		const two = { ...one, via: ["gate=3 met (issue-closed acme/web#1)"] };
		expect(eventLine(merge(one, two), now)).toContain(
			"実行できる: task=7 完了、gate=3 met (issue-closed acme/web#1)",
		);
	});

	it("says a stale yes was withdrawn, and an integration planned", () => {
		expect(
			eventLine(
				{
					type: "escalation_withdrawn",
					task: { id: 3, title: "移行" },
					escalationId: 9,
					title: "期限",
					reasons: ["task=3 が変わった (rev 1 → 2)"],
				},
				now,
			),
		).toBe(
			"[escalation_withdrawn] task=3「移行」 esc=9「期限」 — 「はい」が届いたが前提が変わっていたので実行せず取り下げ: task=3 が変わった (rev 1 → 2)",
		);
		expect(
			eventLine(
				{
					type: "task.integration",
					task: { id: 5, title: "統合" },
					between: [{ id: 1 }, { id: 2 }],
					owner: { id: "a1b2c3d4-0000", name: "w" },
					scopes: ["src/x.ts"],
				},
				now,
			),
		).toContain(
			"task=1 と task=2 のマージ衝突を統合するタスクを作りました (範囲: src/x.ts)。担当 agent=a1b2c3d4 に統合の指示を送る",
		);
	});

	it("lists the open tasks under a triage, the stale ones with why", () => {
		expect(
			eventLine(
				{
					type: "triage",
					tasks: [
						{ id: 3, title: "A", status: "in_progress" },
						{
							id: 4,
							title: "B",
							status: "waiting",
							stale: ["PR acme/app#9 はマージ済み"],
							overdue: true,
						},
					],
				},
				now,
			)
				.split("\n")
				.slice(1),
		).toEqual([
			"  task=3「A」 処理中",
			"  task=4「B」 待機 — 古いかも: PR acme/app#9 はマージ済み (前回の triage から: この triage で解決する)",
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
				type: "escalation_answered",
				task: TASK,
				escalationId: 12,
				title: "本番DB",
				agents: [AGENT],
				answers: [{ text, option: "承認する" }],
			}),
		).toEqual([`esc=12 選択肢「承認する」 「${text}」`]);
		expect(
			humanMessages({
				type: "task.human_direct",
				task: TASK,
				agent: AGENT,
				since: "e39",
				messages: [{ text: "月曜の朝に流して" }],
			}),
		).toEqual([
			[
				"task=7 agent=a1b2c3d4 に人が直接送ったメッセージ:",
				"月曜の朝に流して",
				"",
				"整理してください (人の判断です。agent=a1b2c3d4 には届いているので、同じ指示を送り直さない):",
				"- 人の判断として記録する: task edit 7 --memo の「決めたこと」に (エスカレーションへの回答と同じ扱い)、ほかの仕事にも効くなら decisions.md にも",
				"- タスクを指示に合わせる: メモの次にすること、計画 (task after / task gate new / task deadline 7)、方針が変わったなら題名 (task edit 7 --title) とリンク",
				"- 同じタスクのほかのエージェントはいません",
			].join("\n"),
		]);
	});

	it("an answer is the escalation and the words: an option picked is its own text", () => {
		const answer = (answers?: { text: string; option?: string }[]) =>
			humanMessages({
				type: "escalation_answered",
				task: TASK,
				escalationId: 12,
				title: "本番DBマイグレーション承認",
				agents: [AGENT],
				...(answers === undefined ? {} : { answers }),
			});
		expect(answer([{ text: "承認する", option: "承認する" }])).toEqual([
			"esc=12 「承認する」",
		]);
		expect(answer([{ text: "月曜の朝に\n流して" }])).toEqual([
			"esc=12 「月曜の朝に\n流して」",
		]);
		expect(answer()).toEqual([
			"esc=12 に人が回答しました (devhub --tell escalation show 12 で読む)",
		]);
	});

	it("to an agent directly: a burst is one message, in order, then what to tidy up", () => {
		const [message] = humanMessages({
			type: "task.human_direct",
			task: TASK,
			agent: AGENT,
			since: "e39",
			messages: [{ text: "staging だけで" }, { text: "あ、本番は来週" }],
			closed: [
				{ id: 12, title: "本番DB" },
				{ id: 15, title: "staging" },
			],
			others: [{ id: "e5f6a7b8-0000-4000-8000-000000000000", name: "UI" }],
		});
		expect(message!.split("\n")).toEqual([
			"task=7 agent=a1b2c3d4 に人が直接送ったメッセージ (2 通、送った順):",
			"[1]",
			"staging だけで",
			"[2]",
			"あ、本番は来週",
			"",
			"整理してください (人の判断です。agent=a1b2c3d4 には届いているので、同じ指示を送り直さない):",
			"- esc=12, esc=15 は人の直接の会話で閉じた (古くなった前提。人の言葉が回答として残る)。まだ人に決めてもらうことがあれば、それだけで読める新しい escalation new --task 7 で聞き直す",
			"- 人の判断として記録する: task edit 7 --memo の「決めたこと」に (エスカレーションへの回答と同じ扱い)、ほかの仕事にも効くなら decisions.md にも",
			"- タスクを指示に合わせる: メモの次にすること、計画 (task after / task gate new / task deadline 7)、方針が変わったなら題名 (task edit 7 --title) とリンク",
			"- 同じタスクのほかのエージェント (agent=e5f6a7b8 (UI)) の作業がこの指示と食い違うなら、止めるか指示し直す",
		]);
	});

	it("to an agent on no task: it is bound or given a task, keyed on the agent", () => {
		const event = {
			type: "task.human_direct" as const,
			agent: AGENT,
			messages: [{ text: "README を直して" }],
		};
		expect(subjectOf(event)).toBe(`agent ${AGENT.id}`);
		const lines = humanMessages(event)[0]!.split("\n");
		expect(lines.slice(0, 2)).toEqual([
			"agent=a1b2c3d4 に人が直接送ったメッセージ:",
			"README を直して",
		]);
		expect(lines[4]).toContain("どのタスクにも紐づいていません");
		expect(lines[4]).toContain("task bind <タスク> a1b2c3d4");
	});

	it("are sent at once, whatever is pending or busy, and never in the template", () => {
		const { dispatcher, sent, delivered, state } = world({ busy: true });
		dispatcher.dispatch(needsActionIssue());
		state.busy = true;
		dispatcher.dispatch({
			type: "escalation_answered",
			task: TASK,
			escalationId: 3,
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(sent).toEqual(["esc=3 「はい」"]);
		expect(delivered.map((one) => one.type)).toEqual(["escalation_answered"]);
		expect(dispatcher.held()).toHaveLength(1);
	});

	it("go while off, each alone, as in full — a request too; the rest waits for resume", async () => {
		const { dispatcher, sent } = world();
		dispatcher.pause();
		dispatcher.dispatch(needsActionIssue());
		for (const text of ["一つ目", "二つ目"])
			dispatcher.dispatch({
				type: "escalation_answered",
				task: TASK,
				escalationId: 3,
				title: "t",
				agents: [],
				answers: [{ text }],
			});
		dispatcher.dispatch({
			type: "request",
			task: { id: 4, title: "依頼" },
			text: "依頼",
		});
		expect(sent).toEqual([
			"esc=3 「一つ目」",
			"esc=3 「二つ目」",
			expect.stringMatching(/^task=4 人からの依頼 .*\n依頼$/u),
		]);
		await dispatcher.resume();
		expect(sent.slice(3)).toEqual([
			expect.stringContaining("[needs_action] issue=acme/app#123"),
		]);
	});
});

describe("the dispatcher", () => {
	it("delivers a batch at most once per delivery_interval", () => {
		const { dispatcher, sent, advance } = world({ interval: "5m" });
		dispatcher.dispatch({ type: "init" });
		advance(300);
		expect(sent).toHaveLength(1);
		dispatcher.dispatch(needsActionIssue());
		advance(60_000);
		expect(sent).toHaveLength(1);
		advance(240_000);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toContain("[needs_action] issue=acme/app#123");
	});

	it("holds a batch while the orchestrator is in a foreground turn", () => {
		const { dispatcher, sent, state, advance } = world({ busy: true });
		dispatcher.dispatch(needsActionIssue());
		advance(300);
		expect(sent).toEqual([]);
		state.busy = false;
		dispatcher.flush();
		expect(sent).toHaveLength(1);
	});

	it("keeps one line per subject: the latest says how it stands", () => {
		const { dispatcher, sent, state, advance } = world({ busy: true });
		dispatcher.dispatch({
			...needsActionTask(),
			breach: { clause: "no_agent" },
		} as OrchestratorEvent);
		dispatcher.dispatch(needsActionTask());
		state.busy = false;
		advance(300);
		expect(sent).toEqual([
			"handle: [needs_action] task=7「ログイン修正」 ws=web — idle",
		]);
	});

	it("keeps one pending event per timer", () => {
		const { dispatcher, state, advance, sent } = world({ busy: true });
		dispatcher.dispatch({ type: "timer.elapsed", name: "t", interval: "5m" });
		dispatcher.dispatch({ type: "timer.elapsed", name: "t", interval: "5m" });
		state.busy = false;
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
		const { dispatcher, sent, state, advance } = world({ busy: true });
		for (let index = 0; index < MAX_DELIVERY_LINES + 3; index += 1)
			dispatcher.dispatch({
				type: "needs_action",
				subject: {
					kind: "issue",
					item: {
						...ISSUE,
						number: index,
						url: `${ISSUE.url}${String(index)}`,
					},
				},
				breach: { clause: "no_agent" },
			});
		state.busy = false;
		advance(300);
		expect(sent[0]).toContain("…ほか 3 件");
	});

	it("drops events with nobody to tell", () => {
		const dispatcher = new EventDispatcher({
			orchestrator: () => undefined,
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				events: ["*"],
				delivery_interval: "5m",
			}),
			deliver: () => {
				throw new Error("nobody to tell");
			},
		});
		expect(dispatcher.dispatch(needsActionIssue()).fate).toBe("dropped");
	});
});

describe("the standing lines (needs_action)", () => {
	it("says a subject once, when it enters: never again on later batches while it stands", () => {
		const standing = { now: [needsActionIssue()] };
		const { dispatcher, sent, advance } = world({
			interval: "5m",
			standing: () => standing.now,
		});
		// No grace: the first look delivers.
		dispatcher.flush();
		expect(sent).toEqual([
			"handle: [needs_action] issue=acme/app#123 — no_task",
		]);
		// Standing all day as it was told: nothing more (no reminder set).
		for (let hour = 0; hour < 8; hour++) {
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
		).toEqual([["needs_action", "delivered"]]);
	});

	it("says it again when its reason changes, and when it settles and comes back", () => {
		const task = (clause: "idle" | "no_agent"): OrchestratorEvent => ({
			type: "needs_action",
			subject: { kind: "task", task: TASK },
			ws: "web",
			breach: { clause },
		});
		const standing = { now: [task("no_agent")] };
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
			"handle: [needs_action] task=7「ログイン修正」 ws=web — no_agent",
		]);
		flushAfter(600_000);
		expect(sent).toHaveLength(1);
		// The reason changed: a new edge.
		standing.now = [task("idle")];
		flushAfter(600_000);
		expect(sent.at(-1)).toBe(
			"handle: [needs_action] task=7「ログイン修正」 ws=web — idle",
		);
		flushAfter(600_000);
		expect(sent).toHaveLength(2);
		// Resolved (its agent works again), then idle again: a new edge too.
		standing.now = [];
		flushAfter(600_000);
		standing.now = [task("idle")];
		flushAfter(600_000);
		expect(sent).toHaveLength(3);
		expect(sent.at(-1)).toBe(
			"handle: [needs_action] task=7「ログイン修正」 ws=web — idle",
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

	it("reminds once, after needs_action_reminder of standing as it was told, and never more", () => {
		const { dispatcher, sent, advance } = world({
			standing: () => [needsActionIssue()],
			reminder: "6h",
		});
		dispatcher.flush();
		expect(sent).toHaveLength(1);
		advance(6 * 3_600_000 - 1_000);
		expect(sent).toHaveLength(1);
		// Its own timer wakes it: nothing else needs to look.
		advance(1_000);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatch(
			/^handle: \[needs_action\] issue=acme\/app#123 — no_task \(再通知: .* に伝えたまま変わっていません\)$/u,
		);
		for (let hour = 0; hour < 24; hour++) {
			advance(3_600_000);
			dispatcher.flush();
		}
		expect(sent).toHaveLength(2);
	});

	it("does not remind with needs_action_reminder off", () => {
		const { dispatcher, sent, advance } = world({
			standing: () => [needsActionIssue()],
			reminder: "off",
		});
		dispatcher.flush();
		for (let hour = 0; hour < 24; hour++) {
			advance(3_600_000);
			dispatcher.flush();
		}
		expect(sent).toHaveLength(1);
	});

	it("keeps an edge due until it goes: past a busy turn, and past the line cap", () => {
		const many = Array.from(
			{ length: MAX_DELIVERY_LINES + 3 },
			(_, index): OrchestratorEvent => ({
				type: "needs_action",
				subject: {
					kind: "issue",
					item: { ...ISSUE, number: index + 1 },
				},
				breach: { clause: "no_task" },
			}),
		);
		const { dispatcher, sent, state, advance } = world({
			busy: true,
			standing: () => many,
		});
		dispatcher.flush();
		advance(3_600_000);
		expect(sent).toEqual([]);
		state.busy = false;
		dispatcher.flush();
		expect(sent).toHaveLength(1);
		expect(sent[0]!.split("\n")).toHaveLength(MAX_DELIVERY_LINES + 1);
		// The three cut go with the next batch, by its own timer.
		for (let waited = 0; waited < 6 * 60_000; waited += 2_000) advance(2_000);
		expect(sent).toHaveLength(2);
		expect(sent[1]!.split("\n")).toHaveLength(3);
		advance(3_600_000);
		expect(sent).toHaveLength(2);
	});

	it("goes with what is pending, as one message, and waits for a busy orchestrator", () => {
		const { dispatcher, sent, state, advance } = world({
			busy: true,
			standing: () => [needsActionTask()],
		});
		dispatcher.dispatch({ type: "custom.t", text: "t" });
		advance(300);
		expect(sent).toEqual([]);
		state.busy = false;
		dispatcher.flush();
		expect(sent).toEqual([
			"handle: [custom.t] — t\n[needs_action] task=7「ログイン修正」 ws=web — idle",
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

	it("follows the events filter", () => {
		const { dispatcher, sent } = world({
			events: ["*", "!needs_action"],
			standing: () => [needsActionIssue()],
		});
		dispatcher.flush();
		expect(sent).toEqual([]);
	});
});

describe("the message", () => {
	it("renders {EVENT_JSON} only when the template has it, and init_prompt for init", () => {
		const now = 0;
		const events: OrchestratorEvent[] = [{ type: "init" }];
		expect(
			eventsMessage(
				events,
				{ event_prompt: "e {EVENT_JSON}", init_prompt: undefined },
				now,
			),
		).toBe('e [{"type":"init"}]');
		expect(
			eventsMessage(
				events,
				{ event_prompt: "e {EVENT}", init_prompt: "i {EVENT}" },
				now,
			),
		).toMatch(/^i \[init\]/u);
	});
});

describe("the preview", () => {
	const answer = (text: string): OrchestratorEvent => ({
		type: "escalation_answered",
		task: TASK,
		escalationId: 3,
		title: "t",
		agents: [],
		answers: [{ text }],
	});

	it("is exactly what the next delivery sends, and changes nothing", () => {
		const standing: OrchestratorEvent[] = [];
		const { dispatcher, sent, advance } = world({
			standing: () => standing,
			relevant: (event) => event.type !== "task.runnable",
		});
		dispatcher.dispatch({ type: "init" });
		advance(300);
		sent.length = 0;
		// A task that stops after the init: a new edge.
		standing.push(needsActionTask());
		dispatcher.dispatch({ type: "custom.t", text: "t" });
		dispatcher.dispatch({
			type: "task.runnable",
			task: { id: 4 },
			via: ["task=1 完了"],
		});
		const log = dispatcher.recent(200).map((entry) => ({ ...entry }));
		const held = dispatcher.held();
		const preview = dispatcher.preview();
		// Nothing marked, logged or dropped by looking.
		expect(dispatcher.recent(200)).toEqual(log);
		expect(dispatcher.held()).toEqual(held);
		expect(dispatcher.preview()).toEqual(preview);
		expect(preview.human).toEqual([]);
		expect(preview.batch).toBe(
			"handle: [custom.t] — t\n[needs_action] task=7「ログイン修正」 ws=web — idle",
		);
		// The interval since the init delivery holds it till then.
		expect(preview.when).toEqual({ kind: "at", at: 1_000_300 + 300_000 });
		advance(300_000);
		expect(sent).toEqual([preview.batch]);
		// Told: the standing line is not on the next one.
		expect(dispatcher.preview().batch).toBeUndefined();
	});

	it("says nothing to send, and no time, when nothing would go", () => {
		const { dispatcher } = world();
		expect(dispatcher.preview()).toEqual({ human: [], events: [], more: 0 });
	});

	it("while paused: the person's acts went already; the batch waits, as resume sends it", () => {
		const { dispatcher, sent } = world({
			standing: () => [needsActionIssue()],
		});
		dispatcher.pause();
		dispatcher.dispatch(answer("一つ目"));
		dispatcher.dispatch({
			type: "request",
			task: { id: 1, title: "依頼" },
			text: "一つ目",
		});
		expect(sent).toEqual([
			"esc=3 「一つ目」",
			expect.stringMatching(/^task=1 人からの依頼 .*\n一つ目$/u),
		]);
		sent.length = 0;
		dispatcher.dispatch({ type: "custom.x", text: "y" });
		const preview = dispatcher.preview();
		expect(preview.when).toEqual({ kind: "paused" });
		expect(preview.human).toEqual([]);
		expect(sent).toEqual([]);
		dispatcher.resume();
		expect(sent).toEqual([preview.batch]);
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
		expect(sent).toEqual(["esc=3 「一つ目」", "esc=3 「二つ目」"]);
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
		expect(plan.batch?.split("\n").at(-1)).toMatch(/ほか 2 件/u);
	});
});

describe("a skill the template invokes", () => {
	const POINTER = skillPointer("make-progress");
	function skilled(
		init_prompt?: string,
		options: {
			mode?: "full" | "saving";
			forward?: (texts: readonly string[]) => boolean;
		} = {},
	) {
		const context = { key: "s1:0" as string | undefined };
		const one = world({
			event_prompt: "/make-progress {EVENT}",
			...(init_prompt === undefined ? {} : { init_prompt }),
			interval: "10s",
			context: () => context.key,
			mode: options.mode ?? "saving",
			...(options.forward === undefined ? {} : { forward: options.forward }),
		});
		/** One batch, past the interval and the pickup wait. */
		const batch = (text: string) => {
			one.dispatcher.dispatch({ type: "custom.t", text });
			for (let waited = 0; waited < 62_000; waited += 2_000) one.advance(2_000);
			return one.sent.at(-1);
		};
		return { ...one, context, batch };
	}

	it("is named by the template's first word", () => {
		expect(invokedSkill("/make-progress {EVENT}")).toBe("make-progress");
		expect(invokedSkill("  $make-progress\n{EVENT}")).toBe("make-progress");
		expect(invokedSkill("handle: {EVENT}")).toBeUndefined();
		expect(invokedSkill("/{EVENT}")).toBeUndefined();
	});

	it("goes in full with every delivery in full, whatever the context", () => {
		const { dispatcher, sent, advance, batch } = skilled(undefined, {
			mode: "full",
		});
		dispatcher.dispatch({ type: "init" });
		advance(300);
		expect(sent[0]).toMatch(/^\/make-progress \[init\]/u);
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		expect(batch("b")).toBe("/make-progress [custom.t] — b");
		expect(dispatcher.preview().batch).toBeUndefined();
	});

	it("follows the mode it is in now, when the mode changes mid-context", () => {
		const { dispatcher, batch } = skilled(undefined, { mode: "full" });
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		// Invoked in full in this context: saving points to it.
		dispatcher.setMode("saving");
		expect(batch("b")).toBe(`${POINTER}\n[custom.t] — b`);
		dispatcher.setMode("full");
		expect(batch("c")).toBe("/make-progress [custom.t] — c");
		dispatcher.setMode("saving");
		expect(batch("d")).toBe(`${POINTER}\n[custom.t] — d`);
	});

	it("goes by saving's rule for what goes while off", () => {
		const { dispatcher, sent, batch } = skilled();
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		dispatcher.setMode("off");
		dispatcher.dispatch({
			type: "task.obsolete",
			task: { id: 7, title: "移行" },
			reasons: [{ kind: "issue_closed", ref: "acme/app#7" }],
			allDone: true,
		});
		expect(sent.at(-1)).toMatch(/^\(DevHub: \/make-progress /u);
		expect(sent.at(-1)).toContain("[task.obsolete]");
	});

	it("gives a fork the same first message: in full the skill, in saving the router's context decides", () => {
		const forked: string[] = [];
		const fork = (texts: readonly string[]) => {
			forked.push(...texts);
			return true;
		};
		const full = skilled(undefined, { mode: "full", forward: fork });
		full.dispatcher.dispatch({ type: "init" });
		full.advance(300);
		full.batch("a");
		full.batch("b");
		expect(forked).toEqual([
			expect.stringMatching(/^\/make-progress \[init\]/u),
			"/make-progress [custom.t] — a",
			"/make-progress [custom.t] — b",
		]);
		forked.length = 0;
		// Saving: the fork resumes the router's context. The skill is in it
		// once the router itself was sent an invocation; a fork's own
		// invocation is the fork's, never the router's.
		const routed = { now: false };
		const saving = skilled(undefined, {
			forward: (texts) => !routed.now && fork(texts),
		});
		saving.batch("a");
		saving.batch("b");
		expect(forked).toEqual([
			"/make-progress [custom.t] — a",
			"/make-progress [custom.t] — b",
		]);
		routed.now = true;
		expect(saving.batch("c")).toBe("/make-progress [custom.t] — c");
		routed.now = false;
		saving.batch("d");
		expect(forked.at(-1)).toBe(`${POINTER}\n[custom.t] — d`);
		saving.context.key = "s1:1";
		saving.batch("e");
		expect(forked.at(-1)).toBe("/make-progress [custom.t] — e");
	});

	it("goes in full once per context in saving: at start, then a pointer with the lines", () => {
		const { dispatcher, sent, advance, batch } = skilled();
		dispatcher.dispatch({ type: "init" });
		advance(300);
		expect(sent[0]).toMatch(/^\/make-progress \[init\]/u);
		expect(batch("a")).toBe(`${POINTER}\n[custom.t] — a`);
		expect(batch("b")).toBe(`${POINTER}\n[custom.t] — b`);
	});

	it("goes in full again on the first batch after a compaction, and once only", () => {
		const { context, batch } = skilled();
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		expect(batch("b")).toBe(`${POINTER}\n[custom.t] — b`);
		context.key = "s1:1";
		expect(batch("c")).toBe("/make-progress [custom.t] — c");
		expect(batch("d")).toBe(`${POINTER}\n[custom.t] — d`);
	});

	it("is not used up by a /compact that runs between batches", () => {
		// The key moves when the /compact starts (`contextKey`) and holds once
		// its compaction is written: one full batch, the first one after it.
		const { context, batch } = skilled();
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		context.key = "s1:1"; // the /compact is running
		expect(batch("b")).toBe("/make-progress [custom.t] — b");
		// written, ended: still s1:1
		expect(batch("c")).toBe(`${POINTER}\n[custom.t] — c`);
	});

	it("goes in full in another session, and with every init", () => {
		const { dispatcher, sent, advance, context, batch } = skilled();
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		context.key = "s2:0";
		expect(batch("b")).toBe("/make-progress [custom.t] — b");
		dispatcher.dispatch({ type: "init" });
		for (let waited = 0; waited < 62_000; waited += 2_000) advance(2_000);
		expect(sent.at(-1)).toMatch(/^\/make-progress \[init\]/u);
	});

	it("tells init_prompt's skill and event_prompt's apart", () => {
		const { dispatcher, sent, advance, batch } = skilled(
			"/start-orchestrating {EVENT}",
		);
		dispatcher.dispatch({ type: "init" });
		advance(300);
		expect(sent[0]).toMatch(/^\/start-orchestrating /u);
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		expect(batch("b")).toBe(`${POINTER}\n[custom.t] — b`);
	});

	it("goes in full every time where the context cannot be read", () => {
		const { context, batch } = skilled();
		context.key = undefined;
		expect(batch("a")).toBe("/make-progress [custom.t] — a");
		expect(batch("b")).toBe("/make-progress [custom.t] — b");
	});

	it("is a fresh start for a new dispatcher (a restart of DevHub)", () => {
		const first = skilled();
		expect(first.batch("a")).toBe("/make-progress [custom.t] — a");
		expect(first.batch("b")).toBe(`${POINTER}\n[custom.t] — b`);
		const again = skilled();
		expect(again.batch("c")).toBe("/make-progress [custom.t] — c");
	});

	it("is previewed as it would go", () => {
		const { dispatcher, batch } = skilled();
		batch("a");
		dispatcher.dispatch({ type: "custom.t", text: "b" });
		expect(dispatcher.preview().batch).toBe(`${POINTER}\n[custom.t] — b`);
	});

	it("leaves a template that invokes nothing as it was", () => {
		const { dispatcher, sent, advance } = world({
			interval: "10s",
			context: () => "s1:0",
		});
		dispatcher.dispatch({ type: "custom.t", text: "a" });
		advance(300);
		dispatcher.dispatch({ type: "custom.t", text: "b" });
		for (let waited = 0; waited < 62_000; waited += 2_000) advance(2_000);
		expect(sent).toEqual(["handle: [custom.t] — a", "handle: [custom.t] — b"]);
	});
});

describe("turning events on", () => {
	it("delivers at once, past the interval and a busy orchestrator, and the interval counts from there", () => {
		const { dispatcher, sent, state, advance } = world({ interval: "5m" });
		dispatcher.dispatch({ type: "init" });
		advance(300);
		expect(sent).toHaveLength(1);
		dispatcher.pause();
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		advance(10_000);
		state.busy = true;
		expect(dispatcher.resume()).toBe(1);
		expect(sent).toEqual([expect.any(String), "handle: [custom.a] — a"]);
		state.busy = false;
		dispatcher.dispatch({ type: "custom.b", text: "b" });
		advance(299_000);
		expect(sent).toHaveLength(2);
		advance(1_000);
		expect(sent.at(-1)).toBe("handle: [custom.b] — b");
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
			"handle: [needs_action] task=7「ログイン修正」 ws=web — idle",
		]);
	});

	it("off sends nothing", () => {
		const { dispatcher, sent } = world({
			standing: () => [needsActionIssue()],
		});
		dispatcher.dispatch({ type: "custom.a", text: "a" });
		dispatcher.flush();
		sent.length = 0;
		dispatcher.dispatch({ type: "custom.b", text: "b" });
		dispatcher.pause();
		dispatcher.flush();
		expect(sent).toEqual([]);
	});
});

describe("an agent the person hands over, or takes back", () => {
	const handed: OrchestratorEvent = {
		type: "agent_managed",
		agent: AGENT,
		ws: "web",
		branch: "fix/login",
		status: "idle",
		request: "ログインの 500 を直して",
	};
	const taken: OrchestratorEvent = {
		type: "agent_unmanaged",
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
				`人がエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/${AGENT.id}`,
				"状態: idle。人からの最後の依頼:「ログインの 500 を直して」。どのタスクにも紐づいていません。",
				"引き取ってください: 中身を devhub --tell agent read a1b2c3d4 で確かめ、合う開いたタスクがあれば devhub --tell task bind <タスク> a1b2c3d4、なければ devhub --tell task new --title … で作って task bind a1b2c3d4 し、次の一手を決める。",
			].join("\n"),
		);
		const [bound] = humanMessages({ ...handed, task: TASK } as never);
		expect(bound).toContain("task=7「ログイン修正」 に紐づいています");
		expect(bound).toContain("そのタスクのまま進めるか");
	});

	it("tells it to let go of one taken back: not to resume it, and to unbind its task", () => {
		const [text] = humanMessages(taken as never);
		expect(text).toContain(
			"人がエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理から外しました。人が自分で進めます。",
		);
		expect(text).toContain(`devhub:agent/${AGENT.id}`);
		expect(text).toContain("再開もしないでください");
		expect(text).toContain("devhub --tell task unbind 7 a1b2c3d4");
		expect(eventLine(taken, 0)).toBe(
			"[agent_unmanaged] agent=a1b2c3d4 (API fix) ws=web task=7「ログイン修正」 — 人が管理から外しました",
		);
	});

	it("goes at once as its own message, in full and in saving, never in a batch", () => {
		const { dispatcher, sent } = world({ busy: true });
		dispatcher.dispatch(handed);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toContain("handle:");
		dispatcher.setMode("saving");
		dispatcher.dispatch(taken);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toContain("管理から外しました");
	});

	it("while off: both go at once, as in full (what the person did)", () => {
		const { dispatcher, sent } = world({ busy: true });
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
			relevant: (event) => event.type !== "agent_unmanaged" || !managed,
		});
		const entry = dispatcher.dispatch(taken);
		managed = true;
		running.id = ORCH;
		dispatcher.flush();
		expect(sent).toEqual([]);
		expect(entry.fate).toBe("dropped-stale");
	});
});
