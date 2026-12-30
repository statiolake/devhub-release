import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { briefly } from "./briefly.js";
import { LocalRuntime } from "./local.js";
import { machineScript } from "./machineScript.js";
import { PROBE_LIMITS, saidFileError } from "./remoteScript.js";
import { KIND_AT, listingVersion } from "./wholeFileScripts.js";
import { listBy, versionsBy } from "./filesByCommand.js";

/**
 * macOS's `ls`: with `-L` a link it cannot follow is listed as the link, and
 * nothing is said, whatever kept it from being followed.
 */
const LS_OF_MACOS = `ls() {
	for last do :; done
	case $1 in
	*L*) if [ -L "$last" ] && [ ! -e "$last" ]; then command ls -ld -- "$last"; return; fi;;
	esac
	command ls "$@"
}
`;

it("tells a link to nothing from one that could not be followed, on macOS too", async () => {
	const dir = makeTempDir("devhub-kind-at-");
	symlinkSync("loop", join(dir, "loop"));
	symlinkSync("nowhere", join(dir, "dangling"));
	writeFileSync(join(dir, "file"), "");
	symlinkSync("file/in", join(dir, "under-a-file"));
	symlinkSync("there-and-back", join(dir, "round"));
	symlinkSync("round", join(dir, "there-and-back"));
	const local = new LocalRuntime();
	const kindAt = (name: string) =>
		local.exec({
			argv: machineScript(LS_OF_MACOS + KIND_AT, [join(dir, name)]),
			...briefly(10_000),
			limits: PROBE_LIMITS,
		});
	for (const name of ["loop", "round", "loop/in"]) {
		const result = await kindAt(name);
		expect(result.code).toBe(1);
		expect(saidFileError(name, result).code).toBe("ELOOP");
	}
	for (const name of ["dangling", "under-a-file", "file/in", "none"])
		expect((await kindAt(name)).stdout.toString()).toBe("absent\n");
});

it("lists a name that is not ASCII as it is, where ls is BusyBox's", async () => {
	const dir = makeTempDir("devhub-listing-");
	const bin = join(dir, "bin");
	const folder = join(dir, "in");
	for (const made of [bin, folder, join(folder, "資料")]) mkdirSync(made);
	writeFileSync(join(folder, "日本語.txt"), "");
	// It writes a `?` for each such byte, unless its locale names UTF-8.
	writeFileSync(
		join(bin, "ls"),
		`#!/bin/sh
case \${LC_ALL-\${LANG-}} in
*.UTF-8) PATH=\${PATH#*:} exec ls "$@";;
esac
PATH=\${PATH#*:}
ls "$@" | LC_ALL=C tr '\\200-\\377' '?'
`,
		{ mode: 0o755 },
	);
	const local = new LocalRuntime();
	const busyBox: Parameters<typeof listBy>[0] = (request) =>
		local.exec({
			...request,
			env: { PATH: `${bin}:${process.env.PATH ?? ""}`, LANG: "C" },
		});
	const listed = await listBy(busyBox, folder);
	expect(listed).toEqual([
		{ name: "日本語.txt", directory: false },
		{ name: "資料", directory: true },
	]);
	expect(
		await versionsBy(busyBox, [{ path: folder, as: "folder" }], 1),
	).toEqual([listingVersion(listed)]);
});
