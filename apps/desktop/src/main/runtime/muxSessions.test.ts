/** The sessions of one master: who waits, and a master that refuses one. */

import { describe, expect, it, vi } from "vitest";
import { MuxSessions } from "./muxSessions.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { join } from "node:path";
import {
	bin,
	control,
	FAKE_ENVIRONMENT,
	FAKE_TMUX,
	run,
	withFakeSsh,
} from "./sshRuntime.testKit.js";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { FAKE_SSH_VERSION, FAKE_SSH_VERSION_LINE } from "./fakeSsh.fixture.js";
import { SshRuntime } from "./ssh.js";
import { NamedFailure } from "../../model/failure.js";

withFakeSsh();

/** A slot for a command nobody gives up on. */
function acquire(sessions: MuxSessions): Promise<() => void> {
	return sessions.acquire(
		OperationDeadline.in(60_000),
		new CancellationToken(),
	);
}

/**
 * sshd allows ten sessions per connection, and DevHub asks for more.
 *
 * The failure this is about was measured on a packaged run: a close that
 * stopped twice at the terminal step saying `DevHub cannot reach <host>:
 * mux_client_request_session: send fds failed`, while the ControlMaster was
 * alive and `execsLastMinute` was 155. Nothing was wrong with the host. The
 * multiplexed client had run out of sessions, and OpenSSH reports that as exit
 * 255 with nothing on stdout — the same shape as a machine that is down.
 */
describe("the sessions in flight through one master", () => {
	it("lets a bounded number through and queues the rest, in order", async () => {
		const sessions = new MuxSessions(2);
		const order: number[] = [];
		const held = await Promise.all([acquire(sessions), acquire(sessions)]);
		expect(sessions.held).toBe(2);
		const later: (() => void)[] = [];
		const queued = [3, 4, 5].map(async (n) => {
			const release = await acquire(sessions);
			order.push(n);
			later.push(release);
		});
		const settle = () => new Promise<void>((done) => setImmediate(done));
		// Nothing has moved: two are held and three are waiting for one of them.
		await settle();
		expect(order).toEqual([]);
		expect(sessions.waiting).toBe(3);
		held[0]?.();
		held[1]?.();
		await settle();
		// Two slots came free, so exactly the first two in the queue took them.
		expect(order).toEqual([3, 4]);
		expect(sessions.held).toBe(2);
		later[0]?.();
		await Promise.all(queued);
		expect(order).toEqual([3, 4, 5]);
		for (const release of later) release();
		expect(sessions.held).toBe(0);
		expect(sessions.waiting).toBe(0);
	});

	it("gives a pseudo-terminal a slot whether or not one is free", () => {
		// A person pressed Ctrl+` and an exec did not. A terminal that queued
		// behind a reconcile round is a terminal that looks hung, so `take`
		// never waits — it may push the count past the limit, and the effect is
		// that execs give way to terminals rather than the other way round.
		const sessions = new MuxSessions(1);
		const first = sessions.take();
		const second = sessions.take();
		expect(sessions.held).toBe(2);
		expect(sessions.waiting).toBe(0);
		first();
		second();
		expect(sessions.held).toBe(0);
	});

	it("still runs commands when long-lived sessions fill the limit", async () => {
		// Three Agents' journals and three terminals once held all six slots,
		// and every command — the messages to the Agents among them — waited
		// six and a half minutes for one of them to close.
		const sessions = new MuxSessions(6);
		const longLived = Array.from({ length: 6 }, () => sessions.take());
		const settle = () => new Promise<void>((done) => setImmediate(done));
		const started: number[] = [];
		const releases: (() => void)[] = [];
		const commands = [1, 2, 3].map(async (n) => {
			const release = await acquire(sessions);
			started.push(n);
			releases.push(release);
		});
		await settle();
		// Two go however full the master is; the third waits for one of them.
		expect(started).toEqual([1, 2]);
		expect(sessions.waiting).toBe(1);
		// A long-lived session closing does not let a third command past: the
		// master is still at its limit.
		longLived[0]?.();
		await settle();
		expect(started).toEqual([1, 2]);
		releases[0]?.();
		await Promise.all(commands);
		expect(started).toEqual([1, 2, 3]);
		for (const release of [...releases, ...longLived]) release();
		expect(sessions.held).toBe(0);
		expect(sessions.waiting).toBe(0);
	});

	it("lets a queued command through when a long-lived session closing frees a slot", async () => {
		const sessions = new MuxSessions(3);
		const longLived = [sessions.take(), sessions.take()];
		const settle = () => new Promise<void>((done) => setImmediate(done));
		const first = await Promise.all([acquire(sessions), acquire(sessions)]);
		let third = false;
		const queued = acquire(sessions).then((release) => {
			third = true;
			return release;
		});
		await settle();
		expect(third).toBe(false);
		// Four held of three: one closing still leaves the master at its limit.
		longLived[0]?.();
		await settle();
		expect(third).toBe(false);
		// The second takes it below, and the queued command goes.
		longLived[1]?.();
		await settle();
		expect(third).toBe(true);
		(await queued)();
		for (const release of first) release();
		expect(sessions.held).toBe(0);
	});

	it("lets one that is cancelled, or out of time, out of the queue at once", async () => {
		const sessions = new MuxSessions(2);
		const held = await Promise.all([acquire(sessions), acquire(sessions)]);
		const cancel = new CancellationToken();
		const given = sessions.acquire(OperationDeadline.in(60_000), cancel);
		const late = sessions.acquire(
			OperationDeadline.in(20),
			new CancellationToken(),
		);
		const next = acquire(sessions);
		expect(sessions.waiting).toBe(3);
		cancel.cancel();
		await expect(given).rejects.toMatchObject({ code: "cancelled" });
		await expect(late).rejects.toMatchObject({ code: "timed_out" });
		expect(sessions.waiting).toBe(1);
		// Neither is handed a slot: the first that comes free is the next one's.
		held[0]?.();
		(await next)();
		held[1]?.();
		expect(sessions.held).toBe(0);
	});

	it("answers a queued command that is given up on while those in front still run", async () => {
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
			tmux: FAKE_TMUX,
		});
		await runtime.home();
		const marker = join(control, `ran-${String(Math.random()).slice(2)}`);
		const gate = `${marker}.gate`;
		const front = Array.from({ length: 6 }, () =>
			run(runtime, [
				"/bin/sh",
				"-c",
				`while [ ! -e ${gate} ]; do sleep 0.02; done`,
			]),
		);
		try {
			await vi.waitFor(() => {
				expect(runtime.reading().muxSessionsHeld).toBe(6);
			});
			const cancel = new CancellationToken();
			const ask = (deadline: OperationDeadline, token: CancellationToken) =>
				runtime.exec({
					argv: ["/usr/bin/touch", marker],
					deadline,
					cancel: token,
					limits: {
						stdoutBytes: 4096,
						stderrBytes: 4096,
						overflow: { kind: "truncate" },
					},
				});
			const given = ask(OperationDeadline.in(60_000), cancel);
			const late = ask(OperationDeadline.in(300), new CancellationToken());
			await vi.waitFor(() => {
				expect(runtime.reading().muxSessionsWaiting).toBe(2);
			});
			cancel.cancel();
			await expect(given).rejects.toMatchObject({ code: "cancelled" });
			await expect(late).rejects.toMatchObject({ code: "timed_out" });
			// The host was never asked: it is as connected as it was.
			expect(runtime.reading().connected).toBe(true);
		} finally {
			await writeFile(gate, "");
			await Promise.all(front);
		}
		await run(runtime, ["/bin/true"]);
		await expect(readFile(marker)).rejects.toThrow();
		await runtime.dispose();
	});

	it("counts a slot given back twice as given back once", () => {
		// A pty's exit can be reported more than once, and a release that ran
		// twice would quietly let two extra sessions onto the connection.
		const sessions = new MuxSessions(2);
		const release = sessions.take();
		release();
		release();
		expect(sessions.held).toBe(0);
	});

	it("never runs more commands at once than the limit", async () => {
		// The semaphore against a real `ssh` process rather than against
		// itself: the fake records when each invocation starts and ends, and
		// the deepest overlap in that log is the number sshd would have been
		// asked for.
		const log = join(bin, `conc-${String(Math.random()).slice(2)}.log`);
		const name = `ssh-conc-${String(Math.random()).slice(2)}`;
		await writeFile(
			join(bin, name),
			`#!/bin/sh
${FAKE_SSH_VERSION_LINE}
while [ $# -gt 0 ]; do case "$1" in --) shift; break;; *) shift;; esac; done
printf 'start\\n' >> ${JSON.stringify(log)}
/bin/sh -c "$1"; status=$?
printf 'end\\n' >> ${JSON.stringify(log)}
exit $status
`,
			{ mode: 0o700 },
		);
		await chmod(join(bin, name), 0o700);
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, name),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
			tmux: FAKE_TMUX,
		});
		await runtime.home();
		await Promise.all(
			Array.from({ length: 24 }, () =>
				run(runtime, ["/bin/sh", "-c", "sleep 0.05"]),
			),
		);
		let open = 0;
		let deepest = 0;
		for (const line of (await readFile(log, "utf8")).split("\n")) {
			if (line === "start") open += 1;
			if (line === "end") open -= 1;
			deepest = Math.max(deepest, open);
		}
		// Twenty-four commands asked for at once; six on the wire at a time.
		expect(deepest).toBeGreaterThan(1);
		expect(deepest).toBeLessThanOrEqual(6);
	});
});

describe("a master that refuses a session", () => {
	/** An `ssh` that only works when it is told not to multiplex. */
	async function muxRefusing(alsoDirect: boolean): Promise<SshRuntime> {
		const name = `ssh-mux-${String(Math.random()).slice(2)}`;
		await writeFile(
			join(bin, name),
			`#!/bin/sh
${FAKE_SSH_VERSION_LINE}
direct=0
while [ $# -gt 0 ]; do
  case "$1" in
    -o) case "$2" in ControlPath=none) direct=1;; esac; shift 2;;
    --) shift; break;;
    *) shift;;
  esac
done
if [ $direct -eq 0 ]${alsoDirect ? " || true" : ""}; then
  echo 'mux_client_request_session: send fds failed' >&2
  exit 255
fi
exec /bin/sh -c "$1"
`,
			{ mode: 0o700 },
		);
		await chmod(join(bin, name), 0o700);
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, name),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
			tmux: FAKE_TMUX,
		});
	}

	it("runs the command again on a connection of its own", async () => {
		const runtime = await muxRefusing(false);
		const result = await run(runtime, ["/bin/echo", "still here"]);
		expect(result.code).toBe(0);
		expect(result.stdout.toString("utf8").trim()).toBe("still here");
		// And it is not silent: a host whose `MaxSessions` makes DevHub open a
		// fresh connection per command is a fact about that host, and nothing
		// else would ever say it out loud.
		expect(runtime.reading().muxFallbacks).toBeGreaterThan(0);
	});

	it("stops after one retry and reports what the second attempt said", async () => {
		// A second failure is a fact about the connection, not about
		// multiplexing, and it belongs to the caller.
		const runtime = await muxRefusing(true);
		await expect(run(runtime, ["/bin/echo", "hi"])).rejects.toBeInstanceOf(
			NamedFailure,
		);
	});
});
