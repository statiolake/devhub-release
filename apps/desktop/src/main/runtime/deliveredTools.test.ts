import { needs } from "../../model/needs.testKit.js";
import { lacksHostTools, lacksPlatform } from "./hostTools.testKit.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import {
	fakeRuntime,
	bin,
	control,
	FAKE_ENVIRONMENT,
	topLevelOf,
	withFakeSsh,
} from "./sshRuntime.testKit.js";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
	bundledHostTool,
	type HostTool,
	type ToolDelivery,
} from "./toolDelivery.js";
import { SshRuntime, type SshRuntimeOptions } from "./ssh.js";
import { FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import { deliveredDirectory } from "./machineHome.js";
import { HOST_TOOLS } from "../shell/appRoot.js";
import { devhubProduct } from "../product.js";
import { makeSocketDir, makeTempDir } from "../../model/temp.testKit.js";

withFakeSsh();

/**
 * The fake ssh runs its commands here, so the "host" is a scratch `$HOME`; the
 * tarball is a real one, unpacked by a real `tar`, and the binary in it is a
 * script that answers `-V`.
 */
let remoteHome: string;
/** Where a test builds its archives. */
let workshop: string;
/** The platforms a tarball was asked for. */
let asked: string[];

beforeEach(async () => {
	remoteHome = makeSocketDir();
	workshop = makeSocketDir();
	asked = [];
});
// The bundled-Node tests leave a whole Node distribution in
// `remoteHome` (221 MB, about 5,900 files, npm's mostly), written moments
// before. Removing it takes 0.2 s on an idle machine and took over 10 s
// (the default hook timeout) under the full suite, its disk busy with
// every other stage: the cleanup is bounded like the tests it follows.
afterEach(async () => {
	await rm(remoteHome, { recursive: true, force: true });
	await rm(workshop, { recursive: true, force: true });
}, 120_000);

/** A `.tar.gz` of the programs `files`, by their paths in its one directory, `top`. */
async function archive(
	top: string,
	files: Readonly<Record<string, string>>,
): Promise<Uint8Array> {
	const root = makeTempDir("archive-");
	for (const [path, text] of Object.entries(files)) {
		await mkdir(dirname(join(root, top, path)), { recursive: true });
		await writeFile(join(root, top, path), text, { mode: 0o755 });
	}
	const made = spawnSync("tar", ["czf", "-", "-C", root, top]);
	expect(made.status).toBe(0);
	return new Uint8Array(made.stdout);
}

function deliveryOf(
	tool: HostTool,
	version: string,
	topOf: (platform: string) => string,
	bytes: (platform: string) => Promise<Uint8Array>,
): ToolDelivery {
	return {
		tool,
		version,
		directory: deliveredDirectory(tool),
		tarball: async (platform) => {
			asked.push(platform);
			return {
				bytes: await bytes(platform),
				topLevelDirectory: topOf(platform),
				verifiedSha256: "0".repeat(64),
			};
		},
	};
}

/** Puts a program of the host's own on its PATH, ahead of this machine's. */
async function hostsOwn(name: string, script: string): Promise<void> {
	await mkdir(join(workshop, "host-bin"), { recursive: true });
	await writeFile(join(workshop, "host-bin", name), script, { mode: 0o755 });
}

const runtimeOn = (given: Partial<SshRuntimeOptions>): SshRuntime =>
	fakeRuntime({
		localEnvironment: {
			...FAKE_ENVIRONMENT,
			HOME: remoteHome,
			PATH: `${join(workshop, "host-bin")}:${process.env["PATH"] ?? ""}`,
		},
		...given,
	});

describe("the tmux DevHub installs on a host", () => {
	const tarballFor = (
		platform: string,
		version: string,
		binary = `#!/bin/sh\necho "tmux ${version}"\n`,
	) =>
		archive(topLevelOf("tmux", platform), {
			"bin/tmux": binary,
			"terminfo/x/xterm-256color": "e",
		});

	const delivery = (
		version: string,
		bytes: (platform: string) => Promise<Uint8Array>,
	) =>
		deliveryOf(
			"tmux",
			version,
			(platform) => topLevelOf("tmux", platform),
			bytes,
		);

	const runtimeWith = (tmux: ToolDelivery) => runtimeOn({ tmux });

	it("unpacks it into the host's own home and names it absolutely", async () => {
		const runtime = runtimeWith(
			delivery("3.7c", (platform) => tarballFor(platform, "3.7c")),
		);
		const program = await runtime.tmuxProgram();
		expect(program).toEqual({
			kind: "resolved",
			path: `${remoteHome}/.devhub-server/tmux/3.7c/bin/tmux`,
			environment: {
				TERMINFO: `${remoteHome}/.devhub-server/tmux/3.7c/terminfo`,
			},
		});
		const installed = await stat(
			`${remoteHome}/.devhub-server/tmux/3.7c/bin/tmux`,
		);
		expect(installed.mode & 0o111).toBeGreaterThan(0);
	});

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

	it("asks for no tarball when the version is already there and runs", async () => {
		const first = runtimeWith(delivery("3.7c", (p) => tarballFor(p, "3.7c")));
		await first.tmuxProgram();
		await first.tmuxProgram();
		expect(asked).toHaveLength(1);
		// A second DevHub, and a second connection.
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

describe("the rg DevHub installs for the Editor's search on a host", () => {
	const tarballFor = (version: string) =>
		archive(`ripgrep-${version}-x`, {
			rg: `#!/bin/sh\necho "ripgrep ${version}"\n`,
		});

	const delivery = (version: string, bytes: () => Promise<Uint8Array>) =>
		deliveryOf("rg", version, () => `ripgrep-${version}-x`, bytes);

	const runtimeWith = (rg: ToolDelivery | undefined) =>
		runtimeOn(rg === undefined ? {} : { rg });

	it("unpacks it into the host's own home, the binary at the top, named absolutely", async () => {
		await hostsOwn("rg", "#!/bin/sh\nexit 9\n");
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

describe("the Node DevHub installs for the extension host on a host", () => {
	// `docs/extensions.md`: every x64 glibc host is given the glibc-217 build.
	const glibcSuffix = process.arch === "x64" ? "-glibc-217" : "";

	const tarballFor = (
		version: string,
		binary = `#!/bin/sh\necho "v${version}"\n`,
	) => archive(`node-v${version}-x`, { "bin/node": binary });

	const delivery = (version: string, bytes: () => Promise<Uint8Array>) =>
		deliveryOf("node", version, () => `node-v${version}-x`, bytes);

	const runtimeWith = (node: ToolDelivery | undefined) =>
		runtimeOn(node === undefined ? {} : { node });

	it("unpacks it into the host's own home and names bin/node absolutely, adding nothing to its environment", async () => {
		await hostsOwn("node", "#!/bin/sh\nexit 9\n");
		await hostReporting("glibc 2.36", "ldd (GNU libc) 2.36\\n");
		const runtime = runtimeWith(
			delivery("24.22.3", () => tarballFor("24.22.3")),
		);
		expect(await runtime.nodeProgram()).toEqual({
			kind: "resolved",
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
	 * (`nodeBuild.test.ts` holds what each printed), ahead of this machine's own,
	 * which may be a Mac's or another architecture's.
	 */
	async function hostReporting(
		getconf: string | undefined,
		ldd: string,
	): Promise<void> {
		await hostsOwn(
			"uname",
			'#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) exec /usr/bin/uname "$@" ;; esac\n',
		);
		await hostsOwn(
			"getconf",
			getconf === undefined
				? "#!/bin/sh\necho 'getconf: GNU_LIBC_VERSION: unknown variable' >&2\nexit 1\n"
				: `#!/bin/sh\necho '${getconf}'\n`,
		);
		await hostsOwn("ldd", `#!/bin/sh\nprintf '${ldd}' >&2\nexit 1\n`);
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

/** The machine these run on has a bash of its own, and it is not the one given. */
describe("the bash DevHub installs for Claude Code on a host", () => {
	const bashTarball = (
		platform: string,
		binary = '#!/bin/sh\necho "GNU bash, version 5.3.20(1)-release"\n',
	) => archive(topLevelOf("bash", platform), { "bin/bash": binary });

	const bashDelivery = (bytes: (platform: string) => Promise<Uint8Array>) =>
		deliveryOf(
			"bash",
			"5.3.20",
			(platform) => topLevelOf("bash", platform),
			bytes,
		);

	const bareHost = (bash: ToolDelivery | undefined) =>
		runtimeOn({
			host: "nas.example.com",
			...(bash === undefined ? {} : { bash }),
		});

	const installed = () => `${remoteHome}/.devhub-server/bash/5.3.20/bin/bash`;

	it("unpacks it under ~/.devhub-server/bash/<version> and names it for that Agent", async () => {
		const runtime = bareHost(bashDelivery((p) => bashTarball(p)));
		expect(await runtime.claudeShell()).toEqual({
			CLAUDE_CODE_SHELL: installed(),
		});
		expect((await stat(installed())).mode & 0o111).toBeGreaterThan(0);
		await runtime.claudeShell();
		expect(asked).toHaveLength(1);
		// A second DevHub.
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

	it("calls a runtime built without a bash delivery a bug", async () => {
		await expect(bareHost(undefined).claudeShell()).rejects.toThrow(
			/without a bash delivery, which is a bug in DevHub/u,
		);
	});
});

describe("a runtime built without a tmux to deliver", () => {
	function undelivered(): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			ssh: { path: join(bin, "ssh"), version: FAKE_SSH_VERSION },
			localEnvironment: FAKE_ENVIRONMENT,
		});
	}

	it("refuses to say which tmux it runs, and says whose bug that is", async () => {
		await expect(undelivered().tmuxProgram()).rejects.toThrow(
			/a bug in DevHub and not a fact about that host/u,
		);
	});
});
