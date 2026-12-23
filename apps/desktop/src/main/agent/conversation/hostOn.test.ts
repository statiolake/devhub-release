/**
 * `hostOn`: where a start of the CLI again is decided. The host does it
 * itself; one that cannot is replaced, on the same argv and mark; every
 * other refusal is the caller's.
 */

import { describe, expect, it } from "vitest";

import {
	FRESH_HOST_WHY,
	hostOn,
	type HostOnLink,
	type ReplaceHost,
} from "./conversationHost.js";
import { HostLinkFailure } from "./hostFailure.js";
import type { RestartedCli } from "./hostLink.js";

const NOT_IN_PLACE =
	"the host in /state cannot start its CLI again in place: it was started by a DevHub from before the CLI's start was recorded with its pid, so nothing says the process at that pid is still its CLI";

/** A link whose `restart` does what `restart` says, and nothing else. */
function linkThat(
	restart: (cli: RestartedCli, mark: readonly string[]) => Promise<void>,
): HostOnLink {
	const unused = (): never => {
		throw new Error("not what this test asks of the link");
	};
	return {
		lines: unused,
		write: unused,
		keep: unused,
		restart,
		sentLog: unused,
		journalSize: unused,
		lastActivity: unused,
		markIdle: unused,
		over: unused,
	};
}

const refusing = (code: HostLinkFailure["code"], message: string) =>
	linkThat(() => Promise.reject(new HostLinkFailure(code, message, undefined)));

/** The CLI on a session, with the variables its launch composed. */
const cliOn = (session: readonly string[]): RestartedCli => ({
	file: "claude",
	args: ["--print", ...session],
	env: { CLAUDE_CONFIG_DIR: "/account" },
});

interface Replaced {
	readonly cli: RestartedCli;
	readonly mark: readonly string[];
	readonly why: string;
}

function replacing(outcome: () => Promise<void> = () => Promise.resolve()) {
	const calls: Replaced[] = [];
	const replace: ReplaceHost = (cli, mark, why) => {
		calls.push({ cli, mark, why });
		return outcome();
	};
	return { calls, replace };
}

describe("hostOn", () => {
	it("has the host start its CLI again itself, and replaces nothing", async () => {
		const asked: RestartedCli[] = [];
		const { calls, replace } = replacing();
		const host = hostOn(
			linkThat((cli) => {
				asked.push(cli);
				return Promise.resolve();
			}),
			cliOn,
			replace,
		);
		await host.restart(["--resume", "s1"], ["mark"]);
		expect(asked.map((cli) => cli.args)).toEqual([
			["--print", "--resume", "s1"],
		]);
		expect(calls).toEqual([]);
	});

	it("starts a host in the place of one that cannot, on the same session and mark", async () => {
		const { calls, replace } = replacing();
		const host = hostOn(refusing("not_in_place", NOT_IN_PLACE), cliOn, replace);
		await host.restart(["--resume", "s1"], ["mark"]);
		expect(calls).toEqual([
			{
				cli: cliOn(["--resume", "s1"]),
				mark: ["mark"],
				why: NOT_IN_PLACE,
			},
		]);
	});

	it("puts such a host's CLI to sleep in a host of its own too, under the CLI's variables", async () => {
		const { calls, replace } = replacing();
		const host = hostOn(refusing("not_in_place", NOT_IN_PLACE), cliOn, replace);
		await host.sleep(["sleep-mark"]);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.cli.file).toBe("sleep");
		expect(calls[0]?.cli.env).toEqual({ CLAUDE_CONFIG_DIR: "/account" });
		expect(calls[0]?.mark).toEqual(["sleep-mark"]);
	});

	it("fails as the replacement failed when no host could be started in its place", async () => {
		const failed = new HostLinkFailure(
			"write_failed",
			"DevHub could not start a host in its place: tmux refused",
			undefined,
		);
		const { replace } = replacing(() => Promise.reject(failed));
		const host = hostOn(refusing("not_in_place", NOT_IN_PLACE), cliOn, replace);
		await expect(host.restart(["--resume", "s1"], ["mark"])).rejects.toBe(
			failed,
		);
	});

	it("starts a CLI in place of a host that has ended, and puts nothing to sleep there", async () => {
		const { calls, replace } = replacing();
		const host = hostOn(
			refusing("host_gone", "the host in /state has ended"),
			cliOn,
			replace,
		);
		await expect(host.sleep(["sleep-mark"])).rejects.toMatchObject({
			code: "host_gone",
		});
		expect(calls).toEqual([]);
		await host.restart(["--resume", "s1"], ["mark"]);
		expect(calls).toMatchObject([
			{ cli: { args: ["--print", "--resume", "s1"] }, mark: ["mark"] },
		]);
	});

	it("leaves every other refusal to the caller", async () => {
		const { calls, replace } = replacing();
		const host = hostOn(
			refusing("write_failed", "the disk is full"),
			cliOn,
			replace,
		);
		await expect(host.restart([], ["mark"])).rejects.toMatchObject({
			code: "write_failed",
		});
		expect(calls).toEqual([]);
	});

	it("starts another profile's CLI in a host of its own, never in place where the old profile's environment stays", async () => {
		const asked: RestartedCli[] = [];
		const { calls, replace } = replacing();
		// The CLI after a switch of profile: its account's variables, which
		// the running host was not started with.
		const switched = (session: readonly string[]): RestartedCli => ({
			file: "claude",
			args: ["--print", ...session],
			env: { CLAUDE_CONFIG_DIR: "/other-account" },
			freshHost: true,
		});
		const host = hostOn(
			linkThat((cli) => {
				asked.push(cli);
				return Promise.resolve();
			}),
			switched,
			replace,
		);
		await host.restart(["--resume", "s1"], ["mark"]);
		expect(asked).toEqual([]);
		expect(calls).toEqual([
			{
				cli: switched(["--resume", "s1"]),
				mark: ["mark"],
				why: FRESH_HOST_WHY,
			},
		]);
	});
});
