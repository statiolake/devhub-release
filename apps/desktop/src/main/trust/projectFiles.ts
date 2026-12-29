/**
 * The files a GUI Agent's CLI loads when it starts in a folder, from that
 * folder and from those above it, looked at in one command on its machine:
 * what `mcpServers.ts` and `codeAbove.ts` read what would run out of.
 *
 * How far up each file is looked for is how far its CLI loads it (`Within`),
 * so nothing it would not load is asked about. opencode asks its own `git`
 * where the repository's top is; the look asks the same `git` the same
 * thing, in the environment the Agent's CLI gets.
 *
 * A file that is there and cannot be read whole, or a folder that cannot be
 * listed whole, is a refusal: what it names would run unseen.
 */

import type { TrustStart } from "./folderTrust.js";
import type { GuiAgentKind } from "../../model/agentProfile.js";
import { machineScript, whyFailed } from "../runtime/machineScript.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { MCP_FILES, unreadableServers } from "./mcpServers.js";
import { STDERR_KEPT } from "../../model/programSaid.js";

/** More than any of these files is: a bigger one is refused, not cut short. */
const FILE_MAX_BYTES = 1024 * 1024;
const LOOK_MAX_BYTES = 32 * 1024 * 1024;
const LOOK_DEADLINE_MS = 60_000;

/**
 * How far a file is looked for from the folder up:
 *
 * - `root`: up to `/`;
 * - `root-not-home`: up to `/`, but for the home folder's (the person's own),
 *   unless that is the folder itself;
 * - `top`: up to the work tree's top, or in the folder alone outside one;
 * - `claude-above`: above the folder, up to the work tree's top, and below
 *   the home folder;
 * - `opencode`: up to the top opencode's own `git` finds, or `/`;
 * - `opencode-above`: the same, above the folder, but for the home folder's.
 */
type Within =
	| "root"
	| "root-not-home"
	| "top"
	| "claude-above"
	| "opencode"
	| "opencode-above";

/** One place looked at in each folder. */
interface Place {
	/** Under the folder: a file, or with `below` a directory. */
	readonly path: string;
	readonly within: Within;
	/** The files at any depth in it with this name (a `find -name`), with their text or by name alone. */
	readonly below?: { readonly name: string; readonly text: boolean };
}

const MARKDOWN = { name: "*.md", text: true } as const;
const SKILL = { name: "SKILL.md", text: true } as const;
const CODE = { name: "*.*s", text: false } as const;

/** The directories above a folder whose files may be code or name some, by CLI: what each is, `codeAbove.ts` says. */
export const CODE_DIRECTORIES = {
	claude: {
		".claude/commands": MARKDOWN,
		".claude/agents": MARKDOWN,
		".claude/skills": SKILL,
		".claude/workflows": CODE,
	},
	opencode: {
		".opencode/plugin": CODE,
		".opencode/plugins": CODE,
		".opencode/tool": CODE,
		".opencode/tools": CODE,
		".opencode/command": MARKDOWN,
		".opencode/commands": MARKDOWN,
		".opencode/skill": SKILL,
		".opencode/skills": SKILL,
		".claude/skills": SKILL,
		".agents/skills": SKILL,
	},
} as const satisfies Partial<
	Record<GuiAgentKind, Readonly<Record<string, Place["below"]>>>
>;

const files = (within: Within, ...paths: readonly string[]): Place[] =>
	paths.map((path) => ({ path, within }));

const directories = (
	within: Within,
	named: Readonly<Record<string, NonNullable<Place["below"]>>>,
): Place[] =>
	Object.entries(named).map(([path, below]) => ({ path, within, below }));

const PLACES: Readonly<Record<GuiAgentKind, readonly Place[]>> = {
	claude: [
		...files("root", ...MCP_FILES.claude),
		...directories("claude-above", CODE_DIRECTORIES.claude),
	],
	codex: files("top", ...MCP_FILES.codex),
	opencode: [
		...files("opencode", ...MCP_FILES.opencode),
		...directories("opencode-above", CODE_DIRECTORIES.opencode),
	],
	cursor: files("root-not-home", ...MCP_FILES.cursor),
	// An agent declared by its command alone: DevHub knows no project file it
	// reads (`docs/agent-gui.md`, "Any ACP agent").
	acp: [],
};

/** One file the CLI would load. */
export interface ProjectFile {
	/** The folder it was looked for from: the Agent's own, or one above. */
	readonly folder: string;
	/** The place under it (`Place.path`) that it is, or is in. */
	readonly place: string;
	/** Absolute. */
	readonly file: string;
	/** Undefined where the file is code: it is asked about by name. */
	readonly text: string | undefined;
}

export interface ProjectLook {
	/** The nearest folder's first. */
	readonly files: readonly ProjectFile[];
	/** The home folder, where it is one of the folders. */
	readonly home: string | undefined;
}

export interface LookedFrom extends Pick<TrustStart, "cli" | "env"> {
	/** Real (symlinks resolved), absolute: what a CLI started in a link to it looks up from. */
	readonly folder: string;
	/** The top of the work tree it is in. */
	readonly toplevel: string | undefined;
}

export type LookAtProject = (
	runtime: Pick<Runtime, "environment" | "exec">,
	from: LookedFrom,
) => Promise<ProjectLook>;

/** Says files: `most folder place how`, then each. Run by itself, and by `find`. */
const SAY = `most=$1 d=$2 at=$3 how=$4; shift 4
bad() { printf 'bad\\0%s\\0%s\\0' "$1" "$2"; }
for f; do
	if [ "$how" = names ]; then printf 'name\\0%s\\0%s\\0%s\\0' "$d" "$at" "$f"; continue; fi
	if [ ! -f "$f" ]; then bad "$f" "it is not a file"; continue; fi
	{ n=$(wc -c < "$f") && [ -r "$f" ]; } 2>/dev/null || { bad "$f" "it may not be read"; continue; }
	n=$((n))
	if [ "$n" -gt "$most" ]; then bad "$f" "it is $n bytes; at most $most are read"; continue; fi
	printf 'text\\0%s\\0%s\\0%s\\0%s\\0' "$d" "$at" "$f" "$n"
	head -c "$n" < "$f"
	printf '\\0'
done`;

/**
 * `folder top most git say`, then `within path how name` for each place: walks
 * from the folder up and says what is there. `git`: whether to ask for the
 * top opencode finds, which is that of the nearest `.git`, or none where its
 * `git` is missing or makes nothing of it.
 */
const LOOK = `folder=$1 top=$2 most=$3 git=$4 say=$5; shift 5
exec 3>&1
up() { case $1 in /*/*) up=\${1%/*};; *) up=/;; esac; }
found=
if [ -n "$git" ]; then
	g=$folder
	while [ ! -e "\${g%/}/.git" ] && [ "$g" != / ]; do up "$g"; g=$up; done
	if [ -e "\${g%/}/.git" ] && cd "$g" && git rev-parse --git-dir >/dev/null 2>&1 && git rev-parse --git-common-dir >/dev/null 2>&1; then
		found=$(git rev-parse --show-toplevel 2>/dev/null) || found=$g
	fi
	cd /
fi
own=1 home= past_home= past_top= past_git=
loaded() {
	case $1 in
	root) :;;
	root-not-home) [ -n "$own" ] || [ -z "$home" ];;
	top) [ -z "$past_top" ] && { [ -n "$own" ] || [ -n "$top" ]; };;
	claude-above) [ -z "$own$past_top$past_home" ];;
	opencode) [ -z "$past_git" ];;
	opencode-above) [ -z "$own$home$past_git" ];;
	*) exit 1;;
	esac
}
look() {
	f=\${d%/}/$1
	if [ "$2" = file ]; then
		if [ -e "$f" ]; then /bin/sh -c "$say" sh "$most" "$d" "$1" text "$f"; fi
	elif [ -d "$f" ]; then
		why=$(find -L "$f" -type f -name "$3" -exec /bin/sh -c "$say" sh "$most" "$d" "$1" "$2" {} + 2>&1 >&3) ||
			printf 'bad\\0%s\\0%s\\0' "$f" "\${why:-find failed}"
	fi
}
d=$folder
while :; do
	home=
	if [ -n "$HOME" ] && [ "$d" -ef "$HOME" ]; then home=1 past_home=1; printf 'home\\0%s\\0' "$d"; fi
	n=0
	for word; do
		case $((n % 4)) in
		0) within=$word;;
		1) path=$word;;
		2) how=$word;;
		3) if loaded "$within"; then look "$path" "$how" "$word"; fi;;
		esac
		n=$((n + 1))
	done
	[ "$d" = / ] && break
	own=
	[ "$d" = "$top" ] && past_top=1
	[ "$d" = "$found" ] && past_git=1
	up "$d"; d=$up
done
printf 'end\\0'
`;

export const lookAtProject: LookAtProject = async (
	runtime,
	{ cli, folder, toplevel, env },
) => {
	const looked = PLACES[cli];
	if (looked.length === 0) return { files: [], home: undefined };
	const failed = (why: string) =>
		unreadableServers(
			folder,
			`: the files ${cli} would load from it and the folders above were not read (${why})`,
			` と、その上のフォルダから読み込まれるファイルを調べられませんでした（${why}）`,
		);
	const result = await runtime.exec({
		argv: machineScript(LOOK, [
			folder,
			toplevel ?? "",
			String(FILE_MAX_BYTES),
			looked.some(({ within }) => within === "opencode") ? "1" : "",
			SAY,
			...looked.flatMap(({ within, path, below }) => [
				within,
				path,
				below === undefined ? "file" : below.text ? "text" : "names",
				below?.name ?? "",
			]),
		]),
		env: { ...(await runtime.environment()), ...env },
		deadline: OperationDeadline.in(LOOK_DEADLINE_MS),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: LOOK_MAX_BYTES,
			stderrBytes: STDERR_KEPT,
			overflow: {
				kind: "fail",
				failure: () =>
					failed(`they are more than ${String(LOOK_MAX_BYTES)} bytes`),
			},
		},
	});
	if (result.code !== 0) throw failed(whyFailed(result));
	return lookFrom(result.stdout, failed);
};

/** The script's answer, read strictly: one cut short, or of a file that shrank as it was read, is none. */
function lookFrom(
	answer: Uint8Array,
	failed: (why: string) => Error,
): ProjectLook {
	const bytes = Buffer.from(answer);
	let at = 0;
	const field = (): string => {
		const end = bytes.indexOf(0, at);
		if (end === -1) throw failed("the answer was cut short");
		const text = bytes.toString("utf8", at, end);
		at = end + 1;
		return text;
	};
	const files: ProjectFile[] = [];
	let home: string | undefined;
	for (;;) {
		const kind = field();
		switch (kind) {
			case "end":
				return { files, home };
			case "home":
				home = field();
				break;
			case "bad": {
				const file = field();
				throw unreadableServers(
					file,
					` was not read whole (${field().trim()})`,
					" を全部は読めませんでした",
				);
			}
			case "name":
				files.push({
					folder: field(),
					place: field(),
					file: field(),
					text: undefined,
				});
				break;
			case "text": {
				const said = { folder: field(), place: field(), file: field() };
				const size = Number(field());
				const text = bytes.toString("utf8", at, at + size);
				at += size;
				if (bytes[at] !== 0)
					throw failed(`${said.file} was written while it was read`);
				at += 1;
				files.push({ ...said, text });
				break;
			}
			default:
				throw failed("a file was written while it was read");
		}
	}
}
