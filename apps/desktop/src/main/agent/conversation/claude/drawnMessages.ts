/**
 * The messages of the model as the transcript draws them: opened and grown by
 * the stream, made final by the complete messages that follow, and taken back
 * when the CLI retracts them. Which block a complete message is: `adapter.ts`,
 * "Streaming".
 */

import { Place } from "../../../../model/place.js";
import { changeOf, plannedSteps, spawnsOf, toolEntryId } from "./toolCalls.js";
import type { OddLines } from "./oddLines.js";
import {
	RETRACTED_UUID_PREFIX,
	type ClaudeLine,
	type ContentBlock,
	type StreamEvent,
	ASSISTANT_CONTENT,
} from "./decode.js";
import type { TranscriptWriter, ReadWhen } from "../transcriptWriter.js";
import { claudeToolTitle } from "./tools.js";
import { toolTarget } from "./toolRequests.js";
import {
	toolEntry,
	entryId,
	entryParent,
	withThoseUnder,
	type AssistantBlock,
	type AssistantEntry,
	type ConversationEvent,
	type EntryId,
	type ToolEntry,
	type TranscriptEntry,
	type ProseKind,
} from "../../../../model/conversation.js";

/** One block of a message, as far as it has come. */
type Slot =
	| {
			readonly kind: ProseKind;
			readonly entryId: EntryId;
			readonly block: number;
			final: boolean;
	  }
	| { readonly kind: "tool"; readonly entryId: EntryId; readonly id: string }
	/**
	 * A thinking block with no text yet. The API may withhold thinking and send
	 * only its signature, so the block is drawn once it has something to say,
	 * and never if it has not.
	 */
	| { readonly kind: "unsaid" }
	| { readonly kind: "ignored" };

type ProseSlot = Extract<Slot, { readonly kind: ProseKind }>;

const isProse = (slot: Slot): slot is ProseSlot =>
	slot.kind === "text" || slot.kind === "thinking";

const isDrawn = (
	slot: Slot,
): slot is Extract<Slot, { readonly entryId: EntryId }> =>
	isProse(slot) || slot.kind === "tool";

interface MessageState {
	readonly id: string;
	readonly parentId: EntryId | null;
	readonly slots: Map<number, Slot>;
	/** How many of its blocks complete messages have delivered. */
	finals: number;
}

const NOTHING_GONE = { gone: [], messages: new Set<string>() } as const;

/** A block of text or of thinking, as the transcript keeps it. */
const drawnBlock = (
	block: Extract<ContentBlock, { readonly kind: ProseKind }>,
): AssistantBlock =>
	block.kind === "text"
		? { kind: "text", markdown: block.text }
		: { kind: "thinking", text: block.text };

/** `spawns`: what is known of its subagent. */
const drawnCall = (
	{ name, input }: Extract<ContentBlock, { readonly kind: "tool_use" }>,
	spawns: ToolEntry["spawns"],
) => ({
	title: claudeToolTitle(name, input),
	input,
	target: toolTarget(name, input),
	spawns: spawnsOf(name, input, spawns),
	outsideSandbox: input.dangerouslyDisableSandbox === true,
	plan: plannedSteps(name, input),
	change: changeOf(name, input, undefined),
});

/** What is logged of a complete message whose block is not of the kind that streamed. */
const ANOTHER_KIND = "final block of another kind";

export class DrawnMessages {
	private readonly messages = new Map<string, MessageState>();

	/**
	 * By the first `RETRACTED_UUID_PREFIX` characters of the assistant line's
	 * uuid.
	 */
	private drawnBy = new Map<string, EntryId[]>();

	/** Entries the CLI took back: nothing more is drawn on them, or under them. */
	private retracted = new Set<EntryId>();

	private retractedMessages = new Set<string>();

	/** The message streaming now, per parent (null for the top level). */
	private readonly streaming = new Map<EntryId | null, MessageState>();

	constructor(
		private readonly writer: TranscriptWriter,
		private readonly odd: OddLines,
		/** A tool's result that came as a block of a message ends its call. */
		private readonly toolResult: (
			block: Extract<ContentBlock, { kind: "tool_result" }>,
			path: Place,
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

	isRetracted(id: EntryId): boolean {
		return this.retracted.has(id);
	}

	/** A line of a message taken back draws nothing more. */
	isMessageRetracted(id: string): boolean {
		return this.retractedMessages.has(id);
	}

	takenBack(event: ConversationEvent): boolean {
		if (this.retracted.size === 0) return false;
		switch (event.kind) {
			case "entry": {
				const { id } = event.entry;
				if (this.retracted.has(id)) return true;
				const parentId = entryParent(event.entry);
				if (parentId === null || !this.retracted.has(parentId)) return false;
				this.retracted.add(id);
				return true;
			}
			case "text-delta":
				return this.retracted.has(event.entryId);
			case "request-opened":
				return (
					event.request.entryId !== undefined &&
					this.retracted.has(event.request.entryId)
				);
			default:
				return false;
		}
	}

	/**
	 * `uuids`: of the lines whose entries go, with everything under them. Returns
	 * those entries, in transcript order, and the messages they were.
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
		const { entries } = this.writer.current;
		const going = withThoseUnder(named, entries);
		const gone = entries.filter((entry) => going.has(entry.id));
		if (gone.length === 0) return NOTHING_GONE;
		this.writer.emit({
			kind: "retracted",
			entryIds: gone.map((entry) => entry.id),
		});
		for (const entry of gone) this.retracted.add(entry.id);
		const messages = new Set(
			[...this.messages.values()].flatMap((message) =>
				[...message.slots.values()].some(
					(slot) => isDrawn(slot) && going.has(slot.entryId),
				)
					? [message.id]
					: [],
			),
		);
		for (const id of messages) {
			this.retractedMessages.add(id);
			for (const [parentId, streaming] of this.streaming)
				if (streaming.id === id) this.streaming.delete(parentId);
		}
		return { gone, messages };
	}

	stream(parentId: EntryId | null, event: StreamEvent): void {
		switch (event.kind) {
			case "message_start": {
				const message: MessageState = {
					id: event.messageId,
					parentId,
					slots: new Map(),
					finals: 0,
				};
				this.messages.set(event.messageId, message);
				this.streaming.set(parentId, message);
				return;
			}
			case "block_start": {
				const message = this.streamingUnder(parentId, "content_block_start");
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
				const message = this.streamingUnder(parentId, "content_block_delta");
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
							kind: "text-delta",
							entryId: slot.entryId,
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
				this.streaming.delete(parentId);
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
		parentId: EntryId | null,
		event: string,
	): MessageState | undefined {
		const message = this.streaming.get(parentId);
		if (message === undefined) {
			this.odd.skipped(
				`${event} with no message streaming`,
				`under ${parentId ?? "the main conversation"}`,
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
					const segment = this.writer.entry(previous.entryId) as AssistantEntry;
					const slot = {
						kind: block.kind,
						entryId: previous.entryId,
						block: segment.blocks.length,
						final,
					};
					message.slots.set(index, slot);
					return this.writer.emit({
						kind: "entry",
						entry: {
							...segment,
							blocks: [...segment.blocks, content],
							streaming: this.segmentStreaming(message, previous.entryId),
						},
					});
				}
				const id = entryId(`assistant:${message.id}:${index}`);
				message.slots.set(index, {
					kind: block.kind,
					entryId: id,
					block: 0,
					final,
				});
				return this.writer.emit({
					kind: "entry",
					entry: {
						kind: "assistant",
						id,
						parentId: message.parentId,
						blocks: [content],
						streaming: !final,
					},
				});
			}
			case "tool_use": {
				const id = toolEntryId(block.id);
				message.slots.set(index, { kind: "tool", entryId: id, id: block.id });
				return this.writer.emit({
					kind: "entry",
					// What it asked the person is known once answered: the result says.
					entry: toolEntry({
						id,
						parentId: message.parentId,
						tool: block.name,
						status: "running",
						...drawnCall(block, undefined),
					}),
				});
			}
			// A result is no block of its own: it ends the call it answers.
			case "tool_result":
				message.slots.set(index, { kind: "ignored" });
				return this.toolResult(
					block,
					Place.of(`block ${String(index)} of message ${message.id}`),
				);
			case "unused":
				message.slots.set(index, { kind: "ignored" });
				return;
			case "unknown":
				message.slots.set(index, { kind: "ignored" });
				return this.odd.unknown(block.key, block.raw);
		}
	}

	private finalize(
		message: MessageState,
		index: number,
		slot: Slot,
		block: ContentBlock,
		path: Place,
	): void {
		switch (slot.kind) {
			case "unsaid": {
				// Whatever it is, it was not drawn yet: it is drawn now, as the
				// complete message says it is.
				if (block.kind !== "thinking")
					this.odd.skipped(
						ANOTHER_KIND,
						`${path} is a ${block.kind} where a thinking block streamed`,
					);
				return this.openBlock(message, index, block, true);
			}
			case "text":
			case "thinking": {
				// The block that streamed stays as it streamed.
				if (block.kind !== slot.kind)
					return this.odd.skipped(
						ANOTHER_KIND,
						`${path} is a ${block.kind} where a ${slot.kind} block streamed`,
					);
				slot.final = true;
				const segment = this.writer.entry(slot.entryId) as AssistantEntry;
				const blocks = [...segment.blocks];
				blocks[slot.block] = drawnBlock(block);
				return this.writer.emit({
					kind: "entry",
					entry: {
						...segment,
						blocks,
						streaming: this.segmentStreaming(message, slot.entryId),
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
				const tool = this.writer.tool(slot.entryId);
				if (tool === undefined) return;
				return this.writer.emit({
					kind: "entry",
					entry: {
						...tool,
						// The streamed block opened with no input yet: what the call
						// does is known only now.
						...drawnCall(block, tool.spawns),
					},
				});
			}
			case "ignored":
				return;
		}
	}

	private segmentStreaming(message: MessageState, segment: EntryId): boolean {
		for (const slot of message.slots.values()) {
			if (isProse(slot) && slot.entryId === segment && !slot.final) return true;
		}
		return false;
	}

	/**
	 * A complete message, or the part of one a line carries: its blocks that
	 * streamed are made final, and the others drawn whole.
	 */
	complete(
		line: Extract<ClaudeLine, { type: "assistant" }>,
		parentId: EntryId | null,
		when: ReadWhen,
	): void {
		let message = this.messages.get(line.messageId);
		if (message === undefined) {
			message = { id: line.messageId, parentId, slots: new Map(), finals: 0 };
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
				ASSISTANT_CONTENT.item(position),
			);
		});
		if (line.uuid !== undefined) {
			const drawn: EntryId[] = [];
			for (let index = first; index < message.finals; index += 1) {
				const slot = message.slots.get(index);
				if (slot !== undefined && isDrawn(slot)) drawn.push(slot.entryId);
			}
			const key = line.uuid.slice(0, RETRACTED_UUID_PREFIX);
			this.drawnBy.set(key, [...(this.drawnBy.get(key) ?? []), ...drawn]);
		}
		// The CLI that made the calls of a message read back from a session
		// file has ended: none of its subagents runs now.
		if (when === "history") {
			this.writer.workEnded(
				[...message.slots.values()].flatMap((slot) =>
					slot.kind === "tool" ? [this.writer.tool(slot.entryId)!] : [],
				),
			);
		}
	}
}
