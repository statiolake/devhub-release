/**
 * Where on a machine (or in a container) the programs a Workspace's settings
 * name are, for `FolderTrust.programsCovered`: what is looked at there, in
 * one shell run, before main decides by the grants.
 *
 * For each target three directories are looked at, since each can make a
 * repository's program run:
 *
 * - the deepest directory of the path as written that exists;
 * - that of its real path (links of its last element followed, then
 *   `cd -P`): what runs;
 * - the real path of its parent: a virtual environment's `bin/python` is a
 *   link out to the Python it was made from, but runs with the environment
 *   it is in.
 *
 * Each comes with whether it, or a directory above it, is the Workspace's
 * folder, by `[ a -ef b ]` (the same file: no spelling, case or Unicode
 * form of a path counts). A path written above a link is walked as written,
 * so a link in the folder to elsewhere still counts as in it.
 *
 * Every field is NUL-terminated and the run ends with `end`: an answer of
 * another shape, cut short or not ending so is no answer, and the caller
 * counts every target as in an untrusted folder.
 */

import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { Runtime } from "../runtime/runtime.js";

/** One directory looked at, or why it could not be. */
export type PlacedDirectory =
	| {
			readonly directory: string;
			/** It is the Workspace's folder or under it. */
			readonly inFolder: boolean;
	  }
	| { readonly failed: string };

/** A target's three directories (above), in that order. */
export type ProgramPlaces = readonly [
	PlacedDirectory,
	PlacedDirectory,
	PlacedDirectory,
];

/** The script: `folder` ("" for none), then each target (absolute). */
export const PROGRAM_PLACES_SCRIPT = `
folder=$1; shift
if [ -n "$folder" ] && [ ! -d "$folder" ]; then
  printf '%s is not a directory here\\n' "$folder" >&2; exit 3
fi
nl='
'
deepest() {
  d=$1
  while [ ! -d "$d" ]; do
    d=\${d%/*}
    [ -z "$d" ] && d=/
  done
}
under() {
  in=0
  [ -z "$folder" ] && return 0
  u=$1
  while :; do
    if [ "$u" -ef "$folder" ]; then in=1; return 0; fi
    [ "$u" = / ] && return 0
    u=\${u%/*}
    [ -z "$u" ] && u=/
  done
}
realdir() {
  r=$(cd -P -- "$1" 2>/dev/null && pwd -P && echo x) || return 1
  r=\${r%?}; r=\${r%"$nl"}
  [ -n "$r" ]
}
resolve() {
  p=$1; n=0
  while [ -L "$p" ]; do
    n=$((n + 1)); [ "$n" -gt 40 ] && return 1
    l=$(readlink -- "$p" && echo x) || return 1
    l=\${l%?}; l=\${l%"$nl"}
    [ -n "$l" ] || return 1
    case $l in /*) p=$l ;; *) p=\${p%/*}/$l ;; esac
  done
}
emit() { printf '%s\\0%s\\0' "$1" "$2"; }
for t; do
  deepest "$t"; under "$d"; emit "$d" "$in"
  if resolve "$t"; then
    deepest "$p"
    if realdir "$d"; then under "$r"; emit "$r" "$in"; else emit '!' "the real directory of $d could not be found"; fi
  else emit '!' "the links of $t could not be followed"; fi
  parent=\${t%/*}; [ -z "$parent" ] && parent=/
  deepest "$parent"
  if realdir "$d"; then under "$r"; emit "$r" "$in"; else emit '!' "the real directory of $d could not be found"; fi
done
printf 'end\\0'
`;

/**
 * Where `targets` (absolute paths) are on `machine`, as seen from `folder`
 * there ("" for none). Throws when the run fails or answers anything but
 * the shape asked for: the caller counts every target as in an untrusted
 * folder then.
 */
export async function programPlaces(
	machine: Pick<Runtime, "exec">,
	folder: string,
	targets: readonly string[],
): Promise<ProgramPlaces[]> {
	if (targets.length === 0) return [];
	for (const target of targets)
		if (!target.startsWith("/") || target.includes("\0"))
			throw new Error(`${JSON.stringify(target)} is not an absolute path`);
	const result = await machine.exec({
		argv: ["/bin/sh", "-c", PROGRAM_PLACES_SCRIPT, "sh", folder, ...targets],
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 4 << 20,
			stderrBytes: 4096,
			overflow: {
				kind: "fail",
				failure: () =>
					new Error("where the programs are answered more than 4 MB"),
			},
		},
	});
	const stderr = result.stderr.toString("utf8").trim();
	if (result.code !== 0)
		throw new Error(
			`looking where the programs are ended with ${result.code === null ? `signal ${result.signal ?? "?"}` : `code ${String(result.code)}`}${stderr === "" ? "" : `: ${stderr}`}`,
		);
	return programPlacesFrom(result.stdout.toString("utf8"), targets.length);
}

/** The script's answer for `count` targets, read strictly. Exported for its tests. */
export function programPlacesFrom(
	output: string,
	count: number,
): ProgramPlaces[] {
	const fields = output.split("\0");
	const expected = count * 6 + 2;
	if (
		fields.length !== expected ||
		fields[expected - 2] !== "end" ||
		fields[expected - 1] !== ""
	)
		throw new Error(
			`where the programs are was answered with ${String(fields.length - 1)} fields, not the ${String(expected - 1)} asked for, or not to its end`,
		);
	const out: ProgramPlaces[] = [];
	for (let target = 0; target < count; target++) {
		const one: PlacedDirectory[] = [];
		for (let place = 0; place < 3; place++) {
			const at = target * 6 + place * 2;
			const directory = fields[at] ?? "";
			const flag = fields[at + 1] ?? "";
			if (directory === "!") one.push({ failed: flag });
			else if (!directory.startsWith("/") || (flag !== "0" && flag !== "1"))
				throw new Error(
					`where the programs are was answered with ${JSON.stringify(directory)} (${JSON.stringify(flag)}), not an absolute directory and a flag`,
				);
			else one.push({ directory, inFolder: flag === "1" });
		}
		out.push([one[0]!, one[1]!, one[2]!]);
	}
	return out;
}
