/**
 * A text file on a machine, read whole and written back: what is written is
 * made from what was read, so it goes in only over that. Neither a cut text nor
 * one with bytes that are no UTF-8 is ever written back.
 *
 * Each refusal names the file and says what to do next.
 */

import { IS_A_FOLDER } from "../../model/failure.js";
import { withoutStop } from "../../model/cutText.js";
import { Buffer } from "node:buffer";
import { Refusal } from "../../model/refusal.js";
import { machinePrefix } from "../../model/machineName.js";
import type { Runtime } from "./runtime.js";
import {
	ANY_VERSION,
	versionOf,
	type FileAsk,
	type FileFound,
	type FileSaved,
} from "./wholeFile.js";

/** The end of a sentence about a path that is no file with a text. */
export const NOT_A_FILE = {
	directory: IS_A_FOLDER,
	special: "通常のファイルではありません（デバイスやパイプなど）",
} as const;

/** Of a file written while it was read. */
const READ_TRIES = 3;

/** `changing`: it was at every try. */
export async function readSettled(
	machine: Pick<Runtime, "readFile">,
	path: string,
	ask: FileAsk,
): Promise<FileFound> {
	for (let tries = 1; ; tries++) {
		const found = await machine.readFile(path, ask);
		if (found.kind !== "changing" || tries === READ_TRIES) return found;
	}
}

export interface WholeText {
	readonly text: string;
	readonly version: string;
}

export type ReadingMachine = Pick<Runtime, "names" | "readFile">;
export type SavingMachine = Pick<Runtime, "names" | "saveFile">;

export function unread(
	machine: Pick<Runtime, "names">,
	path: string,
	found: Exclude<FileFound, { kind: "absent" | "bytes" }>,
	atMost: number,
): Error {
	const because = (why: string) =>
		new Refusal(`${machinePrefix(machine.names)}${path} は${why}`);
	switch (found.kind) {
		case "directory":
		case "special":
			return because(NOT_A_FILE[found.kind]);
		case "large":
			return because(
				`大きすぎるため読みませんでした（${String(found.bytes)} バイト。読むのは ${String(atMost)} バイトまでです）`,
			);
		case "changing":
			return because(
				"読んでいるあいだに書き換えられ続けたため、読めませんでした。書き込みが終わってから、もう一度行ってください",
			);
		case "refused":
			return because(`読めませんでした: ${found.reason}`);
		case "same":
			return new Error(`${path} was asked for whole, and its version came`);
	}
}

async function wholeBytes(
	machine: ReadingMachine,
	path: string,
	atMost: number,
): Promise<Buffer | undefined> {
	const found = await readSettled(machine, path, { atMost });
	if (found.kind === "absent") return undefined;
	if (found.kind === "bytes") return found.bytes;
	throw unread(machine, path, found, atMost);
}

/** `undefined`: nothing is there. Throws why it could not be read whole. */
export async function readText(
	machine: ReadingMachine,
	path: string,
	atMost: number,
): Promise<string | undefined> {
	return (await wholeBytes(machine, path, atMost))?.toString("utf8");
}

/** For a text that is written back (`writeOver`). */
export async function readWholeText(
	machine: ReadingMachine,
	path: string,
	atMost: number,
): Promise<WholeText | undefined> {
	const bytes = await wholeBytes(machine, path, atMost);
	return bytes && { text: bytes.toString("utf8"), version: versionOf(bytes) };
}

/**
 * Whatever is there, for a file whose text is DevHub's to say. A new one gets
 * `mode`. Throws why it was not written.
 */
export async function writeText(
	machine: SavingMachine,
	path: string,
	text: string,
	mode: number,
): Promise<void> {
	const saved = await machine.saveFile(
		path,
		Buffer.from(text, "utf8"),
		ANY_VERSION,
		mode,
	);
	if (saved.kind !== "written") throw unsaved(machine, path, saved);
}

/** Only while the name is free: whether it was. */
export async function writeNewText(
	machine: SavingMachine,
	path: string,
	text: string,
	mode: number,
): Promise<boolean> {
	const saved = await machine.saveFile(
		path,
		Buffer.from(text, "utf8"),
		null,
		mode,
	);
	if (saved.kind === "written") return saved.created;
	if (saved.kind === "changed") return false;
	throw unsaved(machine, path, saved);
}

/**
 * `text`, made from `from`, as the file `from` was read from; `undefined`: it
 * was not there. Throws why it was not written.
 */
export async function writeOver(
	machine: SavingMachine,
	path: string,
	from: WholeText | undefined,
	text: string,
): Promise<void> {
	if (
		from !== undefined &&
		versionOf(Buffer.from(from.text, "utf8")) !== from.version
	)
		throw notUtf8(`${machinePrefix(machine.names)}${path}`);
	const saved = await machine.saveFile(
		path,
		Buffer.from(text, "utf8"),
		from?.version ?? null,
	);
	if (saved.kind !== "written") throw unsaved(machine, path, saved);
}

/** Some of what was read of `file` is in no text. */
export function notUtf8(file: string): Refusal {
	return new Refusal(
		`${file} に UTF-8 として読めない文字があるため、書き込みませんでした（書き込むと、その文字が失われます）。ファイルを UTF-8 で保存し直してから、もう一度行ってください。`,
	);
}

/** `FileSaved`'s `unanswered`, and what became of the file. */
export function saveUnanswered(reason: string): string {
	return `書き込んだ結果を受け取れませんでした（${withoutStop(reason)}）。ファイルは元のままか、全体が書き込まれたかのどちらかです`;
}

function unsaved(
	machine: Pick<Runtime, "names">,
	path: string,
	saved: Exclude<FileSaved, { kind: "written" }>,
): Refusal {
	const file = `${machinePrefix(machine.names)}${path}`;
	switch (saved.kind) {
		case "changed":
			return new Refusal(
				`${file} は読んだあとに変更されたため、書き込みませんでした。その変更は残っています。もう一度行ってください。`,
			);
		case "directory":
		case "special":
			return new Refusal(
				`${file} は${NOT_A_FILE[saved.kind]}。書き込みませんでした。`,
			);
		case "refused":
			return new Refusal(`${file} に書き込みませんでした: ${saved.reason}`);
		case "unanswered":
			return new Refusal(
				`${file} に${saveUnanswered(saved.reason)}。もう一度行ってください。`,
			);
	}
}
