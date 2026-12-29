/**
 * What goes to a phone compressed, and how: which of the encodings offered a
 * browser takes, and an answer to one of the page's calls, compressed as it
 * is sent. The page and its files are compressed once and kept (`webFiles.ts`).
 *
 * A compressed length tells whether two parts of what was compressed are
 * alike. So nothing goes through here that holds a secret of DevHub's: the
 * session is in a header and never in a body, and a sign-in, a sign-out, the
 * session's own state, a refusal and the event stream are sent as they are.
 * What does is the person's, and holds others' words beside theirs; why that
 * is safe is in `docs/decisions/web-ui.md`, record 10.
 */

import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createBrotliCompress, createGzip } from "node:zlib";

/** The encodings an answer is sent in, the best first. */
const ENCODINGS = ["br", "gzip"] as const;
export type Encoding = (typeof ENCODINGS)[number];

/** The first of `offered` that a browser asking with `accept` takes. */
export function encodingOf(
	accept: string | undefined,
	offered: readonly Encoding[],
): Encoding | undefined {
	const taken = (accept ?? "").split(",").flatMap((each) => {
		const [name, ...parameters] = each.split(";").map((part) => part.trim());
		return parameters.some((one) => /^q=0(\.0*)?$/i.test(one))
			? []
			: [name?.toLowerCase()];
	});
	return offered.find((encoding) => taken.includes(encoding));
}

/** An answer in one packet arrives no sooner for being shorter. */
const WORTH_BYTES = 1_400;

/**
 * How an answer of `body` is compressed for that browser, best first;
 * `undefined`: it goes as it is. A browser asks for brotli over https only.
 */
export function answerEncoding(
	accept: string | undefined,
	body: string,
): Encoding | undefined {
	return body.length > WORTH_BYTES ? encodingOf(accept, ENCODINGS) : undefined;
}

/**
 * Cheap levels: a long conversation is made in less time than its first
 * bytes take to a phone, off the main thread, and the next levels save a
 * few hundredths for twice the work.
 */
const compressor = {
	br: () =>
		createBrotliCompress({
			params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
		}),
	gzip: () => createGzip({ level: 4 }),
} satisfies Record<Encoding, () => NodeJS.ReadWriteStream>;

/** Sends `body` compressed, no faster than `to` takes it; over early when the phone went away. */
export async function sendCompressed(
	encoding: Encoding,
	body: string,
	to: Writable,
): Promise<void> {
	try {
		await pipeline(Readable.from([body]), compressor[encoding](), to);
	} catch (error: unknown) {
		// The phone's connection closed under it: the page asks again by the
		// call's id. Anything else is DevHub's own failure.
		if (!isGone(error)) throw error;
	}
}

const isGone = (error: unknown): boolean =>
	["ERR_STREAM_PREMATURE_CLOSE", "ECONNRESET", "EPIPE"].includes(
		(error as NodeJS.ErrnoException).code ?? "",
	);
