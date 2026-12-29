/**
 * The processes a test or a script started, named so that a pid the kernel
 * has since given to another process is never signalled.
 *
 * A pid is only a number, and a small one: Linux hands them out up to
 * `pid_max` (32768 on the machines these run on) and starts again from the
 * bottom, so under the full suite a pid comes round again within a minute.
 * A pid remembered at spawn and signalled later — at teardown, by a watcher
 * when its owner is gone — can by then be another test's tmux server,
 * another run's app or a person's own program. So nothing here signals a
 * remembered pid as such. It signals a process it can still tell is the
 * one it started:
 *
 * - **A process** is its pid and its start time (`OwnedProcess`): signalled
 *   only while a process with that pid has that start time. A pid given out
 *   again belongs to a process that started later.
 * - **A process group** is its id and a time it was known to be ours
 *   (`OwnedGroup.seen`). A group's id is not given to a new group while any
 *   member of the old one is left (a member holds it, and an unreaped
 *   leader's zombie too), and every member of a new group starts after the
 *   old one ended. So a group with a member that started no later than
 *   `seen` is still ours, and so is every member in it; `seen` then moves to
 *   now. A group none of whose members is that old is left alone: at worst a
 *   leak of ours that the reaper of the run names, never a stranger killed.
 *   (A process that joined a recycled id with `setpgid` would read as ours;
 *   nothing here or in what the tests run does that.)
 *
 * Start times are the kernel's (`/proc/<pid>/stat`, field 22, in clock ticks
 * since boot) on Linux and `ps`'s `lstart` (to the second) elsewhere; `now`
 * reads the same clock.
 *
 * Every signal sent or withheld is written, with the time and the process
 * that sent it, to `DEVHUB_KILL_LOG` when that names a file: what a test
 * reads when something it started ended and it did not.
 *
 * It runs as a library (the TypeScript tests, and the `.mjs` harnesses
 * through Node's type stripping) and as a command, for the shell and Python
 * scripts and for the watcher a test leaves beside a group:
 *
 *     node ownedProcess.testKit.ts identify PID...        PID:START per line (PID:- for none)
 *     node ownedProcess.testKit.ts identify-from FILE     the same, for the pid a process wrote to FILE
 *     node ownedProcess.testKit.ts running TOKEN          exit 0 while it runs
 *     node ownedProcess.testKit.ts signal SIG TOKEN...    the ones still the same
 *     node ownedProcess.testKit.ts group PGID             PGID@SEEN, seen now
 *     node ownedProcess.testKit.ts signal-group SIG GROUP the group, if still ours
 *     node ownedProcess.testKit.ts watch OWNER GROUP [TMUX SOCKET]
 *
 * `watch` ends what a test started once its owner (an `OwnedProcess` token)
 * is gone before the group is: a host or an Electron a test starts is its
 * own process group, so a hang-up reaches everything under it the way
 * tmux's does, and nothing else ends that group when the run is cut short (a
 * timeout, a crash, a killed worker) and its teardown never runs. Given a
 * tmux and a socket, it ends that server too: a DevHub's tmux server leaves
 * its group at once (a server is a session of its own), and with it every
 * pane, so the run that made the server's scratch root ends it.
 */

import { stillRuns } from "../model/stillRuns.ts";
import { execFileSync, type ChildProcess } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface OwnedProcess {
	readonly pid: number;
	/** When it started, on `now`'s clock. */
	readonly start: number;
}

export interface OwnedGroup {
	readonly pgid: number;
	/** A time, on `now`'s clock, at which the group was ours. */
	seen: number;
}

interface Entry {
	readonly pid: number;
	readonly pgid: number;
	readonly start: number;
	readonly zombie: boolean;
}

const LINUX = process.platform === "linux";

/**
 * Clock ticks a second in `/proc/<pid>/stat`: the kernel's USER_HZ, which
 * is 100 on every Linux architecture (what `sysconf(_SC_CLK_TCK)` says).
 */
const TICKS_PER_SECOND = 100;

/** What Linux's `/proc` says of a process (`<pid>`) or of one thread of it (`<pid>/task/<tid>`). */
export interface LinuxStat {
	readonly state: string;
	readonly ppid: number;
	readonly pgid: number;
	/** The processor time it has had, in milliseconds. */
	readonly busy: number;
	/** When it started, in milliseconds since the machine did. */
	readonly start: number;
}

/** Whether a read under a process's `/proc` failed because it has gone. */
export function saysGone(error: unknown): boolean {
	const { code } = error as NodeJS.ErrnoException;
	return code === "ENOENT" || code === "ESRCH";
}

/** Every process there is now, by pid. */
export function linuxProcesses(): Map<number, LinuxStat> {
	const found = new Map<number, LinuxStat>();
	for (const name of readdirSync("/proc")) {
		if (!/^\d+$/u.test(name)) continue;
		const stat = linuxStat(name);
		if (stat !== undefined) found.set(Number(name), stat);
	}
	return found;
}

/** `path`'s `stat` under `/proc`; undefined: it is gone. */
export function linuxStat(path: number | string): LinuxStat | undefined {
	let stat: string;
	try {
		stat = readFileSync(`/proc/${String(path)}/stat`, "utf8");
	} catch (error: unknown) {
		if (saysGone(error)) return undefined;
		throw error;
	}
	// After the command's name, which may hold spaces and parentheses.
	const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
	const ms = (field: number) =>
		(Number(fields[field]) * 1000) / TICKS_PER_SECOND;
	return {
		state: fields[0]!,
		ppid: Number(fields[1]),
		pgid: Number(fields[2]),
		busy: ms(11) + ms(12),
		start: ms(19),
	};
}

const linuxEntry = (pid: number, stat: LinuxStat): Entry => ({
	pid,
	pgid: stat.pgid,
	start: stat.start,
	zombie: stat.state === "Z" || stat.state === "X",
});

function psEntries(selection: readonly string[]): Entry[] {
	let out: string;
	try {
		out = execFileSync("ps", [...selection, "-o", "pid=,pgid=,stat=,lstart="], {
			encoding: "utf8",
			env: { ...process.env, LC_ALL: "C" },
		});
	} catch {
		return [];
	}
	return out
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => {
			const [pid, pgid, stat, ...started] = line.trim().split(/\s+/u);
			return {
				pid: Number(pid),
				pgid: Number(pgid),
				start: Date.parse(started.join(" ")),
				zombie: (stat ?? "").startsWith("Z"),
			};
		});
}

function entry(pid: number): Entry | undefined {
	if (!LINUX) return psEntries(["-p", String(pid)])[0];
	const stat = linuxStat(pid);
	return stat && linuxEntry(pid, stat);
}

function members(pgid: number): Entry[] {
	const all = LINUX
		? [...linuxProcesses()].map(([pid, stat]) => linuxEntry(pid, stat))
		: psEntries(["-A"]);
	return all.filter((one) => one.pgid === pgid);
}

/**
 * How far apart a wall-clock time and a start time may read for the same
 * moment, on Linux. A start time is in clock ticks (a hundredth), `now`
 * reads `/proc/uptime` in hundredths, and a file's time is the kernel's
 * coarse clock (up to a scheduler tick behind): together a few hundredths,
 * measured at just over one. A tenth of a second covers them several times
 * over, and stays far below what giving a pid to a new process takes: the
 * old one ended and reaped, and every pid up to `pid_max` handed out before
 * the number comes round again.
 */
const CLOCKS_APART_MS = 100;

/** Now, on the clock start times are read on. */
export function now(): number {
	return LINUX
		? // Hundredths, to whole milliseconds: as a float product, 1.23 s reads
			// as 1229.999… ms, before a process that started in that hundredth.
			Math.round(
				Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 1000,
			)
		: Date.now();
}

function told(what: string, signal: string, outcome: string): void {
	const file = process.env.DEVHUB_KILL_LOG;
	if (file === undefined || file === "") return;
	const by = `${String(process.pid)} ${basename(process.argv[1] ?? "?")}`;
	appendFileSync(
		file,
		`${new Date().toISOString()} [${by}] ${signal} ${what}: ${outcome}\n`,
	);
}

/** The process `pid` is now, or nothing when there is none. */
export function identify(pid: number): OwnedProcess | undefined {
	const found = entry(pid);
	return found === undefined ? undefined : { pid, start: found.start };
}

/**
 * The process `pid` is, if it started no later than `by` (a `Date.now()`
 * time it was known to have that pid: when it wrote its pid to a file,
 * say); nothing otherwise, since a process that started later has the pid
 * since. `by` is on the wall clock and start times on the boot clock: `by`
 * is taken as late as the two may read apart (`CLOCKS_APART_MS`), so a
 * process that wrote its pid the moment it began is still named.
 */
export function identifyStartedBy(
	pid: number,
	by: number,
): OwnedProcess | undefined {
	const found = entry(pid);
	if (found === undefined) return undefined;
	const asOf = LINUX ? now() - (Date.now() - by) + CLOCKS_APART_MS : by;
	return found.start <= asOf ? { pid, start: found.start } : undefined;
}

/** The process whose pid is in `file`, which it wrote itself once it had started. */
export function identifyFromFile(file: string): OwnedProcess | undefined {
	const pid = Number(readFileSync(file, "utf8").trim().split("\n").at(-1));
	return identifyStartedBy(pid, statSync(file).mtimeMs);
}

/** Whether `owned` is still running: that process, and not a zombie. */
export function isRunning(owned: OwnedProcess | undefined): boolean {
	if (owned === undefined) return false;
	const found = entry(owned.pid);
	return found !== undefined && found.start === owned.start && !found.zombie;
}

/** Whether a process has `pid` now, whichever it is, and is not a zombie. */
export function pidRunning(pid: number): boolean {
	return entry(pid)?.zombie === false;
}

/** `signal` to `owned`, if it is still that process; whether it was sent. */
export function signalProcess(
	owned: OwnedProcess | undefined,
	signal: NodeJS.Signals,
): boolean {
	if (owned === undefined) return false;
	const what = `pid ${String(owned.pid)}`;
	const found = entry(owned.pid);
	if (found === undefined || found.start !== owned.start) {
		told(
			what,
			signal,
			found === undefined
				? "gone, not sent"
				: "another process has that pid now, not sent",
		);
		return false;
	}
	try {
		process.kill(owned.pid, signal);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		told(what, signal, "gone, not sent");
		return false;
	}
	told(what, signal, found.zombie ? "sent (a zombie)" : "sent");
	return true;
}

/**
 * The process group `leader` leads, ours as of now. Given the child itself,
 * it stays known as ours up to the moment the leader exits: its members
 * that started by then name it.
 */
export function ownGroup(leader: ChildProcess | number): OwnedGroup {
	const pid = typeof leader === "number" ? leader : leader.pid;
	if (pid === undefined)
		throw new Error("a process that never started leads no group");
	const group: OwnedGroup = { pgid: pid, seen: now() };
	if (typeof leader !== "number") {
		const exited = (): void => {
			group.seen = Math.max(group.seen, now());
		};
		if (stillRuns(leader)) leader.once("exit", exited);
	}
	return group;
}

/**
 * The members of `group` that are ours, when it is still ours (and then
 * `seen` moves to now); undefined when it is not, or has none.
 */
function ourMembers(group: OwnedGroup): Entry[] | undefined {
	const asOf = now();
	const found = members(group.pgid);
	if (!found.some((one) => one.start <= group.seen)) return undefined;
	group.seen = asOf;
	return found;
}

/** Whether `group` is still ours and has a member still running. */
export function groupRunning(group: OwnedGroup): boolean {
	return ourMembers(group)?.some((one) => !one.zombie) ?? false;
}

/** `signal` to every process of `group`, if it is still ours; whether it was sent. */
export function signalGroup(
	group: OwnedGroup,
	signal: NodeJS.Signals,
): boolean {
	const what = `group ${String(group.pgid)}`;
	const ours = ourMembers(group);
	if (ours === undefined) {
		told(
			what,
			signal,
			members(group.pgid).length === 0
				? "gone, not sent"
				: "another group has that id now, not sent",
		);
		return false;
	}
	// A group of zombies only has nothing left to signal, and macOS refuses
	// a signal to it with EPERM (Linux sends it to no one).
	if (ours.every((one) => one.zombie)) {
		told(what, signal, "only zombies left, not sent");
		return false;
	}
	try {
		process.kill(-group.pgid, signal);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		const gone =
			code === "ESRCH" ||
			(code === "EPERM" && members(group.pgid).every((one) => one.zombie));
		if (!gone) throw error;
		told(what, signal, "gone, not sent");
		return false;
	}
	told(
		what,
		signal,
		`sent to ${ours.map((one) => String(one.pid)).join(", ")}`,
	);
	return true;
}

// ------------------------------------------------------------ the command

export function processToken(
	owned: OwnedProcess | undefined,
	pid: number,
): string {
	return owned === undefined
		? `${String(pid)}:-`
		: `${String(owned.pid)}:${String(owned.start)}`;
}

function parseProcess(token: string): OwnedProcess | undefined {
	const [pid, start] = token.split(":");
	return start === undefined || start === "-"
		? undefined
		: { pid: Number(pid), start: Number(start) };
}

export function groupToken(group: OwnedGroup): string {
	return `${String(group.pgid)}@${String(group.seen)}`;
}

function parseGroup(token: string): OwnedGroup {
	const [pgid, seen] = token.split("@");
	return { pgid: Number(pgid), seen: Number(seen) };
}

function signalName(name: string): NodeJS.Signals {
	return (name.startsWith("SIG") ? name : `SIG${name}`) as NodeJS.Signals;
}

async function watch(
	owner: OwnedProcess | undefined,
	group: OwnedGroup,
	tmux: string | undefined,
	socket: string | undefined,
): Promise<void> {
	while (isRunning(owner) && groupRunning(group))
		await new Promise((done) => setTimeout(done, 1_000));
	signalGroup(group, "SIGKILL");
	if (tmux !== undefined && socket !== undefined && !isRunning(owner)) {
		try {
			execFileSync(tmux, ["-S", socket, "kill-server"], { stdio: "ignore" });
			told(`tmux server on ${socket}`, "kill-server", "asked");
		} catch {
			told(`tmux server on ${socket}`, "kill-server", "no server");
		}
	}
}

async function main(args: readonly string[]): Promise<number> {
	const [command, ...rest] = args;
	switch (command) {
		case "identify":
			for (const pid of rest)
				console.log(processToken(identify(Number(pid)), Number(pid)));
			return 0;
		case "identify-from": {
			const file = rest[0] ?? "";
			const owned = identifyFromFile(file);
			console.log(
				processToken(
					owned,
					Number(readFileSync(file, "utf8").trim().split("\n").at(-1)),
				),
			);
			return 0;
		}
		case "running":
			return isRunning(parseProcess(rest[0] ?? "")) ? 0 : 1;
		case "signal": {
			const [name, ...tokens] = rest;
			let all = true;
			for (const token of tokens)
				all = signalProcess(parseProcess(token), signalName(name ?? "")) && all;
			return all ? 0 : 1;
		}
		case "group":
			console.log(groupToken(ownGroup(Number(rest[0]))));
			return 0;
		case "signal-group":
			return signalGroup(parseGroup(rest[1] ?? ""), signalName(rest[0] ?? ""))
				? 0
				: 1;
		case "watch":
			await watch(
				parseProcess(rest[0] ?? ""),
				parseGroup(rest[1] ?? ""),
				rest[2],
				rest[3],
			);
			return 0;
		default:
			console.error(
				"usage: ownedProcess.testKit.ts identify PID... | identify-from FILE | running TOKEN | signal SIG TOKEN... | group PGID | signal-group SIG GROUP | watch OWNER GROUP [TMUX SOCKET]",
			);
			return 2;
	}
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
	process.exitCode = await main(process.argv.slice(2));
