/**
 * One `ps` snapshot of every process on this machine, as rows.
 *
 * The Task Manager reads the table once per refresh and nothing else per
 * process. It is two `ps` runs, joined by pid (`parseProcessTables`): one for
 * the numbers with the executable last, one for which process it is: when it
 * started and its command line (`RunningProcess`). Each text
 * column is then the last of its line, which is the only place `ps` prints
 * one whole — macOS truncates a `comm` that is not last to a few characters
 * (".lo", "De", "Ce") — and no split has to guess where the executable ends
 * and the command line starts. A process that retitles itself (its `args`
 * no longer begin with its executable) is named by its executable all the
 * same.
 *
 * `parseProcessTable` reads the older single run, `comm` and `args` side by
 * side, split by a heuristic (`splitCommand`); fixtures written in it stay
 * readable.
 */

import type { ProgramEnded } from "../../model/endedWords.js";
import { programSaid } from "../../model/programSaid.js";
import type { RunningProcess } from "../../ipc/taskManager.js";
import { baseName } from "../../model/pathNames.js";
import { Refusal } from "../../model/refusal.js";

/**
 * The two runs `parseProcessTables` joins: the numbers with the executable
 * last, and which process it is. `-A` is every process and `state` begins
 * with `Z` for a zombie, on macOS and Linux.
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
/** The same of one pid, for `parseRunning`. */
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
	/** Resident set size, in KiB, as `ps` reports it. */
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

const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.*)$/u;

/** Every row `ps` printed; a line that is not one is skipped. */
export function parseProcessTable(stdout: string): ProcessRow[] {
	const rows: ProcessRow[] = [];
	for (const line of stdout.split("\n")) {
		const match = ROW.exec(line);
		if (!match) continue;
		const [, pid, ppid, rss, cpu, rest] = match;
		const { comm, args } = splitCommand(rest!.trimEnd());
		rows.push({
			pid: Number(pid),
			ppid: Number(ppid),
			rssKb: Number(rss),
			// Some locales print a decimal comma.
			cpuPercent: Number(cpu!.replace(",", ".")) || 0,
			comm,
			args,
		});
	}
	return rows;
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

/** What one `ps` came to. */
export interface PsRun extends ProgramEnded {
	readonly stdout: string;
	readonly stderr: string;
}

/**
 * The process `pid` is, from what `ps` (`runningArguments`) came to; nothing
 * when it is none's, which `ps` says by printing nothing and exiting with 1.
 * Anything else it cannot read whole is refused: a process is ended on this
 * reading, so one that is not known is never taken for the one confirmed.
 */
export function processRead(
	pid: number,
	ps: PsRun,
): RunningProcess | undefined {
	if (ps.code === 1 && ps.stdout.trim() === "" && ps.stderr.trim() === "")
		return undefined;
	const read = parseRunning(ps.stdout).get(pid);
	if (ps.code === 0 && read?.started !== undefined && read.args !== "")
		return read;
	const [why, reason] =
		ps.code !== 0 || ps.stderr.trim() !== ""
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
function psFailed(ps: PsRun): readonly [string, string] {
	const said = programSaid(ps.stderr);
	const [ended, end] =
		ps.signal === null
			? [
					`ps ended with ${String(ps.code)}`,
					`ps が ${String(ps.code)} で終わりました`,
				]
			: [
					`ps was stopped by ${ps.signal}`,
					`ps が ${ps.signal} で止められました`,
				];
	return said === ""
		? [ended, end]
		: [`${ended}: ${said}`, `${end}（${said}）`];
}

/**
 * Every row of the two runs (`PS_STAT_ARGUMENTS`, `PS_RUNNING_ARGUMENTS`),
 * joined by pid. A process the second run did not see — it started or ended
 * in between — has its executable as its command line, and no start.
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

/**
 * `comm` and `args`, from the two printed side by side.
 *
 * The first split whose right side begins with its left side (`/bin/zsh
 * /bin/zsh -l`), else the one whose right side's first word ends with it
 * (Linux's `node` before `/usr/bin/node x.js`), else the first space.
 */
export function splitCommand(text: string): {
	comm: string;
	args: string;
} {
	const spaces: number[] = [];
	for (let index = 0; index < text.length; index += 1) {
		if (text[index] === " ") spaces.push(index);
	}
	for (const at of spaces) {
		const comm = text.slice(0, at);
		const args = text.slice(at + 1).trimStart();
		if (args === comm || args.startsWith(`${comm} `)) return { comm, args };
	}
	for (const at of spaces) {
		const comm = text.slice(0, at);
		const args = text.slice(at + 1).trimStart();
		const first = args.split(" ")[0] ?? "";
		if (baseName(first).replace(/^-/u, "").startsWith(baseName(comm))) {
			return { comm, args };
		}
	}
	const at = spaces[0];
	return at === undefined
		? { comm: text, args: text }
		: { comm: text.slice(0, at), args: text.slice(at + 1).trimStart() };
}

/** Interpreters whose script is the better name for what they run. */
const INTERPRETERS = /^(node|nodejs|bun|deno|python[\d.]*|ruby|perl|java)$/u;

/** Package runners: what they run is the word after them (and `exec`). */
const RUNNERS = new Set(["npx", "npm", "pnpm", "pnpx", "yarn", "bunx", "uvx"]);
const RUNNER_VERBS = new Set(["exec", "dlx", "x", "run"]);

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

/** The executable's name: `comm`'s baseName, or argv[0]'s where Linux cut it. */
function executableName(row: Pick<ProcessRow, "comm" | "args">): string {
	const name = baseName(row.comm).replace(/^-/u, "") || row.comm;
	const first = baseName(row.args.split(" ")[0] ?? "").replace(/^-/u, "");
	// An executable named for its version (the Claude CLI installs itself as
	// `versions/2.1.0`) is better called what it calls itself.
	if (/^v?\d+(\.\d+)+$/u.test(name) && first !== "") return first;
	if (row.comm.includes("/")) return name;
	// Linux's comm is the first 15 bytes of the name.
	return first.length > name.length && first.startsWith(name) ? first : name;
}

/**
 * What a process is called in the Task Manager: its executable's name — or,
 * for an interpreter or an Electron helper run as Node, what it runs: the
 * script (`tsserver.js`), the package of a script whose own name says
 * nothing (`index.js` under `node_modules/@x/mcp-server` is
 * `@x/mcp-server`), or what a package runner was asked for (`npx -y
 * mcp-server-github`).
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
	let at = 0;
	// argv[0] when the command line did not start with the path: `node`.
	const first = baseName(words[0] ?? "");
	if (first === executable || INTERPRETERS.test(first)) at += 1;
	if (RUNNERS.has(baseName(words[at] ?? ""))) {
		at += 1;
		if (RUNNER_VERBS.has(words[at] ?? "")) at += 1;
	}
	const word = words[at];
	if (word === undefined) return executable;
	return word.startsWith("@") ? word : baseName(word);
}

/**
 * A process's memory, two ways: its **footprint**, everything it costs
 * wherever it lives (in RAM, compressed, swapped out), and what of it is
 * **in RAM** now.
 */
export interface ProcessMemory {
	readonly footprintBytes: number;
	readonly residentBytes: number;
}

/**
 * `<pid> <footprint> <resident>` lines, as `devhub-footprint` prints them.
 * In RAM is the resident set, but never more than the footprint: the
 * resident set also counts the frameworks a process shares with others,
 * which its footprint does not.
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
 * Linux's `/proc/<pid>/status`: in RAM is `VmRSS`, the footprint `VmRSS +
 * VmSwap` (Linux keeps no per-process figure for what zswap holds). A kernel
 * thread, which has neither line, is nothing.
 */
export function parseProcStatus(text: string): ProcessMemory | undefined {
	const kib = (name: string): number | undefined => {
		const match = new RegExp(`^${name}:\\s+(\\d+) kB`, "mu").exec(text);
		return match ? Number(match[1]) * 1024 : undefined;
	};
	const resident = kib("VmRSS");
	if (resident === undefined) return undefined;
	return {
		footprintBytes: resident + (kib("VmSwap") ?? 0),
		residentBytes: resident,
	};
}
