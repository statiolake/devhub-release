import type { JsonObject } from "../../../../model/jsonValue.js";
import { randomUUID } from "node:crypto";
import { ORIGIN_KEY } from "./decode.js";
import type {
	MessageWords,
	SentImage,
	SentOrigin,
} from "../../../../model/conversation.js";

/**
 * The first group of the uuid DevHub gives a user message it writes: this
 * tag, then the code of whom it wrote it for (`ORIGIN_CODES`); the rest is
 * random. The CLI keeps a message's uuid in its session file but not
 * `ORIGIN_KEY`, so a resumed session's past says by it who each message of
 * DevHub's was for — as Codex's `devhub-<origin>-N` ids do — and the main
 * leader's pane hides the reports there too.
 */
const ORIGIN_UUID_TAG = "d5b0e7";

/** Each origin's code in `ORIGIN_UUID_TAG`'s group: fixed, whatever the order of `SENT_ORIGINS`. */
const ORIGIN_CODES: Readonly<Record<SentOrigin, string>> = {
	person: "01",
	injection: "02",
	command: "03",
	review: "04",
	extension: "05",
	orchestrator: "06",
	event: "07",
	"fork-summary": "08",
	"browser-comments": "09",
	"after-limit": "0a",
	"auto-compact": "0b",
	group: "0c",
	"person-words": "0d",
	"after-stop": "0e",
	goal: "0f",
	loop: "10",
	side: "11",
};

function originUuid(origin: SentOrigin): string {
	return `${ORIGIN_UUID_TAG}${ORIGIN_CODES[origin]}${randomUUID().slice(8)}`;
}

export function uuidOrigin(uuid: string | undefined): SentOrigin | undefined {
	if (uuid === undefined || !uuid.startsWith(ORIGIN_UUID_TAG)) return undefined;
	const code = uuid.slice(ORIGIN_UUID_TAG.length, ORIGIN_UUID_TAG.length + 2);
	return (Object.keys(ORIGIN_CODES) as SentOrigin[]).find(
		(origin) => ORIGIN_CODES[origin] === code,
	);
}

/** `content`: a text, or blocks. */
export function userMessage(content: unknown) {
	return {
		type: "user",
		message: { role: "user", content },
		parent_tool_use_id: null,
	} as const;
}

/**
 * One written while a turn runs is queued for that turn's next step:
 * docs/agent-gui.md, "Messages that wait", says what `priority` does.
 */
export function userLine(
	{ text, images, origin }: MessageWords,
	midTurn: boolean,
): string {
	return JSON.stringify({
		// Plain words stay a string, as the CLI's own messages are; with
		// images, the images come first, as the API advises.
		...userMessage(
			images.length === 0
				? text
				: [
						...images.map(imageBlock),
						...(text === "" ? [] : [{ type: "text", text }]),
					],
		),
		uuid: originUuid(origin),
		session_id: "",
		...(midTurn ? { priority: "next" } : {}),
		[ORIGIN_KEY]: origin,
	});
}

function imageBlock(image: SentImage): JsonObject {
	return {
		type: "image",
		source: {
			type: "base64",
			media_type: image.mediaType,
			data: image.source.base64,
		},
	};
}
