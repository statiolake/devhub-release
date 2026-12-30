/** The adapters' fixtures (`fixtures/`), as their text is read: a test reads the file, a page imports it. */

import { OldJournal } from "./oldJournal.js";

export interface RecordedLine {
	readonly side: "sent" | "received";
	readonly line: string;
}

/**
 * A fixture of both sides, each line marked with its own: `> ` sent and `< `
 * received, or as `{"dir":"in" | "out","line":…}`, into the CLI and out of
 * it. A line that begins with `#` says something of the fixture.
 */
export function recordedLines(fixture: string): readonly RecordedLine[] {
	return printedLines(fixture)
		.filter((text) => !text.startsWith("#"))
		.map((text) => {
			if (text.startsWith("> ")) return { side: "sent", line: text.slice(2) };
			if (text.startsWith("< "))
				return { side: "received", line: text.slice(2) };
			if (!text.startsWith('{"dir":"'))
				throw new Error(`a fixture's line does not say whose it is: ${text}`);
			const { dir, line } = JSON.parse(text) as { dir: string; line: string };
			return { side: dir === "in" ? "sent" : "received", line };
		});
}

/** One of Claude's, as a conversation reads its journal's (`OldJournal`): some are captures of an earlier DevHub. */
export function claudeLines(fixture: string): readonly RecordedLine[] {
	const journal = new OldJournal();
	return recordedLines(fixture).map(({ side, line }) => ({
		side,
		line: side === "sent" ? journal.sent(line) : journal.received(line),
	}));
}

/** Every line taken by `adapter` as it went. */
export function follow<
	A extends { sent(line: string): unknown; received(line: string): unknown },
>(adapter: A, lines: readonly RecordedLine[]): A {
	for (const { side, line } of lines)
		if (side === "sent") adapter.sent(line);
		else adapter.received(line);
	return adapter;
}

export function printedLines(fixture: string): string[] {
	return fixture.split("\n").filter((line) => line.trim() !== "");
}

export function beforePrompt(
	lines: readonly RecordedLine[],
): readonly RecordedLine[] {
	return lines.slice(
		0,
		lines.findIndex(
			({ side, line }) =>
				side === "sent" && line.includes('"method":"session/prompt"'),
		),
	);
}
