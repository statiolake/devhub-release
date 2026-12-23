/** The programs DevHub installs on a host. */

import { needs } from "../../model/needs.testKit.js";
import { lacksHostTools, lacksPlatform } from "./hostTools.testKit.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import {
	bin,
	control,
	FAKE_ENVIRONMENT,
	FAKE_TMUX,
	topLevelOf,
	withFakeSsh,
} from "./sshRuntime.testKit.js";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { bundledHostTool, type ToolDelivery } from "./toolDelivery.js";
import { SshRuntime } from "./ssh.js";
import { FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import { HOST_TOOLS } from "../shell/appRoot.js";
import { devhubProduct } from "../product.js";

withFakeSsh();

/**
 * The tmux DevHub puts on a host, and never the host's own.
 *
 * The fake ssh runs its commands here, so the "host" is a scratch `$HOME` and
 * the install is a directory this test can read — which is what makes the
 * whole of it checkable without a NAS: the tarball is a real gzipped tar
 * unpacked by a real `tar` reading a real stream from stdin, and the binary at
 * the end is a script that answers `-V`, because "did the thing that came out
 * run" is the question the last step asks the host.
 */
describe("the tmux DevHub installs on a host", () => {
	let remoteHome: string;
	let workshop: string;
	let asked: string[];

	beforeEach(async () => {
		remoteHome = await mkdtemp("/tmp/devhub-tmux-home-");
		workshop = await mkdtemp("/tmp/devhub-tmux-build-");
		asked = [];
	});
	afterEach(async () => {
		await rm(remoteHome, { recursive: true, force: true });
		await rm(workshop, { recursive: true, force: true });
	});

	/** A real `devhub-tmux-<platform>-<version>.tar.gz`, built here. */
	async function tarballFor(
		platform: string,
		version: string,
		binary = `#!/bin/sh\necho "tmux ${version}"\n`,
	): Promise<Uint8Array> {
		const top = topLevelOf("tmux", platform);
		const root = join(workshop, `${top}-${version}`);
		await mkdir(join(root, top, "bin"), { recursive: true });
		await mkdir(join(root, top, "terminfo", "x"), { recursive: true });
		await writeFile(join(root, top, "bin", "tmux"), binary, { mode: 0o755 });
		await chmod(join(root, top, "bin", "tmux"), 0o755);
		await writeFile(join(root, top, "terminfo", "x", "xterm-256color"), "e");
		const archive = join(workshop, `${top}-${version}.tar.gz`);
		await new Promise<void>((resolve, reject) => {
			const tar = spawn("tar", ["czf", archive, "-C", root, top]);
			tar.on("error", reject);
			tar.on("exit", (code) =>
				code === 0
					? resolve()
					: reject(new Error(`tar exited ${String(code)}`)),
			);
		});
		return new Uint8Array(await readFile(archive));
	}

	function delivery(
		version: string,
		bytes: (platform: string) => Promise<Uint8Array>,
	): ToolDelivery {
		return {
			tool: "tmux",
			version,
			directory: ".devhub-server/tmux",
			tarball: async (platform) => {
				asked.push(platform);
				return {
					bytes: await bytes(platform),
					topLevelDirectory: topLevelOf("tmux", platform),
					verifiedSha256: "0".repeat(64),
				};
			},
		};
	}

	function runtimeWith(tmux: ToolDelivery): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...FAKE_ENVIRONMENT, HOME: remoteHome },
			tmux,
		});
	}

	it("unpacks it into the host's own home and names it absolutely", async () => {
		const runtime = runtimeWith(
			delivery("3.7c", (platform) => tarballFor(platform, "3.7c")),
		);
		const program = await runtime.tmuxProgram();
		expect(program).toEqual({
			kind: "resolved",
			path: `${remoteHome}/.devhub-server/tmux/3.7c/bin/tmux`,
			// A static ncurses has the terminfo code and no database, and a bare
			// appliance has no database either: this is how the binary is told
			// to read the one that travelled with it.
			environment: {
				TERMINFO: `${remoteHome}/.devhub-server/tmux/3.7c/terminfo`,
			},
		});
		const installed = await stat(
			`${remoteHome}/.devhub-server/tmux/3.7c/bin/tmux`,
		);
		expect(installed.mode & 0o111).toBeGreaterThan(0);
	});

	// The version is in the path, so a DevHub of a different age on the same
	// host finds its own and neither disturbs the other.
	it("keeps one directory per version, not one directory", async () => {
		await runtimeWith(
			delivery("3.7c", (p) => tarballFor(p, "3.7c")),
		).tmuxProgram();
		await runtimeWith(
			delivery("3.8", (p) => tarballFor(p, "3.8")),
		).tmuxProgram();
		expect(
			await stat(`${remoteHome}/.devhub-server/tmux/3.7c/bin/tmux`),
		).toBeTruthy();
		expect(
			await stat(`${remoteHome}/.devhub-server/tmux/3.8/bin/tmux`),
		).toBeTruthy();
	});

	// Once per machine per DevHub start, and once per machine ever: the
	// question the install starts with is what makes it idempotent.
	it("asks for no tarball when the version is already there and runs", async () => {
		const first = runtimeWith(delivery("3.7c", (p) => tarballFor(p, "3.7c")));
		await first.tmuxProgram();
		await first.tmuxProgram();
		expect(asked).toHaveLength(1);
		// A second DevHub, and a second connection: still nothing downloaded.
		await runtimeWith(
			delivery("3.7c", (p) => tarballFor(p, "3.7c")),
		).tmuxProgram();
		expect(asked).toHaveLength(1);
	});

	it("says which host and which tarball when it cannot get one", async () => {
		const program = await runtimeWith(
			delivery("3.7c", () =>
				Promise.reject(new Error("github.com answered 404 Not Found")),
			),
		).tmuxProgram();
		expect(program.kind).toBe("unavailable");
		const reason = program.kind === "unavailable" ? program.reason.message : "";
		expect(reason).toContain("build-box.example.com");
		expect(reason).toContain("3.7c");
		expect(reason).toContain("404 Not Found");
	});

	it("says which host and which step when the tarball is not what it should be", async () => {
		const program = await runtimeWith(
			// The right archive for the wrong platform: the directory the unpack
			// looks for is not in it.
			delivery("3.7c", () => tarballFor("linux-riscv64", "3.7c")),
		).tmuxProgram();
		const reason = program.kind === "unavailable" ? program.reason.message : "";
		expect(reason).toContain("could not unpack tmux 3.7c");
		expect(reason).toContain("build-box.example.com");
	});

	// The step that makes the first one mean anything: an unpack that wrote a
	// binary this machine cannot run is caught here and not at the first attach.
	it("says so when what came out will not run on that machine", async () => {
		const program = await runtimeWith(
			delivery("3.7c", (p) =>
				tarballFor(p, "3.7c", "ELF not for this machine\n"),
			),
		).tmuxProgram();
		const reason = program.kind === "unavailable" ? program.reason.message : "";
		expect(reason).toContain("-V did not answer");
		expect(reason).toContain("build-box.example.com");
	});

	// Not remembered across a failure: a host with no route to the release when
	// the first window opened may have one by the second.
	it("tries again after a failure rather than answering with the old one", async () => {
		let broken = true;
		const runtime = runtimeWith(
			delivery("3.7c", async (platform) => {
				if (broken) throw new Error("no route to host");
				return tarballFor(platform, "3.7c");
			}),
		);
		expect((await runtime.tmuxProgram()).kind).toBe("unavailable");
		broken = false;
		expect((await runtime.tmuxProgram()).kind).toBe("resolved");
	});
});

/**
 * The ripgrep the Editor's search runs on a host (`Runtime.rgProgram`): the
 * one DevHub delivers, by the same install as tmux, and never one the host
 * has of its own. Its archive puts the binary at the top, not in `bin/`.
 */
describe("the rg DevHub installs for the Editor's search on a host", () => {
	let remoteHome: string;
	let workshop: string;
	let asked: string[];

	beforeEach(async () => {
		remoteHome = await mkdtemp("/tmp/devhub-rg-home-");
		workshop = await mkdtemp("/tmp/devhub-rg-build-");
		asked = [];
	});
	afterEach(async () => {
		await rm(remoteHome, { recursive: true, force: true });
		await rm(workshop, { recursive: true, force: true });
	});

	/** A real ripgrep-style `.tar.gz`: one directory, `rg` at its top. */
	async function tarballFor(version: string): Promise<Uint8Array> {
		const top = `ripgrep-${version}-x`;
		await mkdir(join(workshop, top), { recursive: true });
		await writeFile(
			join(workshop, top, "rg"),
			`#!/bin/sh\necho "ripgrep ${version}"\n`,
			{ mode: 0o755 },
		);
		await chmod(join(workshop, top, "rg"), 0o755);
		const archive = join(workshop, `${top}.tar.gz`);
		const made = spawnSync("tar", ["czf", archive, "-C", workshop, top]);
		expect(made.status).toBe(0);
		return new Uint8Array(await readFile(archive));
	}

	function delivery(
		version: string,
		bytes: () => Promise<Uint8Array>,
	): ToolDelivery {
		return {
			tool: "rg",
			version,
			directory: ".devhub-server/rg",
			tarball: async (platform) => {
				asked.push(platform);
				return {
					bytes: await bytes(),
					topLevelDirectory: `ripgrep-${version}-x`,
					verifiedSha256: "0".repeat(64),
				};
			},
		};
	}

	function runtimeWith(rg: ToolDelivery | undefined): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			// A host with an `rg` of its own on its PATH, which is not used.
			localEnvironment: {
				...FAKE_ENVIRONMENT,
				HOME: remoteHome,
				PATH: `${join(workshop, "host-bin")}:${process.env["PATH"] ?? ""}`,
			},
			tmux: FAKE_TMUX,
			...(rg === undefined ? {} : { rg }),
		});
	}

	it("unpacks it into the host's own home, the binary at the top, named absolutely", async () => {
		await mkdir(join(workshop, "host-bin"), { recursive: true });
		await writeFile(join(workshop, "host-bin", "rg"), "#!/bin/sh\nexit 9\n", {
			mode: 0o755,
		});
		const runtime = runtimeWith(delivery("15.2.0", () => tarballFor("15.2.0")));
		expect(await runtime.rgProgram()).toEqual({
			kind: "resolved",
			path: `${remoteHome}/.devhub-server/rg/15.2.0/rg`,
		});
		expect(
			(await stat(`${remoteHome}/.devhub-server/rg/15.2.0/rg`)).mode & 0o111,
		).toBeGreaterThan(0);
	});

	it("asks for no tarball when that version is already there and runs", async () => {
		const first = runtimeWith(delivery("15.2.0", () => tarballFor("15.2.0")));
		await first.rgProgram();
		const asking = asked.length;
		const second = runtimeWith(
			delivery("15.2.0", () => Promise.reject(new Error("no second download"))),
		);
		expect((await second.rgProgram()).kind).toBe("resolved");
		expect(asked).toHaveLength(asking);
	});

	it("names the host when the build has none to give, and asks again next time", async () => {
		let broken = true;
		const runtime = runtimeWith(
			delivery("15.2.0", () =>
				broken
					? Promise.reject(new Error("no host-tools"))
					: tarballFor("15.2.0"),
			),
		);
		const failed = await runtime.rgProgram();
		expect(failed).toMatchObject({ kind: "unavailable" });
		expect(failed.kind === "unavailable" && failed.reason.message).toMatch(
			/build-box\.example\.com.*no host-tools/su,
		);
		broken = false;
		expect((await runtime.rgProgram()).kind).toBe("resolved");
	});

	it("is a runtime built without a delivery's bug, not an unavailable program", async () => {
		await expect(runtimeWith(undefined).rgProgram()).rejects.toThrow(/rg/u);
	});
});

/**
 * The Node the extension host runs on a host (`Runtime.nodeProgram`): the one
 * DevHub delivers (Node.js's own build, `bin/node` in its one directory), by
 * the same install as tmux, and never one the host has of its own.
 */
describe("the Node DevHub installs for the extension host on a host", () => {
	let remoteHome: string;
	let workshop: string;
	let asked: string[];
	// x64 glibc hosts, of any version from 2.17, are all given the glibc-217
	// build, in `node/<v>-glibc-217`; arm64 glibc's is nodejs.org's, in `node/<v>`.
	const glibcSuffix = process.arch === "x64" ? "-glibc-217" : "";

	beforeEach(async () => {
		remoteHome = await mkdtemp("/tmp/devhub-node-home-");
		workshop = await mkdtemp("/tmp/devhub-node-build-");
		asked = [];
	});
	// The bundled-Node tests below leave a whole Node distribution in
	// `remoteHome` (221 MB, about 5,900 files, npm's mostly), written moments
	// before. Removing it takes 0.2 s on an idle machine and took over 10 s
	// (the default hook timeout) under the full suite, its disk busy with
	// every other stage: the cleanup is bounded like the tests it follows.
	afterEach(async () => {
		await rm(remoteHome, { recursive: true, force: true });
		await rm(workshop, { recursive: true, force: true });
	}, 120_000);

	/**
	 * A Node.js-style `.tar.gz`: one directory, `bin/node` in it. `binary` is
	 * that node's script: by default it says its version.
	 */
	async function tarballFor(
		version: string,
		binary = `#!/bin/sh\necho "v${version}"\n`,
	): Promise<Uint8Array> {
		const top = `node-v${version}-x`;
		await rm(join(workshop, top), { recursive: true, force: true });
		await mkdir(join(workshop, top, "bin"), { recursive: true });
		await writeFile(join(workshop, top, "bin", "node"), binary, {
			mode: 0o755,
		});
		await chmod(join(workshop, top, "bin", "node"), 0o755);
		const archive = join(workshop, `${top}.tar.gz`);
		const made = spawnSync("tar", ["czf", archive, "-C", workshop, top]);
		expect(made.status).toBe(0);
		return new Uint8Array(await readFile(archive));
	}

	function delivery(
		version: string,
		bytes: () => Promise<Uint8Array>,
	): ToolDelivery {
		return {
			tool: "node",
			version,
			directory: ".devhub-server/node",
			tarball: async (platform) => {
				asked.push(platform);
				return {
					bytes: await bytes(),
					topLevelDirectory: `node-v${version}-x`,
					verifiedSha256: "0".repeat(64),
				};
			},
		};
	}

	function runtimeWith(node: ToolDelivery | undefined): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			// A host with a `node` of its own on its PATH, which is not used.
			localEnvironment: {
				...FAKE_ENVIRONMENT,
				HOME: remoteHome,
				PATH: `${join(workshop, "host-bin")}:${process.env["PATH"] ?? ""}`,
			},
			tmux: FAKE_TMUX,
			...(node === undefined ? {} : { node }),
		});
	}

	it("unpacks it into the host's own home and names bin/node absolutely, adding nothing to its environment", async () => {
		await mkdir(join(workshop, "host-bin"), { recursive: true });
		await writeFile(join(workshop, "host-bin", "node"), "#!/bin/sh\nexit 9\n", {
			mode: 0o755,
		});
		await hostReporting("glibc 2.36", "ldd (GNU libc) 2.36\\n");
		const runtime = runtimeWith(
			delivery("24.22.3", () => tarballFor("24.22.3")),
		);
		expect(await runtime.nodeProgram()).toEqual({
			kind: "resolved",
			// An x64 glibc host's build (`hostReporting`).
			path: `${remoteHome}/.devhub-server/node/24.22.3-glibc-217/bin/node`,
			environment: {},
		});
	});

	it("asks for no tarball when that version is already there and runs", async () => {
		const first = runtimeWith(delivery("24.22.3", () => tarballFor("24.22.3")));
		await first.nodeProgram();
		const asking = asked.length;
		const second = runtimeWith(
			delivery("24.22.3", () =>
				Promise.reject(new Error("no second download")),
			),
		);
		expect((await second.nodeProgram()).kind).toBe("resolved");
		expect(asked).toHaveLength(asking);
	});

	it("names the host when the build has none to give, and asks again next time", async () => {
		let broken = true;
		const runtime = runtimeWith(
			delivery("24.22.3", () =>
				broken
					? Promise.reject(new Error("no host-tools"))
					: tarballFor("24.22.3"),
			),
		);
		const failed = await runtime.nodeProgram();
		expect(failed).toMatchObject({ kind: "unavailable" });
		expect(failed.kind === "unavailable" && failed.reason.message).toMatch(
			/build-box\.example\.com.*no host-tools/su,
		);
		broken = false;
		expect((await runtime.nodeProgram()).kind).toBe("resolved");
	});

	it("is a runtime built without a delivery's bug, not an unavailable program", async () => {
		await expect(runtimeWith(undefined).nodeProgram()).rejects.toThrow(/node/u);
	});

	/**
	 * A Linux x86-64 host whose C library answers as the real ones do
	 * (`nodeBuild.test.ts` holds what each printed): `uname`, `getconf` and
	 * `ldd` on its PATH, ahead of this machine's own, which may be a Mac's
	 * (whose C library is not asked) or another architecture's.
	 */
	async function hostReporting(
		getconf: string | undefined,
		ldd: string,
	): Promise<void> {
		const hostBin = join(workshop, "host-bin");
		await mkdir(hostBin, { recursive: true });
		await writeFile(
			join(hostBin, "uname"),
			'#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) exec /usr/bin/uname "$@" ;; esac\n',
			{ mode: 0o755 },
		);
		await writeFile(
			join(hostBin, "getconf"),
			getconf === undefined
				? "#!/bin/sh\necho 'getconf: GNU_LIBC_VERSION: unknown variable' >&2\nexit 1\n"
				: `#!/bin/sh\necho '${getconf}'\n`,
			{ mode: 0o755 },
		);
		await writeFile(
			join(hostBin, "ldd"),
			`#!/bin/sh\nprintf '${ldd}' >&2\nexit 1\n`,
			{
				mode: 0o755,
			},
		);
	}

	it("gives a glibc 2.17 host (CentOS 7) the glibc-217 build, in a directory of its own", async () => {
		await hostReporting("glibc 2.17", "ldd (GNU libc) 2.17\\n");
		const runtime = runtimeWith(
			delivery("24.22.3", () => tarballFor("24.22.3")),
		);
		expect(await runtime.nodeProgram()).toEqual({
			kind: "resolved",
			path: `${remoteHome}/.devhub-server/node/24.22.3-glibc-217/bin/node`,
			environment: {},
		});
		expect(asked).toEqual(["linux-x64-glibc-217"]);
	});

	it("gives a musl host (Alpine) the musl build, with its own lib/ as LD_LIBRARY_PATH, already when asked whether it runs", async () => {
		await hostReporting(undefined, "musl libc (x86_64)\\nVersion 1.2.5\\n");
		// A node that runs only with its library path, as a bare Alpine's does.
		const libraries = `${remoteHome}/.devhub-server/node/24.22.3-musl/lib`;
		const runtime = runtimeWith(
			delivery("24.22.3", () =>
				tarballFor(
					"24.22.3",
					`#!/bin/sh\n[ "$LD_LIBRARY_PATH" = '${libraries}' ] || { echo 'Error loading shared library libstdc++.so.6' >&2; exit 127; }\necho v24.22.3\n`,
				),
			),
		);
		expect(await runtime.nodeProgram()).toEqual({
			kind: "resolved",
			path: `${remoteHome}/.devhub-server/node/24.22.3-musl/bin/node`,
			environment: { LD_LIBRARY_PATH: libraries },
		});
		expect(asked).toEqual(["linux-x64-musl"]);
		// Installed: the next runtime finds it running, with the same path.
		const again = runtimeWith(
			delivery("24.22.3", () =>
				Promise.reject(new Error("no second download")),
			),
		);
		expect((await again.nodeProgram()).kind).toBe("resolved");
		expect(asked).toEqual(["linux-x64-musl"]);
	});

	it("says, with the host's own words, why the Node it unpacked does not run", async () => {
		await hostReporting(undefined, "musl libc (x86_64)\\nVersion 1.2.5\\n");
		const runtime = runtimeWith(
			delivery("24.22.3", () =>
				tarballFor(
					"24.22.3",
					"#!/bin/sh\necho 'Error relocating node: pthread_getname_np: symbol not found' >&2\nexit 127\n",
				),
			),
		);
		const failed = await runtime.nodeProgram();
		expect(failed.kind === "unavailable" && failed.reason.message).toMatch(
			/build-box\.example\.com.*linux-x64-musl.*pthread_getname_np: symbol not found/su,
		);
	});

	it("sends nothing to a host no build runs on, and says why", async () => {
		for (const [getconf, ldd, reason] of [
			[
				undefined,
				"musl libc (x86_64)\\nVersion 1.2.2\\n",
				/musl 1\.2\.3 or later.*musl 1\.2\.2/u,
			],
			[
				"glibc 2.12",
				"ldd (GNU libc) 2.12\\n",
				/glibc 2\.17 or later.*glibc 2\.12/u,
			],
		] as const) {
			await hostReporting(getconf, ldd);
			const failed = await runtimeWith(
				delivery("24.22.3", () => tarballFor("24.22.3")),
			).nodeProgram();
			expect(failed.kind === "unavailable" && failed.reason.message).toMatch(
				reason,
			);
			expect(failed.kind === "unavailable" && failed.reason.message).toMatch(
				/build-box\.example\.com/u,
			);
		}
		expect(asked).toEqual([]);
	});

	// The real one, from this build's out/host-tools, where it can run: a
	// Linux machine of an architecture DevHub delivers for.
	const hostTools = HOST_TOOLS;
	it(
		"installs this build's Node and runs it",
		{
			timeout: 120_000,
			...needs(lacksPlatform("linux-x64", "linux-arm64"), lacksHostTools()),
		},
		async () => {
			const version = devhubProduct().nodeVersion ?? "";
			const runtime = runtimeWith(
				bundledHostTool("node", ".devhub-server/node", hostTools),
			);
			const program = await runtime.nodeProgram();
			expect(program).toEqual({
				kind: "resolved",
				path: `${remoteHome}/.devhub-server/node/${version}${glibcSuffix}/bin/node`,
				environment: {},
			});
			const said = spawnSync(
				program.kind === "resolved" ? program.path : "",
				["-p", "process.version"],
				{ encoding: "utf8" },
			);
			expect(said.stdout.trim()).toBe(`v${version}`);
		},
	);

	// The glibc 2.17 build runs on any later glibc, so this machine can run
	// it as the CentOS 7 it is told it is.
	it(
		"installs this build's glibc-217 Node on a host reporting glibc 2.17 and runs it",
		{
			timeout: 120_000,
			...needs(lacksPlatform("linux-x64"), lacksHostTools()),
		},
		async () => {
			await hostReporting("glibc 2.17", "ldd (GNU libc) 2.17\\n");
			const version = devhubProduct().nodeVersion ?? "";
			const program = await runtimeWith(
				bundledHostTool("node", ".devhub-server/node", hostTools),
			).nodeProgram();
			const path = `${remoteHome}/.devhub-server/node/${version}-glibc-217/bin/node`;
			expect(program).toEqual({ kind: "resolved", path, environment: {} });
			const said = spawnSync(path, ["-p", "process.version"], {
				encoding: "utf8",
			});
			expect(said.stdout.trim()).toBe(`v${version}`);
		},
	);
});

/**
 * The shell Claude Code gets on a host (`agentShell.ts`): DevHub's bash, by
 * the same install as tmux, whatever shells the host has of its own. The
 * machine these run on has a bash, and it is not the one given.
 */
describe("the bash DevHub installs for Claude Code on a host", () => {
	let remoteHome: string;
	let workshop: string;
	let asked: string[];

	beforeEach(async () => {
		remoteHome = await mkdtemp("/tmp/devhub-bash-home-");
		workshop = await mkdtemp("/tmp/devhub-bash-build-");
		asked = [];
	});
	afterEach(async () => {
		await rm(remoteHome, { recursive: true, force: true });
		await rm(workshop, { recursive: true, force: true });
	});

	/** A real `devhub-bash-<platform>-<version>.tar.gz`, built here. */
	async function bashTarball(
		platform: string,
		binary = '#!/bin/sh\necho "GNU bash, version 5.3.20(1)-release"\n',
	): Promise<Uint8Array> {
		const top = topLevelOf("bash", platform);
		const root = join(workshop, top);
		await mkdir(join(root, top, "bin"), { recursive: true });
		await writeFile(join(root, top, "bin", "bash"), binary, { mode: 0o755 });
		await chmod(join(root, top, "bin", "bash"), 0o755);
		const archive = join(workshop, `${top}.tar.gz`);
		const tar = spawnSync("tar", ["czf", archive, "-C", root, top]);
		if (tar.status !== 0) throw new Error(`tar exited ${String(tar.status)}`);
		return new Uint8Array(await readFile(archive));
	}

	function bashDelivery(
		bytes: (platform: string) => Promise<Uint8Array>,
	): ToolDelivery {
		return {
			tool: "bash",
			version: "5.3.20",
			directory: ".devhub-server/bash",
			tarball: async (platform) => {
				asked.push(platform);
				return {
					bytes: await bytes(platform),
					topLevelDirectory: topLevelOf("bash", platform),
					verifiedSha256: "0".repeat(64),
				};
			},
		};
	}

	function bareHost(bash: ToolDelivery | undefined): SshRuntime {
		return new SshRuntime({
			host: "nas.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...FAKE_ENVIRONMENT, HOME: remoteHome },
			tmux: FAKE_TMUX,
			...(bash === undefined ? {} : { bash }),
		});
	}

	const installed = () => `${remoteHome}/.devhub-server/bash/5.3.20/bin/bash`;

	it("unpacks it under ~/.devhub-server/bash/<version> and names it for that Agent", async () => {
		const runtime = bareHost(bashDelivery((p) => bashTarball(p)));
		expect(await runtime.claudeShell()).toEqual({
			CLAUDE_CODE_SHELL: installed(),
		});
		expect((await stat(installed())).mode & 0o111).toBeGreaterThan(0);
		// Once per machine: a second Agent downloads nothing.
		await runtime.claudeShell();
		expect(asked).toHaveLength(1);
		// And a second DevHub finds the install and asks for no tarball.
		await bareHost(bashDelivery((p) => bashTarball(p))).claudeShell();
		expect(asked).toHaveLength(1);
	});

	it("refuses with the host and the reason when there is no bash for it", async () => {
		const runtime = bareHost(
			bashDelivery(() =>
				Promise.reject(new Error("github.com answered 404 Not Found")),
			),
		);
		const refusal = runtime.claudeShell();
		await expect(refusal).rejects.toThrow(
			/Claude Code on nas\.example\.com runs in DevHub's own bash/u,
		);
		await expect(refusal).rejects.toThrow(/could not get the bash 5\.3\.20/u);
		await expect(refusal).rejects.toThrow(/404 Not Found/u);
	});

	it("refuses when what came out will not run there", async () => {
		const runtime = bareHost(
			bashDelivery((p) => bashTarball(p, "ELF not for this machine\n")),
		);
		await expect(runtime.claudeShell()).rejects.toThrow(
			/--version did not answer/u,
		);
	});

	it("tries the delivery again after a failure", async () => {
		let broken = true;
		const runtime = bareHost(
			bashDelivery(async (p) => {
				if (broken) throw new Error("no route to host");
				return bashTarball(p);
			}),
		);
		await expect(runtime.claudeShell()).rejects.toThrow(/no route to host/u);
		broken = false;
		expect(await runtime.claudeShell()).toEqual({
			CLAUDE_CODE_SHELL: installed(),
		});
	});

	// A runtime with no bash delivery is DevHub's bug, and telling someone to
	// install bash about it would send them to the wrong place.
	it("calls a runtime built without a bash delivery a bug", async () => {
		await expect(bareHost(undefined).claudeShell()).rejects.toThrow(
			/without a bash delivery, which is a bug in DevHub/u,
		);
	});
});

/**
 * A runtime built without a tmux delivery is a bug in DevHub.
 *
 * `runtimeFor` is the only thing that builds one and it always passes a
 * delivery, so there is no state of the world in which this is missing. What
 * makes it worth a case of its own is what the alternative looked like: a
 * runtime that guessed `~/.devhub-server/tmux` would go on to fail somewhere
 * on the host and report it as "that host has no tmux", which sends whoever
 * reads it to the wrong machine entirely.
 */
describe("a runtime built without a tmux to deliver", () => {
	function undelivered(): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
		});
	}

	it("refuses to say which tmux it runs, and says whose bug that is", async () => {
		await expect(undelivered().tmuxProgram()).rejects.toThrow(
			/a bug in DevHub and not a fact about that host/u,
		);
	});
});
