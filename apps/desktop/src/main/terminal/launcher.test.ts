import { describe, expect, it } from "vitest";
import {
	remoteTerminalPaths,
	remoteCliBinDirectory,
	remoteCliScript,
} from "./launcher.js";
import { machineOfHost } from "../../model/machineId.js";

describe("where all of it goes on another machine", () => {
	const paths = {
		home: "/home/dev",
		controlSocketPath: "/data/devhub/devhub/control.sock",
	};

	it("keeps DevHub's files in one directory of its own", () => {
		const remote = remoteTerminalPaths(paths);
		expect(remote.directory).toBe("/home/dev/.devhub/terminal");
		expect(remote.socket.startsWith(`${remote.directory}/`)).toBe(true);
	});

	// Two DevHub profiles on one Mac reaching one host.
	it("gives each DevHub its own socket on the host", () => {
		const other = remoteTerminalPaths({
			...paths,
			controlSocketPath: "/data/devhub-second/devhub/control.sock",
		});
		expect(other.socket).not.toBe(remoteTerminalPaths(paths).socket);
	});

	it("puts the `devhub` command in a directory of its own, beside the rest", () => {
		const remote = remoteTerminalPaths(paths);
		expect(remote.cliBinDirectory.startsWith(`${remote.directory}/`)).toBe(
			true,
		);
		expect(remote.skill.cli).toBe(`${remote.cliBinDirectory}/devhub`);
	});

	it("gives each DevHub its own bin directory, not just its own file", () => {
		const other = remoteTerminalPaths({
			...paths,
			controlSocketPath: "/data/devhub-second/devhub/control.sock",
		});
		expect(other.cliBinDirectory).not.toBe(
			remoteTerminalPaths(paths).cliBinDirectory,
		);
		// So the PATH a session is given names the directory the shim was actually
		// written into.
		expect(remoteCliBinDirectory(paths.home, paths.controlSocketPath)).toBe(
			remoteTerminalPaths(paths).cliBinDirectory,
		);
	});
});

describe("the `devhub` command written on another machine", () => {
	const script = remoteCliScript(
		"/home/dev/.devhub-server/devhub/0123456789ab/bin/devhub",
		{
			controlSocket: "/home/dev/.devhub/terminal/control-abcdef.sock",
			machine: machineOfHost("build-host"),
		},
	);

	it("runs the installed binary on the forwarded socket", () => {
		expect(script).toContain(
			"exec '/home/dev/.devhub-server/devhub/0123456789ab/bin/devhub' \"$@\"",
		);
		expect(script).toContain(
			"DEVHUB_CONTROL_SOCKET='/home/dev/.devhub/terminal/control-abcdef.sock'",
		);
	});

	it("says which machine the paths typed into it are paths on", () => {
		expect(script).toContain("DEVHUB_MACHINE='ssh:build-host'");
	});

	it("records no way to start DevHub, because there is none from there", () => {
		expect(script).not.toContain("DEVHUB_LAUNCH_COMMAND");
	});

	it("names the binary it cannot find rather than failing as a shell", () => {
		expect(script).toContain(
			"if [ ! -x '/home/dev/.devhub-server/devhub/0123456789ab/bin/devhub' ]; then",
		);
	});

	it("is a POSIX shell script, because a host may have no bash", () => {
		expect(script.startsWith("#!/bin/sh\n")).toBe(true);
	});
});
