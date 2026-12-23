/**
 * The host and its link, run for real against a fake agent.
 *
 * The host here is started as a plain process group rather than a tmux
 * session, because what is under test is the host's files and the link's
 * reading of them; tmux adds nothing to either. (`agentHosts.real.test.ts` runs the
 * same host as an Agent session, for the part tmux does add: Stop.) A tmux
 * kill is a SIGHUP to the pane's process group, and that is what `hangUp`
 * sends.
 *
 * "main restarted" is a second `HostLink` on the same directory with nothing
 * carried over but an offset — which is all a restarted DevHub has.
 *
 * `describeHostLink` is the suite for any machine: `ssh.test.ts` and
 * `container.test.ts` run it through the fake ssh and the fake docker, whose
 * "machine" is this one, so the host process and its files are the same and
 * only the transport differs.
 *
 * What a conversation counts on of any host is a list of its own, which the
 * fakes run too (`conversationHost.suite.ts`); here is what only the real one
 * has: its scripts, its processes and its files.
 *
 * A suite, not a test file: vitest does not collect it, and
 * `hostLink.test.ts` runs its local instance. Were it a test file, importing
 * it into `ssh.test.ts` would run the local instance a second time there.
 */

import { spawn, type ChildProcess } from "node:child_process";
import {
	identifyFromFile,
	isRunning,
	type OwnedProcess,
} from "../../ownedProcess.testKit.js";
import {
	hangUpHostGroup,
	reapHostGroups,
	spawnHostGroup,
} from "./hostGroups.testKit.js";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CancellationToken } from "../../terminal/ports.js";
import type { Runtime } from "../../runtime/runtime.js";
import { agentStateDirectory, hostSessionCommand } from "./hostCommand.js";
import { hostOn } from "./conversationHost.js";
import { describeConversationHost } from "./conversationHost.suite.js";
import { HostLink, type JournalLine } from "./hostLink.js";
import { HostLinkFailure } from "./hostFailure.js";
import { overOf } from "./hostOver.js";
import { charterFor } from "../../orchestrator/orchestratorCharter.js";
import type { SecretLocations } from "../../secrets/secretLaunch.js";

/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../.spike/", import.meta.url),
);
/** The stand-in CLI: JSON lines out, lines in. Never a model. */
export const FAKE_AGENT = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/fake-agent.sh",
		import.meta.url,
	),
);

/**
 * The stream looks for its host's start and end ten times a second here, not
 * once: each look is otherwise a second of nearly every test in the suite.
 */
export const TEST_POLL = { pollTenths: 1 } as const;

const scratch: string[] = [];

function stateDirectory(): string {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	const home = mkdtempSync(join(SCRATCH_ROOT, "devhub-host-"));
	scratch.push(home);
	const directory = agentStateDirectory(
		home,
		"0123456789ab",
		"00000000-0000-4000-8000-0000000000e1",
	);
	mkdirSync(directory, { recursive: true });
	return directory;
}

/** The host with the fake agent under it, as its own process group. */
function startHost(
	directory: string,
	cli: readonly string[] = ["/bin/sh", FAKE_AGENT],
	secrets: SecretLocations = {},
): ChildProcess {
	const [file = "", ...args] = cli;
	const command = hostSessionCommand(
		directory,
		{ file, args, env: {} },
		secrets,
	);
	const host = spawnHostGroup(command.file, command.args, {
		env: { ...process.env, ...command.env },
	});
	return host;
}

/** What tmux does to a session's pane on `kill-session`. */
function hangUp(host: ChildProcess): void {
	hangUpHostGroup(host);
}

afterEach(() => {
	reapHostGroups();
	for (const directory of scratch.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

/**
 * Wait for `owned` to stop running, for as long as `withinMs`; whether it
 * did. A zombie has stopped: the CLI is the host's child, so a hang-up that
 * ends both leaves the CLI an orphan, dead but not yet reaped until its new
 * parent gets to it, and some inits reap only every second or two.
 */
async function stopsRunning(
	owned: OwnedProcess | undefined,
	withinMs: number,
): Promise<boolean> {
	const until = Date.now() + withinMs;
	while (isRunning(owned)) {
		if (Date.now() >= until) return false;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return true;
}

/** Read lines until `done` says so, and leave the iterator open. */
async function readUntil(
	lines: AsyncGenerator<JournalLine>,
	done: (seen: readonly JournalLine[]) => boolean,
): Promise<JournalLine[]> {
	const seen: JournalLine[] = [];
	while (!done(seen)) {
		const next = await lines.next();
		if (next.done === true) {
			throw new Error(`the journal ended after ${JSON.stringify(seen)}`);
		}
		seen.push(next.value);
	}
	return seen;
}

/** Every line until the journal ends by itself. */
async function readAll(
	lines: AsyncIterable<JournalLine>,
): Promise<JournalLine[]> {
	const seen: JournalLine[] = [];
	for await (const line of lines) seen.push(line);
	return seen;
}

/**
 * Words no line-wise framing carries: the Orchestrator's charter, which rides
 * in `--append-system-prompt`, and every edge of a line.
 */
export const AWKWARD_WORDS = [
	"--append-system-prompt",
	charterFor("fork", "devhub"),
	"",
	"\n",
	"ends in a newline\n",
	"\n\nstarts with two",
	"  leading blanks\\n and a backslash\r",
	"-n",
	"0",
	"日本語\n\n二行目",
];

/**
 * A CLI that writes down the argv it was started on, NUL-separated, in the
 * file that is its first argument, and then is the fake agent with none.
 */
function recordingCli(seen: string, words: readonly string[]) {
	return {
		file: "/bin/sh",
		args: [
			"-c",
			`f=$1; shift; for a in "$@"; do printf '%s\\0' "$a"; done >"$f"; exec /bin/sh "$0"`,
			FAKE_AGENT,
			seen,
			...words,
		],
	};
}

function recorded(seen: string): string[] {
	const words = readFileSync(seen, "utf8").split("\0");
	expect(words.pop()).toBe("");
	return words;
}

async function failureOf(work: Promise<unknown>): Promise<HostLinkFailure> {
	const outcome = await work.then(
		() => undefined,
		(failure: unknown) => failure,
	);
	if (!(outcome instanceof HostLinkFailure)) {
		throw new Error(`expected a HostLinkFailure, got ${String(outcome)}`, {
			cause: outcome,
		});
	}
	return outcome;
}

/**
 * What follows the journal of `directory` is killed from outside: its `tail`,
 * whose argv is the one that names that journal after `-f`.
 */
function loseStream(directory: string): void {
	spawn("pkill", ["-f", `tail -c \\+[0-9]+ -f ${directory}/out`], {
		stdio: "ignore",
	});
}

/** Every behaviour of the link, on whichever machine `make` is. */
export function describeHostLink(name: string, make: () => Runtime): void {
	describeConversationHost(name, async () => {
		const directory = stateDirectory();
		// It reads what it is written and says nothing: each line is the case's.
		const cli = {
			file: "/bin/sh",
			args: ["-c", "while IFS= read -r line; do :; done"],
		};
		let host = startHost(directory, [cli.file, ...cli.args]);
		const link = new HostLink(make(), directory, TEST_POLL);
		const until = async (done: () => boolean | Promise<boolean>) => {
			const last = Date.now() + 10_000;
			while (!(await done())) {
				if (Date.now() > last) throw new Error("it did not come to it");
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
		};
		const started = () => until(() => existsSync(join(directory, "cli")));
		await started();
		return {
			host: hostOn(
				link,
				() => ({ ...cli, env: {} }),
				async (_, mark) => {
					await link.beginReplacement(mark);
					host = startHost(directory, [cli.file, ...cli.args]);
				},
			),
			print: (line) => appendFileSync(join(directory, "out"), `${line}\n`),
			end: async () => {
				hangUp(host);
				await until(async () => (await link.ending()) !== undefined);
			},
			lose: () => loseStream(directory),
		};
	});

	describe(`the Agent host and its link (${name})`, () => {
		it("delivers the agent's lines as they are written, and takes a line to it", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const cancel = new CancellationToken();
			const lines = link.lines(0, cancel);

			const [hello] = await readUntil(lines, (seen) => seen.length === 1);
			expect(hello?.line).toBe('{"type":"hello","argc":0}');
			expect(hello?.offset).toBe(
				Buffer.byteLength('{"type":"hello","argc":0}\n'),
			);

			await link.write('{"say":"日本語も一行"}', 0);
			const [echo] = await readUntil(lines, (seen) => seen.length === 1);
			expect(echo?.line).toBe('{"echo":{"say":"日本語も一行"}}');
			expect(echo?.offset).toBe(
				(hello?.offset ?? 0) +
					Buffer.byteLength('{"echo":{"say":"日本語も一行"}}\n'),
			);

			cancel.cancel();
			expect(await lines.next()).toEqual({ done: true, value: undefined });
			expect(await link.sentLog()).toEqual([
				{
					afterOffset: 0,
					at: expect.any(Number),
					line: '{"say":"日本語も一行"}',
				},
			]);
			// How far a DevHub attaching again replays: the journal's length.
			expect(await link.journalSize()).toBe(echo?.offset);
		}, 20_000);

		it("attaches from an offset after main restarts, with nothing missing and nothing twice", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const first = new HostLink(make(), directory, TEST_POLL);
			const firstCancel = new CancellationToken();
			const firstLines = first.lines(0, firstCancel);
			await readUntil(firstLines, (seen) => seen.length === 1);
			await first.write('{"fake":"count","n":200}', 0);
			const before = await readUntil(firstLines, (seen) => seen.length === 37);
			// main goes away in the middle of a burst: the stream is killed and
			// nothing but the last offset survives.
			firstCancel.cancel();
			await firstLines.return(undefined);

			const again = new HostLink(make(), directory, TEST_POLL);
			const cancel = new CancellationToken();
			const after = await readUntil(
				again.lines(before[before.length - 1]?.offset ?? -1, cancel),
				(seen) => seen.length === 200 - 37,
			);
			cancel.cancel();
			expect([...before, ...after].map((entry) => entry.line)).toEqual(
				Array.from(
					{ length: 200 },
					(_, index) => `{"seq":${String(index + 1)}}`,
				),
			);

			// And from the top, which is what a restarted DevHub replays.
			const replayCancel = new CancellationToken();
			const replay = await readUntil(
				again.lines(0, replayCancel),
				(seen) => seen.length === 201,
			);
			replayCancel.cancel();
			expect(replay[0]?.line).toBe('{"type":"hello","argc":0}');
			expect(replay[200]?.line).toBe('{"seq":200}');
		}, 30_000);

		it("reads the CLI's secrets from the files DevHub placed before each start, and deletes them, so a restart takes the one placed since", async () => {
			const directory = stateDirectory();
			const key = join(directory, "..", "key");
			writeFileSync(key, "sk-first\n", { mode: 0o600 });
			const cli = [
				"/bin/sh",
				"-c",
				'printf \'{"key":"%s","reader":"%s"}\\n\' "$K" "${DEVHUB_SECRET_READER-gone}"; exec cat >/dev/null',
			];
			startHost(directory, cli, { K: key });
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			const [first] = await readUntil(lines, (seen) => seen.length === 1);
			// The CLI has the key, and not where the host found it; the file
			// is gone once read.
			expect(first?.line).toBe('{"key":"sk-first","reader":"gone"}');
			expect(existsSync(key)).toBe(false);
			writeFileSync(key, "sk-second\n", { mode: 0o600 });
			await link.restart({ file: "/bin/sh", args: cli.slice(1) }, [
				'{"mark":"here"}',
			]);
			const restarted = await readUntil(lines, (seen) => seen.length === 2);
			expect(restarted.map((each) => each.line)).toEqual([
				'{"mark":"here"}',
				'{"key":"sk-second","reader":"gone"}',
			]);
			expect(existsSync(key)).toBe(false);
			// None of the host's own files says it (`out` is the CLI's, which
			// printed it here): they hold where, not what.
			for (const name of ["err", "again"]) {
				const path = join(directory, name);
				if (existsSync(path))
					expect(readFileSync(path, "utf8")).not.toContain("sk-");
			}
		}, 20_000);

		it("says, at a restart, a secret file it cannot read, in DevHub's words, and does not start the CLI", async () => {
			const directory = stateDirectory();
			const key = join(directory, "..", "key");
			writeFileSync(key, "sk-first\n", { mode: 0o600 });
			const cli = [
				"/bin/sh",
				"-c",
				'printf \'{"started":"yes"}\\n\'; exec cat >/dev/null',
			];
			startHost(directory, cli, { K: key });
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			// Placed again, but readable by others: the reader's rule refuses it.
			writeFileSync(key, "sk-second\n", { mode: 0o600 });
			chmodSync(key, 0o644);
			await link.restart({ file: "/bin/sh", args: cli.slice(1) }, [
				'{"mark":"here"}',
			]);
			const rest = await readAll(lines);
			expect(rest.map((each) => each.line)).toEqual(['{"mark":"here"}']);
			const ending = await link.ending();
			expect(ending?.stderrTail).toContain("K を渡すファイル");
			expect(ending?.stderrTail).toContain(
				"(ないか、このログインが持つ 0600 のファイルではない)、コマンドを始めませんでした",
			);
			expect(existsSync(key)).toBe(false);
		}, 20_000);

		it("starts its CLI, and starts it again, under the login's umask, not its own", async () => {
			const directory = stateDirectory();
			const cli = [
				"/bin/sh",
				"-c",
				'printf \'{"umask":"%s","var":"%s"}\\n\' "$(umask)" "${DEVHUB_CLI_UMASK-gone}"; exec cat >/dev/null',
			];
			const command = hostSessionCommand(directory, {
				file: cli[0]!,
				args: cli.slice(1),
				env: {},
			});
			spawnHostGroup(
				"/bin/sh",
				["-c", 'umask 027; exec "$0" "$@"', command.file, ...command.args],
				{},
			);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			const [first] = await readUntil(lines, (seen) => seen.length === 1);
			expect(first?.line).toBe('{"umask":"0027","var":"gone"}');
			await link.restart({ file: "/bin/sh", args: cli.slice(1) }, [
				'{"mark":"here"}',
			]);
			const restarted = await readUntil(lines, (seen) => seen.length === 2);
			expect(restarted[1]?.line).toBe('{"umask":"0027","var":"gone"}');
			// The host's own files are still its own.
			expect(statSync(join(directory, "out")).mode & 0o777).toBe(0o600);
		}, 20_000);

		it("keeps its directory 0700 and its journal, its log and what was written 0600", async () => {
			const directory = stateDirectory();
			chmodSync(directory, 0o755);
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			await link.write('{"to":"the first"}', 0);
			await readUntil(lines, (seen) => seen.length === 1);
			const mode = (path: string) => statSync(path).mode & 0o777;
			expect(mode(directory)).toBe(0o700);
			for (const name of ["out", "err", "in.log"])
				expect(mode(join(directory, name))).toBe(0o600);
		}, 20_000);

		it("fails visibly on an offset that is not where a line ends", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const firstCancel = new CancellationToken();
			const first = await readUntil(
				link.lines(0, firstCancel),
				(seen) => seen.length === 1,
			);
			firstCancel.cancel();
			const failure = await failureOf(
				readAll(link.lines(first[0]!.offset - 1, new CancellationToken())),
			);
			expect(failure.code).toBe("journal_truncated");
			expect(failure.message).toContain("で行を終えていません");
		}, 20_000);

		it("starts the CLI again as the whole argv it is given, the mark in the journal between the two", async () => {
			const directory = stateDirectory();
			startHost(directory, ["/bin/sh", FAKE_AGENT, "--resume", "the old one"]);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			const [hello] = await readUntil(lines, (seen) => seen.length === 1);
			expect(hello?.line).toBe('{"type":"hello","argc":2}');
			await link.write('{"to":"the first"}', 0);
			await readUntil(lines, (seen) => seen.length === 1);

			// The argv replaces the first start's: two arguments, not four.
			await link.restart(
				{ file: "/bin/sh", args: [FAKE_AGENT, "--resume", "a session id"] },
				['{"mark":"here"}'],
			);
			const restarted = await readUntil(lines, (seen) => seen.length === 2);
			expect(restarted.map((each) => each.line)).toEqual([
				'{"mark":"here"}',
				'{"type":"hello","argc":2}',
			]);
			await link.write('{"to":"the second"}', 0);
			const [echo] = await readUntil(lines, (seen) => seen.length === 1);
			expect(echo?.line).toBe('{"echo":{"to":"the second"}}');

			// A second start is its own argv again, not the first start's or the host's.
			await link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [
				'{"mark":"again"}',
			]);
			const again = await readUntil(lines, (seen) => seen.length === 2);
			expect(again.map((each) => each.line)).toEqual([
				'{"mark":"again"}',
				'{"type":"hello","argc":0}',
			]);

			// And the host still ends as its CLI does.
			await link.write('{"fake":"exit","code":3}', 0);
			expect(await readAll(lines)).toEqual([]);
			expect(await link.ending()).toMatchObject({ kind: "exited", code: 3 });
		}, 20_000);

		it("stops the CLI that started again, however soon after its mark the next restart comes", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);

			// The mark is how a caller learns the CLI started again, so a
			// restart may follow it at once: before the new CLI has said
			// anything, and it must stop that CLI, not the one before it.
			for (let round = 1; round <= 20; round += 1) {
				const mark = `{"mark":${String(round)}}`;
				await link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [mark]);
				await readUntil(lines, (seen) => seen.at(-1)?.line === mark);
			}
			await link.write('{"after":"five"}', 0);
			const rest = await readUntil(
				lines,
				(seen) => seen.at(-1)?.line === '{"echo":{"after":"five"}}',
			);
			// Each CLI said hello or was stopped first; nothing else came between.
			expect(
				rest.filter((each) => each.line !== '{"type":"hello","argc":0}'),
			).toHaveLength(1);
			const cli = identifyFromFile(join(directory, "cli"));
			expect(isRunning(cli)).toBe(true);
		}, 20_000);

		it("stops everything the CLI started along with it, even what ignores SIGTERM, before it says the restart is set going", async () => {
			const directory = stateDirectory();
			const children = join(directory, "..", "children");
			// The CLI sets going a child that would outlive it: in the
			// background, deaf to SIGTERM, as a tool's shell or an MCP server
			// can be. Only the CLI's own pid is what the host is told to stop.
			startHost(directory, [
				"/bin/sh",
				"-c",
				`( trap '' TERM HUP; exec sleep 300 ) & echo $! >>"$0"; exec /bin/sh "$1"`,
				children,
				FAKE_AGENT,
			]);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			const cli = identifyFromFile(join(directory, "cli"));
			const child = identifyFromFile(children);
			expect(isRunning(child)).toBe(true);

			await link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [
				'{"mark":"asleep"}',
			]);

			expect(isRunning(cli)).toBe(false);
			expect(isRunning(child)).toBe(false);
			// And the host went on, with the CLI started again.
			const after = await readUntil(lines, (seen) => seen.length === 2);
			expect(after.map((each) => each.line)).toEqual([
				'{"mark":"asleep"}',
				'{"type":"hello","argc":0}',
			]);
		}, 20_000);

		it("says how long ago the journal last changed, and when DevHub recorded it idle, by the host's clock", async () => {
			const directory = stateDirectory();
			const link = new HostLink(make(), directory, TEST_POLL);
			expect(await link.lastActivity()).toBeUndefined();
			startHost(directory);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			const fresh = await link.lastActivity();
			expect(fresh?.journalAge).toBeLessThan(5);
			expect(fresh?.idle).toBeUndefined();
			const twoHoursAgo = Date.now() / 1000 - 7200;
			utimesSync(join(directory, "out"), twoHoursAgo, twoHoursAgo);
			// Became idle at offset 42 ten minutes ago, as DevHub recorded it.
			await link.markIdle(42, 600);
			const read = await link.lastActivity();
			expect(read?.journalAge).toBeGreaterThanOrEqual(7195);
			expect(read?.journalAge).toBeLessThan(7300);
			expect(read?.idle?.offset).toBe(42);
			expect(read?.idle?.age).toBeGreaterThanOrEqual(600);
			expect(read?.idle?.age).toBeLessThan(700);
			// The record is DevHub's own: the journal's change does not move it.
			await link.write('{"type":"ping"}', 0);
			expect((await link.lastActivity())?.idle?.age).toBeGreaterThanOrEqual(
				600,
			);
		}, 20_000);

		it("puts a mark of many lines in the journal whole, in order, before the CLI started again", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);

			const long = `{"history":"${"x".repeat(100_000)}"}`;
			await link.restart(
				{ file: "/bin/sh", args: [FAKE_AGENT, "--resume", "a session id"] },
				['{"mark":"resume"}', long, '{"history":"last"}'],
			);
			const restarted = await readUntil(lines, (seen) => seen.length === 4);
			expect(restarted.map((each) => each.line)).toEqual([
				'{"mark":"resume"}',
				long,
				'{"history":"last"}',
				'{"type":"hello","argc":2}',
			]);
		}, 20_000);

		it("starts the CLI again on arguments of many lines, the Orchestrator's charter among them, byte for byte", async () => {
			const directory = stateDirectory();
			const seen = join(directory, "argv.seen");
			startHost(directory, ["/bin/sh", FAKE_AGENT]);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (got) => got.length === 1);

			await link.restart(recordingCli(seen, AWKWARD_WORDS), [
				'{"mark":"charter"}',
			]);
			const restarted = await readUntil(lines, (got) => got.length === 2);
			expect(restarted.map((each) => each.line)).toEqual([
				'{"mark":"charter"}',
				'{"type":"hello","argc":0}',
			]);
			expect(recorded(seen)).toEqual(AWKWARD_WORDS);

			// And again: the second start reads its own words, not the first's.
			await link.restart(recordingCli(seen, ["one\ntwo"]), [
				'{"mark":"again"}',
			]);
			await readUntil(lines, (got) => got.length === 2);
			expect(recorded(seen)).toEqual(["one\ntwo"]);
		}, 20_000);

		it("does not ask an earlier DevHub's host, which read its CLI's secrets another way, to start its CLI again, and leaves its CLI running", async () => {
			const directory = stateDirectory();
			const seen = join(directory, "argv.seen");
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (got) => got.length === 1);
			// A host of version 3 read its CLI's secrets from DevHub's store
			// itself. Its script is this one but for that reading, so a host
			// started on this script and told it is a 3 stands in for one.
			writeFileSync(join(directory, "version"), "3\n");

			const failure = await failureOf(
				link.restart(recordingCli(seen, ["one"]), ['{"mark":"no"}']),
			);
			expect(failure.code).toBe("not_in_place");
			expect(failure.message).toContain("it was started by an earlier DevHub");
			expect(existsSync(join(directory, "again"))).toBe(false);
			expect(existsSync(join(directory, "again.new"))).toBe(false);
			await link.write('{"still":"here"}', 0);
			const [echo] = await readUntil(lines, (got) => got.length === 1);
			expect(echo?.line).toBe('{"echo":{"still":"here"}}');
		}, 20_000);

		it("does not ask a host that would add the argv to its own to start its CLI again, and leaves its CLI running", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			// What a host started by an earlier DevHub lacks.
			rmSync(join(directory, "version"));
			const failure = await failureOf(
				link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [
					'{"mark":"old host"}',
				]),
			);
			expect(failure.code).toBe("not_in_place");
			expect(failure.message).toContain("it was started by an earlier DevHub");
			await link.write('{"still":"here"}', 0);
			const [echo] = await readUntil(lines, (seen) => seen.length === 1);
			expect(echo?.line).toBe('{"echo":{"still":"here"}}');
		}, 20_000);

		/**
		 * A host as a DevHub from before `cli.start` left it: running, its
		 * `cli` a pid nothing says is still its CLI's.
		 */
		const earlierHost = async (directory: string) => {
			const host = startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			rmSync(join(directory, "cli.start"));
			rmSync(join(directory, "pid.start"));
			return { host, link, lines };
		};

		it("starts a host in the place of one whose CLI's start was never recorded: the same journal, followed without a break, the old CLI stopped first", async () => {
			const directory = stateDirectory();
			const seen = join(directory, "argv.seen");
			const { host, link, lines } = await earlierHost(directory);
			const oldCli = identifyFromFile(join(directory, "cli"));
			const next = recordingCli(seen, ["--resume", "the-session"]);
			const failure = await failureOf(link.restart(next, ['{"mark":"no"}']));
			expect(failure.code).toBe("not_in_place");
			// Nothing of the host was signalled or changed by the refusal.
			expect(isRunning(oldCli)).toBe(true);
			expect(existsSync(join(directory, "again"))).toBe(false);

			expect(await link.beginReplacement(['{"mark":"in its place"}'])).toBe(
				"identified",
			);
			// The system named the host: it and its CLI are written down.
			const old = readFileSync(join(directory, "replacing.old"), "utf8");
			expect(old).toContain(`${String(host.pid)} `);
			expect(old).toContain(`${String(oldCli?.pid)} `);
			// As tmux's respawn does: the pane's group hung up, the next host
			// started in the same directory.
			hangUp(host);
			startHost(directory, [next.file, ...next.args]);

			const [mark, hello] = await readUntil(lines, (got) => got.length === 2);
			expect(mark?.line).toBe('{"mark":"in its place"}');
			expect(hello?.line).toContain('"hello"');
			expect(recorded(seen)).toEqual(["--resume", "the-session"]);
			expect(await stopsRunning(oldCli, 5_000)).toBe(true);
			// The new host's records are whole, and the stale ones are gone.
			expect(existsSync(join(directory, "replacing"))).toBe(false);
			expect(existsSync(join(directory, "replacing.old"))).toBe(false);
			expect(existsSync(join(directory, "cli.start"))).toBe(true);
			expect(existsSync(join(directory, "pid.start"))).toBe(true);
			// It takes a write, and a restart in place from now on.
			await link.write('{"still":"here"}', 0);
			const [echo] = await readUntil(lines, (got) => got.length === 1);
			expect(echo?.line).toBe('{"echo":{"still":"here"}}');
			await link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [
				'{"mark":"in place"}',
			]);
			const [again] = await readUntil(lines, (got) => got.length === 1);
			expect(again?.line).toBe('{"mark":"in place"}');
		}, 30_000);

		it("keeps the environment it was started with on a restart in place, and a host started in its place runs the next CLI under another", async () => {
			const directory = stateDirectory();
			const seen = join(directory, "profile.seen");
			// A CLI that writes down the profile its environment is, then is
			// the fake agent.
			const cli = {
				file: "/bin/sh",
				args: [
					"-c",
					`printf '%s' "$DEVHUB_TEST_PROFILE" >"$1"; exec /bin/sh "$0"`,
					FAKE_AGENT,
					seen,
				],
			};
			const started = (env: Record<string, string>) => {
				const command = hostSessionCommand(directory, { ...cli, env });
				return spawnHostGroup(command.file, command.args, {
					env: { ...process.env, ...command.env },
				});
			};
			const host = started({ DEVHUB_TEST_PROFILE: "old" });
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (got) => got.length === 1);
			expect(readFileSync(seen, "utf8")).toBe("old");
			// In place, the new profile's variables do not reach the CLI.
			const switched = { ...cli, env: { DEVHUB_TEST_PROFILE: "new" } };
			await link.restart(switched, ['{"mark":"in place"}']);
			await readUntil(lines, (got) => got.length === 2);
			expect(readFileSync(seen, "utf8")).toBe("old");
			// A host started in the place of this running one does.
			expect(await link.beginReplacement(['{"mark":"in its place"}'])).toBe(
				"identified",
			);
			const oldCli = identifyFromFile(join(directory, "cli"));
			hangUp(host);
			started({ DEVHUB_TEST_PROFILE: "new" });
			const [mark] = await readUntil(lines, (got) => got.length === 2);
			expect(mark?.line).toBe('{"mark":"in its place"}');
			expect(readFileSync(seen, "utf8")).toBe("new");
			expect(await stopsRunning(oldCli, 5_000)).toBe(true);
		}, 30_000);

		it("stops a CLI that outlived the hang-up before the host in its place starts another", async () => {
			const directory = stateDirectory();
			// A CLI no hang-up or SIGTERM ends: only what was read of it
			// (pid and start) lets the next host kill it.
			startHost(directory, [
				"/bin/sh",
				"-c",
				`trap "" HUP TERM; echo '{"hello":"stubborn"}'; while :; do sleep 1; done`,
			]);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			rmSync(join(directory, "cli.start"));
			const oldCli = identifyFromFile(join(directory, "cli"));
			const oldHost = identifyFromFile(join(directory, "pid"));
			expect(await link.beginReplacement(['{"mark":"next"}'])).toBe(
				"identified",
			);
			// The old host is hung up; its CLI ignores it.
			process.kill(oldHost?.pid ?? 0, "SIGHUP");
			startHost(directory);
			const [mark] = await readUntil(lines, (got) => got.length === 1);
			// By the time the mark is in the journal the old CLI is gone.
			expect(mark?.line).toBe('{"mark":"next"}');
			expect(isRunning(oldCli)).toBe(false);
		}, 30_000);

		it("signals nothing where the recorded pid is not this Agent's host: the stale records go and the next host starts", async () => {
			const directory = stateDirectory();
			const { host, link, lines } = await earlierHost(directory);
			// The pid the system has since given a stranger: alive, and no
			// host of this directory by its command line.
			const stranger = spawn("sleep", ["30"], { stdio: "ignore" });
			try {
				// Recorded before the host goes, so the stream never finds a
				// pid nobody has.
				const oldHost = identifyFromFile(join(directory, "pid"));
				writeFileSync(join(directory, "pid"), `${String(stranger.pid)}\n`);
				writeFileSync(join(directory, "cli"), `${String(stranger.pid)}\n`);
				hangUp(host);
				expect(await stopsRunning(oldHost, 5_000)).toBe(true);
				expect(await link.beginReplacement(['{"mark":"next"}'])).toBe(
					"unidentified",
				);
				expect(readFileSync(join(directory, "replacing.old"), "utf8")).toBe("");
				startHost(directory);
				const [mark] = await readUntil(lines, (got) => got.length === 1);
				expect(mark?.line).toBe('{"mark":"next"}');
				// Left alone, and no longer on record.
				expect(stranger.exitCode).toBeNull();
				expect(stranger.signalCode).toBeNull();
				expect(readFileSync(join(directory, "pid"), "utf8").trim()).not.toBe(
					String(stranger.pid),
				);
				expect(readFileSync(join(directory, "cli"), "utf8").trim()).not.toBe(
					String(stranger.pid),
				);
			} finally {
				stranger.kill("SIGKILL");
			}
		}, 30_000);

		it("leaves the host as it was when no host is started in its place", async () => {
			const directory = stateDirectory();
			const { link, lines } = await earlierHost(directory);
			await link.beginReplacement(['{"mark":"next"}']);
			expect(
				(await failureOf(link.beginReplacement(["{}"]))).message,
			).toContain("already being replaced");
			await link.abandonReplacement();
			expect(existsSync(join(directory, "replacing"))).toBe(false);
			expect(existsSync(join(directory, "replacing.old"))).toBe(false);
			await link.write('{"still":"here"}', 0);
			const [echo] = await readUntil(lines, (got) => got.length === 1);
			expect(echo?.line).toBe('{"echo":{"still":"here"}}');
		}, 20_000);

		it("refuses to start again the CLI of a host that is gone", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			await link.write('{"fake":"exit","code":0}', 0);
			await readAll(lines);
			const failure = await failureOf(
				link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [
					'{"mark":"late"}',
				]),
			);
			expect(failure.code).toBe("host_gone");
			expect(failure.message).toContain("there is no CLI to start again");
		}, 20_000);

		it("says in the journal, once, that a host is over and how it ended, and starts another in its place on the same journal", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			const [hello] = await readUntil(lines, (seen) => seen.length === 1);
			expect(await link.over(false)).toBe("running");
			// Cut short in the middle of a line, as a program that is killed is.
			await link.write('{"fake":"partial"}', 0);
			await readAll(lines);

			expect(await link.over(false)).toBe("said");
			expect(await link.over(false)).toBe("known");
			const said = await readAll(
				link.lines(hello!.offset, new CancellationToken()),
			);
			expect(said.map((each) => overOf(each.line))).toEqual([
				undefined,
				expect.objectContaining({ kind: "exited", code: 9 }),
			]);
			expect(said[0]?.line).toBe('{"cut":');

			// A start that came to nothing is said again.
			expect(await link.over(true)).toBe("said");
			const from = await link.journalSize();

			expect(await link.beginReplacement(['{"mark":"woken"}'])).toBe("over");
			// On its way: nobody calls it over, and nobody else starts one.
			expect(await link.over(false)).toBe("running");
			expect(
				(await failureOf(link.beginReplacement(["{}"]))).message,
			).toContain("already being replaced");
			// Unless the machine went down before one came.
			const replacing = join(directory, "replacing");
			const long = new Date(Date.now() - 10 * 60_000);
			utimesSync(replacing, long, long);
			expect(await link.over(false)).toBe("known");
			expect(await link.beginReplacement(['{"mark":"woken"}'])).toBe("over");
			startHost(directory);
			const woken = link.lines(from, new CancellationToken());
			const [mark, again] = await readUntil(woken, (seen) => seen.length === 2);
			expect(mark?.line).toBe('{"mark":"woken"}');
			expect(again?.line).toBe('{"type":"hello","argc":0}');
			await link.write('{"still":"here"}', 0);
			const [echo] = await readUntil(woken, (seen) => seen.length === 1);
			expect(echo?.line).toBe('{"echo":{"still":"here"}}');
			await woken.return(undefined);
		}, 30_000);

		it("stops a CLI that outlived its host before another is started in the host's place", async () => {
			const directory = stateDirectory();
			startHost(directory, [
				"/bin/sh",
				"-c",
				`trap "" HUP TERM; echo '{"hello":"stubborn"}'; while :; do sleep 1; done`,
			]);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			const cli = identifyFromFile(join(directory, "cli"));
			const host = identifyFromFile(join(directory, "pid"));
			process.kill(host?.pid ?? 0, "SIGKILL");
			await readAll(lines);
			expect(isRunning(cli)).toBe(true);
			expect(await link.beginReplacement(['{"mark":"next"}'])).toBe("over");
			startHost(directory);
			const next = link.lines(
				Buffer.byteLength('{"hello":"stubborn"}\n'),
				new CancellationToken(),
			);
			const [mark] = await readUntil(next, (got) => got.length === 1);
			expect(mark?.line).toBe('{"mark":"next"}');
			expect(isRunning(cli)).toBe(false);
			await next.return(undefined);
		}, 30_000);

		it("calls a host that never came to write anything over once it had the time to start, and starting until then", async () => {
			const directory = stateDirectory();
			const link = new HostLink(make(), directory, TEST_POLL);
			expect(await link.ending()).toBeUndefined();
			expect(await link.over(false)).toBe("running");
			const long = new Date(Date.now() - 10 * 60_000);
			utimesSync(directory, long, long);
			expect(await link.ending()).toMatchObject({ kind: "vanished" });
			expect(await link.over(false)).toBe("said");
			const [said, ...more] = await readAll(
				link.lines(0, new CancellationToken()),
			);
			expect(more).toEqual([]);
			expect(overOf(said!.line)).toMatchObject({ kind: "vanished" });
		}, 20_000);

		it("ends the journal when the agent exits, and says with what and why", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			await link.write('{"before":"exit"}', 0);
			await link.write('{"fake":"exit","code":3}', 0);

			const rest = await readAll(lines);
			expect(rest.map((entry) => entry.line)).toEqual([
				'{"echo":{"before":"exit"}}',
			]);
			const ending = await link.ending();
			expect(ending).toMatchObject({ kind: "exited", code: 3 });
			expect(ending?.stderrTail).toContain("fake-agent: exiting with 3");
		}, 20_000);

		it("ends with what the last start wrote, and nothing of the starts DevHub stopped before it", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			// Stopped and started again under the same host.
			await link.restart({ file: "/bin/sh", args: [FAKE_AGENT] }, [
				'{"mark":"again"}',
			]);
			await readUntil(lines, (seen) => seen.length === 2);
			await link.restart(
				{ file: "/bin/sh", args: ["-c", "echo first reason >&2; exit 4"] },
				['{"mark":"fails"}'],
			);
			await readAll(lines);
			expect(await link.ending()).toEqual({
				kind: "exited",
				code: 4,
				stderrTail: "first reason\n",
			});
			// And under a host in that one's place.
			await link.over(false);
			const from = await link.journalSize();
			expect(await link.beginReplacement(['{"mark":"woken"}'])).toBe("over");
			startHost(directory, [
				"/bin/sh",
				"-c",
				"echo broken install >&2; exit 1",
			]);
			await readAll(link.lines(from, new CancellationToken()));
			expect(await link.ending()).toEqual({
				kind: "exited",
				code: 1,
				stderrTail: "broken install\n",
			});
		}, 20_000);

		it("hands on a last line the agent never finished", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);
			await link.write('{"fake":"partial"}', 0);

			const rest = await readAll(lines);
			expect(rest.map((entry) => entry.line)).toEqual(['{"cut":']);
			expect(rest[0]?.offset).toBe(
				readFileSync(join(directory, "out")).byteLength,
			);
			expect(await link.ending()).toMatchObject({ kind: "exited", code: 9 });
		}, 20_000);

		it("tells a host that was killed from one that ended, and refuses to write to it", async () => {
			const directory = stateDirectory();
			const host = startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);

			expect(await link.ending()).toBeUndefined();
			hangUp(host);

			expect(await readAll(lines)).toEqual([]);
			expect(await link.ending()).toMatchObject({ kind: "vanished" });
			expect(existsSync(join(directory, "exit"))).toBe(false);
			// The CLI runs beside the host, not in its place, and the hang-up reaches it too.
			const cli = identifyFromFile(join(directory, "cli"));
			expect(
				await stopsRunning(cli, 5_000),
				`the CLI ${String(cli?.pid)}`,
			).toBe(true);
			const refused = await failureOf(link.write('{"after":"death"}', 0));
			expect(refused.code, refused.message).toBe("host_gone");
			expect(refused.message).toContain("nothing is reading its input");
		}, 20_000);

		it("holds a write for a host that has not started yet, rather than refusing it", async () => {
			const directory = stateDirectory();
			const link = new HostLink(make(), directory, TEST_POLL);
			const written = link.write('{"first":"line"}', 0);
			startHost(directory);
			await written;

			const lines = link.lines(0, new CancellationToken());
			const seen = await readUntil(lines, (so) => so.length === 2);
			await lines.return(undefined);
			expect(seen.map((entry) => entry.line)).toEqual([
				'{"type":"hello","argc":0}',
				'{"echo":{"first":"line"}}',
			]);
		}, 20_000);

		it("says a write timed out when the agent is not reading", async () => {
			const directory = stateDirectory();
			startHost(directory, ["/bin/sh", "-c", "sleep 30"]);
			const link = new HostLink(make(), directory, {
				...TEST_POLL,
				writeTimeoutMs: 1500,
			});
			// Far more than any pipe holds, so the write has to wait for a reader.
			const failure = await failureOf(link.write("x".repeat(1024 * 1024), 0));
			expect(failure.code).toBe("write_unanswered");
			expect(failure.message).toContain(
				"行を受け取ったかどうかを答えませんでした",
			);
		}, 20_000);

		it("fails visibly when the journal is truncated under it", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const first = link.lines(0, new CancellationToken());
			await link.write('{"fake":"count","n":5}', 0);
			await readUntil(first, (so) => so.length === 6);
			await first.return(undefined);
			// The stream's watchdog compares the journal's size with the last it
			// measured, once a second; a journal that grew and shrank between
			// two of its looks shrank from a size it never saw. A stream opened
			// on the whole journal has measured it before following it, so the
			// truncation below is one it has seen the far side of.
			const lines = link.lines(0, new CancellationToken());
			const seen = await readUntil(lines, (so) => so.length === 6);

			truncateSync(join(directory, "out"), 0);
			const failure = await failureOf(readAll(lines));
			expect(failure.code).toBe("journal_truncated");
			expect(failure.message).toContain("truncated or replaced");
			expect(failure.offset).toBe(seen[5]?.offset);
		}, 20_000);

		it("refuses an offset past the end of the journal", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const first = link.lines(0, new CancellationToken());
			const [hello] = await readUntil(first, (seen) => seen.length === 1);
			await first.return(undefined);

			const failure = await failureOf(
				readAll(
					link.lines((hello?.offset ?? 0) + 100, new CancellationToken()),
				),
			);
			expect(failure.code).toBe("journal_truncated");
			expect(failure.message).toContain("fewer than the");
		}, 20_000);

		it("fails visibly when the follower is killed from outside", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await readUntil(lines, (seen) => seen.length === 1);

			loseStream(directory);
			const failure = await failureOf(readAll(lines));
			expect(failure.code).toBe("stream_lost");
			expect(failure.message).toContain("tail stopped following");
		}, 20_000);

		it("says the host could not start the agent, and why", async () => {
			const directory = stateDirectory();
			// An `in` that is already there is a FIFO the host cannot make.
			mkdirSync(join(directory, "in"));
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);

			expect(await readAll(link.lines(0, new CancellationToken()))).toEqual([]);
			const ending = await link.ending();
			expect(ending?.kind).toBe("host_failed");
			expect(ending?.stderrTail).toContain(
				"devhub-agent-host: cannot make the input pipe",
			);
		}, 20_000);

		it("says the agent was not there, in the shell's own words", async () => {
			const directory = stateDirectory();
			startHost(directory, ["devhub-no-such-agent-cli"]);
			const link = new HostLink(make(), directory, TEST_POLL);

			expect(await readAll(link.lines(0, new CancellationToken()))).toEqual([]);
			const ending = await link.ending();
			expect(ending).toMatchObject({ kind: "exited", code: 127 });
			expect(ending?.stderrTail).toContain("devhub-no-such-agent-cli");
		}, 20_000);

		it("fails visibly on a state directory that is not there", async () => {
			const directory = join(stateDirectory(), "gone");
			const link = new HostLink(make(), directory, TEST_POLL);

			expect(
				(await failureOf(readAll(link.lines(0, new CancellationToken())))).code,
			).toBe("state_missing");
			expect((await failureOf(link.write("{}", 0))).code).toBe("state_missing");
			expect((await failureOf(link.sentLog())).code).toBe("state_missing");
			expect((await failureOf(link.ending())).code).toBe("state_missing");
		}, 20_000);

		it("gives the agent the line alone, not what DevHub notes with it", async () => {
			const directory = stateDirectory();
			startHost(directory);
			const link = new HostLink(make(), directory, TEST_POLL);
			const lines = link.lines(0, new CancellationToken());
			await link.write('{"b":"with  spaces "}', 12, 2_000);
			const seen = await readUntil(lines, (so) => so.length === 2);
			expect(seen[1]?.line).toBe('{"echo":{"b":"with  spaces "}}');
			await lines.return(undefined);
		}, 20_000);

		it("reads a line kept without its time", async () => {
			const directory = stateDirectory();
			writeFileSync(join(directory, "in.log"), '12 {"fine":1}\n');
			expect(
				await new HostLink(make(), directory, TEST_POLL).sentLog(),
			).toEqual([{ afterOffset: 12, line: '{"fine":1}' }]);
		}, 20_000);

		it("fails visibly on an input log line with no offset", async () => {
			const directory = stateDirectory();
			writeFileSync(
				join(directory, "in.log"),
				'12 {"fine":1}\n{"no":"offset"}\n',
			);
			const failure = await failureOf(
				new HostLink(make(), directory, TEST_POLL).sentLog(),
			);
			expect(failure.code).toBe("unreadable");
			expect(failure.message).toContain(
				"入力ログの 2 行目にジャーナルの位置がありません",
			);
		}, 20_000);

		it("refuses an offset that is not one", () => {
			const link = new HostLink(make(), stateDirectory());
			expect(() => link.write("{}", -1)).toThrow("is not a journal offset");
		});

		it("refuses a mark line with a newline in it, which the journal would read as two", () => {
			const link = new HostLink(make(), stateDirectory());
			expect(() =>
				link.restart({ file: "/bin/sh", args: [] }, ["one\ntwo"]),
			).toThrow("must not contain a newline");
		});

		it("refuses a line with a newline in it rather than sending two", () => {
			const link = new HostLink(make(), stateDirectory());
			expect(() => link.write("one\ntwo", 0)).toThrow(
				"must not contain a newline",
			);
		});
	});
}
