/** A directory that is DevHub's alone on this machine, made or found. */

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../model/refusal.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	privateDirectory,
	privateDirectoryLines,
	type FolderFor,
} from "./privateDirectory.js";

const mode = (path: string) => statSync(path).mode & 0o777;

describe("a directory of DevHub's own on this machine", () => {
	const root = makeTempDir("devhub-private-");

	it("is shut to everybody else, whether it was made or was there", () => {
		const made = join(root, "a", "b");
		privateDirectory(made);
		expect(mode(made)).toBe(0o700);
		const found = join(root, "found");
		mkdirSync(found);
		chmodSync(found, 0o755);
		privateDirectory(found);
		expect(mode(found)).toBe(0o700);
		// A link the person made to a folder of their own is that folder.
		const linked = join(root, "linked");
		symlinkSync(found, linked);
		chmodSync(found, 0o755);
		privateDirectory(linked);
		expect(mode(found)).toBe(0o700);
	});

	it("is refused when a file, or a link to nothing, stands there", () => {
		const file = join(root, "file");
		writeFileSync(file, "");
		const dangling = join(root, "dangling");
		symlinkSync(join(root, "nowhere"), dangling);
		for (const path of [file, dangling])
			expect(() => privateDirectory(path)).toThrow(
				`${path} にあるのはファイルか、フォルダに届かないリンクです`,
			);
	});

	it("is refused when it is somebody else's, whatever this login could do to it", () => {
		const theirs = join(root, "theirs");
		mkdirSync(theirs);
		chmodSync(theirs, 0o755);
		const linked = join(root, "linked to theirs");
		symlinkSync(theirs, linked);
		const { uid: owner } = statSync(theirs);
		const uid = vi
			.spyOn(process as { getuid(): number }, "getuid")
			.mockReturnValue(owner + 1);
		try {
			for (const path of [theirs, linked]) {
				expect(() => privateDirectory(path)).toThrow(Refusal);
				expect(() => privateDirectory(path)).toThrow(
					`${path} は、このログイン（uid ${String(owner + 1)}）が作ったものではありません（フォルダの持ち主は uid ${String(owner)}）`,
				);
			}
			expect(mode(theirs)).toBe(0o755);
		} finally {
			uid.mockRestore();
		}
	});
});

describe("the same rule in sh, by what the folder is for", () => {
	const root = makeTempDir("devhub-private-sh-");
	const programs = (
		name: string,
		scripts: Readonly<Record<string, string>>,
	) => {
		const bin = join(root, name);
		mkdirSync(bin);
		for (const [program, script] of Object.entries(scripts))
			writeFileSync(join(bin, program), `#!/bin/sh\n${script}\n`, {
				mode: 0o755,
			});
		return bin;
	};
	/** Whose what is there is: another uid's than `id -u` says. */
	const id = `echo ${String((process.getuid?.() ?? 0) + 1)}`;
	/** By how a case begins: the programs it is run with first on its PATH. */
	const asked: Readonly<Record<string, string>> = {
		"another uid's": programs("root", { id }),
		"another login's": programs("no-root", {
			id,
			chmod: "echo 'chmod: not permitted' >&2; exit 1",
		}),
	};
	const folder = (path: string, bits: number) => {
		mkdirSync(path);
		chmodSync(path, bits);
	};
	const FILE =
		/にあるのはファイルか、フォルダに届かないリンクです.*ほかへ移せば/u;
	const THEIRS = /が作ったものではありません（d.*ほかへ移せば/u;
	const NOT_SHUT =
		/だけが使えるフォルダ.*できませんでした（chmod: not permitted、d.*ほかへ移せば/u;

	/** What is there; what a folder for secrets, and any other, says of it (`undefined`: taken). */
	const cases: readonly (readonly [
		string,
		(path: string) => void,
		Readonly<Record<FolderFor, RegExp | undefined>>,
	])[] = [
		["nothing", () => undefined, { secrets: undefined, other: undefined }],
		[
			"its own, 0700",
			(path) => folder(path, 0o700),
			{ secrets: undefined, other: undefined },
		],
		[
			"its own, open to others",
			(path) => folder(path, 0o755),
			{
				secrets:
					/mode 0700.*（drwxr-xr-x.*ls -lA '.*' で中身を.*chmod 700 '.*' で権限を/u,
				other: undefined,
			},
		],
		[
			"a link to its own",
			(path) => {
				folder(`${path} disk`, 0o700);
				symlinkSync(`${path} disk`, path);
			},
			{ secrets: /にあるのはリンクです（l.*ほかへ移せば/u, other: undefined },
		],
		[
			"a link to nothing",
			(path) => symlinkSync(join(root, "nowhere"), path),
			{ secrets: FILE, other: FILE },
		],
		[
			"a file",
			(path) => writeFileSync(path, ""),
			{ secrets: FILE, other: FILE },
		],
		// Root in a home of another's: it can shut what is there.
		[
			"another uid's, that this login can shut",
			(path) => folder(path, 0o755),
			{ secrets: THEIRS, other: undefined },
		],
		// As a mounted home whose owners are mapped shows it.
		[
			"another uid's, just made",
			() => undefined,
			{ secrets: THEIRS, other: undefined },
		],
		[
			"another login's",
			(path) => folder(path, 0o700),
			{ secrets: THEIRS, other: NOT_SHUT },
		],
		[
			"another login's file system, just made",
			() => undefined,
			{ secrets: THEIRS, other: undefined },
		],
	];

	it.each(
		cases.flatMap(([there, make, says]) =>
			(["secrets", "other"] as const).map(
				(holds) => [there, holds, make, says[holds]] as const,
			),
		),
	)("%s, for %s", (there, holds, make, refusal) => {
		const path = join(
			root,
			`it's ${holds} $HOME ${there.replace(/\W/gu, "-")}`,
		);
		make(path);
		const before = statSync(path, { throwIfNoEntry: false })?.mode;
		const ran = spawnSync(
			"/bin/sh",
			["-c", privateDirectoryLines('"$1"', holds).join("\n"), "sh", path],
			{
				encoding: "utf8",
				env: {
					PATH: [
						...Object.entries(asked).flatMap(([begins, bin]) =>
							there.startsWith(begins) ? [bin] : [],
						),
						"/usr/bin:/bin",
					].join(":"),
				},
			},
		);
		if (refusal === undefined) {
			expect(ran).toMatchObject({ status: 0, stderr: "" });
			expect(mode(path)).toBe(0o700);
			return;
		}
		expect(ran.status).toBe(1);
		expect(ran.stderr).toMatch(refusal);
		expect(ran.stderr).toContain(path);
		// Left as it was.
		if (before !== undefined) expect(statSync(path).mode).toBe(before);
		else if (!there.endsWith("just made")) expect(existsSync(path)).toBe(false);
	});
});
