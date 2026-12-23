/** The options of every ssh DevHub runs, and where its control socket fits. */

import { lacksOpenSsh, needs } from "../../model/needs.testKit.js";
import { describe, expect, it } from "vitest";
import {
	chooseControlDirectory,
	controlPathOf,
	sshOptionArgv,
} from "./sshOptions.js";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { SshRuntime } from "./ssh.js";
import { bin, withFakeSsh } from "./sshRuntime.testKit.js";
import { FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import { socketPathMost } from "./socketDirectory.js";

withFakeSsh();

describe("the ssh DevHub runs", () => {
	it("says 'no master' out loud for the one-off connection", () => {
		// Left out is not the same as off: a `~/.ssh/config` that sets
		// `ControlMaster` would otherwise put the retry back on the very master
		// it exists to get away from.
		const options = sshOptionArgv(undefined).join(" ");
		expect(options).toContain("-o ControlMaster=no");
		expect(options).toContain("-o ControlPath=none");
		expect(options).not.toContain("ControlPersist");
		// Everything else is the same ssh, because it is the same host.
		expect(options).toContain("-o BatchMode=yes");
		expect(options).toContain("-o ConnectTimeout=10");
	});

	it("multiplexes, refuses to prompt, and leaves host checking to the user", () => {
		const options = sshOptionArgv("/tmp/devhub/ssh").join(" ");
		// Each of these is load-bearing, and the one that is absent is the most
		// load-bearing of all: DevHub never decides a person's host-key policy
		// for them, and never passes `-F`, because the host is usually an alias
		// that only their own config knows.
		expect(options).toContain("-o BatchMode=yes");
		expect(options).toContain("-o ControlMaster=auto");
		expect(options).toContain('-o ControlPath="/tmp/devhub/ssh/%C"');
		expect(options).toContain("-o ControlPersist=10m");
		expect(options).toContain("-o ConnectTimeout=10");
		expect(options).toContain("-o ServerAliveInterval=15");
		expect(options).not.toContain("StrictHostKeyChecking");
		expect(options).not.toContain("-F");
	});

	it("turns BatchMode off only for a host DevHub's askpass answers, asking once", () => {
		const options = sshOptionArgv("/tmp/devhub/ssh", "open", true).join(" ");
		expect(options).toContain("-o BatchMode=no");
		expect(options).not.toContain("BatchMode=yes");
		expect(options).toContain("-o NumberOfPasswordPrompts=1");
		expect(sshOptionArgv("/tmp/devhub/ssh", "open").join(" ")).not.toContain(
			"NumberOfPasswordPrompts",
		);
	});

	it(
		"hands ssh a control path with a space in it whole",
		needs(lacksOpenSsh("ssh")),
		() => {
			// macOS's preferred directory is under `~/Library/Application
			// Support`; unquoted, ssh read the value as two words and refused
			// every command ("keyword controlpath extra arguments").
			const result = spawnSync(
				"ssh",
				[
					"-G",
					...sshOptionArgv("/tmp/Application Support/ssh"),
					"example.invalid",
				],
				{ encoding: "utf8" },
			);
			expect(result.stderr).not.toMatch(/controlpath/iu);
			expect(result.stdout).toMatch(
				/^controlpath \/tmp\/Application Support\/ssh\/[0-9a-f]{40}$/mu,
			);
		},
	);

	it("counts the socket path before binding it, not after", () => {
		// `%C` is forty hex characters, so the length of the path is known
		// before any host is contacted — and `unix_listener: path too long`
		// per command is a much worse way to find out.
		const short = chooseControlDirectory("/data/devhub", "/home/dev");
		expect(short).toBe("/data/devhub/mux");
		expect(controlPathOf(short).length).toBeLessThanOrEqual(
			socketPathMost(process.platform),
		);
	});

	it("counts the suffix the master binds under, so macOS's userData falls back", () => {
		// `ControlMaster` binds `<path>.<16 random>` first; the preferred
		// directory fitted without it and failed with `unix_listener: path
		// "…/DevHub/editor/mux/<%C>.yfy96P8ctpT8TAqI" too long`.
		const userData = "/Users/alice/Library/Application Support/DevHub/editor";
		expect(controlPathOf(join(userData, "mux")).length).toBe(
			`${userData}/mux/`.length + 40 + 17,
		);
		expect(chooseControlDirectory(userData, "/Users/alice")).toMatch(
			/^\/Users\/alice\/\.devhub\/mux\/[0-9a-f]{8}$/u,
		);
	});

	it("falls back to a short path that is still this profile's", () => {
		// `%C` hashes the connection and nothing about DevHub, so the shared
		// `~/.devhub/mux` would give two profiles the same socket name and the
		// second DevHub would adopt the first one's master — the one thing the
		// preferred path exists to prevent.
		const one = `/Users/example/Library/Application Support/DevHub-${"x".repeat(30)}`;
		const two = `/Users/example/Library/Application Support/DevHub-${"y".repeat(30)}`;
		expect(chooseControlDirectory(one, "/home/dev")).toMatch(
			/^\/home\/dev\/\.devhub\/mux\/[0-9a-f]{8}$/u,
		);
		expect(chooseControlDirectory(one, "/home/dev")).not.toBe(
			chooseControlDirectory(two, "/home/dev"),
		);
		// And the same profile always answers the same way, or a restart would
		// leave the previous run's master behind with nothing pointing at it.
		expect(chooseControlDirectory(one, "/home/dev")).toBe(
			chooseControlDirectory(one, "/home/dev"),
		);
		expect(
			controlPathOf(chooseControlDirectory(one, "/home/dev")).length,
		).toBeLessThanOrEqual(socketPathMost(process.platform));
	});

	it("refuses when even the short path does not fit", () => {
		// Both numbers in the sentence, because the alternative is `ssh`
		// failing on every single command with `unix_listener: path too long`.
		expect(() =>
			chooseControlDirectory(
				`/data/${"p".repeat(90)}`,
				`/home/${"d".repeat(90)}`,
			),
		).toThrow(/longer than \d+ bytes/u);
	});

	it("refuses a control directory of its own that cannot hold a socket", () => {
		expect(
			() =>
				new SshRuntime({
					host: "h.example.com",
					controlDirectory: `/${"d".repeat(80)}`,
					sshPath: join(bin, "ssh"),
					sshVersion: FAKE_SSH_VERSION,
				}),
		).toThrow(/unix socket/u);
	});
});
