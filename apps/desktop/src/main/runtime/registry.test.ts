/**
 * The one switch, and the fact that it is the only one.
 */

import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSocketDir } from "../../model/testScratch.js";
import { containerAttachment, workspaceLocation } from "../../model/domain.js";
import {
	disposeRuntime,
	forgetRuntimeProfile,
	liveRuntimes,
	localRuntime,
	runtimeFor,
	setRuntimeProfile,
	toolchainFor,
} from "./registry.js";
import { PortFailure } from "../terminal/ports.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { containerToolchainId } from "./runtime.js";
import { toolInstallDirectory, type ToolDelivery } from "./toolDelivery.js";

/**
 * A tmux nobody asks for.
 *
 * Nothing in this file reaches a host, so nothing installs a tmux — and a
 * delivery that refuses is how a test that started to would say so instead of
 * quietly downloading two megabytes.
 */
const NO_TMUX: ToolDelivery = {
	tool: "tmux",
	version: "0",
	directory: toolInstallDirectory(".devhub-server", "tmux"),
	tarball: () => Promise.reject(new Error("no tarball in this test")),
};

const NO_BASH: ToolDelivery = {
	...NO_TMUX,
	tool: "bash",
	directory: toolInstallDirectory(".devhub-server", "bash"),
};

const NO_RG: ToolDelivery = {
	...NO_TMUX,
	tool: "rg",
	directory: toolInstallDirectory(".devhub-server", "rg"),
};

const NO_NODE: ToolDelivery = {
	...NO_TMUX,
	tool: "node",
	directory: toolInstallDirectory(".devhub-server", "node"),
};

/**
 * An ssh that is not there: what a build without `out/openssh` has. Nothing
 * here reaches a host but the one case that asks what such a build says.
 */
const NO_SSH = {
	path: "/nonexistent/devhub-ssh-in-this-test/bin/ssh",
	version: "0.0p0",
	build: "0",
} as const;

const NO_DEVHUB: ToolDelivery = {
	...NO_TMUX,
	tool: "devhub",
	directory: toolInstallDirectory(".devhub-server", "devhub"),
};

/**
 * A socket directory, because the profile puts control sockets under it.
 * Naming the profile's two directories is the point of the seam — a test gets
 * the real arithmetic, not a stub of it.
 */
let userDataDirectory: string;

beforeAll(async () => {
	userDataDirectory = makeSocketDir("profile");
	setRuntimeProfile({
		userDataDirectory,
		home: homedir(),
		tmux: NO_TMUX,
		bash: NO_BASH,
		devhub: NO_DEVHUB,
		rg: NO_RG,
		node: NO_NODE,
		ssh: NO_SSH,
	});
});
afterAll(async () => {
	forgetRuntimeProfile();
	await rm(userDataDirectory, { recursive: true, force: true });
});

describe("runtimeFor", () => {
	it("gives every local Workspace the one local runtime", () => {
		const one = runtimeFor(workspaceLocation({ kind: "local", path: "/a" }));
		const two = runtimeFor(workspaceLocation({ kind: "local", path: "/b" }));
		expect(one).toBe(two);
		expect(one).toBe(localRuntime());
		expect(one.id).toBe("local");
		expect(one.where).toBe("");
	});

	it("gives every Workspace on one host the same runtime", () => {
		// Not an optimisation: a second runtime for one host would be a second
		// multiplexed connection, a second `$HOME` and a `devhub --metrics` that
		// reported half the truth twice.
		const one = runtimeFor(
			workspaceLocation({ kind: "ssh", host: "build-box", path: "/srv/a" }),
		);
		const two = runtimeFor(
			workspaceLocation({ kind: "ssh", host: "build-box", path: "/srv/b" }),
		);
		const other = runtimeFor(
			workspaceLocation({ kind: "ssh", host: "other-box", path: "/srv/a" }),
		);
		expect(one).toBe(two);
		expect(one).not.toBe(other);
		expect(one.id).toBe("ssh:build-box");
		expect(one.where).toBe(" on build-box");
	});

	it("gives a remote runtime the profile's ssh, and no other", async () => {
		// The profile's ssh is missing here, and an ssh is on the PATH of any
		// machine this runs on: the runtime says the build has none rather than
		// running that one.
		const location = workspaceLocation({
			kind: "ssh",
			host: "no-ssh-box",
			path: "/srv/a",
		});
		const runtime = runtimeFor(location);
		await expect(runtime.home()).rejects.toThrow(
			/has no ssh \(\/nonexistent\/devhub-ssh-in-this-test\/bin\/ssh is missing\).*never one from the PATH/u,
		);
		await disposeRuntime(runtime.id);
	});

	it("refuses a remote Workspace before it has been told which profile", () => {
		// The local arm never waits for one — this machine is where main is
		// running. The remote arm does, and a control socket under a directory
		// nobody chose is a master a second DevHub would find and adopt.
		forgetRuntimeProfile();
		expect(() =>
			runtimeFor(
				workspaceLocation({ kind: "ssh", host: "build-box", path: "/srv/a" }),
			),
		).toThrow(/before the runtime profile was set/u);
		setRuntimeProfile({
			userDataDirectory,
			home: homedir(),
			tmux: NO_TMUX,
			bash: NO_BASH,
			devhub: NO_DEVHUB,
			rg: NO_RG,
			node: NO_NODE,
			ssh: NO_SSH,
		});
	});

	it("refuses to be told twice, because a socket that moved is unreachable", () => {
		expect(() =>
			setRuntimeProfile({
				userDataDirectory,
				home: homedir(),
				tmux: NO_TMUX,
				bash: NO_BASH,
				devhub: NO_DEVHUB,
				rg: NO_RG,
				node: NO_NODE,
				ssh: NO_SSH,
			}),
		).toThrow(/already been set/u);
	});

	it("runs a Workspace's git where its folder is", () => {
		const local = workspaceLocation({ kind: "local", path: "/projects/api" });
		expect(runtimeFor(local)).toBe(localRuntime());
		const ssh = workspaceLocation({
			kind: "ssh",
			host: "build",
			path: "/srv/api",
		});
		expect(runtimeFor(ssh)).not.toBe(localRuntime());
	});

	it("lists the runtimes that are live, for a reading", async () => {
		expect(liveRuntimes()).toContain(localRuntime());
		expect(liveRuntimes()[0]).toBe(localRuntime());
	});

	it("forgets a host nothing is on any more", async () => {
		const before = runtimeFor(
			workspaceLocation({ kind: "ssh", host: "gone-box", path: "/srv/a" }),
		);
		expect(liveRuntimes()).toContain(before);
		await disposeRuntime(before.id);
		expect(liveRuntimes()).not.toContain(before);
	});
});

describe("toolchainFor", () => {
	it("gives the machine's own runtime, with the identity map, when nothing is attached", async () => {
		const local = workspaceLocation({ kind: "local", path: "/projects/api" });
		const toolchain = await toolchainFor({ location: local });
		expect(toolchain).toBe(localRuntime());
		expect(toolchain.paths).toBe(IDENTITY_PATH_MAP);
		expect(toolchain.paths.toToolchain("/projects/api/a.rs")).toBe(
			"/projects/api/a.rs",
		);
		const ssh = workspaceLocation({
			kind: "ssh",
			host: "build-box",
			path: "/srv/api",
		});
		const remote = await toolchainFor({ location: ssh, container: undefined });
		expect(remote).toBe(runtimeFor(ssh));
		expect(remote.id).toBe("ssh:build-box");
		expect(remote.paths).toBe(IDENTITY_PATH_MAP);
	});

	it("never answers a container with its machine", async () => {
		// No such container (or no docker at all) on this machine: refused,
		// never the machine's runtime instead (container.test.ts has the rest).
		await expect(
			toolchainFor({
				location: workspaceLocation({ kind: "local", path: "/projects/api" }),
				container: containerAttachment({
					ref: { by: "name", name: "devhub-registry-test-no-such-container" },
				}),
			}),
		).rejects.toBeInstanceOf(PortFailure);
	});

	it("spells a container's id with its Docker id and its machine", () => {
		expect(containerToolchainId("ssh:build-box", "0123456789ab")).toBe(
			"container:0123456789ab@ssh:build-box",
		);
	});
});
