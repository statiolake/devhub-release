/**
 * The container toolchain against a `docker` that is a script.
 *
 * The script stands where Docker would, on the machine: `ps` and `inspect`
 * answer what each test wrote, `start` clears a stopped container, and `exec
 * -i [-u <user>] <id> /bin/sh -c <script>` runs the script here, with the
 * container's own `$HOME`. So everything DevHub composes, the docker argv and
 * the script in it, runs for real, on this machine and through the fake ssh
 * (`fakeSsh.fixture.ts`), with no daemon. What Docker itself says was checked against
 * a live Engine 29.9.3 and is written into the script's sentences.
 */

import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { containerAttachment } from "../../model/container.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, PortFailure } from "../terminal/ports.js";
import {
	ContainerToolchains,
	containerFilters,
	devContainerMetadata,
	dockerResultRefusal,
	withRemoteEnv,
	type ContainerMachine,
	type ContainerToolchain,
} from "./container.js";
import { LocalRuntime } from "./local.js";
import { SshRuntime } from "./ssh.js";
import { testChannel } from "./ports.testKit.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import type { HostTool, ToolDelivery } from "./toolDelivery.js";
import {
	fakeContainers,
	fakeDockerScript,
	type FakeContainer,
} from "./fakeDocker.fixture.js";

const ID = "a".repeat(64);
const REBUILT = "b".repeat(64);
const OTHER = "c".repeat(64);

let bin: string;
let sockets: string;

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-fake-docker-bin-"));
	sockets = makeSocketDir("cssh");
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	await chmod(join(bin, "ssh"), 0o700);
});
afterAll(async () => {
	await rm(bin, { recursive: true, force: true });
	await rm(sockets, { recursive: true, force: true });
});

const NO_DELIVERY = (tool: HostTool): ToolDelivery => ({
	tool,
	version: "0",
	directory: `.devhub-server/${tool}`,
	tarball: () => Promise.reject(new Error(`no ${tool} is delivered here`)),
});

const MACHINES: readonly {
	readonly name: string;
	readonly make: () => ContainerMachine;
}[] = [
	{ name: "this machine", make: () => new LocalRuntime() },
	{
		name: "a host, through the fake ssh",
		make: () =>
			new SshRuntime({
				host: "build-box.example.com",
				controlDirectory: join(sockets, "c"),
				sshPath: join(bin, "ssh"),
				sshVersion: FAKE_SSH_VERSION,
				localEnvironment: { ...process.env, SHELL: "/bin/sh" },
			}),
	},
];

function run(
	toolchain: ContainerToolchain,
	argv: readonly string[],
	extra: { cwd?: string; stdin?: Uint8Array } = {},
) {
	return toolchain.exec({
		argv,
		cwd: extra.cwd,
		stdin: extra.stdin,
		deadline: OperationDeadline.in(10_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 64 * 1024,
			stderrBytes: 8 * 1024,
			overflow: { kind: "truncate" },
		},
	});
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);
}

for (const machineCase of MACHINES) {
	describe(`a container toolchain on ${machineCase.name}`, () => {
		let state: string;
		let docker: string;
		let machine: ContainerMachine;
		let toolchains: ContainerToolchains;

		beforeEach(async () => {
			state = await mkdtemp(join(tmpdir(), "devhub-fake-docker-"));
			docker = join(state, "docker");
			await writeFile(docker, fakeDockerScript(state), { mode: 0o755 });
			await chmod(docker, 0o755);
			machine = machineCase.make();
			toolchains = new ContainerToolchains({
				delivery: NO_DELIVERY,
				docker,
			});
		});
		afterEach(async () => {
			await rm(state, { recursive: true, force: true });
		});

		async function containers(
			listed: readonly FakeContainer[],
			all: readonly FakeContainer[] = listed,
		): Promise<void> {
			await fakeContainers(state, listed, all);
		}

		async function log(): Promise<string> {
			return readFile(join(state, "log"), "utf8");
		}

		function open(
			ref: ContainerRef = { by: "name", name: "api" },
			user?: string,
		) {
			return toolchains.toolchainFor({
				machine,
				folder: "/src/api",
				attachment: containerAttachment({
					ref,
					...(user === undefined ? {} : { user }),
				}),
			});
		}

		it("runs a command in the container by its id, found by its name", async () => {
			await containers([{ id: ID, name: "api" }]);
			const toolchain = await open();
			expect(toolchain.id).toBe(`container:${ID}@${machine.id}`);
			const result = await run(toolchain, ["/bin/sh", "-c", 'echo "$HOME"']);
			expect(result.code).toBe(0);
			expect(result.stdout.toString("utf8").trim()).toBe(join(state, "home"));
			expect(await toolchain.home()).toBe(join(state, "home"));
			const asked = await log();
			expect(asked).toContain("ps --all --no-trunc --filter name=^/api$");
			expect(asked).toContain(`exec -i ${ID} /bin/sh -c`);
			expect(toolchain.started).toBe(false);
		});

		it("carries a non-zero exit and the program's stderr as an answer", async () => {
			await containers([{ id: ID, name: "api" }]);
			const result = await run(await open(), [
				"/bin/sh",
				"-c",
				"echo said >&2; exit 1",
			]);
			expect(result.code).toBe(1);
			expect(result.stderr.toString("utf8")).toBe("said\n");
		});

		it("says a missing program is unavailable", async () => {
			await containers([{ id: ID, name: "api" }]);
			const failure = await failureOf(
				run(await open(), ["devhub-no-such-program"]),
			);
			expect(failure).toBeInstanceOf(PortFailure);
			expect((failure as PortFailure).code).toBe("unavailable");
			expect(String(failure)).toContain("devhub-no-such-program");
		});

		it("runs as the attachment's user, else the dev container's", async () => {
			await containers([
				{
					id: ID,
					name: "api",
					labels: {
						"devcontainer.metadata": JSON.stringify([
							{ remoteUser: "root", remoteEnv: { GREETING: "a" } },
							{
								remoteUser: "vscode",
								remoteEnv: { GREETING: "hello ${containerEnv:HOME}" },
							},
						]),
					},
				},
			]);
			const fromMetadata = await open();
			expect(fromMetadata.user).toBe("vscode");
			await run(fromMetadata, ["/bin/sh", "-c", "true"]);
			expect((await readFile(join(state, "exec-user"), "utf8")).trim()).toBe(
				"vscode",
			);
			expect((await fromMetadata.environment())["GREETING"]).toBe(
				`hello ${join(state, "home")}`,
			);
			const said = await run(fromMetadata, [
				"/bin/sh",
				"-c",
				'echo "$GREETING"',
			]);
			expect(said.stdout.toString("utf8").trim()).toBe(
				`hello ${join(state, "home")}`,
			);

			const named = await open({ by: "name", name: "api" }, "builder");
			await run(named, ["/bin/sh", "-c", "true"]);
			expect((await readFile(join(state, "exec-user"), "utf8")).trim()).toBe(
				"builder",
			);
		});

		it("streams both ways, and closing the source is EOF in the container", async () => {
			await containers([{ id: ID, name: "api" }]);
			const toolchain = await open();
			const { near, far } = testChannel();
			const running = toolchain.spawnStream({
				argv: ["/bin/sh", "-c", "cat; echo eof"],
				cancel: new CancellationToken(),
				source: far,
			});
			near.postMessage(new TextEncoder().encode("ping\n"));
			near.postMessage(new TextEncoder().encode("pong\n"));
			near.close();
			let out = "";
			for await (const chunk of running.stdout) out += chunk.toString("utf8");
			expect(out).toBe("ping\npong\neof\n");
			expect((await running.ended).code).toBe(0);
			expect(await log()).toContain(`exec -i ${ID} /bin/sh -c`);
		});

		it("says a missing program in a stream is unavailable", async () => {
			await containers([{ id: ID, name: "api" }]);
			const running = (await open()).spawnStream({
				argv: ["devhub-no-such-program"],
				cancel: new CancellationToken(),
			});
			for await (const _ of running.stdout) {
				// nothing
			}
			const failure = await failureOf(running.ended);
			expect(failure).toBeInstanceOf(PortFailure);
			expect((failure as PortFailure).code).toBe("unavailable");
		});

		it("maps paths through its bind mounts, their sources made canonical", async () => {
			const real = join(state, "real");
			await mkdir(join(real, "src"), { recursive: true });
			await symlink(real, join(state, "link"));
			await containers([
				{
					id: ID,
					name: "api",
					mounts: [
						{ Type: "bind", Source: join(state, "link"), Destination: "/work" },
						{
							Type: "volume",
							Source: "/var/lib/docker/v",
							Destination: "/cache",
						},
					],
				},
			]);
			const toolchain = await open();
			const canonical = await realpath(real);
			expect(toolchain.paths.toToolchain(join(canonical, "src", "a.rs"))).toBe(
				"/work/src/a.rs",
			);
			expect(toolchain.paths.toMachine("/work/src/a.rs")).toBe(
				join(canonical, "src", "a.rs"),
			);
			expect(toolchain.paths.toMachine("/cache/x")).toBeUndefined();
		});

		it("starts a stopped container, and says it did", async () => {
			await containers([{ id: ID, name: "api", stopped: true }]);
			const toolchain = await open();
			expect(toolchain.started).toBe(true);
			expect(await log()).toContain(`start ${ID}`);
			expect((await run(toolchain, ["/bin/sh", "-c", "true"])).code).toBe(0);
		});

		it("refuses two matches, naming both", async () => {
			await containers([
				{ id: ID, name: "web-1" },
				{ id: OTHER, name: "web-2" },
			]);
			const failure = await failureOf(
				open({ by: "compose", project: "shop", service: "web" }),
			);
			expect(failure).toBeInstanceOf(PortFailure);
			expect(String(failure)).toContain("web-1");
			expect(String(failure)).toContain("web-2");
			expect(await log()).toContain(
				"--filter label=com.docker.compose.project=shop --filter label=com.docker.compose.service=web",
			);
		});

		it("says a ref that names nothing is gone", async () => {
			await containers([]);
			const failure = await failureOf(open());
			expect(failure).toBeInstanceOf(PortFailure);
			expect(String(failure)).toMatch(/gone/u);
		});

		it("says Docker's own words, and the machine, when the daemon is down", async () => {
			await writeFile(join(state, "down"), "");
			const failure = await failureOf(open());
			expect(failure).toBeInstanceOf(PortFailure);
			expect((failure as PortFailure).code).toBe("unavailable");
			expect(String(failure)).toContain("failed to connect to the docker API");
			expect(String(failure)).toContain(machine.names.host ?? "this machine");
		});

		it("refuses everything on a rebuilt container's old id, the call that noticed included", async () => {
			await containers([{ id: ID, name: "api" }]);
			const old = await open();
			await containers(
				[{ id: REBUILT, name: "api" }],
				[
					{ id: ID, name: "api" },
					{ id: REBUILT, name: "api" },
				],
			);
			// A wake: the next command asks which container this is first.
			old.resumed();
			const noticed = await failureOf(run(old, ["/bin/sh", "-c", "true"]));
			expect(noticed).toBeInstanceOf(PortFailure);
			expect(String(noticed)).toMatch(/new container/u);
			expect(old.superseded).toBe(true);
			expect(await failureOf(old.home())).toBeInstanceOf(PortFailure);

			const renewed = await open();
			expect(renewed).not.toBe(old);
			expect(renewed.id).toBe(`container:${REBUILT}@${machine.id}`);
			expect((await run(renewed, ["/bin/sh", "-c", "true"])).code).toBe(0);
		});

		it("asks again after the container went from under a command", async () => {
			await containers([{ id: ID, name: "api" }]);
			const toolchain = await open();
			await writeFile(join(state, `stopped-${ID}`), "");
			const stopped = await failureOf(
				run(toolchain, ["/bin/sh", "-c", "true"]),
			);
			expect(String(stopped)).toMatch(/has stopped/u);
			// Still this container: a command refuses until something reconnects,
			// and says the same, whichever of Docker's answers said it.
			const still = String(
				await failureOf(run(toolchain, ["/bin/sh", "-c", "true"])),
			);
			expect(still).toMatch(
				/has stopped \(exited\); start it \(docker start api\)/u,
			);
			// Opening it again is a reconnect, which starts it.
			expect(await open()).toBe(toolchain);
			expect((await run(toolchain, ["/bin/sh", "-c", "true"])).code).toBe(0);
		});

		it("reads as connected while its container runs commands, and why not otherwise", async () => {
			await containers([{ id: ID, name: "api" }]);
			const toolchain = await open();
			const nothing = () => run(toolchain, ["/bin/sh", "-c", "true"]);
			const reads = () => toolchain.reading().connected;
			await nothing();
			expect(reads()).toBe(true);
			await writeFile(join(state, `stopped-${ID}`), "");
			await failureOf(nothing());
			expect(reads()).toBe(false);
			expect(toolchain.reading().lastFailure).toContain("is not running");
			await failureOf(nothing());
			expect(reads()).toBe(false);
			await open();
			expect(reads()).toBe(true);
			// Docker itself: nothing is asked again first, the next command tries.
			await writeFile(join(state, "down"), "");
			await failureOf(nothing());
			expect(reads()).toBe(false);
			await rm(join(state, "down"));
			await nothing();
			expect(reads()).toBe(true);
			await containers([{ id: REBUILT, name: "api" }]);
			toolchain.resumed();
			// As its machine: not until it has answered after the wake.
			expect(reads()).toBe(false);
			await failureOf(nothing());
			expect(reads()).toBe(false);
		});

		it("starts a stopped container for whoever opens it, while a command asks which it is", async () => {
			await containers([{ id: ID, name: "api" }]);
			const toolchain = await open();
			await writeFile(join(state, `stopped-${ID}`), "");
			toolchain.resumed();
			// A poll's command comes first after the wake, then the person.
			const command = failureOf(run(toolchain, ["/bin/sh", "-c", "true"]));
			expect(await open()).toBe(toolchain);
			expect(String(await command)).toMatch(/exited/u);
			expect(await log()).toContain(`start ${ID}`);
			expect((await run(toolchain, ["/bin/sh", "-c", "true"])).code).toBe(0);
		});

		it("delivers DevHub's rg into the container's own home", async () => {
			await containers([{ id: ID, name: "api" }]);
			const workshop = join(state, "workshop");
			const top = "ripgrep-15.2.0-x";
			await mkdir(join(workshop, top), { recursive: true });
			await writeFile(
				join(workshop, top, "rg"),
				'#!/bin/sh\necho "ripgrep 15.2.0"\n',
				{ mode: 0o755 },
			);
			await chmod(join(workshop, top, "rg"), 0o755);
			const archive = join(workshop, "rg.tar.gz");
			expect(
				spawnSync("tar", ["czf", archive, "-C", workshop, top]).status,
			).toBe(0);
			const bytes = new Uint8Array(await readFile(archive));
			const delivering = new ContainerToolchains({
				docker,
				delivery: (tool) =>
					tool === "rg"
						? {
								tool,
								version: "15.2.0",
								directory: ".devhub-server/rg",
								tarball: () =>
									Promise.resolve({
										bytes,
										topLevelDirectory: top,
										verifiedSha256: "0".repeat(64),
									}),
							}
						: NO_DELIVERY(tool),
			});
			const toolchain = await delivering.toolchainFor({
				machine,
				folder: "/src/api",
				attachment: containerAttachment({ ref: { by: "name", name: "api" } }),
			});
			expect(await toolchain.rgProgram()).toEqual({
				kind: "resolved",
				path: join(state, "home", ".devhub-server/rg/15.2.0/rg"),
			});
		});
	});
}

describe("reading what docker says", () => {
	it("tells Docker's refusals from a program's own failure", () => {
		const said = (stderr: string, code = 1, stdout = "") =>
			dockerResultRefusal({
				code,
				stdout: Buffer.from(stdout),
				stderr: Buffer.from(stderr),
			})?.kind;
		expect(said("Error response from daemon: No such container: x")).toBe(
			"gone",
		);
		expect(
			said("Error response from daemon: container abc is not running"),
		).toBe("stopped");
		expect(
			said(
				"Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
			),
		).toBe("daemon");
		expect(said("failed to connect to the docker API at unix:///x")).toBe(
			"daemon",
		);
		expect(said("make: *** [all] Error 1")).toBeUndefined();
		// The program wrote something: it ran.
		expect(
			said("Error response from daemon: No such container: x", 1, "out"),
		).toBeUndefined();
		expect(said("Error response from daemon: No such container", 0)).toBe(
			undefined,
		);
	});

	it("filters by name, Compose's labels or the dev container's", () => {
		expect(containerFilters({ by: "name", name: "api" }, "/f")).toEqual([
			"--filter",
			"name=^/api$",
		]);
		// `a.b` is not `axb`.
		expect(containerFilters({ by: "name", name: "a.b" }, "/f")).toEqual([
			"--filter",
			"name=^/a\\.b$",
		]);
		expect(
			containerFilters(
				{
					by: "devcontainer",
					configFile: "/f/.devcontainer/devcontainer.json",
				},
				"/f",
			),
		).toEqual([
			"--filter",
			"label=devcontainer.local_folder=/f",
			"--filter",
			"label=devcontainer.config_file=/f/.devcontainer/devcontainer.json",
		]);
	});

	it("reads a dev container's user and remoteEnv from its label, later entries winning", () => {
		expect(devContainerMetadata({})).toBeUndefined();
		expect(
			devContainerMetadata({
				"devcontainer.metadata": JSON.stringify([
					{ containerUser: "node", remoteEnv: { A: "1", B: "2" } },
					{ remoteEnv: { B: null } },
				]),
			}),
		).toEqual({ containerUser: "node", remoteEnv: { A: "1", B: null } });
		expect(() =>
			devContainerMetadata({ "devcontainer.metadata": "{" }),
		).toThrow(/not JSON/u);
		expect(
			withRemoteEnv(
				{ PATH: "/bin", GONE: "x" },
				{
					PATH: "/opt/bin:${containerEnv:PATH}",
					GONE: null,
					D: "${containerEnv:NOPE:fallback}",
				},
			),
		).toEqual({ PATH: "/opt/bin:/bin", D: "fallback" });
	});
});
