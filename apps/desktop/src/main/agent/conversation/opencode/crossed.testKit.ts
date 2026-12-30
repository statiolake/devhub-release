import { recordedLines, type RecordedLine } from "../recorded.testKit.js";
import { readFileSync } from "node:fs";

export function capture(name: string): readonly RecordedLine[] {
	return recordedLines(
		readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"),
	);
}

/** A captured answer, put to the call that `request`, a line DevHub wrote, made. */
export function answering(request: string, answer: string): string {
	const message = JSON.parse(answer) as { id: number };
	message.id = (JSON.parse(request) as { id: number }).id;
	return JSON.stringify(message);
}
