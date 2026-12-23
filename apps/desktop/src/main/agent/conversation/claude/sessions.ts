/**
 * Claude's sessions, as DevHub lists, previews, finds and carries them.
 *
 * Claude has no listing command. It keeps each session as JSONL under
 * `<config>/projects/<cwd with every non-alphanumeric character as ->/`,
 * which is read here; a session is copied to another folder's name there
 * (`carryClaudeSession`), and no file of Claude's is ever changed.
 */

import { SESSIONS_READ } from "../../../../model/verbCards.js";
import { machineScript, whyFailed } from "../../../runtime/machineScript.js";
import { recordedWords } from "./spoken.js";
import type { SessionId } from "../../../../model/ids.js";
import {
	CLAUDE_TRANSCRIPT_END,
	CLAUDE_TRANSCRIPTS,
	claudeConfigDir,
	claudeSessionFolder,
	claudeProjectName,
	claudeProjects,
	claudeSessionFile,
} from "./sessionFiles.js";
import {
	listedId,
	type PreviewLine,
	tailRecords,
	PREVIEWED,
	shortened,
	type SessionProfile,
	type RepositoryWorktrees,
	type SessionScope,
	type PastSession,
	askMachine,
	clippedLine,
	jsonRecord,
} from "../sessionReading.js";
import type { SessionFolders } from "../../claudeAccounts.js";
import type { Runtime } from "../../../runtime/runtime.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { SessionsUnreadable, SessionNotResumable } from "../failures.js";
import { machinePrefix } from "../../../../model/machineName.js";
import { baseName, parentPath } from "../../../../model/pathNames.js";

/** A Claude session file's end, as its last messages. Exported for its tests. */
export function claudePreview(text: string): readonly PreviewLine[] {
	const lines: PreviewLine[] = [];
	for (const record of tailRecords(text)) {
		const said = recordedWords(record);
		if (said !== undefined) lines.push({ role: said.who, text: said.text });
	}
	return lines.slice(-PREVIEWED).map(shortened);
}

/** The accounts sessions are looked for in: main's (`appController`). */
let accounts: SessionFolders | undefined;

export function installSessionFolders(folders: SessionFolders | undefined) {
	accounts = folders;
}

/**
 * Where a CLI started with `profile`'s own environment keeps its state:
 * `CLAUDE_CONFIG_DIR`, the profile's before the machine's. Not where a session
 * is: its Agent may have run on another account (`claudeSessionProject`).
 */
export async function claudeConfigDirectory(
	runtime: Runtime,
	profile: SessionProfile,
): Promise<string> {
	return claudeConfigDir(
		profile.env.get("CLAUDE_CONFIG_DIR"),
		(await runtime.environment())["CLAUDE_CONFIG_DIR"],
		await runtime.home(),
	);
}

/**
 * The folder session `session` of `profile`, which ran in `cwd` (a real path),
 * is kept in: of the account that holds it, where the accounts are managed
 * (`ClaudeAccounts.holding`), else of the profile's own config dir.
 */
export async function claudeSessionProject(
	runtime: Runtime,
	profile: SessionProfile,
	cwd: string,
	session: SessionId,
): Promise<string> {
	const project = claudeProjectName(cwd);
	const held =
		accounts === undefined || sharedAccounts(runtime, profile).length === 0
			? undefined
			: accounts.holding(session, project);
	const config =
		held?.configDir ?? (await claudeConfigDirectory(runtime, profile));
	return `${claudeProjects(config)}/${project}`;
}

/** The accounts whose folders `profile`'s sessions are in; none: its own alone. */
const sharedAccounts = (runtime: Runtime, profile: SessionProfile) =>
	profile.id === undefined
		? []
		: (accounts?.sharedBy({ machine: runtime.id, profile: profile.id }) ?? []);

/**
 * The newest session files in `$1` — down to depth `$2`: 1 for one project's
 * directory, 2 for every project's under `projects/` — each as a record
 * separator and its id, the directory its file is in (`.` at depth 1), then
 * its last timestamp, the directory it ran in, the git branch it was last on
 * (the last `gitBranch`), its last `custom-title` line
 * (the name a person gave it with `/rename` or `--name`), its last `ai-title`
 * line, and how many candidate first messages follow (the
 * first few `user` lines, each whole). Which of those somebody said is
 * `recordedWords`'s to tell; awk only passes over the ones that plainly are not, so
 * that they do not use up the few. A directory that is not there is one Claude never ran in: no
 * sessions.
 *
 * Newest by modification time, across directories: `stat` in GNU's spelling
 * or BSD's, through `find -exec +` so that no number of files is an argument
 * list too long. awk rather than reading every file here, because a session's
 * file can be tens of megabytes and only these few lines of it are wanted.
 */
const CLAUDE_LISTING_SCRIPT = `[ -d "$1" ] || exit 0
cd -- "$1" || exit 71
depth=$2
shift 2
taken() { [ "$#" -le 1 ] && return 0; d=$1; shift; for p in "$@"; do case "$d" in $p) return 0 ;; esac; done; return 1; }
find . -mindepth "$depth" -maxdepth "$depth" -name '${CLAUDE_TRANSCRIPTS}' -type f -exec /bin/sh -c 'stat -c "%Y %n" -- "$@" 2>/dev/null || stat -f "%m %N" -- "$@"' sh {} + |
	sort -rn | {
	n=0
	while IFS= read -r l; do
		f=\${l#* }
		g=\${f#./}
		taken "\${g%%/*}" "$@" || continue
		n=$((n + 1))
		[ "$n" -le ${SESSIONS_READ} ] || break
		b=\${f##*/}
		printf '\\036%s\\n%s\\n' "\${b%${CLAUDE_TRANSCRIPT_END}}" "\${f%/*}"
		awk '
/"type":"custom-title"/ && length($0) < 4096 { named = $0 }
/"type":"ai-title"/ && length($0) < 4096 { title = $0 }
c < 5 && /"type":"user"/ && !/"tool_use_id"/ && !/"isMeta":true/ && !/"isSidechain":true/ && !/"isCompactSummary":true/ && !/"content":("|[[][{]"type":"text","text":")<task-notification>/ && length($0) < 16384 { first[c++] = $0 }
match($0, /"timestamp":"[^"]*"/) { stamp = substr($0, RSTART + 13, RLENGTH - 14) }
cwd == "" && match($0, /"cwd":"([^"\\\\]|\\\\.)*"/) { cwd = substr($0, RSTART, RLENGTH) }
match($0, /"gitBranch":"([^"\\\\]|\\\\.)*"/) { branch = substr($0, RSTART, RLENGTH) }
END { print stamp; print cwd; print branch; print named; print title; print c + 0; for (i = 0; i < c; i++) print first[i] }
' "$f" || exit 72
	done
}
`;

/**
 * Which of `projects/`'s directories a listing of a repository's sessions
 * reads: every checkout's, and — as a pattern — every folder under DevHub's
 * worktree prefix, so a worktree that has been removed still has its
 * sessions listed. The pattern takes more than it should (a sibling named
 * `{repo}-x` escapes the same way); `placeSessions` keeps only the sessions
 * whose own lines say they ran in one of the repository's folders.
 */
export function claudeRepositoryProjects(
	cwd: string,
	repository: RepositoryWorktrees,
): readonly string[] {
	return [
		...new Set([
			claudeProjectName(cwd),
			...repository.worktrees.map((worktree) =>
				claudeProjectName(worktree.path),
			),
			`${claudeProjectName(repository.siblingPrefix)}*`,
			// The removed worktrees named by their callers, and folders in them.
			...repository.removed.flatMap((gone) => [
				claudeProjectName(gone.path),
				`${claudeProjectName(gone.path)}-*`,
			]),
		]),
	];
}

/**
 * The sessions of `profile`: of every account they may be in, each from the one
 * that holds it, which it names. The copies left in the others are not listed.
 */
export async function listClaudeSessions(
	runtime: Runtime,
	profile: SessionProfile,
	cwd: string,
	scope: SessionScope,
	repository?: RepositoryWorktrees,
): Promise<readonly PastSession[]> {
	const shared = sharedAccounts(runtime, profile);
	if (shared.length === 0)
		return listedIn(
			runtime,
			await claudeConfigDirectory(runtime, profile),
			cwd,
			scope,
			repository,
		);
	const listed = await Promise.all(
		shared.map(async ({ id, configDir }) =>
			(
				await listedIn(
					runtime,
					configDir,
					cwd,
					scope,
					repository,
					(session, project) => accounts?.holding(session, project)?.id === id,
				)
			).map((session) => ({ ...session, account: id })),
		),
	);
	return listed
		.flat()
		.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
		.slice(0, SESSIONS_READ);
}

/** The sessions in one config dir, of those `holds` says are to be read there. */
async function listedIn(
	runtime: Runtime,
	configDir: string,
	cwd: string,
	scope: SessionScope,
	repository: RepositoryWorktrees | undefined,
	holds?: (session: SessionId, project: string) => boolean,
): Promise<readonly PastSession[]> {
	const here = `${claudeProjects(configDir)}/${claudeProjectName(cwd)}`;
	// A repository's sessions are read across its checkouts' directories,
	// which are siblings under `projects/`.
	const across = scope === "here" && repository !== undefined;
	const directory = scope === "here" && !across ? here : parentPath(here);
	const answer = await askMachine(
		runtime,
		`DevHub は ${directory} の Claude のセッションを一覧できませんでした`,
	)({
		argv: machineScript(CLAUDE_LISTING_SCRIPT, [
			directory,
			scope === "here" && !across ? "1" : "2",
			...(across ? claudeRepositoryProjects(cwd, repository) : []),
		]),
		deadline: OperationDeadline.in(15_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 8 * 1024 * 1024,
			stderrBytes: 16 * 1024,
			overflow: {
				kind: "fail",
				failure: () =>
					new Error(`the listing of ${directory} was longer than expected`),
			},
		},
	});
	if (answer.code !== 0) {
		throw new SessionsUnreadable(
			`DevHub は ${machinePrefix(runtime.names)}${directory} の Claude のセッションを一覧できませんでした: ${whyFailed(answer)}`,
		);
	}
	return parseClaudeListing(
		answer.stdout.toString("utf8"),
		baseName(here),
		cwd,
		holds,
	);
}

/**
 * The listing script's output, as sessions; `project` is the name of the
 * Workspace's directory `cwd` under `projects/`, the one a session's file
 * must be in for Claude to resume it there — and where one that does not say
 * where it ran did. `holds` leaves out a session this folder has a stale copy
 * of. Exported for its tests.
 */
export function parseClaudeListing(
	output: string,
	project: string,
	cwd: string,
	holds?: (session: SessionId, project: string) => boolean,
): readonly PastSession[] {
	const sessions: PastSession[] = [];
	for (const chunk of output.split("\u001e").slice(1)) {
		const [
			named,
			folder,
			stamp,
			cwdField,
			branchField,
			namedLine,
			generatedLine,
			count,
			...candidates
		] = chunk.split("\n");
		if (named === undefined || folder === undefined || count === undefined) {
			throw new Error(
				`the listing of Claude's sessions is cut short: ${chunk}`,
			);
		}
		const id = listedId("claude", named);
		if (id === undefined) continue;
		if (holds?.(id, folder === "." ? project : baseName(folder)) === false)
			continue;
		const first = candidates.slice(0, Number(count)).flatMap((line) => {
			const record = listedRecord(id, line);
			const said = record === undefined ? undefined : recordedWords(record);
			return said?.who === "person" ? [said.text] : [];
		})[0];
		const title = titleOf(id, namedLine, generatedLine, first);
		// A file with no message a person wrote is a session nobody can go on
		// with — Claude's own `/resume` leaves those out too.
		if (title === undefined) continue;
		const updatedAt = stamp ? Date.parse(stamp) : Number.NaN;
		// Claude finds a session by the directory its file is kept under,
		// whatever its lines say.
		const resumableHere = folder === "." || folder === `./${project}`;
		const ran = cwdField
			? (JSON.parse(`{${cwdField}}`) as { cwd: string }).cwd
			: resumableHere
				? cwd
				: undefined;
		const branch = branchField
			? (JSON.parse(`{${branchField}}`) as { gitBranch: string }).gitBranch
			: "";
		sessions.push({
			id,
			title: clippedLine(title),
			updatedAt: Number.isNaN(updatedAt) ? undefined : updatedAt,
			cwd: ran,
			// Claude records an empty branch where there is no repository.
			branch: branch === "" ? undefined : branch,
			resumableHere,
		});
	}
	return sessions;
}

/**
 * A line the listing picked out of session `id`'s file, as its record; a
 * line that holds none is logged and read as absent, as in `claudeRecords`.
 */
function listedRecord(
	id: string,
	line: string,
): Record<string, unknown> | undefined {
	const record = jsonRecord(line);
	if (record === undefined) {
		console.warn(
			`[devhub] Claude's session ${id}: a line its listing picked out is not a JSON object; read as absent`,
		);
	}
	return record;
}

/**
 * A session's title, in the precedence the Agent SDK gives a session's
 * display name: the name a person gave it (its last `custom-title` line),
 * else the title Claude generated (its last `ai-title` line), else its first
 * prompt.
 */
function titleOf(
	id: string,
	namedLine: string | undefined,
	generatedLine: string | undefined,
	first: string | undefined,
): string | undefined {
	return (
		recordText(id, namedLine, "custom-title", "customTitle") ??
		recordText(id, generatedLine, "ai-title", "aiTitle") ??
		first
	);
}

/** The text under `key` of a listed line of type `type`, if there is one. */
function recordText(
	id: string,
	line: string | undefined,
	type: string,
	key: string,
): string | undefined {
	if (!line) return undefined;
	const record = listedRecord(id, line);
	return record?.["type"] === type && typeof record[key] === "string"
		? record[key]
		: undefined;
}

/**
 * Whether Claude still keeps session `session` for `root`: its file is there.
 *
 * What `Cmd+Q Shift+T` asks before it starts a closed Agent again on its
 * session (`model/recentlyClosed.ts`), so a session that is gone is said
 * rather than handed to a CLI that would refuse it in a pane. Codex keeps
 * threads where no cheap question finds them; its launch says so itself.
 */
export async function claudeSessionPresent(
	runtime: Runtime,
	profile: SessionProfile,
	root: string,
	session: SessionId,
): Promise<boolean> {
	// A folder that is gone has no real path: Claude kept the session under
	// the path it ran in, which is the one given.
	const real =
		(await runtime.stat(root)) === "absent"
			? root
			: await runtime.realpath(root);
	const directory = await claudeSessionProject(runtime, profile, real, session);
	return (await runtime.stat(claudeSessionFile(directory, session))) === "file";
}

/** The session, as `CARRY_SCRIPT` is handed it. */
const CARRIED = "$3" as SessionId;

/**
 * Copy session `$3`'s file from project `$1` (and the session's own folder of
 * subagent and tool records, when there is one) into `$2`, unless `$2` has it
 * already.
 */
const CARRY_SCRIPT = `from="${claudeSessionFile("$1", CARRIED)}" to="${claudeSessionFile("$2", CARRIED)}"
[ -f "$from" ] || { echo "there is no $from" >&2; exit 66; }
[ -e "$to" ] && exit 0
mkdir -p -- "$2" || exit 73
cp -p -- "$from" "$to" || exit 74
from="${claudeSessionFolder("$1", "$3")}" to="${claudeSessionFolder("$2", "$3")}"
[ ! -d "$from" ] || [ -e "$to" ] || cp -Rp -- "$from" "$to" || exit 75
`;

/**
 * Make Claude session `session`, which ran in `from`, one Claude can resume
 * in `to`.
 *
 * Claude finds a session by the directory it is kept under — the directory
 * it ran in, escaped (`claudeProjectName`) — and resumes only what is
 * under the one it is started in, so a session whose worktree was removed
 * and made again somewhere else is not there for it. The session's file is
 * copied under `to`'s name, and the original is left where it was: it is the
 * CLI's record, and the folder it names may come back. Nothing is done when
 * `to` keeps it already — the same folder, or a copy made before. The copy is
 * made in the config dir that holds the session.
 */
export async function carryClaudeSession(
	runtime: Runtime,
	profile: SessionProfile,
	from: string,
	to: string,
	session: SessionId,
): Promise<void> {
	const source = await claudeSessionProject(runtime, profile, from, session);
	const target = `${parentPath(source)}/${claudeProjectName(await runtime.realpath(to))}`;
	if (source === target) return;
	const answer = await askMachine(
		runtime,
		`DevHub は Claude のセッション ${session} を ${to} に移せませんでした`,
	)({
		argv: machineScript(CARRY_SCRIPT, [source, target, session]),
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 16 * 1024,
			stderrBytes: 16 * 1024,
			overflow: { kind: "truncate" },
		},
	});
	if (answer.code !== 0) {
		throw new SessionNotResumable(
			`DevHub は Claude のセッション ${session} を ${machinePrefix(runtime.names)}${to} に移せませんでした: ${whyFailed(answer)}`,
		);
	}
}
