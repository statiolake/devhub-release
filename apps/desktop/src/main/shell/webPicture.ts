import { BlockList, isIP } from "node:net";
import type { PictureBytes } from "../../ipc/webPicture.js";
import { megabytes } from "../../model/amounts.js";
import { failureText } from "../../model/failure.js";
import { pictureKindOf } from "../../model/pictures.js";
import { Refusal } from "../../model/refusal.js";
import { withoutBrackets } from "../../model/webHost.js";

/** The most that is read of one: a large photo, not a film. */
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/** What came of asking an address: a `Response` is one. */
interface Answer {
	readonly ok: boolean;
	readonly status: number;
	readonly body: AsyncIterable<Uint8Array> | null;
}

/**
 * Asks `url`, and `follows` of each address the server leads on to: what that
 * throws is what came of it, and that address is not asked.
 */
type Ask = (
	url: string,
	signal: AbortSignal,
	follows: (to: string) => void,
) => Promise<Answer>;

/** The addresses inside: this machine's, a private network's, a link's own. */
const INSIDE = new BlockList();
for (const [net, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.168.0.0", 16],
] as const)
	INSIDE.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
	["::", 127],
	["fc00::", 7],
	["fe80::", 10],
] as const)
	INSIDE.addSubnet(net, prefix, "ipv6");

/** Whether a URL's `hostname` is written as an address inside, or as this machine's name. */
function isInside(hostname: string): boolean {
	const host = withoutBrackets(hostname).replace(/\.$/u, "");
	if (host === "localhost" || host.endsWith(".localhost")) return true;
	const version = isIP(host);
	return version !== 0 && INSIDE.check(host, version === 4 ? "ipv4" : "ipv6");
}

/**
 * Refuses to be led from `from` to `to`: off https, or inside from another
 * host. The person saw the address they pressed, not where its server leads.
 */
function mayLead(from: URL, to: string): void {
	const next = URL.parse(to);
	if (
		next?.protocol === "https:" &&
		(next.host === from.host || !isInside(next.hostname))
	)
		return;
	throw new Refusal(
		`${from.host} の画像を読み込みませんでした。転送先（${next?.origin ?? to}）が https でないか、このマシンや内部ネットワークのアドレスです。転送先の画像が必要なら、そのアドレスをブラウザで開いて保存してください。`,
	);
}

/** Asks by Electron's `net.request`: `net.fetch` follows where it is led without a word. */
export function askWeb(net: Pick<Electron.Net, "request">): Ask {
	return (url, signal, follows) =>
		new Promise((resolve, reject) => {
			const request = net.request({
				url,
				credentials: "omit",
				redirect: "manual",
			});
			signal.addEventListener(
				"abort",
				() => {
					reject(signal.reason as Error);
					request.abort();
				},
				{ once: true },
			);
			request.on("redirect", (_status, _method, to) => {
				try {
					follows(to);
				} catch (error) {
					reject(error as Error);
					request.abort();
					return;
				}
				request.followRedirect();
			});
			request.on("error", reject);
			request.on("response", (response) => {
				const { statusCode: status } = response;
				resolve({
					ok: status >= 200 && status < 300,
					status,
					body: bodyOf(response, signal, new URL(url).host),
				});
			});
			request.end();
		});
}

/** What `response`, asked of `host`, sends as it comes, until `signal`. */
function bodyOf(
	response: Electron.IncomingMessage,
	signal: AbortSignal,
	host: string,
): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(stream) {
			let ended = false;
			const end = (error?: unknown) => {
				if (ended) return;
				ended = true;
				if (error === undefined) stream.close();
				else stream.error(error);
			};
			response.on("data", (part) => {
				if (!ended) stream.enqueue(part);
			});
			response.on("end", () => {
				end();
			});
			response.on("error", end);
			response.on("aborted", () => {
				end(notRead(host, "途中で切れました"));
			});
			signal.addEventListener(
				"abort",
				() => {
					end(signal.reason);
				},
				{ once: true },
			);
		},
	});
}

/** The way to the picture that DevHub does not read. */
const SAVE_IT_THERE = "アドレスをブラウザで開いてそこから保存してください。";

const notReadFrom = (host: string): string =>
	`${host} の画像を読み込めませんでした`;

/** The refusal of a picture that did not come from `host`, for `why`: another try may do. */
function notRead(host: string, why: string, cause?: unknown): Refusal {
	return new Refusal(
		`${notReadFrom(host)}（${why}）。もう一度試すか、${SAVE_IT_THERE}`,
		undefined,
		{ cause },
	);
}

/**
 * The picture at `address`, for a Copy or a Save of one the person has asked
 * to see: over https wherever it leads (`mayLead`), and `ask` sends no
 * cookies. What it is, its bytes say.
 */
export async function readWebPicture(
	ask: Ask,
	address: string,
): Promise<PictureBytes> {
	const url = URL.parse(address);
	if (url?.protocol !== "https:")
		throw new Refusal(
			`https で始まるアドレスの画像だけ読み込めます（${address}）。`,
		);
	let response: Answer;
	let bytes: Uint8Array | undefined;
	const done = new AbortController();
	try {
		response = await ask(
			url.href,
			AbortSignal.any([done.signal, AbortSignal.timeout(TIMEOUT_MS)]),
			(to) => {
				mayLead(url, to);
			},
		);
		if (response.ok) bytes = await wholeOf(response);
	} catch (error) {
		if (error instanceof Refusal) throw error;
		throw notRead(url.host, failureText(error), error);
	} finally {
		// One given up part way asks for no more of it.
		done.abort();
	}
	if (bytes === undefined)
		throw notRead(url.host, `HTTP ${String(response.status)}`);
	const mediaType = pictureKindOf(bytes)?.mediaType;
	if (mediaType === undefined)
		throw new Refusal(
			`${notReadFrom(url.host)}（DevHub が知っている種類の画像ではありません）。${SAVE_IT_THERE}`,
		);
	return { mediaType, bytes };
}

/** What `response` holds; one larger than `MAX_BYTES` is given up as it passes that. */
async function wholeOf(response: Answer): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of response.body ?? []) {
		size += part.byteLength;
		if (size > MAX_BYTES)
			throw new Refusal(
				`画像が大きすぎて読み込めません（上限は ${megabytes(MAX_BYTES)}）。${SAVE_IT_THERE}`,
			);
		parts.push(part);
	}
	return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}
