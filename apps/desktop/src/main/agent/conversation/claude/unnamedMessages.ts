/**
 * Journals from before DevHub gave each user message it wrote to Claude Code a
 * uuid. The CLI hands a message back under the uuid it was given, or, given
 * none, under one of its own, so which of them an echo is can be told only by
 * their order. It is told here, as the journal is read: each such message is
 * given a name, and its echo says that name (`ECHO_OF_KEY`), so the adapter
 * matches every message by name.
 */

import type { JsonObject } from "../../../../model/jsonValue.js";
import { decodeReceived, decodeSent, ECHO_OF_KEY } from "./decode.js";
import { invocation } from "./sentMessages.js";

const USER_LINE = '{"type":"user"';

export class UnnamedMessages {
	/** Those not echoed yet, oldest first. */
	#waiting: { readonly name: string; readonly invokes: string | undefined }[] =
		[];
	#named = 0;
	/** The uuids DevHub gave: an echo under one of them is of that message. */
	readonly #given = new Set<string>();

	/** A line DevHub wrote, with a name where it is a message that has none. */
	sent(line: string): string {
		if (!line.startsWith(USER_LINE)) return line;
		const sent = decodeSent(line);
		if (sent.type !== "user") return line;
		if (sent.uuid !== undefined) {
			this.#given.add(sent.uuid);
			return line;
		}
		this.#named += 1;
		const uuid = `unnamed:${String(this.#named)}`;
		this.#waiting.push({ name: uuid, invokes: invocation(sent.text) });
		return JSON.stringify({ ...(JSON.parse(line) as JsonObject), uuid });
	}

	/**
	 * A line the CLI printed, with the name of the message it echoes where that
	 * had none: the oldest that invokes the same command, or, for words, the
	 * oldest that are words. A command may run without an echo, so it never
	 * takes the place of a prompt.
	 */
	received(line: string): string {
		if (this.#waiting.length === 0 || !line.includes('"isReplay":true'))
			return line;
		let echo: ReturnType<typeof decodeReceived>;
		try {
			echo = decodeReceived(line, undefined);
		} catch {
			// The adapter says that it cannot be read.
			return line;
		}
		if (
			echo.type !== "user" ||
			!echo.replay ||
			echo.parent !== null ||
			(echo.uuid !== undefined && this.#given.has(echo.uuid))
		)
			return line;
		const command = echo.content.find((block) => block.kind === "command");
		const words = echo.content.flatMap((block) =>
			block.kind === "text" ? [block.text] : [],
		);
		const invokes = invocation(command?.line ?? words.join("\n"));
		const at = this.#waiting.findIndex((each) => each.invokes === invokes);
		if (at < 0) return line;
		const [taken] = this.#waiting.splice(at, 1);
		return JSON.stringify({
			...(JSON.parse(line) as JsonObject),
			[ECHO_OF_KEY]: taken!.name,
		});
	}

	/** The CLI that had them is gone: no echo comes. */
	gone(): void {
		this.#waiting = [];
	}
}
