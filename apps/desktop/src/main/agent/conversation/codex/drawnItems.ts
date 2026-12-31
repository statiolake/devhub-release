/**
 * Codex's items as the transcript draws them: from the start of each, through
 * the deltas that grow it, to its completion, which says it whole.
 */

import { fileDiffs, type CodexFileChange, type Item } from "./items.js";
import { timeLength } from "../../../../model/amounts.js";
import { withTurnEnded } from "../../../../model/transcriptFold.js";
import type { JsonValue } from "../../../../model/jsonValue.js";
import {
	argumentsOf,
	COLLAB_TITLES,
	collabStatus,
	commandPart,
	commandStatus,
	imageGenerationOutput,
	imageGenerationStatus,
	mcpParts,
	subagentState,
	toolCallStatus,
} from "./itemWords.js";
import { rawEntry } from "./entryIds.js";
import type {
	PatchUpdated,
	PlanUpdated,
	ReasoningDelta,
	TextDelta,
} from "./decode.js";
import {
	itemEntryId,
	type ChildThreads,
	type ItemOfThread,
} from "./childThreads.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import {
	callTarget,
	firstLine,
	mcpToolTitle,
	titled,
	toolTitle,
} from "../toolTitle.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	toolEntry,
	entryId,
	imageAtPath,
	type AssistantBlock,
	type EntryId,
	type SubagentInfo,
	type ToolEntry,
	type ToolOutput,
	type ToolStatus,
	type TranscriptEntry,
	isSpawn,
	type CallTitle,
} from "../../../../model/conversation.js";

export type ItemPhase = "started" | "completed";

export class DrawnItems {
	private readonly commandOutput = new Map<EntryId, string>();

	private readonly fileChanges = new Map<EntryId, readonly CodexFileChange[]>();

	/** By thread: one runs one turn at a time. */
	private readonly unfinished = new Map<string, Set<EntryId>>();

	constructor(
		private readonly writer: TranscriptWriter,
		private readonly children: ChildThreads,
		private readonly readPast: (key: string, text: string) => void,
	) {}

	serverReplaced(): void {
		this.unfinished.clear();
	}

	forget(): void {
		this.unfinished.clear();
		this.commandOutput.clear();
		this.fileChanges.clear();
	}

	changesOf(of: ItemOfThread): readonly CodexFileChange[] {
		return this.fileChanges.get(itemEntryId(of.threadId, of.itemId)) ?? [];
	}

	turnEnded(threadId: string): void {
		this.writer.turnLeft(
			[...(this.unfinished.get(threadId) ?? [])].flatMap(
				(id) => this.writer.entry(id) ?? [],
			),
		);
		this.unfinished.delete(threadId);
	}

	put(entry: TranscriptEntry, threadId: string): void {
		this.writer.emit({ kind: "entry", entry });
		const set = this.unfinished.get(threadId) ?? new Set<EntryId>();
		if (withTurnEnded(entry) !== entry) set.add(entry.id);
		else set.delete(entry.id);
		this.unfinished.set(threadId, set);
	}

	/**
	 * A message of the person's is drawn by the adapter (`put`), which knows
	 * whether DevHub wrote it.
	 */
	item(
		threadId: string,
		item: Exclude<Item, { type: "userMessage" | "unreadable" }>,
		phase: ItemPhase,
	): void {
		const id = itemEntryId(threadId, item.id);
		const parentId = this.children.parentOf(threadId);
		if (parentId === undefined) {
			throw new Error(
				`item ${item.id} of thread ${threadId} was drawn before that thread was placed`,
			);
		}
		const streaming = phase === "started";
		switch (item.type) {
			case "agentMessage":
			case "plan":
				return this.put(
					{
						kind: "assistant",
						id,
						parentId,
						blocks: [{ kind: "text", markdown: item.text }],
						streaming,
					},
					threadId,
				);
			case "reasoning": {
				this.put(
					{
						kind: "assistant",
						id,
						parentId,
						blocks: item.summary.map((text) => ({ kind: "thinking", text })),
						streaming,
					},
					threadId,
				);
				const rawId = rawEntry(id);
				if (item.content.length > 0 || this.writer.entry(rawId) !== undefined) {
					this.put(
						{
							kind: "assistant",
							id: rawId,
							parentId,
							blocks: item.content.map((text) => ({ kind: "thinking", text })),
							streaming,
						},
						threadId,
					);
				}
				return;
			}
			case "commandExecution": {
				const streamed = this.commandOutput.get(id);
				const output =
					item.aggregatedOutput !== null ||
					item.exitCode !== null ||
					streamed !== undefined
						? [
								commandPart(
									item.exitCode ?? undefined,
									item.aggregatedOutput ?? streamed ?? "",
								),
							]
						: undefined;
				if (phase === "completed") this.commandOutput.delete(id);
				return this.put(
					this.tool(
						id,
						parentId,
						"commandExecution",
						{ target: item.command },
						{ command: item.command, cwd: item.cwd },
						commandStatus(item.status, streaming),
						output,
					),
					threadId,
				);
			}
			case "fileChange": {
				this.fileChanges.set(id, item.changes);
				return this.put(
					this.fileChangeEntry(
						id,
						parentId,
						item.changes,
						commandStatus(item.status, streaming),
					),
					threadId,
				);
			}
			case "mcpToolCall": {
				const output: ToolOutput | undefined =
					item.error !== null
						? [{ kind: "text", text: item.error }]
						: item.result === null
							? undefined
							: mcpParts(item.result);
				return this.put(
					this.tool(
						id,
						parentId,
						`mcp:${item.server}/${item.tool}`,
						mcpToolTitle(item.server, item.tool, argumentsOf(item.arguments)),
						item.arguments,
						toolCallStatus(item.status, streaming),
						output,
					),
					threadId,
				);
			}
			case "dynamicToolCall":
				return this.put(
					this.tool(
						id,
						parentId,
						item.namespace === null
							? item.tool
							: `${item.namespace}/${item.tool}`,
						toolTitle(item.tool, argumentsOf(item.arguments)),
						item.arguments,
						toolCallStatus(item.status, streaming),
						item.output.length === 0
							? undefined
							: [{ kind: "text", text: item.output.join("\n") }],
					),
					threadId,
				);
			case "collabAgentToolCall":
				return this.onCollab(id, parentId, threadId, item, streaming);
			case "subAgentActivity":
				return this.onSubagentActivity(id, parentId, threadId, item);
			case "webSearch":
				return this.put(
					this.tool(
						id,
						parentId,
						"webSearch",
						item.query === "" && item.url !== null
							? titled("Open", item.url)
							: titled("Search", item.query),
						item.url === null
							? { query: item.query }
							: { query: item.query, url: item.url },
						streaming ? "running" : "succeeded",
						item.results === null
							? undefined
							: [
									{
										kind: "text",
										text: JSON.stringify(item.results, null, 2),
									},
								],
					),
					threadId,
				);
			case "imageView":
				return this.put(
					this.tool(
						id,
						parentId,
						"imageView",
						titled("画像を見る", item.path),
						{ path: item.path },
						streaming ? "running" : "succeeded",
						[{ kind: "image", image: imageAtPath(item.path) }],
					),
					threadId,
				);
			case "imageGeneration":
				return this.put(
					this.tool(
						id,
						parentId,
						"imageGeneration",
						titled("画像を生成", firstLine(item.revisedPrompt)),
						{ revisedPrompt: item.revisedPrompt },
						imageGenerationStatus(item, streaming),
						imageGenerationOutput(item),
					),
					threadId,
				);
			case "sleep":
				return this.put(
					this.tool(
						id,
						parentId,
						"sleep",
						{
							target: `Sleep ${timeLength(item.durationMs, { language: "en" })}`,
						},
						{ durationMs: item.durationMs },
						streaming ? "running" : "succeeded",
						undefined,
					),
					threadId,
				);
			case "enteredReviewMode":
				return this.writer.notice(
					"info",
					NOTICE_WORDS.reviewStarted(item.review),
					undefined,
					undefined,
					{ parentId, id },
				);
			case "exitedReviewMode":
				return this.writer.notice(
					"info",
					NOTICE_WORDS.reviewDone(item.review),
					undefined,
					undefined,
					{ parentId, id },
				);
			case "contextCompaction":
				return this.put(
					{
						kind: "compaction",
						id,
						parentId,
						trigger: undefined,
						preTokens: undefined,
						postTokens: undefined,
					},
					threadId,
				);
			case "other":
				return this.writer.notice(
					"info",
					NOTICE_WORDS.undrawn(this.writer.agent),
					`${this.writer.program} ${item.itemType} item`,
					item.raw,
					{ parentId, id },
				);
			case "unknown":
				return this.writer.notice(
					"warning",
					NOTICE_WORDS.unread(this.writer.agent),
					`${this.writer.program} sent a \`${item.itemType}\` item, which DevHub does not know.`,
					item.raw,
					{ parentId, id },
				);
		}
	}

	unreadable(
		threadId: string,
		item: Extract<Item, { type: "unreadable" }>,
	): void {
		this.writer.notice(
			"warning",
			NOTICE_WORDS.unread(this.writer.agent),
			`${this.writer.program} sent a \`${item.itemType}\` item DevHub cannot read (${item.reason}).`,
			item.raw,
			{
				...this.children.under(threadId),
				// Apart from the item's own entry, which a readable start or
				// completion of the same item may draw as its kind. One with no
				// id is told from no other, so each is said.
				...(item.id === null
					? {}
					: {
							id: entryId(`${itemEntryId(threadId, item.id)}#unreadable`),
						}),
			},
		);
	}

	private tool(
		id: EntryId,
		parentId: EntryId | null,
		tool: string,
		title: CallTitle,
		input: JsonValue,
		status: ToolStatus,
		output: ToolEntry["output"],
		spawns: SubagentInfo | undefined = undefined,
		change: ToolEntry["change"] = undefined,
	): ToolEntry {
		// Codex tells of no background task but a subagent's, sandboxes a turn
		// and not a call, and has its plan and its questions apart from calls.
		return toolEntry({
			id,
			parentId,
			tool,
			title,
			input,
			target: callTarget(input),
			status,
			output,
			spawns,
			change,
		});
	}

	private fileChangeEntry(
		id: EntryId,
		parentId: EntryId | null,
		changes: readonly CodexFileChange[],
		status: ToolStatus,
	): ToolEntry {
		const title =
			changes.length === 1
				? titled("Edit", changes[0]!.path)
				: { target: `Edit ${changes.length} files` };
		return this.tool(
			id,
			parentId,
			"fileChange",
			title,
			{
				changes: changes.map((change) => ({
					path: change.path,
					kind: change.kind,
				})),
			},
			status,
			undefined,
			undefined,
			fileDiffs(changes),
		);
	}

	private onCollab(
		id: EntryId,
		parentId: EntryId | null,
		threadId: string,
		item: Extract<Item, { type: "collabAgentToolCall" }>,
		streaming: boolean,
	): void {
		let spawns: SubagentInfo | undefined;
		if (item.tool === "spawnAgent") {
			const receiver = item.receiverThreadIds[0];
			const agentState =
				receiver === undefined ? undefined : item.agentsStates[receiver];
			spawns = {
				label:
					(receiver === undefined
						? undefined
						: this.children.labelOf(receiver)) ?? "subagent",
				prompt: item.prompt ?? "",
				model: item.model ?? undefined,
				state:
					agentState !== undefined
						? subagentState(agentState)
						: item.status === "failed"
							? "failed"
							: "running",
				takesMessages:
					receiver !== undefined && this.children.canTakeMessages(receiver),
			};
		}
		this.put(
			this.tool(
				id,
				parentId,
				item.tool,
				titled(COLLAB_TITLES[item.tool], firstLine(item.prompt)),
				{
					prompt: item.prompt,
					model: item.model,
					receiverThreadIds: item.receiverThreadIds,
				},
				collabStatus(item.status, streaming),
				undefined,
				spawns,
			),
			threadId,
		);
		if (item.tool === "spawnAgent") {
			for (const receiver of item.receiverThreadIds)
				this.children.link(receiver, id);
		}
		// Any collab call may report on agents another call started.
		for (const [agent, status] of Object.entries(item.agentsStates)) {
			if (this.children.callOf(agent) !== id)
				this.children.setState(agent, subagentState(status), undefined);
		}
	}

	/**
	 * As multi-agent v2 reports its calls instead of a `collabAgentToolCall`.
	 * `started` is the spawn call itself, by its call id. `interacted` (a message
	 * or a follow-up task) and `interrupted` are calls about a subagent already
	 * started; its state follows its thread's turns, since a message need not
	 * start one. `completed` is not a call but a turn of the subagent's having
	 * ended, which its own `turn/completed` says too.
	 */
	private onSubagentActivity(
		id: EntryId,
		parentId: EntryId | null,
		threadId: string,
		item: Extract<Item, { type: "subAgentActivity" }>,
	): void {
		const child = item.agentThreadId;
		this.children.relabel(child, item.agentPath);
		const input = { agentThreadId: child, agentPath: item.agentPath };
		switch (item.kind) {
			case "started": {
				// Its start and its completion each say it: the second keeps
				// what the subagent's thread said in between.
				const drawn = this.writer.entry(id);
				this.put(
					this.tool(
						id,
						parentId,
						"spawnAgent",
						titled(COLLAB_TITLES.spawnAgent, item.agentPath),
						input,
						"succeeded",
						undefined,
						isSpawn(drawn)
							? drawn.spawns
							: {
									label: item.agentPath,
									prompt: "",
									model: undefined,
									state: "running",
									takesMessages: this.children.canTakeMessages(child),
								},
					),
					threadId,
				);
				return this.children.link(child, id);
			}
			case "interacted":
			case "interrupted": {
				const tool =
					item.kind === "interacted" ? "sendMessage" : "interruptAgent";
				return this.put(
					this.tool(
						id,
						parentId,
						tool,
						titled(COLLAB_TITLES[tool], item.agentPath),
						input,
						"succeeded",
						undefined,
					),
					threadId,
				);
			}
			case "completed":
				if (this.children.turnOf(child) !== undefined) return;
				return this.children.setState(child, "succeeded", item);
		}
	}

	/**
	 * The streaming assistant entry a delta is for, or — for a message that
	 * never started, or has ended (its turn ended first) — none: the item's
	 * completion says it whole, and the delta is read past.
	 */
	private streamingEntry(
		of: ItemOfThread,
		entryId: EntryId = itemEntryId(of.threadId, of.itemId),
	) {
		const found = this.writer.entry(entryId);
		if (found?.kind !== "assistant" || !found.streaming) {
			this.readPast(
				`delta/${of.threadId}/${of.itemId}`,
				`${this.writer.program} streamed into ${of.itemId}, which is ${found === undefined ? "not a message that started" : found.kind === "assistant" ? "a message that has ended" : `a ${found.kind} entry`}; DevHub read past it.`,
			);
			return undefined;
		}
		return found;
	}

	text({ threadId, itemId, delta }: TextDelta): void {
		// A thread not yet placed: its item's completion, held, says it whole.
		if (!this.children.placed(threadId)) return;
		const entry = this.streamingEntry({ threadId, itemId });
		if (entry === undefined) return;
		this.writer.emit({
			kind: "text-delta",
			entryId: entry.id,
			block: 0,
			text: delta,
		});
	}

	reasoningBlock(of: ItemOfThread, index: number, raw: boolean) {
		if (!this.children.placed(of.threadId)) return undefined;
		const base = itemEntryId(of.threadId, of.itemId);
		const id = raw ? rawEntry(base) : base;
		if (raw && this.writer.entry(id) === undefined) {
			const summary = this.streamingEntry(of);
			if (summary === undefined) return undefined;
			this.put({ ...summary, id, blocks: [] }, of.threadId);
		}
		const entry = this.streamingEntry(of, id);
		if (entry === undefined) return undefined;
		if (entry.blocks.length <= index) {
			const blocks: AssistantBlock[] = [...entry.blocks];
			while (blocks.length <= index)
				blocks.push({ kind: "thinking", text: "" });
			this.writer.emit({ kind: "entry", entry: { ...entry, blocks } });
		}
		return id;
	}

	reasoning(delta: ReasoningDelta, raw: boolean): void {
		const id = this.reasoningBlock(delta, delta.index, raw);
		if (id === undefined) return;
		this.writer.emit({
			kind: "text-delta",
			entryId: id,
			block: delta.index,
			text: delta.delta,
		});
	}

	commandPrinted({ threadId, itemId, delta }: TextDelta): void {
		if (!this.children.placed(threadId)) return;
		const id = itemEntryId(threadId, itemId);
		const entry = this.writer.entry(id);
		if (entry?.kind !== "tool") {
			return this.readPast(
				`output/${threadId}/${itemId}`,
				`${this.writer.program} sent output for ${itemId}, which is not a command that started; DevHub read past it.`,
			);
		}
		// A command's output can outlive its turn (a turn a usage limit
		// ended while the command ran): it is still the command's, shown
		// under whatever its status is now.
		const output = (this.commandOutput.get(id) ?? "") + delta;
		this.commandOutput.set(id, output);
		this.writer.emit({
			kind: "entry",
			entry: {
				...entry,
				output: [commandPart(undefined, output)],
			},
		});
	}

	patch({ threadId, itemId, changes }: PatchUpdated): void {
		if (!this.children.placed(threadId)) return;
		const id = itemEntryId(threadId, itemId);
		const entry = this.writer.entry(id);
		if (entry?.kind !== "tool") {
			return this.readPast(
				`patch/${threadId}/${itemId}`,
				`${this.writer.program} sent a patch for ${itemId}, which is not a file change that started; DevHub read past it.`,
			);
		}
		this.fileChanges.set(id, changes);
		this.writer.emit({
			kind: "entry",
			entry: this.fileChangeEntry(id, entry.parentId, changes, entry.status),
		});
	}

	plan({ threadId, turnId, plan }: PlanUpdated): void {
		const parentId = this.children.parentOf(threadId)!;
		this.writer.emit({
			kind: "entry",
			entry: {
				kind: "assistant",
				id: entryId(`${threadId}/plan/${turnId}`),
				parentId,
				blocks: [
					{
						kind: "plan",
						steps: plan.map((step) => ({
							text: step.step,
							status:
								step.status === "inProgress" ? "in_progress" : step.status,
						})),
					},
				],
				streaming: false,
			},
		});
	}
}
