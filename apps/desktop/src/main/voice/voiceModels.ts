/**
 * The speech models DevHub may download, and where they are kept
 * (`docs/bundled-binaries.md`, "The first exception").
 */

import { isSha256Hex } from "../../model/sha256.js";
import { isRecord } from "../../model/record.js";
import { failureText } from "../../model/failure.js";
import { ownDirectory } from "../../model/profile.js";
import { drawnLine } from "../../model/notice.js";
import { statSync, type Stats } from "node:fs";
import { join } from "node:path";

import {
	isVoiceModelId,
	VOICE_MODEL_IDS,
	type VoiceModel,
} from "../../model/voiceInput.js";
import { JsonShapeRefused, readJsonFile } from "../storage/jsonFile.js";
import { STATE_FOLDERS } from "../storage/recordFiles.js";

/** Its `file` is a plain file name. */
export interface VoiceModelPin
	extends Pick<VoiceModel, "id" | "label" | "file" | "size"> {
	readonly url: string;
	readonly sha1?: string;
	readonly sha256?: string;
	/** Anything smaller is not this model, whatever it hashes to. */
	readonly minBytes: number;
}

export function hostOf(pin: VoiceModelPin): string {
	return new URL(pin.url).host;
}

const HEX = (length: number) => new RegExp(`^[0-9a-f]{${String(length)}}$`);

/**
 * A pin that is not well formed — no https URL, no hash, a file name with a
 * path in it — is left out rather than downloaded.
 */
export function voiceModelPins(whisperModels: unknown): VoiceModelPin[] {
	if (!isRecord(whisperModels)) return [];
	const table = whisperModels as Record<string, unknown>;
	const pins: VoiceModelPin[] = [];
	for (const id of VOICE_MODEL_IDS) {
		const pin = pinOf(id, table[id]);
		if (pin !== undefined) pins.push(pin);
	}
	return pins;
}

function pinOf(id: string, value: unknown): VoiceModelPin | undefined {
	if (!isVoiceModelId(id) || !isRecord(value)) return undefined;
	const raw = value as Record<string, unknown>;
	const text = (key: string) =>
		typeof raw[key] === "string" ? (raw[key] as string) : undefined;
	const label = text("label");
	const file = text("file");
	const url = text("url");
	const size = text("size");
	const sha1 = text("sha1");
	const sha256 = text("sha256");
	const minBytes = raw["minBytes"];
	if (
		label === undefined ||
		file === undefined ||
		url === undefined ||
		size === undefined ||
		typeof minBytes !== "number" ||
		!/^[A-Za-z0-9._-]+\.bin$/.test(file) ||
		!url.startsWith("https://") ||
		(sha1 === undefined && sha256 === undefined) ||
		(sha1 !== undefined && !HEX(40).test(sha1)) ||
		(sha256 !== undefined && !isSha256Hex(sha256))
	)
		return undefined;
	return {
		id,
		label,
		file,
		url,
		size,
		minBytes,
		...(sha1 === undefined ? {} : { sha1 }),
		...(sha256 === undefined ? {} : { sha256 }),
	};
}

export function voiceModelDirectory(userDataPath: string): string {
	return join(ownDirectory(userDataPath), STATE_FOLDERS.whisper);
}

export type ModelHashes = Pick<VoiceModelPin, "sha1" | "sha256">;

export const isPinned = (of: ModelHashes, pin: ModelHashes): boolean =>
	of.sha1 === pin.sha1 && of.sha256 === pin.sha256;

export interface VerifiedRecord
	extends ModelHashes,
		Readonly<Pick<Stats, "size" | "mtimeMs">> {}

export function verifiedRecordPath(directory: string, file: string): string {
	return join(directory, `${file}.verified.json`);
}

export function partialPath(directory: string, file: string): string {
	return join(directory, `${file}.part`);
}

export function verifiedRecord(
	pin: VoiceModelPin,
	stats: Pick<Stats, "size" | "mtimeMs">,
): VerifiedRecord {
	return {
		...(pin.sha1 === undefined ? {} : { sha1: pin.sha1 }),
		...(pin.sha256 === undefined ? {} : { sha256: pin.sha256 }),
		size: stats.size,
		mtimeMs: stats.mtimeMs,
	};
}

/**
 * A pin that changes (a new hash in a new DevHub) makes the old file not ready,
 * and it is downloaded again on yes.
 */
export function modelIsReady(directory: string, pin: VoiceModelPin): boolean {
	try {
		const stats = statSync(join(directory, pin.file), {
			throwIfNoEntry: false,
		});
		const { value: record, refused } = readJsonFile(
			verifiedRecordPath(directory, pin.file),
			decodeVerified,
			`${pin.label} はもう一度ダウンロードするまで使いません`,
		);
		if (refused !== undefined)
			console.warn(`[devhub] [voice] ${drawnLine(refused)}`);
		return (
			record !== undefined &&
			stats?.isFile() === true &&
			record.size === stats.size &&
			record.mtimeMs === stats.mtimeMs &&
			isPinned(record, pin)
		);
	} catch (error: unknown) {
		console.warn(
			`[devhub] [voice] ${pin.label} is not used until it is downloaded again: it could not be told whether it is there and checked (${failureText(error)})`,
		);
		return false;
	}
}

function decodeVerified(value: unknown): VerifiedRecord {
	const record = value as Partial<VerifiedRecord> | null;
	if (typeof record?.size !== "number" || typeof record.mtimeMs !== "number")
		throw new JsonShapeRefused("it does not say size and mtimeMs");
	return record as VerifiedRecord;
}
