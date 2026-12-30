/**
 * One `ps` snapshot of every process on this machine, as rows: two runs joined
 * by pid (`docs/task-manager.md`, "What is attributed to what").
 */

import { commandName, commandNameOfLine } from "../terminal/paneActivity.js";
import { procBytes } from "./procKib.js";
import {
	endedAs,
	type ProgramRan,
	programEnded,
	succeeded,
} from "../../model/endedWords.js";
import { programSaid } from "../../model/programSaid.js";
import type { RunningProcess } from "../../ipc/taskManager.js";
import { runnerOf } from "../../model/packageRunners.js";
import { baseName } from "../../model/pathNames.js";
import { Refusal } from "../../model/refusal.js";

/** The system's own `ps`, by its path: none from the PATH. */
export const PS = "/bin/ps";

/**
 * `-A` is every process and `state` begins with `Z` for a zombie, on macOS and
 * Linux.
 */
export const PS_STAT_ARGUMENTS: readonly string[] = [
	"-A",
	"-o",
	"pid=,ppid=,rss=,pcpu=,state=,comm=",
];
const RUNNING_COLUMNS = "pid=,lstart=,args=";
/**
 * `-ww`: the command line whole, whatever width `ps` thinks it has (Linux's
 * takes `COLUMNS` for one even into a pipe). A process is known by all of it.
 */
export const PS_RUNNING_ARGUMENTS: readonly string[] = [
	"-ww",
	"-A",
	"-o",
	RUNNING_COLUMNS,
];
/** The same of one pid. */
export const runningArguments = (pid: number): readonly string[] => [
	"-ww",
	"-o",
	RUNNING_COLUMNS,
	"-p",
	String(pid),
];

/**
 * The environment those runs need: `lstart` in English, whose shape
 * `parseRunning` knows. Only the times' language is set, since `ps` spells a
 * command line by the characters' (`LC_CTYPE`), and `LC_ALL` would win over
 * both.
 */
export function psEnvironment(
	environment: Readonly<Record<string, string>>,
): Record<string, string> {
	const { LC_ALL, ...rest } = environment;
	return {
		...rest,
		...(LC_ALL === undefined ? {} : { LANG: LC_ALL, LC_CTYPE: LC_ALL }),
		LC_TIME: "C",
	};
}

export interface ProcessRow extends RunningProcess {
	readonly ppid: number;
	readonly rssKb: number;
	readonly cpuPercent: number;
	/** The executable, as `ps` names it: a path on macOS, a name on Linux. */
	readonly comm: string;
	/**
	 * It has exited: a zombie waiting for its parent to reap it, or a process
	 * macOS could no longer read the command line of because it is ending,
	 * which `ps` prints as `(name)`.
	 */
	readonly exited?: boolean;
}

/** Each process's children, by its pid; one that is its own parent (pid 0) is nobody's. */
export function childrenByParent(
	rows: readonly ProcessRow[],
): ReadonlyMap<number, readonly ProcessRow[]> {
	const children = new Map<number, ProcessRow[]>();
	for (const row of rows) {
		if (row.ppid === row.pid) continue;
		const siblings = children.get(row.ppid);
		if (siblings === undefined) children.set(row.ppid, [row]);
		else siblings.push(row);
	}
	return children;
}

/**
 * The pids of the commands `parents` ran, each command as `ps` prints it or
 * a word only it has. One that ended before the second run saw it has only
 * its executable for a command line, and is known by that.
 */
export function runBy(
	rows: readonly ProcessRow[],
	parents: ReadonlySet<number>,
	commands: readonly string[],
): ReadonlySet<number> {
	const programs = new Set(
		commands.map((command) => baseName(command.split(" ")[0] ?? "")),
	);
	return new Set(
		rows
			.filter(
				(row) =>
					parents.has(row.ppid) &&
					(commands.some((command) => row.args.includes(command)) ||
						(row.args === row.comm && programs.has(baseName(row.comm)))),
			)
			.map((row) => row.pid),
	);
}

const STAT_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(\S+)\s(.*)$/u;
const RUNNING_ROW =
	/^\s*(\d+)\s+(?:(\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4})(?:\s|$))?(.*)$/u;

/**
 * Which process each pid is, read by what `ps` documents of the three
 * columns, on macOS (`ps(1)`) as on Linux:
 *
 * - `pid`: a number, padded on the left.
 * - `lstart`: `strftime`'s `%c`, which in the C locale (`psEnvironment`) is
 *   `Tue Nov  3 09:12:02 2026`, the day padded with a space; the column is
 *   padded on the right.
 * - `args` (`command` is its other name): the rest of the line. It is one
 *   line: a line break in it is printed as an escape or a `?`.
 *
 * The start is to the second, as `lstart` is
 * (`started` in `../terminal/processTree.ts` says why that is enough).
 */
export function parseRunning(stdout: string): Map<number, RunningProcess> {
	const running = new Map<number, RunningProcess>();
	for (const line of stdout.split("\n")) {
		const match = RUNNING_ROW.exec(line);
		if (!match) continue;
		const pid = Number(match[1]);
		const started = match[2];
		running.set(pid, {
			pid,
			...(started === undefined ? {} : { started }),
			args: match[3]!.trim(),
		});
	}
	return running;
}

/**
 * The process `pid` is, from what `ps` (`runningArguments`) came to; nothing
 * when it is none's, which `ps` says by printing nothing and exiting with 1.
 * Anything else it cannot read whole is refused: a process is ended on this
 * reading, so one that is not known is never taken for the one confirmed.
 */
export function processRead(
	pid: number,
	ps: ProgramRan,
): RunningProcess | undefined {
	if (ps.code === 1 && ps.stdout.trim() === "" && ps.stderr.trim() === "")
		return undefined;
	const read = parseRunning(ps.stdout).get(pid);
	if (succeeded(ps) && read?.started !== undefined && read.args !== "")
		return read;
	const [why, reason] =
		!succeeded(ps) || ps.stderr.trim() !== ""
			? psFailed(ps)
			: [
					"what ps printed is not a pid, a start time and a command line",
					"ps の出力から開始時刻とコマンドラインがわかりませんでした",
				];
	throw new Refusal(
		`process ${String(pid)} was left alone: which process it is now could not be read (${why}); try again, and if it stays so, end it with kill in a terminal`,
		`プロセス ${String(pid)} が確認したものかどうか確かめられないため、終了しませんでした。${reason}。もう一度試し、それでも同じならターミナルから kill で終了してください。`,
	);
}

/** Why `ps` gave no answer, in English and in Japanese. */
function psFailed(ps: ProgramRan): readonly [string, string] {
	const said = programSaid(ps.stderr);
	const ended = `ps ended (${endedAs(ps)})`;
	const end = programEnded("ps", ps);
	return said === ""
		? [ended, end]
		: [`${ended}: ${said}`, `${end}（${said}）`];
}

/**
 * Every row of the two runs, joined by pid. A process the second run did not
 * see, since it started or ended in between, has its executable as its command
 * line, and no start.
 */
export function parseProcessTables(
	statOutput: string,
	runningOutput: string,
): ProcessRow[] {
	const running = parseRunning(runningOutput);
	const rows: ProcessRow[] = [];
	for (const line of statOutput.split("\n")) {
		const match = STAT_ROW.exec(line);
		if (!match) continue;
		const [, pid, ppid, rss, cpu, state, rest] = match;
		const comm = rest!.trim();
		const { started, args } = running.get(Number(pid)) ?? {};
		rows.push({
			pid: Number(pid),
			...(started === undefined ? {} : { started }),
			ppid: Number(ppid),
			rssKb: Number(rss),
			cpuPercent: Number(cpu!.replace(",", ".")) || 0,
			comm,
			args: args === undefined || args === "" ? comm : args,
			...(state!.startsWith("Z") || /^\(.*\)$/u.test(args ?? "")
				? { exited: true }
				: {}),
		});
	}
	return rows;
}

const INTERPRETERS = /^(node|nodejs|bun|deno|python[\d.]*|ruby|perl|java)$/u;

/** A script name that says nothing of what it is: its package says more. */
const GENERIC_SCRIPT =
	/^(index|main|cli|server|extension|run|start|app|bin|entry)\.(?:[cm]?[jt]s|py)$/u;

/** Directories a package keeps its scripts in, which name nothing. */
const GENERIC_DIRECTORY =
	/^(dist|out|lib|build|bin|src|server|client|node|esm|cjs|\.bin)$/u;

/**
 * The package a generic script belongs to: the name after the last
 * `node_modules/` in its path, else the nearest directory that is not a
 * build or source folder.
 */
function packageOf(path: string): string | undefined {
	const modules = path.lastIndexOf("node_modules/");
	if (modules !== -1) {
		const [first, second] = path
			.slice(modules + "node_modules/".length)
			.split("/");
		if (first?.startsWith("@") && second) return `${first}/${second}`;
		if (first && first !== ".bin") return first;
	}
	const segments = path.split("/").slice(1, -1);
	for (let index = segments.length - 1; index >= 0; index -= 1) {
		const segment = segments[index]!;
		if (segment !== "" && !GENERIC_DIRECTORY.test(segment)) return segment;
	}
	return undefined;
}

function executableName(row: Pick<ProcessRow, "comm" | "args">): string {
	const name = commandName(row.comm) || row.comm;
	const first = commandNameOfLine(row.args);
	// An executable named for its version (the Claude CLI installs itself as
	// `versions/2.1.0`) is better called what it calls itself.
	if (/^v?\d+(\.\d+)+$/u.test(name) && first !== "") return first;
	if (row.comm.includes("/")) return name;
	// Linux's comm is the first 15 bytes of the name.
	return first.length > name.length && first.startsWith(name) ? first : name;
}

/**
 * What a process is called in the Task Manager; `docs/task-manager.md` has the
 * cases.
 */
export function processName(row: Pick<ProcessRow, "comm" | "args">): string {
	const executable = executableName(row);
	const runsScript =
		INTERPRETERS.test(executable) || /Helper \(Plugin\)$/u.test(executable);
	if (!runsScript) return executable;
	const script = /(\S*?)([^/\s]+\.(?:[cm]?js|py|rb|jar))(?=\s|$)/u.exec(
		row.args,
	);
	if (script) {
		const name = script[2]!;
		if (!GENERIC_SCRIPT.test(name)) return name;
		const path = row.args.slice(0, (script.index ?? 0) + script[0].length);
		return packageOf(path) ?? name;
	}
	const rest = row.args.startsWith(row.comm)
		? row.args.slice(row.comm.length)
		: row.args;
	const words = rest
		.trim()
		.split(/\s+/u)
		.filter((one) => one.length > 0 && !one.startsWith("-"));
	// argv[0] when the command line did not start with the path: `node`.
	const first = baseName(words[0] ?? "");
	const called =
		first === executable || INTERPRETERS.test(first) ? words.slice(1) : words;
	const [word] =
		runnerOf([executable, ...called])?.rest ?? runnerOf(called)?.rest ?? called;
	if (word === undefined) return executable;
	return word.startsWith("@") ? word : baseName(word);
}

/** `docs/task-manager.md` says what the two are. */
export interface ProcessMemory {
	readonly footprintBytes: number;
	readonly residentBytes: number;
}

/**
 * `<pid> <footprint> <resident>` lines, as `devhub-footprint` prints them. The
 * resident set also counts the frameworks a process shares with others, which
 * its footprint does not, so it is brought down to the footprint.
 */
export function parseFootprints(stdout: string): Map<number, ProcessMemory> {
	const memory = new Map<number, ProcessMemory>();
	for (const line of stdout.split("\n")) {
		const match = /^(\d+) (\d+) (\d+)$/u.exec(line.trim());
		if (!match) continue;
		const footprintBytes = Number(match[2]);
		memory.set(Number(match[1]), {
			footprintBytes,
			residentBytes: Math.min(footprintBytes, Number(match[3])),
		});
	}
	return memory;
}

/**
 * Linux's `/proc/<pid>/status`. A kernel thread, which has neither line, is
 * nothing.
 */
export function parseProcStatus(text: string): ProcessMemory | undefined {
	const resident = procBytes(text, "VmRSS");
	if (resident === undefined) return undefined;
	return {
		footprintBytes: resident + (procBytes(text, "VmSwap") ?? 0),
		residentBytes: resident,
	};
}
