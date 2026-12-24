/**
 * The Codex adapter against hand-written app-server output.
 *
 * The fixtures in `./fixtures/` are written from the vendored protocol types,
 * not captured from a running app-server (see their README). The harness below
 * drives the adapter the way the conversation will: every line it writes —
 * the opening, an encoded command, a reply — goes back through `sent` once
 * written, and every event is folded with the one fold.
 */

import { describe, expect, it } from "vitest";
import { appServerArgs } from "./argv.js";
import {
	CWD,
	fixture,
	Harness,
	MAIN,
	OPTIONS,
	outline,
	played,
	ready,
} from "./adapter.testKit.js";
import type { WorkspaceWrite } from "./modes.js";
import { BARE_INSTRUCTIONS } from "../bare.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { applyEvent } from "../../../../model/transcriptFold.js";
import { conversationStatus } from "../../../../model/conversationReadings.js";
import {
	entryId,
	type PendingRequest,
} from "../../../../model/conversation.js";

describe("the app-server argv", () => {
	it("puts the profile's arguments before the subcommand", () => {
		expect(appServerArgs(["-c", "model=o3"])).toEqual([
			"-c",
			"model=o3",
			"app-server",
		]);
	});
});

describe("the handshake", () => {
	it("initializes, reads the account, starts a thread in the Workspace, and lists models and skills", () => {
		const harness = new Harness();
		const [initialize, account, start, started, models, skills] = fixture(
			"handshake.handwritten.ndjson",
		);

		harness.start();
		expect(harness.writesSince(0)).toEqual([
			{
				id: 0,
				method: "initialize",
				params: {
					clientInfo: { name: "devhub", title: "DevHub", version: "0.1.0" },
					capabilities: { experimentalApi: false, requestAttestation: false },
				},
			},
		]);

		harness.receive(initialize!);
		expect(harness.writesSince(1)).toEqual([
			{ method: "initialized" },
			{ id: 1, method: "account/read", params: {} },
		]);

		harness.receive(account!);
		expect(harness.writesSince(3)).toEqual([
			{ id: 2, method: "thread/start", params: { cwd: CWD } },
		]);
		expect(harness.transcript.state).toEqual({ phase: "connecting" });

		harness.receive(start!);
		expect(harness.writesSince(4)).toEqual([
			{ id: 3, method: "model/list", params: { includeHidden: true } },
			{ id: 4, method: "skills/list", params: { cwds: [CWD] } },
		]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(conversationStatus(harness.transcript)).toBe("idle");

		harness.receive(started!);
		expect(harness.events.at(-1)?.type).not.toBe("entry");
		harness.receive(models!);
		const { session } = harness.transcript;
		expect(session.agentVersion).toBe("0.156.1");
		expect(session.sessionId).toBe(MAIN);
		expect(session.cwd).toBe(CWD);
		expect(session.model).toEqual({
			current: "gpt-5.5-codex",
			choices: [
				// Codex's own default, which the Make default picker marks.
				{
					id: "gpt-5.5-codex",
					label: "gpt-5.5-codex",
					detail: "GPT-5.5 Codex",
					builtInDefault: true,
				},
				{ id: "gpt-5.5-mini", label: "gpt-5.5-mini", detail: "GPT-5.5 mini" },
			],
		});
		expect(session.effort).toEqual({
			current: "medium",
			choices: ["low", "medium", "high"].map((effort) => ({
				id: effort,
				label: effort,
				// The model's own default effort.
				...(effort === "medium" ? { builtInDefault: true } : {}),
			})),
		});
		// DevHub presents the server's workspace-write default as Auto.
		expect(session.mode.current).toBe("auto");
		expect(session.mode.choices.map((choice) => choice.id)).toEqual([
			"read-only",
			"auto",
			"full-access",
		]);
		expect(harness.transcript.entries).toEqual([]);

		// The enabled skills, offered after `$` beside the commands after `/`.
		expect(
			session.commands.map((command) => `${command.trigger}${command.name}`),
		).toEqual([
			"/model",
			"/effort",
			"/approvals",
			"/resume",
			"/restart",
			"/mcp",
			"/goal",
		]);
		harness.receive(skills!);
		expect(
			harness.transcript.session.commands.filter(
				(command) => command.trigger === "$",
			),
		).toEqual([
			{
				trigger: "$",
				name: "release-notes",
				description: "Write release notes",
				argumentHint: undefined,
				route: "message",
			},
			{
				trigger: "$",
				name: "skill-creator",
				description: "Create a skill",
				argumentHint: undefined,
				route: "message",
			},
		]);
	});

	it("says it could not list the skills, and offers none", () => {
		const harness = new Harness();
		harness.start();
		const lines = fixture("handshake.handwritten.ndjson");
		for (const line of lines.slice(0, 5)) harness.receive(line);
		harness.receive({ id: 4, error: { code: -32603, message: "no skills" } });
		expect(
			harness.transcript.session.commands.some(
				(command) => command.trigger === "$",
			),
		).toBe(false);
		expect(
			harness.transcript.entries.flatMap((entry) =>
				entry.kind === "notice" ? [[entry.level, entry.text]] : [],
			),
		).toEqual([["warning", NOTICE_WORDS.skillsUnlisted("Codex", "").text]]);
	});

	it("stops at a signed-out account and says to sign in, without starting a thread", () => {
		const harness = new Harness();
		harness.start();
		harness.receive(fixture("handshake.handwritten.ndjson")[0]!);
		harness.receive({
			id: 1,
			result: { account: null, requiresOpenaiAuth: true },
		});

		expect(harness.transcript.state).toEqual({
			phase: "broken",
			failure: {
				code: "not_signed_in",
				detail: expect.stringContaining("codex login") as string,
			},
		});
		expect(
			harness.written.map((line) => JSON.parse(line).method),
		).not.toContain("thread/start");
	});

	it("goes on to the thread when the account cannot be read, and says so", () => {
		const harness = new Harness();
		harness.start();
		harness.receive(fixture("handshake.handwritten.ndjson")[0]!);
		harness.receive({
			id: 1,
			error: { code: -32603, message: "keyring locked" },
		});

		expect(harness.lastWrite()).toMatchObject({ method: "thread/start" });
		expect(outline(harness.transcript)).toEqual([
			`notice(warning): ${NOTICE_WORDS.accountUnread("Codex", "").text} ❝keyring locked❞ ⟦codex 0.156.1 could not read the account: keyring locked⟧`,
		]);
	});

	it("is refused when app-server will not initialize or open the thread", () => {
		for (const failing of [0, 2]) {
			const harness = new Harness();
			harness.start();
			const lines = fixture("handshake.handwritten.ndjson");
			for (const line of lines.slice(0, failing)) harness.receive(line);
			harness.receive({
				id: failing,
				error: { code: -32600, message: "unsupported cwd" },
			});
			expect(harness.transcript.state).toEqual({
				phase: "broken",
				failure: {
					code: "refused",
					detail: `${failing === 0 ? "initialize" : "thread/start"} failed: unsupported cwd (-32600)`,
				},
			});
		}
	});

	it("resumes a thread it is given, and draws the turns that come back with it", () => {
		const harness = new Harness({ ...OPTIONS, resumeThreadId: MAIN });
		harness.start();
		const [initialize, account, start] = fixture(
			"handshake.handwritten.ndjson",
		);
		harness.receive(initialize!);
		harness.receive(account!);
		expect(harness.lastWrite()).toEqual({
			id: 2,
			method: "thread/resume",
			params: { threadId: MAIN, cwd: CWD },
		});

		const opened = JSON.parse(start!) as {
			result: { thread: { turns: unknown[] } };
		};
		opened.result.thread.turns = [
			{
				id: "old-turn",
				items: [
					{
						type: "userMessage",
						id: "old-user",
						clientId: null,
						content: [{ type: "text", text: "earlier", text_elements: [] }],
					},
					{
						type: "agentMessage",
						id: "old-say",
						text: "done",
						phase: null,
						memoryCitation: null,
						delivery: null,
						questions: null,
					},
				],
				itemsView: "full",
				status: "completed",
				error: null,
				startedAt: null,
				completedAt: null,
				durationMs: 10,
			},
		];
		harness.receive(opened);
		expect(outline(harness.transcript)).toEqual([
			"user(person): earlier",
			"assistant: done",
			"turn-end completed 10ms",
		]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});
});

describe("a turn", () => {
	it("sends each skill the words mention after $ as that skill, beside the words", () => {
		const harness = ready();
		const text =
			"Use $release-notes, then $skill-creator. Not $old-habit or $nothing, nor a$release-notes.";
		harness.command({ kind: "send", images: [], text, origin: "person" });
		expect(harness.lastWrite()).toMatchObject({
			id: 5,
			method: "turn/start",
			params: {
				input: [
					{ type: "text", text, text_elements: [] },
					{
						type: "skill",
						name: "release-notes",
						path: "/home/testuser/project/.codex/skills/release-notes/SKILL.md",
					},
					{
						type: "skill",
						name: "skill-creator",
						path: "/home/testuser/.codex/skills/.system/skill-creator/SKILL.md",
					},
				],
			},
		});
		// The message comes back with its skills, and is drawn as its words.
		harness.receive({
			method: "item/started",
			params: {
				threadId: MAIN,
				turnId: "turn-1",
				startedAtMs: 1790000000000,
				item: {
					type: "userMessage",
					id: "item-user",
					clientId: "devhub-person-0",
					content: [
						{ type: "text", text, text_elements: [] },
						{
							type: "skill",
							name: "release-notes",
							path: "/home/testuser/project/.codex/skills/release-notes/SKILL.md",
						},
					],
				},
			},
		});
		expect(harness.transcript.sending).toEqual([]);
		expect(outline(harness.transcript)).toEqual([`user(person): ${text}`]);
	});

	it("runs a whole turn with two approvals into one transcript", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			images: [],
			text: "Run pwd, then fix the README title.",
			origin: "person",
		});
		expect(harness.lastWrite()).toEqual({
			id: 5,
			method: "turn/start",
			params: {
				threadId: MAIN,
				approvalsReviewer: "auto_review",
				input: [
					{
						type: "text",
						text: "Run pwd, then fix the README title.",
						text_elements: [],
					},
				],
				clientUserMessageId: "devhub-person-0",
			},
		});

		const statuses: string[] = [];
		for (const line of fixture("turn.handwritten.ndjson")) {
			const step = harness.receive(line);
			statuses.push(conversationStatus(harness.transcript));
			const opened = step.events.find(
				(event) => event.type === "request-opened",
			);
			if (opened?.type !== "request-opened") continue;
			if (opened.request.subject.kind === "command") {
				expect(opened.request).toMatchObject({
					entry: entryId(`${MAIN}/item-pwd`),
					subject: {
						kind: "command",
						command: "pwd",
						cwd: CWD,
						reason: "Needs to read the working directory",
					},
				} satisfies Partial<PendingRequest>);
				expect(opened.request.choices.map((choice) => choice.label)).toEqual([
					"今回だけ許可",
					"このセッションで許可",
					"`pwd` をいつも許可",
					"拒否",
					"拒否してターンを停止",
				]);
				harness.command({
					kind: "answer",
					request: opened.request.id,
					answer: { kind: "choice", choiceId: "accept", text: undefined },
				});
				expect(harness.lastWrite()).toEqual({
					id: 0,
					result: { decision: "accept" },
				});
			} else {
				expect(opened.request.subject).toEqual({
					kind: "file-change",
					files: [
						{
							path: "README.md",
							unifiedDiff: "@@ -1 +1 @@\n-# Projet\n+# Project\n",
						},
					],
				});
				harness.command({
					kind: "answer",
					request: opened.request.id,
					answer: {
						kind: "choice",
						choiceId: "acceptForSession",
						text: undefined,
					},
				});
				expect(harness.lastWrite()).toEqual({
					id: 1,
					result: { decision: "acceptForSession" },
				});
			}
		}

		expect(outline(harness.transcript)).toMatchInlineSnapshot(`
      [
        "user(person): Run pwd, then fix the README title.",
        "assistant: [thinking] **Checking** where I am",
        "assistant: I'll run \`pwd\` first.",
        "tool commandExecution "pwd" succeeded -> "/home/testuser/project\\n"",
        "tool fileChange "Edit: README.md" succeeded -> README.md",
        "assistant: [plan] Run pwd=completed, Fix the README title=in_progress",
        "assistant: Fixed the title.",
        "turn-end completed 4200ms",
      ]
    `);
		expect(harness.transcript.requests).toEqual([]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		// working → waiting (approval) → working → … → idle. Working from the
		// first answer on: the message is written and not taken yet, which is
		// the turn it starts, not an Agent at its prompt.
		expect(statuses[0]).toBe("working");
		expect(statuses).toContain("waiting");
		expect(statuses.at(-2)).toBe("working");
		expect(statuses.at(-1)).toBe("idle");

		expect(harness.transcript.usage).toEqual({
			inputTokens: 1200,
			outputTokens: 300,
			cachedInputTokens: 800,
			contextTokens: 900,
			contextWindow: 272000,
			costUsd: undefined,
			rateLimits: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 42,
					resetsAt: (1790000000 + 3600) * 1000,
				},
			],
		});
		const end = harness.transcript.entries.at(-1)!;
		expect(end).toMatchObject({
			kind: "turn-end",
			usage: { inputTokens: 1200, outputTokens: 300, cachedInputTokens: 800 },
		});
	});

	it("streams deltas into the entries they belong to", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		const lines = fixture("turn.handwritten.ndjson");
		// Up to and including the second agentMessage delta.
		for (const line of lines.slice(0, 12)) harness.receive(line);
		expect(harness.entry(`${MAIN}/item-say`)).toEqual({
			kind: "assistant",
			id: `${MAIN}/item-say`,
			parent: null,
			blocks: [{ kind: "text", markdown: "I'll run `pwd` first." }],
			streaming: true,
		});
		expect(harness.entry(`${MAIN}/item-think`)).toMatchObject({
			blocks: [{ kind: "thinking", text: "**Checking** where I am" }],
			streaming: false,
		});
	});

	it("offers an execpolicy amendment as an 'always' choice and spells it back", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		const lines = fixture("turn.handwritten.ndjson");
		let request: PendingRequest | undefined;
		for (const line of lines.slice(0, 15)) {
			for (const event of harness.receive(line).events) {
				if (event.type === "request-opened") request = event.request;
			}
		}
		expect(conversationStatus(harness.transcript)).toBe("waiting");
		harness.command({
			kind: "answer",
			request: request!.id,
			answer: { kind: "choice", choiceId: "execpolicy", text: undefined },
		});
		expect(harness.lastWrite()).toEqual({
			id: 0,
			result: {
				decision: {
					acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"] },
				},
			},
		});
		// Answered, but open until the server says it is resolved.
		expect(harness.transcript.requests).toHaveLength(1);
		expect(() =>
			harness.command({
				kind: "answer",
				request: request!.id,
				answer: { kind: "choice", choiceId: "accept", text: undefined },
			}),
		).toThrow(/already answered/);
		harness.receive(lines[15]!);
		expect(harness.transcript.requests).toEqual([]);
		expect(() =>
			harness.command({
				kind: "answer",
				request: request!.id,
				answer: { kind: "choice", choiceId: "accept", text: undefined },
			}),
		).toThrow(/not open/);
	});

	it("steers a running turn instead of starting another", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		const lines = fixture("turn.handwritten.ndjson");
		for (const line of lines.slice(0, 4)) harness.receive(line);
		harness.command({
			kind: "send",
			images: [],
			text: "also check git",
			origin: "injection",
		});
		expect(harness.lastWrite()).toEqual({
			id: 6,
			method: "turn/steer",
			params: {
				threadId: MAIN,
				input: [{ type: "text", text: "also check git", text_elements: [] }],
				clientUserMessageId: "devhub-injection-1",
				expectedTurnId: "turn-1",
			},
		});
		harness.receive({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: "turn-1",
				completedAtMs: 0,
				item: {
					type: "userMessage",
					id: "item-steer",
					clientId: "devhub-injection-1",
					content: [
						{ type: "text", text: "also check git", text_elements: [] },
					],
				},
			},
		});
		expect(harness.entry(`${MAIN}/item-steer`)).toMatchObject({
			kind: "user",
			origin: "injection",
			// Taken into turn-1, which its first message starts: no place to cut.
			rewindable: false,
		});
	});

	it("interrupts the running turn, and interrupting nothing sends nothing", () => {
		const harness = ready();
		const before = harness.written.length;
		harness.command({ kind: "interrupt" });
		expect(harness.written).toHaveLength(before);

		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		const lines = fixture("turn.handwritten.ndjson");
		// Up to and including the command's approval request.
		for (const line of lines.slice(0, 15)) harness.receive(line);
		harness.command({ kind: "interrupt" });
		expect(harness.lastWrite()).toEqual({
			id: 6,
			method: "turn/interrupt",
			params: { threadId: MAIN, turnId: "turn-1" },
		});
		// Asked of it from the write until the turn has ended.
		expect(harness.transcript.asked).toEqual([{ control: "stop" }]);
		harness.receive({ id: 6, result: {} });
		expect(harness.transcript.asked).toEqual([{ control: "stop" }]);
		harness.receive({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: {
					id: "turn-1",
					items: [],
					itemsView: "notLoaded",
					status: "interrupted",
					error: null,
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		// The command that never finished is interrupted with the turn.
		expect(harness.entry(`${MAIN}/item-pwd`)).toMatchObject({
			status: "interrupted",
		});
		expect(harness.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "interrupted",
		});
		// Codex aborts what the turn asked with the turn: the approval closes.
		expect(harness.transcript.requests).toEqual([]);
		expect(harness.transcript.asked).toEqual([]);
		expect(conversationStatus(harness.transcript)).toBe("idle");
	});

	it("asks to stop no more once app-server refuses, and says so in the conversation", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		for (const line of fixture("turn.handwritten.ndjson").slice(0, 15))
			harness.receive(line);
		harness.command({ kind: "interrupt" });
		harness.receive({ id: 6, error: { code: -32600, message: "not now" } });
		expect(harness.transcript.asked).toEqual([]);
		expect(harness.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			text: NOTICE_WORDS.interruptRefused("Codex", "").text,
		});
	});

	it("carries chosen settings into the next turn/start", () => {
		const harness = ready();
		const before = harness.written.length;
		harness.configure("model", "gpt-5.5-mini");
		// Choosing writes nothing (Codex takes settings per turn), and the
		// choice shows at once.
		expect(harness.written).toHaveLength(before);
		expect(harness.transcript.session.model.current).toBe("gpt-5.5-mini");
		// A model chosen here runs at its own default effort until one is.
		expect(harness.transcript.session.effort).toEqual({
			current: "low",
			choices: [{ id: "low", label: "low", builtInDefault: true }],
		});
		harness.configure("effort", "low");
		harness.configure("mode", "read-only");
		expect(() => harness.configure("effort", "extreme")).toThrow(
			/not a effort/,
		);
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: {
				model: "gpt-5.5-mini",
				effort: "low",
				approvalPolicy: "on-request",
				approvalsReviewer: "user",
				sandboxPolicy: { type: "readOnly", networkAccess: false },
			},
		});
	});

	it("routes approvals to Codex's automatic reviewer when Auto is selected", () => {
		const harness = ready();
		harness.configure("mode", "read-only");
		harness.configure("mode", "auto");
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: {
				approvalPolicy: "on-request",
				approvalsReviewer: "auto_review",
				sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
			},
		});
	});

	it("keeps what the person's configuration gives a workspace-write sandbox when Auto is selected", () => {
		const auto = (sandbox: object, workspace?: WorkspaceWrite) => {
			const harness = new Harness({ ...OPTIONS, workspace: () => workspace });
			harness.start();
			for (const line of fixture("handshake.handwritten.ndjson")) {
				const said = JSON.parse(line) as { id?: number; result?: object };
				harness.receive(
					said.id === 2
						? { ...said, result: { ...said.result, sandbox } }
						: said,
				);
			}
			harness.configure("mode", "read-only");
			harness.configure("mode", "auto");
			const { choices } = harness.transcript.session.mode;
			harness.command({
				kind: "send",
				text: "go",
				images: [],
				origin: "person",
			});
			const { params } = harness.lastWrite() as {
				params: { sandboxPolicy: unknown };
			};
			return {
				policy: params.sandboxPolicy,
				said: choices.flatMap(({ id, detail }) =>
					detail === undefined ? [] : [`${id}: ${detail}`],
				),
			};
		};
		const own = {
			type: "workspaceWrite",
			writableRoots: ["/srv/shared"],
			networkAccess: true,
			excludeTmpdirEnvVar: false,
			excludeSlashTmp: true,
		};
		// The thread opened on it says it; one opened on another does not, and
		// has what was read as Codex was started.
		expect(auto(own)).toEqual({ policy: own, said: [] });
		const readOnly = { type: "readOnly", networkAccess: false };
		expect(
			auto(readOnly, {
				roots: ["/srv/shared"],
				network: true,
				withoutTmpdir: false,
				withoutSlashTmp: true,
			}),
		).toEqual({ policy: own, said: [] });
		// Neither: the turn runs without, and the choice says so.
		expect(auto(readOnly)).toEqual({
			policy: {
				type: "workspaceWrite",
				writableRoots: [],
				networkAccess: false,
				excludeTmpdirEnvVar: false,
				excludeSlashTmp: false,
			},
			said: [expect.stringMatching(/^auto: .*使われません/u)],
		});
	});

	it("puts an Auto turn on DevHub's profile, on the server it was greeted for alone", () => {
		const harness = ready({ ...OPTIONS, profiles: () => true });
		expect(harness.writesSince(0)[0]).toMatchObject({
			method: "initialize",
			params: { capabilities: { experimentalApi: true } },
		});
		const send = () => {
			harness.command({
				kind: "send",
				text: "go",
				images: [],
				origin: "person",
			});
			return (harness.lastWrite() as { params: Record<string, unknown> })
				.params;
		};
		harness.configure("mode", "read-only");
		harness.configure("mode", "auto");
		const params = send();
		expect(params).toMatchObject({
			approvalPolicy: "on-request",
			permissions: "devhub",
		});
		expect(params).not.toHaveProperty("sandboxPolicy");
		expect(harness.transcript.session.mode.current).toBe("auto");

		// Read again by a DevHub that would greet it otherwise, it is on it still.
		const again = new Harness();
		for (const { sent, line } of harness.lines)
			if (sent) again.adapter.sent(line);
			else again.adapter.received(line);
		const [line] = again.adapter.encode({
			kind: "send",
			text: "go",
			images: [],
			origin: "person",
		});
		expect(JSON.parse(line!)).toMatchObject({
			params: { permissions: "devhub" },
		});
	});

	it("shows the model a turn was rerouted to, until the next turn or a choice", () => {
		const harness = ready();
		const opened = harness.transcript.session.model.current;
		harness.receive({
			method: "model/rerouted",
			params: {
				threadId: "00000000-0000-7000-8000-00000000000a",
				turnId: "turn-1",
				fromModel: opened,
				toModel: "gpt-5.5-mini",
				reason: "highRiskCyberActivity",
			},
		});
		expect(harness.transcript.session.model.current).toBe("gpt-5.5-mini");
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		expect(harness.transcript.session.model.current).toBe(opened);
		harness.receive({
			method: "model/rerouted",
			params: {
				threadId: "00000000-0000-7000-8000-00000000000a",
				turnId: "turn-2",
				fromModel: opened,
				toModel: "gpt-5.5-mini",
				reason: "highRiskCyberActivity",
			},
		});
		harness.configure("model", opened!);
		expect(harness.transcript.session.model.current).toBe(opened);
	});

	it("says when app-server does not start or steer a turn", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		harness.receive({
			id: 5,
			error: { code: -32600, message: "model not available" },
		});
		expect(outline(harness.transcript).at(-1)).toMatch(
			/did not take the message \(turn\/start\): model not available⟧$/,
		);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("shows an error app-server will retry as a warning, and one it will not as an error", () => {
		const harness = ready();
		for (const willRetry of [true, false]) {
			harness.receive({
				method: "error",
				params: {
					error: {
						message: "stream disconnected",
						codexErrorInfo: null,
						additionalDetails: null,
						misalignment: null,
					},
					willRetry,
					threadId: MAIN,
					turnId: "turn-1",
				},
			});
		}
		expect(outline(harness.transcript)).toEqual([
			`notice(warning): ${NOTICE_WORDS.agentRetrying("Codex", "").text} ❝stream disconnected❞ ⟦codex 0.156.1 reported an error it will retry⟧`,
			`notice(error): ${NOTICE_WORDS.agentError("Codex", "").text} ❝stream disconnected❞ ⟦codex 0.156.1 reported an error⟧`,
		]);
	});
});

describe("what DevHub does not know", () => {
	it("shows an unknown notification as a quiet report, once per method, and goes on", () => {
		const harness = ready();
		harness.receive({ method: "thread/sparkles", params: { threadId: MAIN } });
		harness.receive({ method: "thread/sparkles", params: { threadId: MAIN } });
		expect(outline(harness.transcript)).toEqual([
			`notice(info): ${NOTICE_WORDS.undrawn("Codex").text} ⟦codex 0.156.1 reported \`thread/sparkles\`⟧`,
		]);
		expect(harness.transcript.entries[0]).toMatchObject({
			detail: expect.stringContaining('"method": "thread/sparkles"'),
		});
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("says nothing for a method it knows and does not use", () => {
		const harness = ready();
		harness.receive({
			method: "turn/diff/updated",
			params: { threadId: MAIN, turnId: "t", diff: "" },
		});
		expect(harness.transcript.entries).toEqual([]);
	});

	it("answers a request it does not handle with an error, and shows it", () => {
		const harness = ready();
		const before = harness.written.length;
		harness.receive({
			id: 9,
			method: "item/tool/call",
			params: { threadId: MAIN },
		});
		harness.receive({ id: 10, method: "item/tool/teleport", params: {} });
		expect(harness.writesSince(before)).toEqual([
			{
				id: 9,
				error: {
					code: -32601,
					message: "DevHub does not serve item/tool/call",
				},
			},
			{
				id: 10,
				error: {
					code: -32601,
					message: "DevHub does not serve item/tool/teleport",
				},
			},
		]);
		expect(outline(harness.transcript)).toEqual([
			expect.stringMatching(
				/asked DevHub for `item\/tool\/call`, which DevHub does not serve \(DevHub registers no dynamic tools\)/,
			),
			expect.stringMatching(
				/asked DevHub for `item\/tool\/teleport`, which DevHub does not serve;/,
			),
		]);
		// The server clears a request it got an error for; that is not DevHub's to close.
		harness.receive({
			method: "serverRequest/resolved",
			params: { threadId: MAIN, requestId: 9 },
		});
		expect(harness.transcript.requests).toEqual([]);
	});

	it("shows an item type it does not know as a notice with the item", () => {
		const harness = ready();
		harness.receive({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: "t",
				completedAtMs: 0,
				item: { type: "hologram", id: "h" },
			},
		});
		expect(outline(harness.transcript)[0]).toMatch(
			/sent a `hologram` item, which DevHub does not know/,
		);
	});
});

describe("a protocol DevHub reads past", () => {
	const cases: [string, object | string, RegExp][] = [
		[
			"a known item with a status it does not have",
			{
				method: "item/completed",
				params: {
					threadId: MAIN,
					turnId: "t",
					completedAtMs: 0,
					item: {
						type: "commandExecution",
						id: "c",
						command: "ls",
						cwd: CWD,
						status: "teleported",
						aggregatedOutput: null,
						exitCode: null,
					},
				},
			},
			// The command is drawn, ended without saying it succeeded.
			/^notice\(info\): .* ⟦codex 0\.156\.1 sent something DevHub does not know at `params\.item\.status` \(expected one of inProgress \| completed \| failed \| declined, got "teleported"\); DevHub read past it\.⟧$/,
		],
		[
			"a line that is not JSON",
			"{not json",
			/^notice\(warning\): .* ⟦codex 0\.156\.1 printed a line DevHub cannot read \(line: expected JSON, got \{not json/,
		],
		[
			"a reply to a request DevHub never made",
			{ id: 99, result: {} },
			/^notice\(warning\): .* ⟦codex 0\.156\.1 answered a request DevHub did not make \(99\)/,
		],
		[
			"a delta for a message that never started",
			{
				method: "item/agentMessage/delta",
				params: { threadId: MAIN, turnId: "t", itemId: "ghost", delta: "x" },
			},
			/^notice\(warning\): .* ⟦codex 0\.156\.1 streamed into ghost, which is not a message that started; DevHub read past it\.⟧$/,
		],
		[
			"a known notification of a shape it does not read",
			{ method: "turn/plan/updated", params: { threadId: MAIN } },
			/^notice\(warning\): .* ⟦codex 0\.156\.1 sent `turn\/plan\/updated` in a shape DevHub does not read \(params\.turnId: expected a string/,
		],
		[
			"a known item of a shape it does not read",
			{
				method: "item/completed",
				params: {
					threadId: MAIN,
					turnId: "t",
					item: { type: "commandExecution", id: "c", command: 7 },
				},
			},
			/^notice\(warning\): .* ⟦codex 0\.156\.1 sent a `commandExecution` item DevHub cannot read \(params\.item\.command: expected a string, got a number/,
		],
	];

	for (const [name, line, notice] of cases) {
		it(`says ${name} and goes on`, () => {
			const harness = ready();
			harness.receive(line);
			expect(outline(harness.transcript)).toContainEqual(
				expect.stringMatching(notice),
			);
			expect(harness.transcript.state).toEqual({
				phase: "ready",
				turn: "none",
			});
			// Not spent: the next line is read, and a command is taken.
			harness.receive({
				method: "warning",
				params: { threadId: null, message: "later" },
			});
			expect(outline(harness.transcript).at(-1)).toBe(
				`notice(warning): ${NOTICE_WORDS.agentWarning("Codex", "").text} ❝later❞ ⟦codex 0.156.1 sent a warning⟧`,
			);
			harness.command({
				kind: "send",
				text: "go",
				images: [],
				origin: "person",
			});
			expect(harness.lastWrite()).toMatchObject({ method: "turn/start" });
		});
	}

	it("says each kind once, however often it comes", () => {
		const harness = ready();
		harness.receive("{not json");
		harness.receive("{still not json");
		harness.receive({ id: 99, result: {} });
		harness.receive({ id: 99, result: {} });
		expect(outline(harness.transcript)).toHaveLength(2);
	});

	it("declines a known request it cannot read, so the turn is not left waiting", () => {
		const harness = ready();
		const before = harness.written.length;
		harness.receive({
			id: 3,
			method: "mcpServer/elicitation/request",
			params: {
				threadId: MAIN,
				turnId: "t",
				serverName: "docs",
				mode: "openai/form",
				message: "Pick one",
			},
		});
		expect(harness.writesSince(before)).toEqual([
			{
				id: 3,
				error: {
					code: -32601,
					message: "DevHub does not serve mcpServer/elicitation/request",
				},
			},
		]);
		expect(harness.transcript.requests).toEqual([]);
		expect(outline(harness.transcript)[0]).toMatch(
			/asked DevHub for `mcpServer\/elicitation\/request`, which DevHub does not serve \(DevHub cannot read it: params\.mode: expected one of form \| url/,
		);
	});

	it("breaks, restartably, on a thread/start answer it cannot read at all", () => {
		const harness = new Harness();
		harness.start();
		const [initialize, account] = fixture("handshake.handwritten.ndjson");
		harness.receive(initialize!);
		harness.receive(account!);
		harness.receive({ id: 2, result: { thread: { id: 7 } } });
		expect(harness.transcript.state).toMatchObject({
			phase: "broken",
			failure: {
				code: "refused",
				detail: expect.stringMatching(
					/^thread\/start failed: an answer DevHub cannot read \(result\.thread\.id: expected a string/,
				),
			},
		});
		// A restart is still taken.
		expect(harness.adapter.restart().kind).toBe("restart");
	});
});

describe("replay", () => {
	function liveRun(): Harness {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		for (const line of fixture("turn.handwritten.ndjson")) {
			const step = harness.receive(line);
			for (const event of step.events) {
				if (event.type === "request-opened") {
					harness.command({
						kind: "answer",
						request: event.request.id,
						answer: { kind: "choice", choiceId: "accept", text: undefined },
					});
				}
			}
		}
		return harness;
	}

	it("rebuilds the same transcript from the journals and writes nothing", () => {
		const live = liveRun();
		const replayed = new Harness();
		for (const line of live.written) {
			for (const event of replayed.adapter.sent(line).events) {
				replayed.transcript = applyEvent(replayed.transcript, event);
			}
		}
		for (const line of live.received) replayed.receive(line);

		expect(replayed.written).toEqual([]);
		expect(replayed.transcript).toEqual(live.transcript);
		// And it carries on where the live one left off.
		replayed.command({
			kind: "send",
			text: "next",
			images: [],
			origin: "person",
		});
		expect(replayed.lastWrite()).toMatchObject({
			id: 6,
			method: "turn/start",
			params: { clientUserMessageId: "devhub-person-1" },
		});
	});

	it("finishes a handshake a DevHub that died halfway through did not", () => {
		const replayed = new Harness();
		replayed.adapter.sent(
			JSON.stringify({ id: 0, method: "initialize", params: {} }),
		);
		replayed.receive(fixture("handshake.handwritten.ndjson")[0]!);
		expect(replayed.writesSince(0)).toEqual([
			{ method: "initialized" },
			{ id: 1, method: "account/read", params: {} },
		]);
	});

	it("does not answer again a request it declined before the restart", () => {
		const replayed = new Harness();
		for (const line of [
			JSON.stringify({ id: 0, method: "initialize", params: {} }),
			JSON.stringify({
				id: 9,
				error: {
					code: -32601,
					message: "DevHub does not serve item/tool/call",
				},
			}),
		]) {
			replayed.adapter.sent(line);
		}
		replayed.receive({ id: 9, method: "item/tool/call", params: {} });
		expect(replayed.written).toEqual([]);
	});
});

describe("a captured app-server that is not signed in", () => {
	it("stops, naming codex and its version rather than the user agent DevHub is sent back", () => {
		const { transcript } = played("signed-out.capture.ndjson");
		expect(transcript.session.agentVersion).toBe("0.156.1");
		expect(transcript.state).toEqual({
			phase: "broken",
			failure: {
				code: "not_signed_in",
				detail:
					"codex 0.156.1 はサインインしていません。このエージェントのマシンのターミナルで `codex login` を実行してサインインし、もう一度試してください。",
			},
		});
		expect(transcript.entries).toEqual([]);
	});
});

describe("a captured greeting on a real signed-in app-server", () => {
	it("plays to one completed turn: the message, the answer, nothing it does not know", () => {
		const { transcript } = played("codex-greeting.capture.ndjson");
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(
			transcript.entries.map((entry) =>
				entry.kind === "user"
					? `user: ${entry.text}`
					: entry.kind === "assistant"
						? `assistant: ${entry.blocks.map((block) => (block.kind === "text" ? block.markdown : block.kind)).join("|")}`
						: entry.kind === "turn-end"
							? `turn-end: ${entry.outcome}`
							: `${entry.kind}`,
			),
		).toEqual([
			"user: Hello! Please reply with a one-line greeting.",
			"assistant: Hello! 👋",
			"turn-end: completed",
		]);
	});

	it("keeps, across a replay, the settings the turn was started with", () => {
		const { session } = played("codex-greeting.capture.ndjson").transcript;
		expect(session.agentVersion).toBe("0.156.1");
		expect(session.sessionId).toBe("00000000-0000-7000-8000-000000000006");
		expect(session.model.current).toBe("gpt-6-luna");
		expect(session.effort.current).toBe("low");
		expect(session.mode.current).toBe("read-only");
	});

	it("keeps the primary and secondary windows, their resets sent in seconds read as milliseconds", () => {
		const { usage } = played("codex-greeting.capture.ndjson").transcript;
		expect(usage?.rateLimits).toEqual([
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 0,
				resetsAt: 1_790_313_079_000,
			},
			{
				window: "7-day",
				durationMinutes: 10_080,
				usedPercent: 17,
				resetsAt: 1_790_593_906_000,
			},
		]);
		expect(usage).toMatchObject({
			inputTokens: 21669,
			outputTokens: 8,
			contextWindow: 258400,
		});
	});
});

describe("an MCP tool's result", () => {
	it("keeps its text and its images, in order, as the call's output", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		harness.receive({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: "turn-1",
				completedAtMs: 0,
				item: {
					type: "mcpToolCall",
					id: "item-mcp",
					server: "browser",
					tool: "screenshot",
					status: "completed",
					arguments: { tabId: 1 },
					result: {
						content: [
							{ type: "text", text: "Captured." },
							{ type: "image", data: "AAAA", mimeType: "image/png" },
						],
						structuredContent: null,
						_meta: null,
					},
					error: null,
					durationMs: 5,
				},
			},
		});
		expect(harness.entry(`${MAIN}/item-mcp`)).toMatchObject({
			kind: "tool",
			title: "browser · screenshot",
			output: [
				{ kind: "text", text: "Captured." },
				{
					kind: "image",
					image: {
						mediaType: "image/png",
						source: { kind: "data", base64: "AAAA" },
					},
				},
			],
		});
	});
});

describe("images the person sends", () => {
	it("go to app-server as data URLs after the words, and the message is sending with them", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "what is this?",
			images: [
				{
					mediaType: "image/png",
					source: { kind: "data", base64: "AAAA" },
					label: "shot.png",
				},
			],
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: {
				input: [
					{ type: "text", text: "what is this?", text_elements: [] },
					{ type: "image", url: "data:image/png;base64,AAAA" },
				],
			},
		});
		// Their own bytes still, so that the message can be sent again.
		expect(harness.transcript.sending).toEqual([
			{
				id: "devhub-person-0",
				text: "what is this?",
				images: [
					{
						mediaType: "image/png",
						source: { kind: "data", base64: "AAAA" },
						label: "image",
					},
				],
				origin: "person",
			},
		]);
	});
});

describe("a turn the plan's usage limit stopped", () => {
	const RESETS = 1_790_003_600;
	/** A turn started by "go": its answer, its start and the message, as app-server gives them. */
	function started(): Harness {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		for (const line of fixture("turn.handwritten.ndjson").slice(0, 4))
			harness.receive(line);
		return harness;
	}
	const limits = (usedPercent: number) => ({
		method: "account/rateLimits/updated",
		params: {
			rateLimits: {
				limitId: "codex",
				limitName: null,
				normalModelSlug: null,
				primary: { usedPercent, windowDurationMins: 300, resetsAt: RESETS },
				secondary: {
					usedPercent: 20,
					windowDurationMins: 10080,
					resetsAt: RESETS + 99,
				},
				credits: null,
				individualLimit: null,
				spendControlReached: null,
				planType: null,
				rateLimitReachedType: usedPercent >= 100 ? "rate_limit_reached" : null,
			},
		},
	});
	const failed = (codexErrorInfo: unknown) => ({
		method: "turn/completed",
		params: {
			threadId: MAIN,
			turn: {
				id: "turn-1",
				items: [],
				itemsView: "notLoaded",
				status: "failed",
				error: {
					message:
						codexErrorInfo === "usageLimitExceeded"
							? "You've hit your usage limit."
							: "The request failed.",
					codexErrorInfo,
					additionalDetails: null,
				},
				startedAt: null,
				completedAt: null,
				durationMs: null,
			},
		},
	});
	const lastEnd = (harness: Harness) =>
		harness.transcript.entries.findLast((each) => each.kind === "turn-end");

	it("ends with the limit, whose reset only the windows say", () => {
		const harness = started();
		harness.receive(limits(100));
		harness.receive(failed("usageLimitExceeded"));
		expect(lastEnd(harness)).toMatchObject({
			outcome: "failed",
			stopped: { kind: "limit", resetsAt: undefined },
		});
	});

	it("is no limit of the plan's on an API key, of which Codex says the same when it is out of quota", () => {
		const ends = (account: object) => {
			const harness = new Harness();
			harness.start();
			const [initialized, , ...thread] = fixture(
				"handshake.handwritten.ndjson",
			);
			harness.receive(initialized!);
			harness.receive({
				id: 1,
				result: { account, requiresOpenaiAuth: true },
			});
			for (const line of thread) harness.receive(line);
			harness.command({
				kind: "send",
				text: "go",
				images: [],
				origin: "person",
			});
			for (const line of fixture("turn.handwritten.ndjson").slice(0, 4))
				harness.receive(line);
			harness.receive(failed("usageLimitExceeded"));
			return lastEnd(harness);
		};
		expect(ends({ type: "apiKey" })).toMatchObject({ stopped: undefined });
		expect(
			ends({ type: "chatgpt", email: null, planType: "plus" }),
		).toMatchObject({ stopped: { kind: "limit" } });
	});

	it("is not a turn that failed for another reason", () => {
		for (const info of [
			null,
			"serverOverloaded",
			{ httpConnectionFailed: { httpStatusCode: 429 } },
		]) {
			const harness = started();
			harness.receive(limits(100));
			harness.receive(failed(info));
			expect(lastEnd(harness), JSON.stringify(info)).toMatchObject({
				stopped: undefined,
			});
		}
	});

	it("goes on with a message sent for the person, which says so", () => {
		const harness = started();
		harness.receive(limits(100));
		harness.receive(failed("usageLimitExceeded"));
		harness.command({
			kind: "send",
			text: "続けて",
			images: [],
			origin: "after-limit",
		});
		const clientUserMessageId = (
			harness.lastWrite() as { params: { clientUserMessageId: string } }
		).params.clientUserMessageId;
		expect(clientUserMessageId).toMatch(/^devhub-after-limit-\d+$/);
		expect(harness.transcript.sending).toMatchObject([
			{ text: "続けて", origin: "after-limit" },
		]);
		harness.receive({
			method: "item/completed",
			params: {
				item: {
					type: "userMessage",
					id: "item-resume",
					clientId: clientUserMessageId,
					content: [{ type: "text", text: "続けて", text_elements: [] }],
				},
				threadId: MAIN,
				turnId: "turn-2",
				completedAtMs: 1790000000000,
			},
		});
		expect(harness.entry(`${MAIN}/item-resume`)).toMatchObject({
			kind: "user",
			origin: "after-limit",
		});
	});
});

describe("DevHub's own instructions for the thread", () => {
	it("go with thread/start, for the /devhub skill", () => {
		const harness = new Harness({
			...OPTIONS,
			developerInstructions: "read SKILL.md",
		});
		const [initialize, account] = fixture("handshake.handwritten.ndjson");
		harness.start();
		harness.receive(initialize!);
		harness.receive(account!);
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/start",
			params: { cwd: CWD, developerInstructions: "read SKILL.md" },
		});
	});
});

describe("a bare profile's thread", () => {
	it("opens with the bare base instructions, a read-only sandbox that never asks, its tools and instruction blocks off, and no developer instructions of DevHub's", () => {
		const harness = new Harness({
			...OPTIONS,
			developerInstructions: "read SKILL.md",
			bare: true,
		});
		const [initialize, account] = fixture("handshake.handwritten.ndjson");
		harness.start();
		harness.receive(initialize!);
		harness.receive(account!);
		const start = harness.lastWrite() as {
			method: string;
			params: Record<string, unknown>;
		};
		expect(start).toMatchObject({
			method: "thread/start",
			params: {
				cwd: CWD,
				baseInstructions: BARE_INSTRUCTIONS,
				sandbox: "read-only",
				approvalPolicy: "never",
				config: {
					"features.shell_tool": false,
					"features.unified_exec": false,
					"features.apps": false,
					"features.plugins": false,
					"features.hooks": false,
					web_search: "disabled",
					project_doc_max_bytes: 0,
					"skills.include_instructions": false,
				},
			},
		});
		expect(start.params).not.toHaveProperty("developerInstructions");
	});
});

describe("a turn a usage limit ends (codex 0.165)", () => {
	/** `rate-limit.handwritten.ndjson` up to and including line `upTo`, after DevHub sent "go". */
	function run(upTo = Infinity): Harness {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		fixture("rate-limit.handwritten.ndjson").forEach((line, index) => {
			if (index <= upTo) harness.receive(line);
		});
		return harness;
	}
	const ERROR_LINE = 10;

	it("goes on through an error Codex retries", () => {
		const harness = run(ERROR_LINE - 1);
		expect(harness.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
		expect(outline(harness.transcript)).toContain(
			`notice(warning): ${NOTICE_WORDS.agentRetrying("Codex", "").text} ❝Reconnecting... 1/5\nRate limit reached for requests❞ ⟦codex 0.156.1 reported an error it will retry⟧`,
		);
		expect(harness.transcript.requests).toHaveLength(1);
	});

	it("ends the turn at the error it will not retry: the turn is over, the calls interrupted, the approval closed", () => {
		const harness = run(ERROR_LINE);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(harness.transcript.requests).toEqual([]);
		expect(harness.entry(`${MAIN}/item-test`)).toMatchObject({
			status: "interrupted",
		});
		expect(harness.entry(`${MAIN}/item-push`)).toMatchObject({
			status: "interrupted",
		});
		expect(harness.entry(`${MAIN}/turn/turn-1`)).toMatchObject({
			kind: "turn-end",
			outcome: "failed",
			detail: expect.stringMatching(/^You’ve hit your usage limit\./),
			stopped: { kind: "limit", resetsAt: undefined },
		});
		// And the person can go on at once.
		harness.command({
			kind: "send",
			text: "next",
			images: [],
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({ method: "turn/start" });
	});

	it("takes what Codex says after the turn: the command's output and result, the turn's own end", () => {
		const harness = run();
		expect(outline(harness.transcript)).toEqual([
			"user(person): go",
			'tool commandExecution "npm test" succeeded -> "running 12 tests\\nok 12/12\\n"',
			`notice(warning): ${NOTICE_WORDS.agentRetrying("Codex", "").text} ❝Reconnecting... 1/5\nRate limit reached for requests❞ ⟦codex 0.156.1 reported an error it will retry⟧`,
			'tool commandExecution "git push" interrupted',
			`notice(error): ${NOTICE_WORDS.agentError("Codex", "").text} ❝You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:00 PM.❞ ⟦codex 0.156.1 reported an error⟧`,
			"turn-end failed 9000ms",
			`notice(warning): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.156.1 streamed into item-late, which is not a message that started; DevHub read past it.⟧`,
		]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		// Nothing is written for the request Codex dropped with the turn.
		expect(harness.lastWrite()).toMatchObject({ method: "turn/start" });
	});

	it("reads back the same from its journals, so it can be resumed", () => {
		const live = run();
		const replayed = new Harness();
		for (const line of live.written) {
			for (const event of replayed.adapter.sent(line).events) {
				replayed.transcript = applyEvent(replayed.transcript, event);
			}
		}
		for (const line of live.received) replayed.receive(line);
		expect(replayed.written).toEqual([]);
		expect(replayed.transcript).toEqual(live.transcript);
	});

	it("reads past a delta for a message whose turn already ended", () => {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		const lines = fixture("turn.handwritten.ndjson");
		for (const line of lines.slice(0, 11)) harness.receive(line);
		const end = {
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: {
					id: "turn-1",
					rootTurnId: "turn-1",
					items: [],
					itemsView: "notLoaded",
					// Said as still running: read past, ended as failed.
					status: "inProgress",
					error: null,
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		};
		harness.receive(end);
		harness.receive({
			method: "item/agentMessage/delta",
			params: {
				threadId: MAIN,
				turnId: "turn-1",
				itemId: "item-say",
				delta: "!",
			},
		});
		expect(outline(harness.transcript).slice(-4)).toEqual([
			"assistant: I'll run ",
			`notice(warning): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.156.1 said a turn completed with the status inProgress; DevHub ends it as failed.⟧`,
			"turn-end failed -ms",
			`notice(warning): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.156.1 streamed into item-say, which is a message that has ended; DevHub read past it.⟧`,
		]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});
});

describe("an automatic approval review", () => {
	const reviewed = (status: string, rationale: string) => ({
		threadId: MAIN,
		turnId: "turn-1",
		startedAtMs: 1,
		reviewId: "review-1",
		targetItemId: null,
		review: { status, riskLevel: null, userAuthorization: null, rationale },
		action: { type: "command", source: "shell", command: "ls", cwd: "/" },
	});
	/** What Codex sends for one review: started, its own verdict, completed. */
	const review = (status: string, rationale: string) => {
		const harness = ready();
		harness.receive({
			method: "item/autoApprovalReview/started",
			params: reviewed("inProgress", ""),
		});
		harness.receive({
			method: "guardianWarning",
			params: {
				threadId: MAIN,
				message: `Automatic approval review ${status}`,
			},
		});
		harness.receive({
			method: "item/autoApprovalReview/completed",
			params: {
				...reviewed(status, rationale),
				completedAtMs: 2,
				decisionSource: "agent",
			},
		});
		return outline(harness.transcript).filter((line) =>
			line.startsWith("notice"),
		);
	};

	it("approved is one step in the normal tone, quoting the reason", () => {
		expect(review("approved", "reads the project only")).toEqual([
			`notice(info): ${NOTICE_WORDS.approvalApproved("Codex", "").text} ❝reads the project only❞ ⟦codex 0.156.1 automatic approval review: approved⟧`,
		]);
	});

	it("denied is one warning saying the action did not run", () => {
		expect(review("denied", "deletes the home directory")).toEqual([
			`notice(warning): ${NOTICE_WORDS.approvalDenied("Codex", "").text} ❝deletes the home directory❞ ⟦codex 0.156.1 automatic approval review: denied⟧`,
		]);
	});

	it("timed out is one warning saying the action did not run", () => {
		expect(review("timedOut", "took too long")).toEqual([
			`notice(warning): ${NOTICE_WORDS.approvalTimedOut("Codex", "").text} ❝took too long❞ ⟦codex 0.156.1 automatic approval review: timedOut⟧`,
		]);
	});

	it("a verdict with no review under way is the reviewer stopping the turn: a warning", () => {
		const harness = ready();
		const said =
			"Automatic approval review rejected too many approval requests for this turn; interrupting the turn.";
		harness.receive({
			method: "guardianWarning",
			params: { threadId: MAIN, message: said },
		});
		expect(outline(harness.transcript).at(-1)).toBe(
			`notice(warning): ${NOTICE_WORDS.approvalTurnStopped("Codex", "").text} ❝${said}❞ ⟦codex 0.156.1 stopped the turn on automatic approval review⟧`,
		);
	});
});

describe("the goal", () => {
	const THREAD = "00000000-0000-7000-8000-00000000000a";
	const goal = {
		threadId: THREAD,
		objective: "ship it",
		status: "active",
		tokenBudget: 50000,
		tokensUsed: 1200,
		timeUsedSeconds: 90,
		createdAt: 1,
		updatedAt: 2,
	};

	it("is asked of Codex as the person's, at once, and drawn as Codex reports it", () => {
		const harness = ready();
		expect(harness.transcript.session.goals).toEqual({
			by: "cli",
			pause: true,
			budget: true,
		});
		harness.command({
			kind: "goal",
			request: { action: "set", objective: "ship it", tokenBudget: 50000 },
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/goal/set",
			params: {
				threadId: THREAD,
				origin: "user",
				objective: "ship it",
				status: "active",
				tokenBudget: 50000,
			},
		});
		// Nothing is drawn until Codex says what the goal is.
		expect(harness.transcript.goal).toBeUndefined();
		const set = (harness.lastWrite() as { id: number }).id;
		harness.receive({ id: set, result: { goal } });
		harness.receive({
			method: "thread/goal/updated",
			params: { threadId: THREAD, turnId: null, goal },
		});
		expect(harness.transcript.goal).toEqual({
			objective: "ship it",
			status: "active",
			tokensUsed: 1200,
			tokenBudget: 50000,
			timeUsedSeconds: 90,
			checks: undefined,
			lastReason: undefined,
		});

		harness.command({ kind: "goal", request: { action: "pause" } });
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/goal/set",
			params: { threadId: THREAD, status: "paused" },
		});
		harness.receive({
			method: "thread/goal/updated",
			params: {
				threadId: THREAD,
				turnId: null,
				goal: { ...goal, status: "usageLimited" },
			},
		});
		expect(harness.transcript.goal?.status).toBe("usage-limited");

		// A new objective replaces the goal whole: cleared first, so it does
		// not start with the old one's spending.
		const before = harness.written.length;
		harness.command({
			kind: "goal",
			request: { action: "set", objective: "next", tokenBudget: undefined },
		});
		expect(harness.writesSince(before)).toMatchObject([
			{ method: "thread/goal/clear", params: { threadId: THREAD } },
			{
				method: "thread/goal/set",
				params: { objective: "next", status: "active", tokenBudget: null },
			},
		]);

		harness.command({ kind: "goal", request: { action: "clear" } });
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/goal/clear",
			params: { threadId: THREAD, origin: "user" },
		});
		harness.receive({
			method: "thread/goal/cleared",
			params: { threadId: THREAD },
		});
		expect(harness.transcript.goal).toBeUndefined();
	});

	it("says so when Codex refuses a goal", () => {
		const harness = ready();
		harness.command({ kind: "goal", request: { action: "resume" } });
		const id = (harness.lastWrite() as { id: number }).id;
		harness.receive({
			id,
			error: { code: -32600, message: "no goal exists" },
		});
		expect(outline(harness.transcript).at(-1)).toContain(
			"目標の変更を受け付けませんでした",
		);
	});

	it("of a subagent's thread is not the conversation's", () => {
		const harness = ready();
		harness.receive({
			method: "thread/goal/updated",
			params: { threadId: "other", turnId: null, goal },
		});
		expect(harness.transcript.goal).toBeUndefined();
	});
});
