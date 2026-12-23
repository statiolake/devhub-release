/**
 * The one switch, and the fact that it is the only one.
 */

import { deliveredDirectory } from "./machineHome.js";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { containerAttachment } from "../../model/container.js";
import { workspaceLocation } from "../../model/location.js";
import {
	disposeRuntime,
	forgetRuntimeProfile,
	letGoOfMachines,
	liveRuntimes,
	localRuntime,
	runtimeFor,
	setRuntimeProfile,
	toolchainFor,
} from "./registry.js";
import { failureText } from "../../model/failure.js";
import { PortFailure } from "../terminal/ports.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { containerToolchainId } from "./runtime.js";
import { SshRuntime } from "./ssh.js";
import { type ToolDelivery } from "./toolDelivery.js";
import { machineOfHost } from "../../model/machineId.js";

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
	directory: deliveredDirectory("tmux"),
	tarball: () => Promise.reject(new Error("no tarball in this test")),
};

const NO_BASH: ToolDelivery = {
	...NO_TMUX,
	tool: "bash",
	directory: deliveredDirectory("bash"),
};

const NO_RG: ToolDelivery = {
	...NO_TMUX,
	tool: "rg",
	directory: deliveredDirectory("rg"),
};

const NO_NODE: ToolDelivery = {
	...NO_TMUX,
	tool: "node",
	directory: deliveredDirectory("node"),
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
	directory: deliveredDirectory("devhub"),
};

/**
 * A socket directory, because the profile puts control sockets under it.
 * Naming the profile's two directories is the point of the seam — a test gets
 * the real arithmetic, not a stub of it.
 */
let userDataDirectory: string;

function setProfile(): void {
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
}

beforeAll(async () => {
	userDataDirectory = makeSocketDir("profile");
	setProfile();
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
		expect(one.names).toEqual({});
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
		expect(one.names).toEqual({ host: "build-box" });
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

describe("a host's runtime let go of", () => {
	const at = (host: string) =>
		runtimeFor(workspaceLocation({ kind: "ssh", host, path: "/srv/a" }));
	const said = (work: Promise<unknown>): Promise<string> =>
		work.then(
			() => "it was answered",
			(failure: unknown) => failureText(failure),
		);

	afterEach(() => {
		vi.restoreAllMocks();
		forgetRuntimeProfile();
		setProfile();
	});

	it("has the next one begin where it has ended", async () => {
		const former = at("again-box");
		let gone: () => void = () => undefined;
		vi.spyOn(SshRuntime.prototype, "dispose").mockReturnValueOnce(
			new Promise((resolve) => {
				gone = resolve;
			}),
		);
		const leaving = disposeRuntime(former.id);
		const next = at("again-box");
		expect(next).not.toBe(former);
		// Asked at once, it looks at nothing yet: this build has no ssh, and
		// that is the first thing it would say.
		const seen: string[] = [];
		const asked = said(next.home()).then((text) => seen.push(text));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(seen).toEqual([]);
		gone();
		await Promise.all([leaving, asked]);
		expect(seen).toEqual([expect.stringContaining("has no ssh")]);
	});

	it("as DevHub quits is every one's, and one made later connects to nothing either", async () => {
		const there = at("quit-box");
		await letGoOfMachines();
		for (const runtime of [there, at("later-box")])
			expect(() =>
				(runtime as SshRuntime).ptyPlan({
					file: "/bin/cat",
					args: [],
					cwd: "/",
					cols: 80,
					rows: 24,
					pixelWidth: 0,
					pixelHeight: 0,
					env: {},
				}),
			).toThrow("DevHub is quitting");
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
		expect(
			containerToolchainId(machineOfHost("build-box"), "0123456789ab"),
		).toBe("container:0123456789ab@ssh:build-box");
	});
});
