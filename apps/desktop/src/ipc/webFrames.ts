/**
 * The web frames an extension's page draws (`main/shell/framesProtocol.ts`):
 * what their page and main say to each other.
 */

import { type Bridge, call, family, push, send } from "./calls.js";
import {
	by,
	bytes,
	either,
	listOf,
	record,
	such,
	type Take,
	type Taken,
	takes,
	text,
	whole,
} from "./takes.js";

/** The scheme main serves frames on (`main/shell/framesProtocol.ts`). */
export const FRAME_SCHEME = "devhub-frame";

/** The origin of the frame `token` names: its files and nothing else. */
export const frameOrigin = (token: string): string =>
	`${FRAME_SCHEME}://${token}`;

/** Main asks a page for a file of one of its web frames. */
export interface WebFrameReadWire {
	readonly id: number;
	/** The frame's token: the host of its `devhub-frame://` URL. */
	readonly token: string;
	/** Under the frame's directory, decoded. */
	readonly path: string;
}

/** The page's answer: the bytes, or why there are none. */
const answer = either(
	"a web frame's file",
	record({ id: whole, bytes }),
	record({ id: whole, error: text }),
);
export type WebFrameAnswerWire = Taken<typeof answer>;

/**
 * What a frame whose token serves no more says in its place: closed (its
 * view went, or DevHub restarted the page), so the person opens the page
 * again. Main's refusal and the window's answer alike.
 */
export const FRAME_GONE =
	"このフレームは閉じられています。ページを開き直してください。";

/**
 * What a frame is told of the appearance (`frameProperties`): CSS properties
 * of its root, written into a stylesheet, so nothing that could end one.
 */
export type FrameTheme = ReadonlyArray<readonly [string, string]>;
const theme: Take<FrameTheme> = listOf(
	by(
		(one): one is readonly [string, string] =>
			Array.isArray(one) &&
			one.length === 2 &&
			typeof one[0] === "string" &&
			/^[a-z-][a-z0-9-]*$/u.test(one[0]) &&
			typeof one[1] === "string" &&
			!/[;{}<>\\]|\/\*/u.test(one[1]),
		"a CSS property",
	),
);

/** A frame's token: random, made by its page. */
const token = such(
	text,
	(given) => /^[0-9a-f-]{16,64}$/u.test(given),
	"a web frame's token",
);

/**
 * A page's web frames: a frame's token is registered before its iframe loads,
 * with the appearance its document starts in (main serves `devhub-frame://<token>/` only to the page that registered
 * it), and main asks the page for each file the frame loads.
 */
export const WEB_FRAME_CALLS = family(
	"webFrames",
	{
		register: call<(token: string, theme: FrameTheme) => void>({
			heard: takes(["token", token], ["theme", theme]),
		}),
		unregister: send<(token: string) => void>({
			heard: takes(["token", token]),
		}),
		onRead: push<WebFrameReadWire>(),
		answer: send<(answer: WebFrameAnswerWire) => void>({
			heard: takes(["answer", answer]),
		}),
	},
	"page",
);

/** An extension page's web frames, as its page spells them. */
export type WebFramesBridge = Bridge<typeof WEB_FRAME_CALLS>;
