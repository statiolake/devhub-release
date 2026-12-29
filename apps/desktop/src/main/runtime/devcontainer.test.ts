/**
 * `Reopen in Container` and `shutdownAction`, against a `docker` and a
 * `devcontainer` that are scripts on this machine: a container found, one
 * started, one built after the question (and not built without it), the log
 * written, a failed build naming its log, a linked worktree's mounts, and
 * which containers a close stops.
 */

import { git } from "../../model/git.testKit.js";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { containerAttachment } from "../../model/container.js";
import { containerBuildLogPath } from "./buildLog.js";
import { DockerOnMachine } from "./container.js";
import {
	applyShutdownAction,
	devContainerConfigsIn,
	parseUpOutcome,
	reachOf,
	reopenInContainer,
	shutdownActionOf,
	type ReopenRequest,
} from "./devcontainer.js";
import { LocalRuntime } from "./local.js";
import { containerCommonDir } from "./worktreeMount.js";
import { reasonOf } from "../../model/failure.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

const A = "a".repeat(64);
const B = "b".repeat(64);

/** `ps` answers `psall`; `inspect` a file per id; the rest is logged. */
const DOCKER = (state: string) => `#!/bin/sh
state='${state}'
printf 'docker %s\\n' "$*" >> "$state/log"
command="$1"; shift
case "$command" in
  ps) cat "$state/psall" 2>/dev/null; exit 0;;
  inspect)
    shift 2
    printf '['; cat "$state/inspect-$1.json"; printf ']'; exit 0;;
  start|stop|compose) exit 0;;
esac
exit 2
`;

/** `up` makes the container in `built`, says so on stderr, answers on stdout. */
const DEVCONTAINER = (state: string) => `#!/bin/sh
state='${state}'
printf 'devcontainer %s\\n' "$*" >> "$state/log"
case "$1" in
  up)
    echo 'Step 1/3: pulling the image' >&2
    if [ -f "$state/fail" ]; then
      echo '{"outcome":"error","message":"boom","description":"The image could not be pulled."}'
      exit 1
    fi
    id=$(cat "$state/built-id")
    printf '{"ID":"%s","Names":"built"}\\n' "$id" > "$state/psall"
    cp "$state/built.json" "$state/inspect-$id.json"
    printf '{"outcome":"success","containerId":"%s","remoteUser":"node"}\\n' "$id"
    exit 0;;
  read-configuration)
    echo '{"configuration":{},"workspace":{"workspaceFolder":"/workspaces/x"}}'
    exit 0;;
esac
exit 2
`;

let state: string;
let folder: string;
let configFile: string;
let docker: DockerOnMachine;
let cli: string;
const machine = new LocalRuntime();

beforeEach(async () => {
	state = realpathSync(await mkdtemp(join(tmpdir(), "devhub-devcontainer-")));
	folder = join(state, "app");
	configFile = join(folder, ".devcontainer", "devcontainer.json");
	await mkdir(join(folder, ".devcontainer"), { recursive: true });
	await writeFile(configFile, '{ "image": "debian" }\n');
	await writeFile(join(state, "docker"), DOCKER(state), { mode: 0o755 });
	cli = join(state, "devcontainer");
	await writeFile(cli, DEVCONTAINER(state), { mode: 0o755 });
	docker = new DockerOnMachine(machine, join(state, "docker"));
});
afterEach(async () => {
	await rm(state, { recursive: true, force: true });
});

function inspected(
	id: string,
	options: {
		readonly running?: boolean;
		readonly labels?: Record<string, string>;
	} = {},
) {
	return JSON.stringify({
		Id: id,
		Name: "/eager_turing",
		State: {
			Status: options.running === false ? "exited" : "running",
			Running: options.running !== false,
			Paused: false,
		},
		Config: {
			User: "",
			Labels: {
				"devcontainer.local_folder": folder,
				"devcontainer.config_file": configFile,
				...options.labels,
			},
		},
		Mounts: [{ Type: "bind", Source: folder, Destination: "/workspaces/app" }],
	});
}

async function existing(id: string, running = true): Promise<void> {
	await writeFile(
		join(state, "psall"),
		`${JSON.stringify({ ID: id, Names: "eager_turing" })}\n`,
	);
	await writeFile(
		join(state, `inspect-${id}.json`),
		inspected(id, { running }),
	);
}

async function log(): Promise<string> {
	return readFile(join(state, "log"), "utf8").catch(() => "");
}

function request(over: Partial<ReopenRequest> = {}): ReopenRequest & {
	readonly asked: string[];
} {
	const asked: string[] = [];
	return {
		machine,
		docker,
		folder,
		configFile,
		logPath: join(state, "logs", "build.log"),
		current: undefined,
		cli,
		confirmBuild: (build) => {
			asked.push(build.command);
			return Promise.resolve(true);
		},
		asked,
		...over,
	};
}

describe("finding a folder's definitions", () => {
	it("lists the default names first, then .devcontainer/<name>/ by name", async () => {
		await writeFile(join(folder, ".devcontainer.json"), "{}");
		for (const name of ["web", "api"]) {
			await mkdir(join(folder, ".devcontainer", name));
			await writeFile(
				join(folder, ".devcontainer", name, "devcontainer.json"),
				"{}",
			);
		}
		await mkdir(join(folder, ".devcontainer", "empty"));
		expect(await devContainerConfigsIn(machine, folder)).toEqual([
			configFile,
			join(folder, ".devcontainer.json"),
			join(folder, ".devcontainer", "api", "devcontainer.json"),
			join(folder, ".devcontainer", "web", "devcontainer.json"),
		]);
		expect(await devContainerConfigsIn(machine, join(state, "none"))).toEqual(
			[],
		);
	});
});

describe("what a definition runs and reaches on the machine", () => {
	const command = (...values: string[]) =>
		values.map((value) => ({ what: "command", value }));
	it.each([
		["{}", []],
		['{"initializeCommand": "  "}', []],
		['{"initializeCommand": "a && b"}', command("a && b")],
		['{"initializeCommand": ["a", "b c", ""]}', command("a 'b c' ''")],
		['{"initializeCommand": {"x": "a", "y": ["b"]}}', command("a", "b")],
		// A character that is not seen is spelled out.
		['{"initializeCommand": "a\\n\\u202eb"}', command("a\\u{a}\\u{202e}b")],
		// A shape the format does not have is told as it is written.
		['{"initializeCommand": {"x": 1}}', command("1")],
	])("%s", (definition, reaches) => {
		expect(reachOf(definition)).toEqual({ kind: "read", reaches });
	});

	it("tells every folder, privilege and argument it names", () => {
		expect(
			reachOf(
				JSON.stringify({
					workspaceMount: "source=/home/user,target=/w,type=bind",
					mounts: [
						"source=${localEnv:HOME}/keys,target=/keys,type=bind",
						{ type: "volume", source: "cache", target: "/cache" },
					],
					build: {
						dockerfile: "../Dockerfile",
						context: "../..",
						options: ["--network=host"],
					},
					privileged: true,
					capAdd: ["SYS_ADMIN"],
					securityOpt: ["seccomp=unconfined"],
					hostRequirements: { cpus: 2, gpu: true },
					runArgs: ["-v", "/:/host"],
					appPort: 3000,
					dockerComposeFile: ["compose.yaml"],
					features: { "example.com/features/docker:1": {} },
				}),
			),
		).toEqual({
			kind: "read",
			reaches: [
				{ what: "mount", value: "source=/home/user,target=/w,type=bind" },
				{
					what: "mount",
					value: "source=${localEnv:HOME}/keys,target=/keys,type=bind",
				},
				{
					what: "mount",
					value: '{"type":"volume","source":"cache","target":"/cache"}',
				},
				{ what: "context", value: "../.." },
				{ what: "context", value: "../Dockerfile" },
				{ what: "privilege", value: "privileged" },
				{ what: "privilege", value: "capAdd SYS_ADMIN" },
				{ what: "privilege", value: "securityOpt seccomp=unconfined" },
				{ what: "privilege", value: "GPU" },
				{ what: "argument", value: "-v" },
				{ what: "argument", value: "/:/host" },
				{ what: "argument", value: "--network=host" },
				{ what: "port", value: "3000" },
				{ what: "variable", value: "HOME" },
				{ what: "compose", value: "compose.yaml" },
				{ what: "feature", value: "example.com/features/docker:1" },
			],
		});
	});

	it("says it cannot read one with a mistake, which the CLI reads past", () => {
		expect(reachOf('{"image": "x" "initializeCommand": "a"}')).toEqual({
			kind: "unread",
		});
	});
});

describe("Reopen in Container", () => {
	it("attaches a running one by its definition, never building or claiming it", async () => {
		await existing(A);
		const asking = request();
		expect(await reopenInContainer(asking)).toEqual({
			kind: "attach",
			ref: { by: "devcontainer", configFile },
			startedId: undefined,
			how: "found",
		});
		expect(asking.asked).toEqual([]);
		const said = await log();
		expect(said).toContain(
			`--filter label=devcontainer.local_folder=${folder} --filter label=devcontainer.config_file=${configFile}`,
		);
		expect(said).not.toContain("devcontainer up");
		expect(said).not.toContain("docker start");
	});

	it("starts a stopped one and remembers that DevHub did", async () => {
		await existing(A, false);
		const outcome = await reopenInContainer(request());
		expect(outcome).toMatchObject({ how: "started", startedId: A });
		expect(await log()).toContain(`docker start ${A}`);
	});

	it("keeps the id DevHub started before while it is the same container", async () => {
		await existing(A);
		const current = (startedId: string) =>
			containerAttachment({
				ref: { by: "devcontainer", configFile },
				startedId,
			});
		expect(
			await reopenInContainer(request({ current: current(A) })),
		).toMatchObject({ how: "found", startedId: A });
		expect(
			await reopenInContainer(request({ current: current(B) })),
		).toMatchObject({ how: "found", startedId: undefined });
	});

	it("builds only after the question, and writes the log", async () => {
		await writeFile(join(state, "built-id"), B);
		await writeFile(join(state, "built.json"), inspected(B));
		const declined = await reopenInContainer(
			request({ confirmBuild: () => Promise.resolve(false) }),
		);
		expect(declined).toEqual({ kind: "declined" });
		expect(await log()).not.toContain("devcontainer up");

		const building: boolean[] = [];
		const asking = request({ onBuild: (now) => building.push(now) });
		expect(await reopenInContainer(asking)).toEqual({
			kind: "attach",
			ref: { by: "devcontainer", configFile },
			startedId: B,
			how: "built",
		});
		expect(asking.asked).toEqual([
			`devcontainer up --workspace-folder ${folder} --config ${configFile}`,
		]);
		expect(building).toEqual([true, false]);
		expect(await log()).toContain(
			`devcontainer up --workspace-folder ${folder} --config ${configFile} --docker-path ${join(state, "docker")}`,
		);
		const written = await readFile(asking.logPath, "utf8");
		expect(written).toMatch(/^\$ .*devcontainer up --workspace-folder/u);
		expect(written).toContain("Step 1/3: pulling the image");
		expect(written).toContain(`"containerId":"${B}"`);
		expect(written).toMatch(/# ended with exit code 0\n$/u);
	});

	it("tells what the definition runs on the machine, and asks again when that changes meanwhile", async () => {
		const definition = (command: string) =>
			`// ours\n{ "initializeCommand": ${JSON.stringify(command)}, }\n`;
		await writeFile(configFile, definition("./one.sh"));
		const told: unknown[] = [];
		expect(
			await reopenInContainer(
				request({
					confirmBuild: async ({ onMachine, changed }) => {
						told.push([changed, onMachine]);
						if (changed) return false;
						await writeFile(configFile, definition("./two.sh"));
						return true;
					},
				}),
			),
		).toEqual({ kind: "declined" });
		const reach = (value: string) => ({
			kind: "read",
			reaches: [{ what: "command", value }],
		});
		expect(told).toEqual([
			[false, reach("./one.sh")],
			[true, reach("./two.sh")],
		]);
		expect(await log()).not.toContain("devcontainer up");
	});

	it.each([
		["the Dockerfile", ".devcontainer/Dockerfile"],
		["a script the Dockerfile copies", "tools/install.sh"],
		["the script a command runs", "scripts/prepare it.sh"],
		["a script that one runs", "scripts/lib/common.sh"],
		["a Compose file", "compose.yaml"],
		["what the Compose file extends", "deploy/base.yaml"],
		["Compose's own variables", ".env"],
		["a feature of the folder's", ".devcontainer/mine/install.sh"],
	])("asks again when %s changed by the build", async (_what, changing) => {
		const files: Record<string, string> = {
			".devcontainer/devcontainer.json": `{
				// what is drawn in
				"build": { "dockerfile": "Dockerfile", "context": ".." },
				"initializeCommand": "'\${localWorkspaceFolder}/scripts/prepare it.sh' --all",
				"postCreateCommand": ["bash", "scripts/prepare it.sh"],
				"dockerComposeFile": ["../compose.yaml"],
				"features": { "./mine": {} }
			}`,
			".devcontainer/Dockerfile": "FROM debian\nCOPY tools/install.sh /tmp/\n",
			".devcontainer/mine/install.sh": "echo mine\n",
			"tools/install.sh": "echo tools\n",
			"scripts/prepare it.sh": ". scripts/lib/common.sh\n",
			"scripts/lib/common.sh": "echo common\n",
			"compose.yaml":
				"services:\n  app:\n    extends: {file: deploy/base.yaml}\n",
			"deploy/base.yaml": "services: {}\n",
			".env": "TAG=1\n",
			"unrelated.txt": "x\n",
		};
		for (const [path, text] of Object.entries(files)) {
			await mkdir(dirname(join(folder, path)), { recursive: true });
			await writeFile(join(folder, path), text);
		}
		await writeFile(join(state, "built-id"), B);
		await writeFile(join(state, "built.json"), inspected(B));
		const asked: boolean[] = [];
		const outcome = await reopenInContainer(
			request({
				confirmBuild: async ({ changed }) => {
					asked.push(changed);
					await writeFile(join(folder, "unrelated.txt"), "y\n");
					if (!changed) await writeFile(join(folder, changing), "echo no\n");
					return true;
				},
			}),
		);
		expect(asked).toEqual([false, true]);
		expect(outcome).toMatchObject({ how: "built" });
	});

	it("names a file too large for its content to be held to", async () => {
		await writeFile(
			join(folder, ".devcontainer", "image.tar"),
			Buffer.alloc(2 * 1024 * 1024),
		);
		const unread: (readonly string[])[] = [];
		await reopenInContainer(
			request({
				confirmBuild: (build) => {
					unread.push(build.unread);
					return Promise.resolve(false);
				},
			}),
		);
		expect(unread).toEqual([[join(folder, ".devcontainer", "image.tar")]]);
	});

	it("names the log when a build fails", async () => {
		await writeFile(join(state, "fail"), "");
		const asking = request();
		await expect(reopenInContainer(asking)).rejects.toThrow(
			`The image could not be pulled. Its build log: ${asking.logPath}`,
		);
		expect(await readFile(asking.logPath, "utf8")).toMatch(
			/# ended with exit code 1\n$/u,
		);
	});

	it("refuses a build whose container its labels do not name", async () => {
		await writeFile(join(state, "built-id"), B);
		await writeFile(join(state, "built.json"), inspected(B));
		// The CLI answers B; the labels go on naming A (as when it adopted an
		// older container by its folder label alone).
		const asking = request({
			confirmBuild: async () => {
				await writeFile(join(state, "built-id"), A);
				await writeFile(join(state, "built.json"), inspected(A));
				return true;
			},
			cli: join(state, "devcontainer-b"),
		});
		await writeFile(
			join(state, "devcontainer-b"),
			DEVCONTAINER(state).replace(
				`printf '{"outcome":"success","containerId":"%s","remoteUser":"node"}\\n' "$id"`,
				`printf '{"outcome":"success","containerId":"${B}"}\\n'`,
			),
			{ mode: 0o755 },
		);
		await expect(reopenInContainer(asking)).rejects.toThrow(
			/devcontainer up answered the container bbbbbbbbbbbb, but .* name eager_turing \(aaaaaaaaaaaa\)/u,
		);
	});

	it("says how to get the CLI when the machine has none, before asking", async () => {
		const asking = request({ cli: "devhub-no-such-devcontainer" });
		await expect(reopenInContainer(asking)).rejects.toThrow(
			/npm install -g @devcontainers\/cli/u,
		);
		expect(asking.asked).toEqual([]);
	});

	it("says it when git refuses a folder, rather than taking it for no repository", async () => {
		const broken = join(state, "broken");
		await mkdir(join(broken, ".devcontainer"), { recursive: true });
		await mkdir(join(broken, ".git"));
		git(broken, "init", "-q");
		await writeFile(join(broken, ".git", "config"), "[core\n");
		const config = join(broken, ".devcontainer", "devcontainer.json");
		await writeFile(config, '{ "image": "debian" }\n');
		await writeFile(join(state, "built-id"), B);
		await writeFile(
			join(state, "built.json"),
			inspected(B).replaceAll(folder, broken).replaceAll(configFile, config),
		);
		const asking = request({ folder: broken, configFile: config });
		await reopenInContainer(asking);
		expect(await readFile(asking.logPath, "utf8")).toContain(
			`git could not say whether ${broken} is a git worktree`,
		);
	});

	it("mounts a linked worktree's repository, writing its .git file once", async () => {
		const main = join(state, "repo");
		await mkdir(main);

		git(main, "init", "-q");
		git(main, "commit", "-q", "--allow-empty", "-m", "first");
		const worktree = join(state, "repo_2");
		git(main, "worktree", "add", "-q", worktree);
		await mkdir(join(worktree, ".devcontainer"));
		const config = join(worktree, ".devcontainer", "devcontainer.json");
		await writeFile(config, '{ "image": "debian", // a comment\n }\n');
		await writeFile(join(state, "built-id"), B);
		await writeFile(
			join(state, "built.json"),
			inspected(B).replaceAll(folder, worktree).replaceAll(configFile, config),
		);
		const asking = request({ folder: worktree, configFile: config });
		expect(await reopenInContainer(asking)).toMatchObject({ how: "built" });
		const record = join(main, ".git", "worktrees", "repo_2");
		const fixed = containerCommonDir(join(main, ".git"));
		expect(
			await readFile(join(record, "devhub-container-gitdir"), "utf8"),
		).toBe(`gitdir: ${fixed}/worktrees/repo_2\n`);
		const override = JSON.parse(
			await readFile(join(record, "devhub-devcontainer.json"), "utf8"),
		) as Record<string, unknown>;
		expect(override["workspaceFolder"]).toBe("/workspaces/repo");
		const said = await log();
		expect(said).toContain(
			`--override-config ${record}/devhub-devcontainer.json`,
		);
		expect(said).toContain(
			`--mount type=bind,source=${join(main, ".git")},target=${fixed}`,
		);
		expect(said).toContain(
			`--mount type=bind,source=${record}/devhub-container-gitdir,target=/workspaces/repo/.git,readonly`,
		);
	});
});

describe("shutdownAction", () => {
	const labels = (metadata: unknown, compose = false) => ({
		labels: {
			"devcontainer.metadata": JSON.stringify(metadata),
			...(compose ? { "com.docker.compose.project": "stack" } : {}),
		},
		name: "c",
	});

	it("reads the definition's, the last entry winning, with the spec's defaults", () => {
		expect(shutdownActionOf(labels([{ id: "feature" }]))).toBe("stopContainer");
		expect(shutdownActionOf(labels([{}], true))).toBe("stopCompose");
		expect(
			shutdownActionOf(
				labels([
					{ shutdownAction: "stopContainer" },
					{ shutdownAction: "none" },
				]),
			),
		).toBe("none");
		expect(shutdownActionOf({ labels: {}, name: "plain" })).toBe("none");
		let refused: unknown;
		try {
			shutdownActionOf(labels([{ shutdownAction: "explode" }]));
		} catch (failure: unknown) {
			refused = failure;
		}
		expect(reasonOf(refused).message).toMatch(
			/"explode", which is not one of none/u,
		);
		expect(reasonOf(refused).shown).toMatch(/shutdownAction が "explode"/u);
	});

	it("stops only the container DevHub started, while it is that one and runs", async () => {
		const attachment = (startedId?: string) =>
			containerAttachment({
				ref: { by: "devcontainer", configFile },
				...(startedId === undefined ? {} : { startedId }),
			});
		// Not a dev container the CLI made: no definition says to stop it.
		await existing(A);
		expect(
			await applyShutdownAction(docker, {
				folder,
				attachment: attachment(A),
			}),
		).toBeUndefined();
		await writeFile(
			join(state, `inspect-${A}.json`),
			inspected(A, { labels: { "devcontainer.metadata": "[{}]" } }),
		);
		expect(
			await applyShutdownAction(docker, { folder, attachment: attachment() }),
		).toBeUndefined();
		expect(
			await applyShutdownAction(docker, {
				folder,
				attachment: attachment(B),
			}),
		).toBeUndefined();
		expect(await log()).not.toContain("docker stop");
		expect(
			await applyShutdownAction(docker, {
				folder,
				attachment: attachment(A),
			}),
		).toBe("Stopped the container eager_turing on this machine.");
		expect(await log()).toContain(`docker stop ${A}`);

		await writeFile(
			join(state, `inspect-${A}.json`),
			inspected(A, {
				running: false,
				labels: { "devcontainer.metadata": "[{}]" },
			}),
		);
		expect(
			await applyShutdownAction(docker, {
				folder,
				attachment: attachment(A),
			}),
		).toBeUndefined();
	});

	it("leaves running a container another open Workspace uses", async () => {
		await writeFile(
			join(state, "psall"),
			`${JSON.stringify({ ID: A, Names: "eager_turing" })}\n`,
		);
		await writeFile(
			join(state, `inspect-${A}.json`),
			inspected(A, { labels: { "devcontainer.metadata": "[{}]" } }),
		);
		expect(
			await applyShutdownAction(docker, {
				folder,
				attachment: containerAttachment({
					ref: { by: "devcontainer", configFile },
					startedId: A,
				}),
				others: [
					{
						folder: join(folder, "sub"),
						ref: { by: "name", name: "eager_turing" },
					},
				],
			}),
		).toBeUndefined();
		expect(await log()).not.toContain("docker stop");
	});

	it("stops a Compose definition's project", async () => {
		await writeFile(
			join(state, "psall"),
			`${JSON.stringify({ ID: A, Names: "eager_turing" })}\n`,
		);
		await writeFile(
			join(state, `inspect-${A}.json`),
			inspected(A, {
				labels: {
					"com.docker.compose.project": "stack",
					"devcontainer.metadata": "[{}]",
				},
			}),
		);
		expect(
			await applyShutdownAction(docker, {
				folder,
				attachment: containerAttachment({
					ref: { by: "devcontainer", configFile },
					startedId: A,
				}),
			}),
		).toBe("Stopped the Compose project stack on this machine.");
		expect(await log()).toContain("docker compose --project-name stack stop");
	});
});

describe("devcontainer up's answer", () => {
	it("reads the last line, success or error, and nothing else", () => {
		expect(
			parseUpOutcome('noise\n{"outcome":"success","containerId":"x"}\n'),
		).toEqual({ outcome: "success", containerId: "x" });
		expect(parseUpOutcome('{"outcome":"error","message":"m"}')).toEqual({
			outcome: "error",
			message: "m",
		});
		expect(parseUpOutcome('{"outcome":"success"}')).toBeUndefined();
		expect(parseUpOutcome("not json")).toBeUndefined();
	});

	it("keeps one log per machine, folder and definition", () => {
		const one = containerBuildLogPath("/data", {
			machine: THIS_MACHINE,
			root: "/a",
			configFile: "/a/.devcontainer/devcontainer.json",
		});
		expect(one).toMatch(/^\/data\/container-logs\/[0-9a-f]{32}\.log$/u);
		expect(
			containerBuildLogPath("/data", {
				machine: machineOfHost("h"),
				root: "/a",
				configFile: "/a/.devcontainer/devcontainer.json",
			}),
		).not.toBe(one);
	});
});
