/**
 * One model, downloaded and checked (`docs/bundled-binaries.md`, "The first
 * exception").
 *
 * A server that answers a `Range` request with the whole file (200) starts the
 * part again from nothing.
 *
 * Main's `fetch` is Electron's `net.fetch`, which goes through the Mac's own
 * proxy settings and certificates.
 */

import type { VoiceModelState } from "../../model/voiceInput.js";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { failureText, plainReason } from "../../model/failure.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import {
	partialPath,
	verifiedRecord,
	verifiedRecordPath,
	type VoiceModelPin,
	isPinned,
	type ModelHashes,
} from "./voiceModels.js";
import { Refusal } from "../../model/refusal.js";

const RETRY_RESTARTS = "もう一度試すと最初からダウンロードします。";
const RETRY_RESUMES = "再試行すると続きから再開します。";

export type ModelFetcher = (
	url: string,
	init: {
		readonly headers: Record<string, string>;
		readonly signal: AbortSignal;
	},
) => Promise<Response>;

export type DownloadProgress = Omit<
	Extract<VoiceModelState, { kind: "downloading" }>,
	"kind"
>;

export interface DownloadOptions {
	readonly pin: VoiceModelPin;
	readonly directory: string;
	readonly fetch: ModelFetcher;
	readonly signal: AbortSignal;
	readonly onProgress?: (progress: DownloadProgress) => void;
	readonly onVerifying?: () => void;
}

export class ModelDownloadError extends Refusal {
	constructor(
		message: string,
		/** What arrived was thrown away (a bad hash), not kept to resume. */
		readonly discarded = false,
		options?: ErrorOptions,
	) {
		super(message, undefined, options);
		this.name = "ModelDownloadError";
	}
}

/** `bytes 100-199/200` → 200, when the server said. */
export function contentRangeTotal(header: string | null): number | undefined {
	const match = header === null ? null : /\/(\d+)\s*$/.exec(header);
	return match ? Number(match[1]) : undefined;
}

/** `bytes 100-199/200` → 100. */
function contentRangeStart(header: string | null): number | undefined {
	const match = header === null ? null : /^bytes\s+(\d+)-/.exec(header);
	return match ? Number(match[1]) : undefined;
}

function contentLength(response: Response): number | undefined {
	const header = response.headers.get("content-length");
	return header === null || !/^\d+$/.test(header) ? undefined : Number(header);
}

async function sizeOf(path: string): Promise<number> {
	try {
		return (await stat(path)).size;
	} catch {
		return 0;
	}
}

async function hashes(path: string, pin: VoiceModelPin): Promise<ModelHashes> {
	const sha1 = pin.sha1 === undefined ? undefined : createHash("sha1");
	const sha256 = pin.sha256 === undefined ? undefined : createHash("sha256");
	for await (const chunk of createReadStream(path, {
		highWaterMark: 1 << 20,
	})) {
		sha1?.update(chunk as Buffer);
		sha256?.update(chunk as Buffer);
	}
	return {
		...(sha1 === undefined ? {} : { sha1: sha1.digest("hex") }),
		...(sha256 === undefined ? {} : { sha256: sha256.digest("hex") }),
	};
}

export function isAbort(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "AbortError" || error.name === "TimeoutError")
	);
}

/**
 * Resolves with the model's path; rejects with a `ModelDownloadError`, or the
 * abort when `signal` fired.
 */
export async function downloadModel(options: DownloadOptions): Promise<string> {
	const { pin, directory, signal } = options;
	await mkdir(directory, { recursive: true });
	const partial = partialPath(directory, pin.file);
	const target = join(directory, pin.file);
	// A model that was there is replaced only by a checked one.
	await rm(verifiedRecordPath(directory, pin.file), { force: true });

	let have = await sizeOf(partial);
	let response: Response;
	try {
		response = await options.fetch(pin.url, {
			headers: have > 0 ? { Range: `bytes=${String(have)}-` } : {},
			signal,
		});
	} catch (error: unknown) {
		if (isAbort(error)) throw error;
		throw new ModelDownloadError(
			`${new URL(pin.url).host} に接続できませんでした。ネットワークを確かめて、再試行してください。`,
			false,
			{ cause: error },
		);
	}

	const unread = () => response.body?.cancel().catch(() => undefined);
	let total: number | undefined;
	let append: boolean;
	if (response.status === 206 && have > 0) {
		const range = response.headers.get("content-range");
		const rest = contentLength(response);
		if (contentRangeStart(range) !== have) {
			await unread();
			await rm(partial, { force: true });
			throw new ModelDownloadError(
				`サーバーが途中からの続きを正しく返しませんでした。${RETRY_RESTARTS}`,
			);
		}
		append = true;
		total =
			contentRangeTotal(range) ??
			(rest === undefined ? undefined : have + rest);
	} else if (response.status === 416 && have > 0) {
		// Nothing left to send: the part may be the whole file. The check says.
		await unread();
		append = true;
		total = have;
	} else if (response.status === 200) {
		append = false;
		have = 0;
		total = contentLength(response);
	} else {
		await unread();
		throw new ModelDownloadError(
			`${new URL(pin.url).host} が HTTP ${String(response.status)} を返しました。`,
		);
	}

	let received = have;
	options.onProgress?.({ received, total });
	if (response.status !== 416) {
		if (response.body === null)
			throw new ModelDownloadError("サーバーの応答が空でした。");
		const file = await open(partial, append ? "a" : "w");
		try {
			const reader = response.body.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				await file.write(value).catch((error: unknown) => {
					throw new ModelDownloadError(
						`${partial} に書き込めませんでした（${plainReason(failureText(error))}）。${RETRY_RESUMES}`,
						false,
						{ cause: error },
					);
				});
				received += value.byteLength;
				options.onProgress?.({ received, total });
			}
		} catch (error: unknown) {
			if (
				isAbort(error) ||
				signal.aborted ||
				error instanceof ModelDownloadError
			)
				throw error;
			// What arrived is kept: the retry resumes it.
			throw new ModelDownloadError(
				`ダウンロードが途中で切れました。${RETRY_RESUMES}`,
				false,
				{ cause: error },
			);
		} finally {
			await file.close();
		}
	}

	const size = await sizeOf(partial);
	if (total !== undefined && size < total) {
		throw new ModelDownloadError(
			`ダウンロードが途中で終わりました。${RETRY_RESUMES}`,
		);
	}
	if (size < pin.minBytes) {
		await rm(partial, { force: true });
		throw new ModelDownloadError(
			`届いたファイル（${String(size)} バイト）は ${pin.file} にしては小さすぎます。${RETRY_RESTARTS}`,
			true,
		);
	}
	options.onVerifying?.();
	const got = await hashes(partial, pin);
	if (signal.aborted) throw signal.reason ?? new DOMException("", "AbortError");
	if (!isPinned(got, pin)) {
		await rm(partial, { force: true });
		throw new ModelDownloadError(
			`届いたファイルのハッシュが ${pin.file} の固定値と一致しません。使わずに削除しました。${RETRY_RESTARTS}`,
			true,
		);
	}
	await rename(partial, target);
	writeFileAtomic(
		verifiedRecordPath(directory, pin.file),
		`${JSON.stringify(verifiedRecord(pin, await stat(target)))}\n`,
	);
	return target;
}

export async function removeModel(
	directory: string,
	pin: VoiceModelPin,
): Promise<void> {
	await Promise.all(
		[
			verifiedRecordPath(directory, pin.file),
			join(directory, pin.file),
			partialPath(directory, pin.file),
		].map((path) => rm(path, { force: true })),
	);
}
