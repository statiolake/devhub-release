/**
 * The messages of the model as the transcript draws them: opened and grown by
 * the stream, made final by the complete messages that follow, and taken back
 * when the CLI retracts them. The n-th block of all complete messages with
 * one id is the n-th block that streamed (`adapter.ts`, "Streaming").
 */

import { changeOf, plannedSteps, spawnsOf, toolEntryId } from "./toolCalls.js";
import type { OddLines } from "./oddLines.js";
import {
	RETRACTED_UUID_PREFIX,
	type ClaudeLine,
	type ContentBlock,
	type StreamEvent,
} from "./decode.js";
import type { TranscriptWriter, ReadWhen } from "../transcriptWriter.js";
import { claudeToolTitle } from "./tools.js";
import { toolTarget } from "./toolRequests.js";
import {
	toolEntry,
	entryId,
	entryParent,
	type AssistantBlock,
	type AssistantEntry,
	type ConversationEvent,
	type EntryId,
	type TranscriptEntry,
} from "../../../../model/conversation.js";

/** One block of a message, as far as it has come. */
type Slot =
	| {
			readonly kind: "text" | "thinking";
			readonly entry: EntryId;
			readonly block: number;
			final: boolean;
	  }
	| { readonly kind: "tool"; readonly entry: EntryId; readonly id: string }
	/**
	 * A thinking block with no text yet. The API may withhold thinking and send
	 * only its signature, so the block is drawn once it has something to say,
	 * and never if it has not.
	 */
	| { readonly kind: "unsaid" }
	| { readonly kind: "ignored" };

type ProseSlot = Extract<Slot, { readonly kind: "text" | "thinking" }>;

/** Whether `slot` is words drawn: what one entry's blocks are. */
const isProse = (slot: Slot): slot is ProseSlot =>
	slot.kind === "text" || slot.kind === "thinking";

interface MessageState {
	readonly id: string;
	readonly parent: EntryId | null;
	readonly slots: Map<number, Slot>;
	/** How many of its blocks complete messages have delivered. */
	finals: number;
}

const NOTHING_GONE = { gone: [], messages: new Set<string>() } as const;

/** A block of text or of thinking, as the transcript keeps it. */
const drawnBlock = (
	block: Extract<ContentBlock, { readonly kind: "text" | "thinking" }>,
): AssistantBlock =>
	block.kind === "text"
		? { kind: "text", markdown: block.text }
		: { kind: "thinking", text: block.text };

export class DrawnMessages {
	private readonly messages = new Map<string, MessageState>();

	/**
	 * The entries each assistant line drew, by the first
	 * `RETRACTED_UUID_PREFIX` characters of its uuid: what a retraction
	 * (`retracted_message_uuids`) names.
	 */
	private drawnBy = new Map<string, EntryId[]>();

	/** Entries the CLI took back: nothing more is drawn on them, or under them. */
	private retracted = new Set<EntryId>();

	/** Messages the CLI took back, by id: a line of one draws nothing more. */
	private retractedMessages = new Set<string>();

	/** The message streaming now, per parent (null for the top level). */
	private readonly streaming = new Map<EntryId | null, MessageState>();

	constructor(
		private readonly writer: TranscriptWriter,
		private readonly odd: OddLines,
		/** A tool's result that came as a block of a message ends its call. */
		private readonly toolResult: (
			block: Extract<ContentBlock, { kind: "tool_result" }>,
			path: string,
		) => void,
	) {}

	/** The CLI was replaced: what it was streaming goes no further. */
	cliReplaced(): void {
		this.streaming.clear();
	}

	/** The session was left: no later line is about a message of it. */
	forget(): void {
		this.messages.clear();
	}

	/** Whether the CLI took entry `id` back. */
	isRetracted(id: EntryId): boolean {
		return this.retracted.has(id);
	}

	/** Whether the CLI took the message with this id back: a line of it draws nothing more. */
	isMessageRetracted(id: string): boolean {
		return this.retractedMessages.has(id);
	}

	/** Whether `event` would draw on, or under, an entry the CLI took back. */
	takenBack(event: ConversationEvent): boolean {
		if (this.retracted.size === 0) return false;
		switch (event.type) {
			case "entry": {
				const { id } = event.entry;
				if (this.retracted.has(id)) return true;
				const parent = entryParent(event.entry);
				if (parent === null || !this.retracted.has(parent)) return false;
				this.retracted.add(id);
				return true;
			}
			case "text-delta":
				return this.retracted.has(event.entry);
			case "request-opened":
				return (
					event.request.entry !== undefined &&
					this.retracted.has(event.request.entry)
				);
			default:
				return false;
		}
	}

	/**
	 * Take back what the CLI retracted: the entries the lines with these
	 * uuids drew, and everything under them, out of the conversation. Returns
	 * them, in transcript order, and the messages they were.
	 */
	retract(uuids: readonly string[]): {
		readonly gone: readonly TranscriptEntry[];
		readonly messages: ReadonlySet<string>;
	} {
		const named = new Set(
			uuids.flatMap(
				(uuid) => this.drawnBy.get(uuid.slice(0, RETRACTED_UUID_PREFIX)) ?? [],
			),
		);
		if (named.size === 0) return NOTHING_GONE;
		const gone: TranscriptEntry[] = [];
		for (const entry of this.writer.current.entries) {
			const parent = entryParent(entry);
			if (named.has(entry.id) || (parent !== null && named.has(parent))) {
				named.add(entry.id);
				gone.push(entry);
			}
		}
		if (gone.length === 0) return NOTHING_GONE;
		this.writer.emit({
			type: "retracted",
			entries: gone.map((entry) => entry.id),
		});
		for (const entry of gone) this.retracted.add(entry.id);
		const messages = new Set(
			[...this.messages.values()].flatMap((message) =>
				[...message.slots.values()].some(
					(slot) =>
						(slot.kind === "text" ||
							slot.kind === "thinking" ||
							slot.kind === "tool") &&
						named.has(slot.entry),
				)
					? [message.id]
					: [],
			),
		);
		for (const id of messages) {
			this.retractedMessages.add(id);
			for (const [parent, streaming] of this.streaming)
				if (streaming.id === id) this.streaming.delete(parent);
		}
		return { gone, messages };
	}

	stream(parent: EntryId | null, event: StreamEvent): void {
		switch (event.kind) {
			case "message_start": {
				const message: MessageState = {
					id: event.messageId,
					parent,
					slots: new Map(),
					finals: 0,
				};
				this.messages.set(event.messageId, message);
				this.streaming.set(parent, message);
				return;
			}
			case "block_start": {
				const message = this.streamingUnder(parent, "content_block_start");
				if (message === undefined) return;
				if (message.slots.has(event.index)) {
					return this.odd.skipped(
						"content_block_start twice",
						`block ${String(event.index)} of message ${message.id} started again`,
					);
				}
				return this.openBlock(message, event.index, event.block, false);
			}
			case "delta": {
				const message = this.streamingUnder(parent, "content_block_delta");
				if (message === undefined) return;
				const slot = message.slots.get(event.index);
				// A delta for a block that never started: the complete message
				// that follows says what the block was.
				if (slot === undefined) {
					return this.odd.skipped(
						"content_block_delta before its block",
						`block ${String(event.index)} of message ${message.id} did not start`,
					);
				}
				const { delta } = event;
				switch (delta.kind) {
					case "text":
					case "thinking":
						if (slot.kind === "unsaid" && delta.kind === "thinking") {
							if (delta.text === "") return;
							return this.openBlock(
								message,
								event.index,
								{ kind: "thinking", text: delta.text },
								false,
							);
						}
						if (slot.kind !== delta.kind) {
							return this.odd.skipped(
								"content_block_delta of another kind",
								`a ${delta.kind} delta for the ${slot.kind} block ${String(event.index)} of message ${message.id}`,
							);
						}
						// The block was made final already (its complete message
						// came first): there is nothing streaming to add to.
						if (slot.final) return;
						return this.writer.emit({
							type: "text-delta",
							entry: slot.entry,
							block: slot.block,
							text: delta.text,
						});
					case "unused":
						return;
					case "unknown":
						return this.odd.unknown(delta.key, delta.raw);
				}
				return;
			}
			case "message_stop":
				this.streaming.delete(parent);
				return;
			case "unused":
				return;
			case "unknown":
				return this.odd.unknown(event.key, event.raw);
		}
	}

	/**
	 * The message streaming at `parent`, if one is. A block event with none —
	 * its `message_start` lost, or a subagent's stream interleaved after its
	 * message stopped — is stepped past: the complete message that follows
	 * draws the block all the same.
	 */
	private streamingUnder(
		parent: EntryId | null,
		event: string,
	): MessageState | undefined {
		const message = this.streaming.get(parent);
		if (message === undefined) {
			this.odd.skipped(
				`${event} with no message streaming`,
				`under ${parent ?? "the main conversation"}`,
			);
		}
		return message;
	}

	/** A block first heard of: from its stream start, or whole from a complete message. */
	private openBlock(
		message: MessageState,
		index: number,
		block: ContentBlock,
		final: boolean,
	): void {
		if (block.kind === "thinking" && block.text === "") {
			message.slots.set(
				index,
				final ? { kind: "ignored" } : { kind: "unsaid" },
			);
			return;
		}
		switch (block.kind) {
			case "text":
			case "thinking": {
				const content: AssistantBlock = drawnBlock(block);
				const previous = message.slots.get(index - 1);
				if (previous !== undefined && isProse(previous)) {
					const segment = this.writer.entry(previous.entry) as AssistantEntry;
					const slot = {
						kind: block.kind,
						entry: previous.entry,
						block: segment.blocks.length,
						final,
					};
					message.slots.set(index, slot);
					return this.writer.emit({
						type: "entry",
						entry: {
							...segment,
							blocks: [...segment.blocks, content],
							streaming: this.segmentStreaming(message, previous.entry),
						},
					});
				}
				const id = entryId(`assistant:${message.id}:${index}`);
				message.slots.set(index, {
					kind: block.kind,
					entry: id,
					block: 0,
					final,
				});
				return this.writer.emit({
					type: "entry",
					entry: {
						kind: "assistant",
						id,
						parent: message.parent,
						blocks: [content],
						streaming: !final,
					},
				});
			}
			case "tool_use": {
				const id = toolEntryId(block.id);
				message.slots.set(index, { kind: "tool", entry: id, id: block.id });
				return this.writer.emit({
					type: "entry",
					// What it asked the person is known once answered: the result says.
					entry: toolEntry({
						id,
						parent: message.parent,
						tool: block.name,
						title: claudeToolTitle(block.name, block.input),
						input: block.input,
						target: toolTarget(block.name, block.input),
						status: "running",
						spawns: spawnsOf(block.name, block.input, undefined),
						outsideSandbox: block.input.dangerouslyDisableSandbox === true,
						plan: plannedSteps(block.name, block.input),
						change: changeOf(block.name, block.input, undefined),
					}),
				});
			}
			// A result is no block of its own: it ends the call it answers.
			case "tool_result":
				message.slots.set(index, { kind: "ignored" });
				return this.toolResult(
					block,
					`block ${String(index)} of message ${message.id}`,
				);
			case "unused":
				message.slots.set(index, { kind: "ignored" });
				return;
			case "unknown":
				message.slots.set(index, { kind: "ignored" });
				return this.odd.unknown(block.key, block.raw);
		}
	}

	/** A streamed block, made final by its complete message. */
	private finalize(
		message: MessageState,
		index: number,
		slot: Slot,
		block: ContentBlock,
		path: string,
	): void {
		switch (slot.kind) {
			case "unsaid": {
				// Whatever it is, it was not drawn yet: it is drawn now, as the
				// complete message says it is.
				if (block.kind !== "thinking")
					this.odd.skipped(
						"final block of another kind",
						`${path} is a ${block.kind} where a thinking block streamed`,
					);
				return this.openBlock(message, index, block, true);
			}
			case "text":
			case "thinking": {
				// The block that streamed stays as it streamed.
				if (block.kind !== slot.kind)
					return this.odd.skipped(
						"final block of another kind",
						`${path} is a ${block.kind} where a ${slot.kind} block streamed`,
					);
				slot.final = true;
				const segment = this.writer.entry(slot.entry) as AssistantEntry;
				const blocks = [...segment.blocks];
				blocks[slot.block] = drawnBlock(block);
				return this.writer.emit({
					type: "entry",
					entry: {
						...segment,
						blocks,
						streaming: this.segmentStreaming(message, slot.entry),
					},
				});
			}
			case "tool": {
				// The complete message names another call than the one that
				// streamed: the streamed one stays, and the one named is drawn
				// too, since its result names it.
				if (block.kind !== "tool_use" || block.id !== slot.id) {
					this.odd.skipped(
						"final block other than the tool_use that streamed",
						`${path} is not the tool_use ${slot.id} that streamed`,
					);
					if (
						block.kind === "tool_use" &&
						this.writer.tool(toolEntryId(block.id)) === undefined
					) {
						message.slots.delete(index);
						return this.openBlock(message, index, block, true);
					}
					return;
				}
				const tool = this.writer.tool(slot.entry);
				if (tool === undefined) return;
				return this.writer.emit({
					type: "entry",
					entry: {
						...tool,
						title: claudeToolTitle(block.name, block.input),
						input: block.input,
						target: toolTarget(block.name, block.input),
						spawns: spawnsOf(block.name, block.input, tool.spawns),
						outsideSandbox: block.input.dangerouslyDisableSandbox === true,
						plan: plannedSteps(block.name, block.input),
						// The streamed block opened with no input yet: what it
						// changes is known only now.
						change: changeOf(block.name, block.input, undefined),
					},
				});
			}
			case "ignored":
				return;
		}
	}

	private segmentStreaming(message: MessageState, segment: EntryId): boolean {
		for (const slot of message.slots.values()) {
			if (isProse(slot) && slot.entry === segment && !slot.final) return true;
		}
		return false;
	}

	/**
	 * A complete message, or the part of one a line carries: its blocks that
	 * streamed are made final, and the others drawn whole.
	 */
	complete(
		line: Extract<ClaudeLine, { type: "assistant" }>,
		parent: EntryId | null,
		when: ReadWhen,
	): void {
		let message = this.messages.get(line.messageId);
		if (message === undefined) {
			message = { id: line.messageId, parent, slots: new Map(), finals: 0 };
			this.messages.set(line.messageId, message);
		}
		const first = message.finals;
		line.content.forEach((block, position) => {
			const index = message.finals;
			message.finals += 1;
			const slot = message.slots.get(index);
			if (slot === undefined)
				return this.openBlock(message, index, block, true);
			this.finalize(
				message,
				index,
				slot,
				block,
				`assistant.message.content[${position}]`,
			);
		});
		if (line.uuid !== undefined) {
			const drawn: EntryId[] = [];
			for (let index = first; index < message.finals; index += 1) {
				const slot = message.slots.get(index);
				if (
					slot !== undefined &&
					(slot.kind === "text" ||
						slot.kind === "thinking" ||
						slot.kind === "tool")
				)
					drawn.push(slot.entry);
			}
			const key = line.uuid.slice(0, RETRACTED_UUID_PREFIX);
			this.drawnBy.set(key, [...(this.drawnBy.get(key) ?? []), ...drawn]);
		}
		// The CLI that made the calls of a message read back from a session
		// file has ended: none of its subagents runs now.
		if (when === "history") {
			this.writer.workEnded(
				[...message.slots.values()].flatMap((slot) =>
					slot.kind === "tool" ? [this.writer.tool(slot.entry)!] : [],
				),
			);
		}
	}
}
