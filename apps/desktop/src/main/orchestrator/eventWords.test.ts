import { aWorkspaceId } from "../../model/ids.testKit.js";
import { gateCheck } from "./events.testKit.js";
import { escalationId, taskId, gateId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { charterFor } from "./orchestratorCharter.js";
import { INJECTED_TEXTS } from "../../model/injectedTexts.js";
import {
	answerAbout,
	answerQuote,
	leaderCopyText,
	answeredNext,
	eventLine,
	eventsMessage,
	personMessages,
	workspaceToken,
} from "./eventWords.js";
import { STATE_KINDS, type OrchestratorEvent } from "./events.js";
import {
	needsActionIssue,
	needsActionTask,
	AGENT,
	TASK,
} from "./events.testKit.js";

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

	it("says a state by its type, what a task needs the leader for is a rule kind, never a line", () => {
		expect(
			eventLine(
				{
					type: "agent.untasked",
					agent: AGENT,
					text: "どのタスクにも紐づいていない。…",
					conditions: [],
				},
				now,
			),
		).toBe(
			"[agent.untasked] agent=a1b2c3d4 (API fix) — どのタスクにも紐づいていない。…",
		);
		// Every state is a type of its own.
		expect(Object.keys(STATE_KINDS)).toEqual(["gate.check", "agent.untasked"]);
	});

	it("an answer asks to apply the decision to the other open questions; a request, to fold into a task", () => {
		const [answer] = personMessages({
			type: "person.answered",
			task: TASK,
			escalationId: escalationId(12),
			title: "q",
			agents: [],
			answers: [{ text: "はい" }],
		});
		// The rule to apply it across is the charter's (6), not the message's.
		expect(answer).toBe(
			`!12 「はい」\n${answerAbout(TASK, escalationId(12), "q")}`,
		);
		expect(charterFor("fork", "devhub")).toContain(
			"同じ判断で片づくものは、代理判断待ちならその番で代理回答し",
		);
		const [request] = personMessages({
			type: "person.new_request",
			task: { id: taskId(3), title: "依頼" },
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
						id: gateId(3),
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
			gateCheck(
				[
					{ id: gateId(5), line: "gate=5 「Bob の承認」 by human: Bob — …" },
					{ id: gateId(6), line: "gate=6 「法務の OK」 by human: legal — …" },
				],
				"外のことを待つゲート 2 件は満たされていますか？ …",
			),
			now,
		).split("\n");
		expect(lines).toEqual([
			"[gate.check] — 外のことを待つゲート 2 件は満たされていますか？ …",
			"  gate=5 「Bob の承認」 by human: Bob — …",
			"  gate=6 「法務の OK」 by human: legal — …",
		]);
	});

	it("names ids the way --tell takes them", () => {
		expect(workspaceToken("api", aWorkspaceId("w-1"))).toBe("api");
		expect(workspaceToken("my app", aWorkspaceId("w-1"))).toBe("w-1");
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

describe("an answered escalation, for the main leader", () => {
	it("quotes the master's words exactly as written, an option with other words named first", () => {
		expect(answerQuote(escalationId(12), { text: "B 案にして" })).toBe(
			"!12 「B 案にして」",
		);
		expect(
			answerQuote(escalationId(12), {
				text: "すすめてよい",
				option: "すすめてよい",
			}),
		).toBe("!12 「すすめてよい」");
		expect(
			answerQuote(escalationId(12), {
				text: "ただし金曜に",
				option: "すすめてよい",
			}),
		).toBe("!12 選択肢「すすめてよい」 補足「ただし金曜に」");
	});

	it("is one message: the escalation's part, then the master's words verbatim under their own heading, then what the main leader does with them", () => {
		const text = leaderCopyText(
			escalationId(12),
			"!12 (%3) にマスターが答えました。要約",
			[
				{ text: "B 案にして\n金曜までに" },
				{ text: "ただし金曜に", option: "すすめてよい" },
			],
		);
		expect(text).toBe(
			`!12 (%3) にマスターが答えました。要約\n\n${INJECTED_TEXTS.answered_words.text}\n!12 「B 案にして\n金曜までに」\n!12 選択肢「すすめてよい」 補足「ただし金曜に」\n\n${answeredNext(escalationId(12))}`,
		);
	});

	it("asks the main leader to apply the answer to the other open escalations, with the verbs, and nothing to record: the lesson is the light step's", () => {
		const next = answeredNext(escalationId(12));
		expect(next).toContain("devhub --tell escalation list");
		expect(next).toContain("devhub --tell escalation screen N answer");
		expect(next).toContain("devhub --tell escalation withdraw N");
		expect(next).toContain("!12 のマスターの答えと同じ理由");
		expect(next).not.toContain("基準");
	});
});
