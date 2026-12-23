/**
 * An idle GUI Agent's CLI put to sleep after the limit, end to end on this
 * machine: the real host and its link, the real Codex adapter and
 * conversation, and a fake app-server (`fake-codex-app-server.sh`) that sets
 * going a child of its own which ignores SIGTERM and the hang-up, as a tool's
 * shell or an MCP server can.
 *
 * The report this pins: "too many Agents were left running and the Mac ran out
 * of memory — are Agents idle for an hour really being ended?". They were
 * not: only a Claude Agent DevHub had itself compacted before its cache
 * expired was ever put to sleep, never a Codex one, and a stop took the CLI's
 * pid alone, so what it had started stayed.
 */

import { conversationWith } from "./ports.testKit.js";
import type { ChildProcess } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { SLEEP_OFF, type SleepSettings } from "./sleepPlan.js";
import { CodexAdapter } from "./codex/adapter.js";
import type { AgentConversation } from "./conversation.js";
import { SLEEP_MARK, hostOn } from "./conversationHost.js";
import {
	reapHostGroups,
	spawnHostGroup,
	noHostInPlace,
} from "./hostGroups.testKit.js";
import {
	identifyFromFile,
	identifyStartedBy,
	isRunning,
	signalProcess,
	type OwnedProcess,
} from "../../ownedProcess.testKit.js";
import {
	agentStateDirectory,
	guiAgentCli,
	hostSessionCommand,
} from "./hostCommand.js";
import { HostLink } from "./hostLink.js";
import { HandClock } from "./limitResume.testKit.js";

const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../.spike/", import.meta.url),
);
const FAKE_APP_SERVER = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/fake-codex-app-server.sh",
		import.meta.url,
	),
);
const HANDSHAKE = fileURLToPath(
	new URL("./codex/fixtures/handshake.handwritten.ndjson", import.meta.url),
);
const THREAD = "00000000-0000-7000-8000-0000000000d1";
const HOUR = 3_600_000;
const IDLE: SleepSettings = {
	...SLEEP_OFF,
	sleepIdleAfterSeconds: 3600,
};

const scratch: string[] = [];
const conversations: AgentConversation[] = [];
const started: OwnedProcess[] = [];

afterEach(async () => {
	for (const conversation of conversations.splice(0)) await conversation.stop();
	reapHostGroups();
	for (const owned of started.splice(0)) signalProcess(owned, "SIGKILL");
	for (const directory of scratch.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

/** Whether `pid` is running: not gone, and not a zombie. */
async function until(what: string, done: () => boolean): Promise<void> {
	for (let tries = 0; tries < 400; tries += 1) {
		if (done()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`never: ${what}`);
}

/** Wait until `file` has not grown for half a second. */
async function quiet(file: string): Promise<void> {
	let size = -1;
	for (let tries = 0; tries < 40; tries += 1) {
		const now = statSync(file).size;
		if (now === size) return;
		size = now;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(`${file} never stopped growing`);
}

const settled = (transcript: Transcript) =>
	transcript.state.phase === "ready" && transcript.state.turn === "none";

/**
 * The app-server, wrapped: before it starts, it sets going a child deaf to
 * SIGTERM and SIGHUP, and writes the child's pid down.
 */
function profile(children: string) {
	return {
		kind: "codex",
		command: "/bin/sh",
		// Options only before `app-server` (`appServerArgs`), which is `$0`
		// here and handed on to the fake as Codex would be given it.
		args: [
			"-c",
			`( trap '' TERM HUP; exec sleep 300 ) & echo $! >>'${children}'; exec /bin/sh '${FAKE_APP_SERVER}' "$0"`,
		],
		env: new Map<string, string>(),
	} as const;
}

/** A Codex GUI Agent's host, started as tmux would start it. */
function host(): {
	readonly home: string;
	readonly directory: string;
	readonly children: string;
	readonly process: ChildProcess;
} {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	const home = mkdtempSync(join(SCRATCH_ROOT, "devhub-idle-sleep-"));
	scratch.push(home);
	const directory = agentStateDirectory(
		home,
		"0123456789ab",
		"00000000-0000-4000-8000-0000000000f9",
	);
	mkdirSync(directory, { recursive: true });
	const children = join(home, "children");
	const command = hostSessionCommand(
		directory,
		guiAgentCli(profile(children), { env: {} }),
	);
	const process = spawnHostGroup(command.file, command.args, {
		env: {
			...globalThis.process.env,
			FAKE_CODEX_LOCKS: join(home, "locks"),
			FAKE_CODEX_HANDSHAKE: HANDSHAKE,
		},
	});
	return { home, directory, children, process };
}

/** DevHub following the host, on `clock`. */
function follow(
	at: ReturnType<typeof host>,
	clock: HandClock,
	settings: SleepSettings,
): AgentConversation {
	const conversation = conversationWith({
		host: hostOn(
			new HostLink(new LocalRuntime(), at.directory),
			(session) => guiAgentCli(profile(at.children), { env: {} }, session),
			noHostInPlace,
		),
		adapter: new CodexAdapter({
			clientVersion: "0.1.0",
			cwd: "/home/testuser/project",
			resumeThreadId: THREAD,
		}),
		clock,
		settings: () => ({ sleep: settings }),
	});
	conversations.push(conversation);
	conversation.start();
	return conversation;
}

/** The children the CLI set going, each written down by its own parent once started. */
function childrenOf(at: ReturnType<typeof host>): (OwnedProcess | undefined)[] {
	const by = statSync(at.children).mtimeMs;
	const children = readFileSync(at.children, "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => identifyStartedBy(Number(line), by));
	for (const child of children)
		if (child !== undefined && !started.some((one) => one.pid === child.pid))
			started.push(child);
	return children;
}

/**
 * `seconds` pass on the host while no DevHub follows it: the journal, the
 * input log and DevHub's idle record (`idle`, offset and epoch seconds) all
 * say it was that much longer ago.
 */
function elapse(at: ReturnType<typeof host>, seconds: number): void {
	for (const file of ["out", "in.log"]) {
		const path = join(at.directory, file);
		const then = statSync(path).mtimeMs / 1000 - seconds;
		utimesSync(path, then, then);
	}
	const idle = join(at.directory, "idle");
	const [offset, time] = readFileSync(idle, "utf8").trim().split(" ");
	writeFileSync(idle, `${offset} ${String(Number(time) - seconds)}\n`);
}

const journal = (at: ReturnType<typeof host>) =>
	readFileSync(join(at.directory, "out"), "utf8").split("\n");

describe("a Codex GUI Agent left idle past the limit", () => {
	it("is put to sleep, its CLI and what the CLI started gone, and started again on its thread when needed", async () => {
		const at = host();
		const clock = new HandClock(Date.now());
		const conversation = follow(at, clock, IDLE);
		await until("the handshake is done", () =>
			settled(conversation.reading().transcript),
		);
		const cli = identifyFromFile(join(at.directory, "cli"));
		const [child] = childrenOf(at);
		expect(isRunning(cli)).toBe(true);
		expect(isRunning(child)).toBe(true);

		clock.advance(HOUR - 1000);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(journal(at)).not.toContain(SLEEP_MARK);

		clock.advance(1000);
		await until("the sleep mark is in the journal", () =>
			journal(at).includes(SLEEP_MARK),
		);
		await until("the CLI and its child are gone", () =>
			[cli, child].every((owned) => !isRunning(owned)),
		);
		expect(conversation.reading().releaseFailure).toBeUndefined();

		// Restart Session (as a message would): the app-server again, on the
		// same thread, and asleep again an hour after.
		await conversation.restart();
		await until("it is ready again", () =>
			settled(conversation.reading().transcript),
		);
		const [, second] = childrenOf(at);
		expect(isRunning(second)).toBe(true);
		clock.advance(HOUR);
		await until(
			"asleep again",
			() => journal(at).filter((line) => line === SLEEP_MARK).length === 2,
		);
		await until("the second child is gone", () => !isRunning(second));
	}, 30_000);

	it("is put to sleep at once by a DevHub that attaches again after it sat for two hours", async () => {
		const at = host();
		const first = follow(at, new HandClock(Date.now()), SLEEP_OFF);
		await until("the handshake is done", () =>
			settled(first.reading().transcript),
		);
		await first.stop();
		// The app-server's last answers land in the journal: then nothing
		// changes it for two hours.
		await quiet(join(at.directory, "out"));
		const [child] = childrenOf(at);
		elapse(at, 7200);

		const clock = new HandClock(Date.now());
		const again = follow(at, clock, IDLE);
		await until(
			"it is read again",
			() =>
				settled(again.reading().transcript) &&
				again.reading().restoring !== true &&
				again.sleepDueAt() !== undefined,
		);
		expect(again.sleepDueAt()).toBeLessThanOrEqual(clock.now() - HOUR + 60_000);
		clock.advance(0);
		await until("the sleep mark is in the journal", () =>
			journal(at).includes(SLEEP_MARK),
		);
		await until("its child is gone", () => !isRunning(child));
	}, 30_000);

	it("leaves the rest of the hour to a DevHub that attaches again sooner, though the journal changed since", async () => {
		const at = host();
		const first = follow(at, new HandClock(Date.now()), IDLE);
		await until("the handshake is done", () =>
			settled(first.reading().transcript),
		);
		await until("its idle time is recorded on the host", () => {
			try {
				return readFileSync(join(at.directory, "idle"), "utf8").length > 0;
			} catch {
				return false;
			}
		});
		await first.stop();
		await quiet(join(at.directory, "out"));
		// Forty minutes on; the journal changed a moment ago all the same.
		elapse(at, 40 * 60);
		const now = Date.now() / 1000;
		utimesSync(join(at.directory, "out"), now, now);

		const clock = new HandClock(Date.now());
		const again = follow(at, clock, IDLE);
		await until(
			"it is read again",
			() =>
				settled(again.reading().transcript) &&
				again.reading().restoring !== true &&
				again.sleepDueAt() !== undefined,
		);
		const due = again.sleepDueAt()! - clock.now();
		expect(due).toBeGreaterThan(20 * 60_000 - 10_000);
		expect(due).toBeLessThanOrEqual(20 * 60_000);
	}, 30_000);
});
