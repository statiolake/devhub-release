/** What works in the background of a Claude session, as its transcript shows it. */

import { rewindMark } from "../journalMarks.js";
import { describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import {
	assistantLine,
	echo,
	entry,
	fixture,
	FIXTURES,
	init,
	inTurn,
	json,
	perform,
	play,
	result,
	SESSION,
	skippedLines,
	stream,
	toolResult,
	toolUse,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { claudeHistoryLines } from "./history.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	childrenOf,
	conversationStatus,
} from "../../../../model/conversationReadings.js";
import {
	entryId,
	workState,
	type ToolEntry,
} from "../../../../model/conversation.js";

describe("the subagent fixture", () => {
	function played(): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		play(adapter, fixture("claude-subagent-turn.ndjson"));
		return adapter;
	}

	it("hangs the subagent's messages and tools under the Task call that started it", () => {
		const { transcript } = played();
		expect(childrenOf(transcript, null).map((each) => each.id)).toEqual([
			"user:00000000-0000-4000-8000-0000000000c1",
			"tool:toolu_task",
			"assistant:msg_11:0",
			"turn:1",
		]);
		expect(
			childrenOf(transcript, entryId("tool:toolu_task")).map((each) => each.id),
		).toEqual(["assistant:msg_s1:0", "tool:toolu_grep", "assistant:msg_s2:0"]);
	});

	it("describes the subagent on the Task call and follows its lifecycle", () => {
		const adapter = played();
		expect(entry(adapter, "tool:toolu_task")).toMatchObject({
			tool: "Task",
			title: "Task: Find the reducer",
			status: "succeeded",
			spawns: {
				label: "Explore",
				prompt: "Look for applyEvent",
				model: "haiku",
				state: "succeeded",
			},
		});
		expect(entry(adapter, "tool:toolu_grep")).toMatchObject({
			parent: "tool:toolu_task",
			title: "Grep: applyEvent",
			status: "succeeded",
			output: [{ kind: "text", text: "src/model/conversation.ts" }],
		});
	});

	it("marks the subagent running while its task runs", () => {
		const adapter = new ClaudeAdapter("boot");
		const lines = fixture("claude-subagent-turn.ndjson");
		play(
			adapter,
			lines.slice(
				0,
				lines.findIndex((each) => each.line.includes("task_started")) + 1,
			),
		);
		expect((entry(adapter, "tool:toolu_task") as ToolEntry).spawns?.state).toBe(
			"running",
		);
	});

	it("keeps the origin DevHub wrote: this message was an injection", () => {
		expect(
			entry(played(), "user:00000000-0000-4000-8000-0000000000c1"),
		).toMatchObject({
			origin: "injection",
			text: "Find the reducer",
		});
	});

	it("does not repeat the subagent's prompt as a user message: the Task call carries it", () => {
		const users = played().transcript.entries.filter(
			(each) => each.kind === "user",
		);
		expect(users).toHaveLength(1);
	});

	it("takes the mode system/init reports", () => {
		expect(played().transcript.session.mode.current).toBe("acceptEdits");
	});
});

describe("a subagent's end", () => {
	// `claude-session-background-agents.handwritten.jsonl` is HAND-WRITTEN,
	// shaped from what claude 2.1.x writes (read from its binary): background
	// Agent calls whose results only say they launched (`toolUseResult.status`
	// "async_launched"), a foreground one whose result is its end, and the
	// ends of two background ones as `<task-notification>`s — one a meta user
	// message naming the call, one a queued command naming only the task.
	// One background subagent's end is recorded nowhere.
	function resumed(): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		const file = readFileSync(
			join(FIXTURES, "claude-session-background-agents.handwritten.jsonl"),
			"utf8",
		);
		for (const line of claudeHistoryLines(SESSION, file))
			adapter.received(line);
		return adapter;
	}
	const states = (adapter: ClaudeAdapter) =>
		adapter.transcript.entries.flatMap((each) =>
			each.kind === "tool" && each.spawns !== undefined
				? [`${each.id} ${each.spawns.state}`]
				: [],
		);

	it("is read back from a session file: as recorded, or unknown when nothing recorded it, never running", () => {
		const adapter = resumed();
		expect(states(adapter)).toEqual([
			"tool:toolu_a succeeded",
			"tool:toolu_b unknown",
			"tool:toolu_c succeeded",
			"tool:toolu_d interrupted",
		]);
		// A notification is nobody's words: no bubble, no notice.
		expect(
			adapter.transcript.entries.flatMap((each) =>
				each.kind === "user" ? [each.text] : [],
			),
		).toEqual(["Survey A to D", "And D?"]);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("is taken from a notification that names only the task a background call launched", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Agent", {
					description: "d",
					prompt: "p",
					subagent_type: "general",
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_bg", "Async agent launched")),
				tool_use_result: {
					isAsync: true,
					status: "async_launched",
					agentId: "agent-1",
				},
			}),
		);
		expect(states(adapter)).toEqual(["tool:toolu_bg running"]);
		adapter.received(
			json({
				type: "system",
				subtype: "task_notification",
				task_id: "agent-1",
				status: "completed",
				summary: "done",
			}),
		);
		expect(states(adapter)).toEqual(["tool:toolu_bg succeeded"]);
	});

	it("is taken from a notification for one that runs in the cloud too: its launch is not its end", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_cloud", "Agent", {
					description: "d",
					prompt: "p",
					isolation: "remote",
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_cloud", "Launched in the cloud")),
				tool_use_result: { status: "remote_launched", taskId: "task-1" },
			}),
		);
		expect(states(adapter)).toEqual(["tool:toolu_cloud running"]);
		adapter.received(
			json({
				type: "system",
				subtype: "task_notification",
				task_id: "task-1",
				status: "failed",
				summary: "no",
			}),
		);
		expect(states(adapter)).toEqual(["tool:toolu_cloud failed"]);
	});

	it("is unknown once the CLI running it is replaced, when nothing told it", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Agent", {
					description: "d",
					prompt: "p",
					subagent_type: "general",
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_bg", "Async agent launched")),
				tool_use_result: {
					isAsync: true,
					status: "async_launched",
					agentId: "agent-1",
				},
			}),
		);
		adapter.received(result());
		perform(adapter, {
			kind: "send",
			text: "next",
			images: [],
			origin: "person",
		});
		adapter.received(echo("next", "u-next"));
		adapter.received(result());
		adapter.received(rewindMark(entryId("user:u-next"), false));
		expect(states(adapter)).toEqual(["tool:toolu_bg unknown"]);
	});
});

describe("a teammate", () => {
	function spawned(): ClaudeAdapter {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_tm", "Agent", {
					description: "research",
					prompt: "look into it",
					subagent_type: "general",
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_tm", "Spawned successfully.")),
				tool_use_result: {
					status: "teammate_spawned",
					prompt: "look into it",
					teammate_id: "researcher@team",
					agent_id: "researcher@team",
					name: "researcher",
					team_name: "team",
				},
			}),
		);
		return adapter;
	}

	function says(
		adapter: ClaudeAdapter,
		body: string,
		from = "researcher",
	): void {
		adapter.received(
			echo(
				`<teammate-message teammate_id="${from}" color="blue" summary="a note">\n${body}\n</teammate-message>`,
				`u-${Math.random()}`,
			),
		);
	}

	const state = (adapter: ClaudeAdapter) =>
		(entry(adapter, "tool:toolu_tm") as ToolEntry).spawns?.state;

	it("runs once spawned, not completed by its spawn call's result", () => {
		expect(state(spawned())).toBe("running");
	});

	it("is idle when it says so, failed when its idleness names a failure, and done when its shutdown is approved", () => {
		const adapter = spawned();
		says(
			adapter,
			JSON.stringify({
				type: "idle_notification",
				from: "researcher",
				idleReason: "available",
				timestamp: "t",
			}),
		);
		expect(state(adapter)).toBe("idle");
		says(
			adapter,
			JSON.stringify({
				type: "shutdown_approved",
				from: "researcher",
				requestId: "r",
				timestamp: "t",
			}),
		);
		expect(state(adapter)).toBe("succeeded");
		const failing = spawned();
		says(
			failing,
			JSON.stringify({
				type: "idle_notification",
				from: "researcher",
				idleReason: "failed",
				failureReason: "crashed",
				timestamp: "t",
			}),
		);
		expect(state(failing)).toBe("failed");
	});

	it("draws what it says as a quiet line from it, not as the person's message, and its protocol messages not at all", () => {
		const adapter = spawned();
		says(adapter, "Found the cause in parser.ts.");
		says(
			adapter,
			JSON.stringify({
				type: "idle_notification",
				from: "researcher",
				idleReason: "available",
				timestamp: "t",
			}),
		);
		const drawn = adapter.transcript.entries.filter(
			(each) => each.kind === "notice" || each.kind === "user",
		);
		expect(
			drawn.map((each) => [each.kind, "text" in each ? each.text : ""]),
		).toEqual([
			["user", "go"],
			["notice", "researcher から: Found the cause in parser.ts."],
		]);
	});

	it("is unknown, never running or done, when read back from a session file with nothing after its spawn", () => {
		const adapter = new ClaudeAdapter("boot");
		const past = (record: Record<string, unknown>) =>
			adapter.received(json({ type: "devhub_history", record }));
		past({
			type: "assistant",
			uuid: "a1",
			message: {
				id: "m1",
				role: "assistant",
				content: [
					toolUse("toolu_tm", "Agent", {
						description: "research",
						prompt: "p",
					}),
				],
			},
		});
		past({
			type: "user",
			uuid: "u1",
			message: {
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: "toolu_tm", content: "Spawned." },
				],
			},
			tool_use_result: {
				status: "teammate_spawned",
				name: "researcher",
				teammate_id: "researcher@team",
			},
		});
		expect(state(adapter)).toBe("unknown");
	});
});

describe("what works in the background", () => {
	function system(
		subtype: string,
		fields: Record<string, unknown> = {},
	): string {
		return json({ type: "system", subtype, session_id: SESSION, ...fields });
	}

	/** The CLI's whole list of background tasks, as `background_tasks_changed` prints it. */
	function listed(
		...tasks: [id: string, type: string, description: string][]
	): string {
		return system("background_tasks_changed", {
			uuid: `u-${tasks.length}`,
			tasks: tasks.map(([task_id, task_type, description]) => ({
				task_id,
				task_type,
				description,
			})),
		});
	}

	/** A turn that ran `npm run dev` in the background (task b1) and ended. */
	function serverLeftRunning(): ClaudeAdapter {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Bash", {
					command: "npm run dev",
					description: "Start the dev server",
					run_in_background: true,
				}),
			]),
		);
		// The CLI prints the list before the task's own start, which names the call.
		adapter.received(listed(["b1", "local_bash", "Start the dev server"]));
		adapter.received(
			system("task_started", {
				task_id: "b1",
				tool_use_id: "toolu_bg",
				task_type: "local_bash",
				description: "Start the dev server",
				is_backgrounded: true,
			}),
		);
		adapter.received(result());
		return adapter;
	}

	it("is the CLI's own list, each task tied to its call once a task event names it, and started when the CLI wrote that call", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine(
				"m",
				[
					toolUse("toolu_bg", "Bash", {
						command: "npm run dev",
						run_in_background: true,
					}),
				],
				null,
				{ timestamp: "2026-09-20T10:00:00.500Z" },
			),
		);
		adapter.received(listed(["b1", "local_bash", "Start the dev server"]));
		expect(adapter.transcript.backgroundTasks).toEqual([
			{
				id: "b1",
				kind: "shell",
				title: "Start the dev server",
				call: undefined,
				stoppable: true,
			},
		]);
		adapter.received(
			system("task_started", {
				task_id: "b1",
				tool_use_id: "toolu_bg",
				task_type: "local_bash",
				description: "Start the dev server",
			}),
		);
		expect(adapter.transcript.backgroundTasks).toEqual([
			{
				id: "b1",
				kind: "shell",
				title: "Start the dev server",
				call: entryId("tool:toolu_bg"),
				startedAt: Date.parse("2026-09-20T10:00:00.500Z"),
				stoppable: true,
			},
		]);
	});

	it("starts at the same time in a replay, whenever the replay runs: the time is the journal's", () => {
		const play = () => {
			const adapter = inTurn();
			adapter.received(
				assistantLine(
					"m",
					[toolUse("toolu_bg", "Bash", { command: "sleep 99" })],
					null,
					{ timestamp: "2026-09-20T10:00:00.000Z" },
				),
			);
			adapter.received(listed(["b1", "local_bash", "sleep"]));
			adapter.received(
				system("task_started", { task_id: "b1", tool_use_id: "toolu_bg" }),
			);
			return adapter.transcript.backgroundTasks;
		};
		const live = play();
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date("2026-09-21T00:00:00Z"));
			expect(play()).toEqual(live);
		} finally {
			vi.useRealTimers();
		}
		expect(live[0]!.startedAt).toBe(Date.parse("2026-09-20T10:00:00.000Z"));
	});

	it("has no start when the CLI wrote no time on the call, and refuses a time that is not one", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Bash", {
					command: "npm run dev",
					run_in_background: true,
				}),
			]),
		);
		adapter.received(listed(["b1", "local_bash", "Start the dev server"]));
		adapter.received(
			system("task_started", { task_id: "b1", tool_use_id: "toolu_bg" }),
		);
		expect(adapter.transcript.backgroundTasks[0]!.startedAt).toBeUndefined();
		adapter.received(
			assistantLine("m2", [], null, { timestamp: "yesterday-ish" }),
		);
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining("assistant.timestamp"),
		]);
	});

	it("keeps an Agent whose turn ended with a task still working out of idle, and lets it go when the list does", () => {
		const adapter = serverLeftRunning();
		expect(conversationStatus(adapter.transcript)).toBe("background");
		adapter.received(listed());
		expect(adapter.transcript.backgroundTasks).toEqual([]);
		expect(conversationStatus(adapter.transcript)).toBe("idle");
	});

	/** How task `id` ended, in the order claude 2.1.354 says it: its state, then the list without it. */
	function endedAs(
		adapter: ClaudeAdapter,
		id: string,
		status: "completed" | "failed" | "stopped",
		...left: Parameters<typeof listed>
	): void {
		adapter.received(
			system("task_updated", {
				task_id: id,
				patch: { status: status === "stopped" ? "killed" : status },
			}),
		);
		adapter.received(system("task_notification", { task_id: id, status }));
		adapter.received(listed(...left));
	}
	const sessionState = (state: "idle" | "running" | "requires_action") =>
		system("session_state_changed", { state });
	const statusOf = (adapter: ClaudeAdapter) =>
		conversationStatus(adapter.transcript);

	it("is not idle between a task's end at rest and the turn the CLI starts on it, completed or failed", () => {
		for (const status of ["completed", "failed"] as const) {
			const adapter = serverLeftRunning();
			adapter.received(sessionState("idle"));
			expect(statusOf(adapter)).toBe("background");
			endedAs(adapter, "b1", status);
			expect(statusOf(adapter)).toBe("background");
			expect(adapter.transcript.backgroundTasks).toMatchObject([
				{
					id: "b1",
					title: "Start the dev server",
					ended: true,
					stoppable: {
						reason:
							"もう終わっています。結果はこのあとエージェントに渡されます。",
					},
				},
			]);
			// Said half a second and more before the turn's first word.
			adapter.received(sessionState("running"));
			adapter.received(init());
			expect(statusOf(adapter)).toBe("background");
			adapter.received(
				assistantLine("m2", [{ type: "text", text: "finished" }]),
			);
			expect(statusOf(adapter)).toBe("working");
			expect(adapter.transcript.backgroundTasks).toEqual([]);
			adapter.received(result());
			adapter.received(sessionState("idle"));
			expect(statusOf(adapter)).toBe("idle");
		}
	});

	it("is at no step idle when tasks ended during a turn's last words, until the CLI has told every one", () => {
		const adapter = serverLeftRunning();
		adapter.received(sessionState("idle"));
		adapter.received(assistantLine("m2", [{ type: "text", text: "so" }]));
		endedAs(adapter, "b1", "completed");
		const seen: string[] = [];
		const receive = (line: string) => {
			adapter.received(line);
			seen.push(statusOf(adapter));
		};
		receive(result());
		// A result of no turn of the model's, then the turn on the last one.
		receive(init());
		receive(result({ num_turns: 0, result: "" }));
		receive(init());
		expect(seen).toEqual(Array(4).fill("background"));
		receive(assistantLine("m3", [{ type: "text", text: "told" }]));
		expect(seen.at(-1)).toBe("working");
		receive(result());
		receive(sessionState("idle"));
		expect(seen.at(-1)).toBe("idle");
	});

	it("is idle at once when a task was stopped: the CLI starts no turn on it", () => {
		const adapter = serverLeftRunning();
		adapter.received(sessionState("idle"));
		endedAs(adapter, "b1", "stopped");
		expect(statusOf(adapter)).toBe("idle");
	});

	it("does not wait to be told of what is no activity, nor of a run its subagent is told of", () => {
		const adapter = serverLeftRunning();
		adapter.received(sessionState("idle"));
		const list = (...tasks: object[]) =>
			adapter.received(system("background_tasks_changed", { tasks }));
		const watcher = {
			task_id: "w1",
			task_type: "monitor",
			description: "live updates",
			ambient: true,
		};
		const nested = {
			task_id: "b2",
			task_type: "local_bash",
			description: "sleep",
			parent_task_id: "a1",
		};
		const helper = {
			task_id: "a1",
			task_type: "local_agent",
			description: "helper",
		};
		const end = (id: string) =>
			adapter.received(
				system("task_updated", {
					task_id: id,
					patch: { status: "completed" },
				}),
			);
		list(watcher, nested, helper);
		end("w1");
		end("b2");
		list(helper);
		expect(adapter.transcript.backgroundTasks.map((task) => task.id)).toEqual([
			"a1",
		]);
	});

	it("with a CLI that never says it has nothing left to do, holds a task ended at rest until the next turn", () => {
		const adapter = serverLeftRunning();
		// An older one empties the list before it says how the task ended.
		adapter.received(listed());
		adapter.received(
			system("task_notification", { task_id: "b1", status: "completed" }),
		);
		expect(statusOf(adapter)).toBe("background");
		adapter.received(assistantLine("m2", [{ type: "text", text: "over" }]));
		adapter.received(result());
		expect(statusOf(adapter)).toBe("idle");
	});

	it("names a subagent's task and a workflow's by DevHub's names, and any other kind by the CLI's own", () => {
		const adapter = inTurn();
		adapter.received(
			listed(
				["a1", "local_agent", "Research the parser"],
				["w1", "local_workflow", "Nightly checks"],
				["m1", "monitor", "Live updates"],
			),
		);
		expect(
			adapter.transcript.backgroundTasks.map((task) => [task.id, task.kind]),
		).toEqual([
			["a1", "subagent"],
			["w1", "workflow"],
			["m1", "monitor"],
		]);
	});

	it("counts a teammate at work, and not one that sits idle", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_tm", "Agent", {
					description: "research",
					prompt: "look into it",
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_tm", "Spawned successfully.")),
				tool_use_result: {
					status: "teammate_spawned",
					name: "researcher",
					teammate_id: "researcher@team",
				},
			}),
		);
		adapter.received(result());
		expect(adapter.transcript.backgroundTasks).toEqual([
			{
				id: "teammate:researcher",
				kind: "teammate",
				title: "research",
				call: entryId("tool:toolu_tm"),
				// `stop_task` is documented for the CLI's own tasks, not teammates.
				stoppable: { reason: "チームメイトはここからは止められません。" },
			},
		]);
		expect(conversationStatus(adapter.transcript)).toBe("background");
		adapter.received(
			echo(
				`<teammate-message teammate_id="researcher" color="blue" summary="idle">\n${JSON.stringify({ type: "idle_notification", from: "researcher", idleReason: "available", timestamp: "t" })}\n</teammate-message>`,
				"u-idle",
			),
		);
		expect(adapter.transcript.backgroundTasks).toEqual([]);
		expect(conversationStatus(adapter.transcript)).toBe("idle");
	});

	it("ends with the CLI that ran it, when the conversation is taken back past its call", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init({ claude_code_version: "2.1.282" }));
		perform(adapter, {
			kind: "send",
			text: "go",
			images: [],
			origin: "person",
		});
		adapter.received(echo("go", "u-go"));
		adapter.received(
			assistantLine(
				"m",
				[
					toolUse("toolu_bg", "Bash", {
						command: "npm run dev",
						run_in_background: true,
					}),
				],
				null,
				{ uuid: "a1" },
			),
		);
		adapter.received(listed(["b1", "local_bash", "dev server"]));
		adapter.received(
			system("task_started", { task_id: "b1", tool_use_id: "toolu_bg" }),
		);
		adapter.received(result());
		const plan = adapter.rewind(entryId("user:u-go"));
		if (plan.kind !== "restart") throw new Error("not a restart");
		adapter.received(plan.mark[0]!);
		expect(adapter.transcript.backgroundTasks).toEqual([]);
		expect(adapter.transcript.entries).toEqual([]);
	});

	it("stops a task the CLI lists with its `stop_task` request, and lets it go only when the CLI says it stopped", () => {
		const adapter = serverLeftRunning();
		const [line] = perform(adapter, { kind: "stop-task", task: "b1" });
		const written = JSON.parse(line!) as {
			type: string;
			request_id: string;
			request: unknown;
		};
		expect(written.type).toBe("control_request");
		expect(written.request).toEqual({ subtype: "stop_task", task_id: "b1" });
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: written.request_id,
					response: {},
				},
			}),
		);
		// Asked, not done: the task is listed until the CLI says otherwise.
		expect(adapter.transcript.backgroundTasks.map((task) => task.id)).toEqual([
			"b1",
		]);
		adapter.received(
			system("task_notification", {
				task_id: "b1",
				status: "stopped",
				summary: "Start the dev server",
			}),
		);
		adapter.received(listed());
		expect(adapter.transcript.backgroundTasks).toEqual([]);
		expect(
			(entry(adapter, "tool:toolu_bg") as ToolEntry).background?.state,
		).toBe("interrupted");
	});

	it("says so when the CLI refuses to stop a task, and keeps it listed", () => {
		const adapter = serverLeftRunning();
		const [line] = perform(adapter, { kind: "stop-task", task: "b1" });
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "error",
					request_id: (JSON.parse(line!) as { request_id: string }).request_id,
					error: "No task found with ID: b1",
				},
			}),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "error",
			text: NOTICE_WORDS.operationRefused("Claude", "").text,
			detail: expect.stringContaining(
				"refused stop_task: No task found with ID: b1",
			),
		});
		expect(adapter.transcript.backgroundTasks.map((task) => task.id)).toEqual([
			"b1",
		]);
	});

	it("lists a task that does not say its kind, or its description, by what it does say", () => {
		const adapter = inTurn();
		adapter.received(
			system("background_tasks_changed", {
				tasks: [
					{ task_id: "b1", description: "x" },
					{ task_id: "w1", task_type: "local_workflow" },
					{ description: "no id, so nothing to list" },
					{ task_id: "b1", task_type: "local_bash", description: "again" },
				],
			}),
		);
		expect(adapter.transcript.backgroundTasks).toMatchObject([
			{ id: "b1", kind: "task", title: "x" },
			{ id: "w1", title: "w1" },
		]);
		expect(skippedLines(adapter)).toEqual([]);
	});
});

describe("moving what the turn waits on to the background", () => {
	function system(
		subtype: string,
		fields: Record<string, unknown> = {},
	): string {
		return json({ type: "system", subtype, session_id: SESSION, ...fields });
	}

	/**
	 * A foreground Bash command past the 2 s after which the CLI registers it
	 * as a task of its own: `task_started` with `is_backgrounded: false`,
	 * naming the call (as 2.1.325 prints it).
	 */
	function waitingOnBuild(): ClaudeAdapter {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_fg", "Bash", {
					command: "npm run build",
					description: "Build the app",
				}),
			]),
		);
		adapter.received(
			system("task_started", {
				task_id: "b7",
				tool_use_id: "toolu_fg",
				description: "Build the app",
				task_type: "local_bash",
				is_backgrounded: false,
			}),
		);
		return adapter;
	}

	function written(line: string | undefined): {
		request_id: string;
		request: unknown;
	} {
		return JSON.parse(line!) as { request_id: string; request: unknown };
	}

	function answered(requestId: string, response: unknown): string {
		return json({
			type: "control_response",
			response: { subtype: "success", request_id: requestId, response },
		});
	}

	it("offers a foreground command once the CLI has made it a task", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [toolUse("toolu_fg", "Bash", { command: "ls" })]),
		);
		// Not yet a task: nothing the CLI could move.
		expect(adapter.transcript.foregroundTasks).toEqual([]);
		const waiting = waitingOnBuild();
		expect(waiting.transcript.foregroundTasks).toEqual([
			{ id: "b7", call: entryId("tool:toolu_fg") },
		]);
	});

	it("does not offer a task registered in the background", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Bash", {
					command: "npm run dev",
					run_in_background: true,
				}),
			]),
		);
		adapter.received(
			system("task_started", {
				task_id: "b1",
				tool_use_id: "toolu_bg",
				task_type: "local_bash",
				is_backgrounded: true,
			}),
		);
		expect(adapter.transcript.foregroundTasks).toEqual([]);
	});

	it("asks the CLI with `background_tasks` naming the call, and the call goes on in the background", () => {
		const adapter = waitingOnBuild();
		const [line] = perform(adapter, {
			kind: "background",
			call: entryId("tool:toolu_fg"),
		});
		const request = written(line);
		expect(request.request).toEqual({
			subtype: "background_tasks",
			tool_use_id: "toolu_fg",
		});
		adapter.received(answered(request.request_id, { backgrounded: true }));
		// What the CLI prints as the command moves: the patch, the list, and
		// the call's result naming its task.
		adapter.received(
			system("task_updated", {
				task_id: "b7",
				patch: { is_backgrounded: true },
			}),
		);
		expect(adapter.transcript.foregroundTasks).toEqual([]);
		adapter.received(
			system("background_tasks_changed", {
				tasks: [
					{
						task_id: "b7",
						task_type: "local_bash",
						description: "Build the app",
					},
				],
			}),
		);
		adapter.received(
			json({
				type: "user",
				message: {
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "toolu_fg",
							content:
								"Command was moved to the background (ID: b7) after running for 4s. Output is being written to: /tmp/b7.output.",
							is_error: false,
						},
					],
				},
				parent_tool_use_id: null,
				session_id: SESSION,
				tool_use_result: {
					stdout: "",
					stderr: "",
					interrupted: false,
					backgroundTaskId: "b7",
					backgroundedByUser: true,
				},
			}),
		);
		expect(entry(adapter, "tool:toolu_fg")).toMatchObject({
			status: "succeeded",
			background: { state: "running" },
		});
		expect(workState(entry(adapter, "tool:toolu_fg") as ToolEntry)).toBe(
			"running",
		);
		expect(adapter.transcript.backgroundTasks).toMatchObject([
			{ id: "b7", kind: "shell", call: entryId("tool:toolu_fg") },
		]);
		// The turn is not over: it goes on with the call returned.
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
	});

	it("moves everything the turn waits on with no call named (Ctrl+B)", () => {
		const adapter = waitingOnBuild();
		const [line] = perform(adapter, { kind: "background", call: undefined });
		expect(written(line).request).toEqual({ subtype: "background_tasks" });
	});

	it("stops offering a call once it has returned, or its task has ended", () => {
		const returned = waitingOnBuild();
		returned.received(toolResult("toolu_fg", "built"));
		expect(returned.transcript.foregroundTasks).toEqual([]);

		const ended = waitingOnBuild();
		ended.received(
			system("task_notification", {
				task_id: "b7",
				tool_use_id: "toolu_fg",
				status: "completed",
				summary: "Build the app",
			}),
		);
		expect(ended.transcript.foregroundTasks).toEqual([]);

		const over = waitingOnBuild();
		over.received(result());
		expect(over.transcript.foregroundTasks).toEqual([]);
	});

	it("says so quietly when the call had returned before the CLI was asked", () => {
		const adapter = waitingOnBuild();
		const [line] = perform(adapter, {
			kind: "background",
			call: entryId("tool:toolu_fg"),
		});
		adapter.received(
			answered(written(line).request_id, { backgrounded: false }),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "info",
			text: NOTICE_WORDS.nothingBackgrounded().text,
		});
	});

	it("says so when the CLI refuses", () => {
		const adapter = waitingOnBuild();
		const [line] = perform(adapter, { kind: "background", call: undefined });
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "error",
					request_id: written(line).request_id,
					error: "Background tasks are disabled in this session.",
				},
			}),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "error",
			text: NOTICE_WORDS.operationRefused("Claude", "").text,
			detail: expect.stringContaining(
				"refused background_tasks: Background tasks are disabled in this session.",
			),
		});
	});
});

describe("a Workflow call", () => {
	function running(): ClaudeAdapter {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_01RKB39xUL6X9SrfrG4eqyvo", "Workflow", {
					script: "export const meta = { name: 'greet' }",
				}),
			]),
		);
		return adapter;
	}
	const WORKFLOW = "tool:toolu_01RKB39xUL6X9SrfrG4eqyvo";
	const lines = fixture("claude-workflow-run.capture.ndjson");

	it("follows the run's phases and agents as the CLI reports them", () => {
		const adapter = running();
		play(adapter, lines.slice(0, 2));
		const live = (entry(adapter, WORKFLOW) as ToolEntry).workflow!;
		expect(live).toMatchObject({
			name: "greet",
			description:
				"Draft a haiku about red and blue in parallel, then pick the better one",
			state: "running",
			phases: [
				{ index: 1, title: "Draft" },
				{ index: 2, title: "Pick" },
			],
		});
		expect(live.agents.map((each) => [each.label, each.state])).toEqual([
			["haiku:red", "running"],
			["haiku:blue", "queued"],
		]);
		expect((entry(adapter, WORKFLOW) as ToolEntry).background?.state).toBe(
			"running",
		);
	});

	it("keeps the last rows through a progress tick that carries none, and ends with the final rows", () => {
		const adapter = running();
		play(adapter, lines);
		const done = (entry(adapter, WORKFLOW) as ToolEntry).workflow!;
		expect(done.state).toBe("succeeded");
		expect(done.summary).toBe(
			'Dynamic workflow "Draft a haiku about red and blue in parallel, then pick the better one" completed',
		);
		expect(done.tokens).toBe(84620);
		expect(
			done.agents.map((each) => [each.label, each.phase, each.state]),
		).toEqual([
			["haiku:red", 1, "done"],
			["haiku:blue", 1, "done"],
			["pick", 2, "done"],
		]);
		expect(done.agents[0]!.result).toMatch(/^Red lantern glows/);
	});

	it("reads a row it does not know as no row, and goes on", () => {
		const adapter = running();
		adapter.received(
			json({
				type: "system",
				subtype: "task_progress",
				task_id: "w",
				tool_use_id: "toolu_01RKB39xUL6X9SrfrG4eqyvo",
				workflow_progress: [
					{ type: "workflow_hologram", index: 1 },
					{ type: "workflow_agent", label: "no index" },
					{ type: "workflow_agent", index: 3, state: "error", error: "boom" },
				],
				session_id: "s",
			}),
		);
		const run = (entry(adapter, WORKFLOW) as ToolEntry).workflow!;
		expect(run.agents).toMatchObject([
			{ index: 3, label: "エージェント 3", state: "failed", error: "boom" },
		]);
		expect(skippedLines(adapter)).toEqual([]);
	});
});

describe("a subagent woken again by SendMessage", () => {
	function task(subtype: string, fields: Record<string, unknown>): string {
		return json({ type: "system", subtype, session_id: SESSION, ...fields });
	}

	/** Launch in the background, fail, wake it with SendMessage, work, finish. */
	function play(adapter: ClaudeAdapter): string[] {
		const seen: string[] = [];
		const look = () => {
			const agent = entry(adapter, "tool:toolu_agent") as ToolEntry;
			const send = adapter.transcript.entries.find(
				(each) => each.id === "tool:toolu_send",
			) as ToolEntry | undefined;
			seen.push(
				[
					`agent ${agent.spawns!.state}`,
					`send ${send?.status ?? "-"}/${send?.background?.state ?? "-"}`,
					`bar ${adapter.transcript.backgroundTasks.map((each) => each.call ?? "-").join(",")}`,
				].join(" "),
			);
		};
		adapter.received(
			assistantLine("m1", [
				toolUse("toolu_agent", "Agent", {
					description: "Survey",
					prompt: "survey it",
					subagent_type: "general",
					run_in_background: true,
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_agent", "Async agent launched")),
				tool_use_result: {
					isAsync: true,
					status: "async_launched",
					agentId: "agent-x",
				},
			}),
		);
		adapter.received(
			task("task_notification", {
				task_id: "agent-x",
				tool_use_id: "toolu_agent",
				status: "failed",
				summary: "It stopped.",
			}),
		);
		look();
		adapter.received(
			assistantLine("m2", [
				toolUse("toolu_send", "SendMessage", {
					to: "agent-x",
					message: "try again",
				}),
			]),
		);
		adapter.received(
			task("task_started", {
				task_id: "agent-x",
				tool_use_id: "toolu_send",
				task_type: "local_agent",
				description: "Survey",
			}),
		);
		adapter.received(
			task("background_tasks_changed", {
				tasks: [
					{
						task_id: "agent-x",
						task_type: "local_agent",
						description: "Survey",
					},
				],
			}),
		);
		adapter.received(toolResult("toolu_send", "Message sent."));
		look();
		adapter.received(
			task("task_progress", {
				task_id: "agent-x",
				tool_use_id: "toolu_send",
				description: "Survey",
			}),
		);
		look();
		adapter.received(
			task("task_notification", {
				task_id: "agent-x",
				tool_use_id: "toolu_send",
				status: "completed",
				summary: "Done this time.",
			}),
		);
		adapter.received(task("background_tasks_changed", { tasks: [] }));
		look();
		return seen;
	}

	const STATES = [
		"agent failed send -/- bar ",
		"agent running send succeeded/- bar tool:toolu_agent",
		"agent running send succeeded/- bar tool:toolu_agent",
		"agent succeeded send succeeded/- bar ",
	];

	it("is the subagent the Agent call started, running again and then done, and the SendMessage call only a message", () => {
		expect(play(inTurn())).toEqual(STATES);
	});

	it("reads the same in a replay", () => {
		play(inTurn());
		expect(play(inTurn())).toEqual(STATES);
	});
});

describe("a subagent whose Agent call this transcript never drew", () => {
	function task(subtype: string, fields: Record<string, unknown>): string {
		return json({ type: "system", subtype, session_id: SESSION, ...fields });
	}

	/**
	 * The shape seen: the Agent call that started "agent-old" is not in what
	 * DevHub read (it came before the history drawn, or a rewind cut it), and
	 * SendMessage wakes the subagent, whose messages name that call.
	 */
	function lines(): string[] {
		return [
			assistantLine("m1", [
				toolUse("toolu_send", "SendMessage", {
					to: "agent-old",
					message: "one more thing",
				}),
			]),
			task("task_started", {
				task_id: "agent-old",
				tool_use_id: "toolu_send",
				task_type: "local_agent",
				description: "Survey",
			}),
			toolResult("toolu_send", "Message sent."),
			stream({ type: "message_start", message: { id: "s1" } }, "toolu_earlier"),
			stream(
				{
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "" },
				},
				"toolu_earlier",
			),
			stream(
				{
					type: "content_block_delta",
					index: 0,
					delta: { type: "text_delta", text: "Looking again." },
				},
				"toolu_earlier",
			),
			assistantLine(
				"s1",
				[
					{ type: "text", text: "Looking again." },
					toolUse("toolu_sub_bash", "Bash", { command: "ls" }),
				],
				"toolu_earlier",
			),
			json({
				type: "user",
				message: {
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "toolu_sub_bash",
							content: "a.txt",
							is_error: false,
						},
					],
				},
				parent_tool_use_id: "toolu_earlier",
				session_id: SESSION,
			}),
			assistantLine(
				"s2",
				[{ type: "text", text: "Found it." }],
				"toolu_earlier",
			),
			task("task_notification", {
				task_id: "agent-old",
				tool_use_id: "toolu_send",
				status: "completed",
				summary: "Found it.",
			}),
			result(),
		];
	}

	function played(): ClaudeAdapter {
		const adapter = inTurn();
		for (const line of lines()) adapter.received(line);
		return adapter;
	}

	it("draws that call where its subagent is first heard of, and the subagent's messages under it", () => {
		const adapter = played();
		const earlier = entry(adapter, "tool:toolu_earlier") as ToolEntry;
		expect(earlier).toMatchObject({
			parent: null,
			tool: "Agent",
			title: "Agent: このセッションで以前に始めたサブエージェント",
			status: "succeeded",
			spawns: {
				label: "このセッションで以前に始めたサブエージェント",
				state: "unknown",
			},
		});
		expect(
			childrenOf(adapter.transcript, entryId("tool:toolu_earlier")).map(
				(each) => each.id,
			),
		).toEqual(["assistant:s1:0", "tool:toolu_sub_bash", "assistant:s2:0"]);
		expect(entry(adapter, "tool:toolu_sub_bash")).toMatchObject({
			status: "succeeded",
		});
		expect(childrenOf(adapter.transcript, null).map((each) => each.id)).toEqual(
			["user:u-go", "tool:toolu_send", "tool:toolu_earlier", "turn:1"],
		);
		expect(conversationStatus(adapter.transcript)).not.toBe("broken");
	});

	it("reads the same in a replay", () => {
		const live = played();
		const replayed = played();
		expect(replayed.transcript).toEqual(live.transcript);
	});
});

describe("a Workflow run with many background subagents", () => {
	const LINES = fixture("claude-workflow-background.handwritten.ndjson");

	it("is followed to the end, and the next turn works as ever", () => {
		const adapter = new ClaudeAdapter("boot");
		// Every line taken: none throws, none leaves the adapter spent.
		expect(() => play(adapter, LINES)).not.toThrow();
		const { transcript } = adapter;
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
		const ends = transcript.entries.filter((each) => each.kind === "turn-end");
		expect(
			ends.map((each) => each.kind === "turn-end" && each.outcome),
		).toEqual(["completed", "completed", "completed"]);
		expect(transcript.entries.at(-2)).toMatchObject({
			kind: "assistant",
			blocks: [{ kind: "text", markdown: "All twelve packages pass." }],
		});
		expect(transcript.backgroundTasks).toEqual([]);
	});

	it("draws what it could read, and puts what it could not somewhere", () => {
		const adapter = new ClaudeAdapter("boot");
		const listed: (readonly string[])[] = [];
		for (const { side, line } of LINES) {
			if (side === "sent") adapter.sent(line);
			else adapter.received(line);
			listed.push(adapter.transcript.backgroundTasks.map((each) => each.id));
		}
		// The workflow's task listed once, with no description of its own.
		expect(listed).toContainEqual(["wf_1"]);
		// The workflow ended with its notification.
		expect(entry(adapter, "tool:toolu_wf")).toMatchObject({
			status: "succeeded",
		});
		// Subagents whose calls were never drawn get a card of their own…
		expect(entry(adapter, "tool:toolu_sub_a")).toMatchObject({
			tool: "Agent",
			spawns: { state: "unknown" },
		});
		expect(entry(adapter, "assistant:msg_sa:0")).toMatchObject({
			parent: "tool:toolu_sub_a",
			blocks: [{ kind: "text", markdown: "Reviewing pkg-a" }],
		});
		expect(entry(adapter, "tool:toolu_sub_c")).toMatchObject({
			tool: "Agent",
		});
		// …and a result for a call never seen, a call of its own.
		expect(entry(adapter, "tool:toolu_never_seen")).toMatchObject({
			status: "succeeded",
		});
		// What could not be read at all is said once each, with the line.
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining('"(not JSON)" line'),
			expect.stringContaining('"result/success" line'),
		]);
		expect(
			adapter.transcript.entries.filter(
				(each) =>
					each.kind === "notice" &&
					noticeAccount(each).includes("workflow_status"),
			),
		).toHaveLength(1);
	});
});
