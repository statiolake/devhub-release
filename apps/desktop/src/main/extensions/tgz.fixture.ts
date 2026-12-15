/** A `.tgz` written from the bytes up, for the install tests: ustar, nothing more. */

import { gzipSync } from "node:zlib";

export interface FixtureEntry {
	readonly name: string;
	readonly body?: string;
	/** `0` file (default), `5` directory, `2` symlink. */
	readonly type?: string;
	readonly mode?: number;
}

function header(entry: FixtureEntry, size: number): Buffer {
	const block = Buffer.alloc(512);
	block.write(entry.name, 0, 100, "utf8");
	block.write(
		`${(entry.mode ?? 0o644).toString(8).padStart(7, "0")}\0`,
		100,
		"ascii",
	);
	block.write("0000000\0", 108, "ascii");
	block.write("0000000\0", 116, "ascii");
	block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
	block.write("00000000000\0", 136, "ascii");
	block.write("        ", 148, "ascii");
	block.write(entry.type ?? "0", 156, "ascii");
	block.write("ustar\0", 257, "ascii");
	block.write("00", 263, "ascii");
	let sum = 0;
	for (const byte of block) sum += byte;
	block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
	return block;
}

export function makeTgz(entries: readonly FixtureEntry[]): Buffer {
	const parts: Buffer[] = [];
	for (const entry of entries) {
		const body = Buffer.from(entry.body ?? "", "utf8");
		parts.push(header(entry, body.length), body);
		parts.push(Buffer.alloc((512 - (body.length % 512)) % 512));
	}
	parts.push(Buffer.alloc(1024));
	return gzipSync(Buffer.concat(parts));
}

/** A valid extension asset: `manifest` overrides merge into a minimal one. */
export function extensionAsset(
	overrides: Record<string, unknown> = {},
	files: Record<string, string> = {},
): Buffer {
	const manifest = {
		name: "sample",
		title: "Sample",
		version: "1.0.0",
		apiVersion: 4,
		activation: ["startup"],
		parts: {
			machine: { main: "dist/machine.js", capabilities: ["ui.read"] },
		},
		...overrides,
	};
	return makeTgz([
		{ name: "manifest.json", body: JSON.stringify(manifest) },
		{ name: "dist/", type: "5", mode: 0o755 },
		{ name: "dist/machine.js", body: "export {};\n" },
		...Object.entries(files).map(([name, body]) => ({ name, body })),
	]);
}
