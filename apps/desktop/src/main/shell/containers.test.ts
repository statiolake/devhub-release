/**
 * Attaching a container, against a `docker` that is a script on this machine:
 * the listing, the mount filter, the ref chosen and what is refused. What
 * Docker says is as `runtime/container.test.ts` records it.
 */

import {
	readFile,
	chmod,
	mkdir,
	mkdtemp,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { containerAttachment } from "../../model/container.js";
import { ContainerToolchains, DockerOnMachine } from "../runtime/container.js";
import { spawnSync } from "node:child_process";
import { LocalRuntime } from "../runtime/local.js";
import { shellQuote } from "../../model/shellQuote.js";
import { PortFailure } from "../terminal/ports.js";
import {
	choiceDetail,
	dockerEnvironment,
	containerTerminalWindow,
	listAttachable,
	refFor,
	verifiedAttachment,
} from "./containers.js";
import {
	CONTAINER_SHELL_SCRIPT,
	containerJobsArgv,
	containerTerminalArgv,
	containerTerminalText,
	readContainerTerminal,
} from "../terminal/containerTerminal.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

const SCRIPT = (state: string) => `#!/bin/sh
state='${state}'
printf '%s\\n' "$*" >> "$state/log"
if [ -f "$state/down" ]; then
  echo 'failed to connect to the docker API at unix:///var/run/docker.sock' >&2
  exit 1
fi
command="$1"; shift
case "$command" in
  ps)
    case "$*" in *--all*) cat "$state/psall" 2>/dev/null;; *) cat "$state/ps" 2>/dev/null;; esac
    exit 0;;
  inspect)
    shift 2
    printf '['
    sep=''
    for id in "$@"; do
      [ -f "$state/inspect-$id.json" ] || { echo "Error response from daemon: No such container: $id" >&2; exit 1; }
      printf '%s' "$sep"; cat "$state/inspect-$id.json"; sep=','
    done
    printf ']'
    exit 0;;
esac
echo "fake docker: no $command" >&2
exit 2
`;

interface Fake {
	readonly id: string;
	readonly name: string;
	readonly labels?: Record<string, string>;
	readonly mounts?: readonly {
		Type: string;
		Source: string;
		Destination: string;
	}[];
}

let state: string;
let folder: string;
let docker: DockerOnMachine;

beforeEach(async () => {
	state = await mkdtemp(join(tmpdir(), "devhub-attach-container-"));
	// Canonical, as a Workspace's root is.
	state = realpathSync(state);
	folder = join(state, "src", "app");
	await mkdir(folder, { recursive: true });
	const program = join(state, "docker");
	await writeFile(program, SCRIPT(state), { mode: 0o755 });
	await chmod(program, 0o755);
	docker = new DockerOnMachine(new LocalRuntime(), program);
});
afterEach(async () => {
	await rm(state, { recursive: true, force: true });
});

async function fake(
	running: readonly Fake[],
	all: readonly Fake[] = running,
	filtered: readonly Fake[] = running,
): Promise<void> {
	const rows = (list: readonly Fake[]) =>
		list
			.map((each) => `${JSON.stringify({ ID: each.id, Names: each.name })}\n`)
			.join("");
	await writeFile(join(state, "ps"), rows(running));
	await writeFile(join(state, "psall"), rows(filtered));
	for (const each of new Set([...running, ...all])) {
		await writeFile(
			join(state, `inspect-${each.id}.json`),
			JSON.stringify({
				Id: each.id,
				Name: `/${each.name}`,
				State: { Status: "running", Running: true, Paused: false },
				Config: { User: "", Labels: each.labels ?? {} },
				Mounts: each.mounts ?? [],
			}),
		);
	}
}

const bind = (source: string, destination = "/workspace") => ({
	Type: "bind",
	Source: source,
	Destination: destination,
});

describe("the containers a Workspace could attach", () => {
	it("keeps those that mount the folder or an ancestor, and lists the others with the reason", async () => {
		await fake([
			{ id: A, name: "elsewhere", mounts: [bind(join(state, "other"))] },
			{ id: B, name: "exact", mounts: [bind(folder)] },
			{ id: C, name: "ancestor", mounts: [bind(state)] },
		]);
		const choices = await listAttachable(docker, {
			folder,
			home: state,
			current: undefined,
		});
		expect(choices.map((choice) => [choice.name, choice.unavailable])).toEqual([
			["exact", undefined],
			["ancestor", undefined],
			["elsewhere", "mounts nothing of ~/src/app"],
		]);
	});

	it("reads a mount through a symlink as the folder it is", async () => {
		const link = join(state, "link");
		await symlink(state, link);
		await fake([{ id: A, name: "linked", mounts: [bind(link)] }]);
		const [choice] = await listAttachable(docker, {
			folder,
			home: undefined,
			current: undefined,
		});
		expect(choice?.unavailable).toBeUndefined();
	});

	it("marks the attached one, and says its Compose service", async () => {
		await fake([
			{
				id: A,
				name: "stack-web-1",
				labels: {
					"com.docker.compose.project": "stack",
					"com.docker.compose.service": "web",
				},
				mounts: [bind(folder)],
			},
		]);
		const [choice] = await listAttachable(docker, {
			folder,
			home: undefined,
			current: containerAttachment({
				ref: { by: "compose", project: "stack", service: "web" },
			}),
		});
		expect(choice?.attached).toBe(true);
		expect(choiceDetail(choice!)).toBe(
			`attached · Compose stack/web · ${A.slice(0, 12)}`,
		);
	});

	it("lists nothing when nothing runs, without inspecting", async () => {
		await fake([]);
		expect(
			await listAttachable(docker, {
				folder,
				home: undefined,
				current: undefined,
			}),
		).toEqual([]);
	});

	it("says a daemon that does not answer, and never lists nothing for it", async () => {
		await fake([]);
		await writeFile(join(state, "down"), "");
		const failure = await listAttachable(docker, {
			folder,
			home: undefined,
			current: undefined,
		}).catch((caught: unknown) => caught);
		expect(failure).toMatchObject({
			code: "unavailable",
			reason: {
				message: expect.stringMatching(
					/^Docker on this machine is not answering: failed to connect/u,
				) as string,
				shown: expect.stringMatching(
					/^この(?: Mac |マシン)の Docker が応答しません（docker: failed to connect .*）。Docker を起動してから/u,
				) as string,
			},
		});
	});

	it("fails when a container vanishes between ps and inspect, rather than dropping it", async () => {
		await fake([{ id: A, name: "gone", mounts: [bind(folder)] }]);
		await rm(join(state, `inspect-${A}.json`));
		await expect(
			listAttachable(docker, { folder, home: undefined, current: undefined }),
		).rejects.toThrow(/No such container/u);
	});
});

describe("the ref a chosen container is attached by", () => {
	const web = {
		id: A,
		name: "stack-web-1",
		labels: {
			"com.docker.compose.project": "stack",
			"com.docker.compose.service": "web",
		},
		mounts: [bind(folder)],
	};
	const choice = (over: Record<string, unknown> = {}) => ({
		id: A,
		name: "stack-web-1",
		refs: [{ by: "compose" as const, project: "stack", service: "web" }],
		unavailable: undefined,
		attached: false,
		...over,
	});

	it("is the Compose service when the container is its only one", async () => {
		await fake([web]);
		expect(await refFor(docker, choice(), folder)).toEqual({
			by: "compose",
			project: "stack",
			service: "web",
		});
	});

	it("is the name when the service names two containers, which the toolchain would refuse", async () => {
		await fake([web], [web], [web, { ...web, id: B, name: "stack-web-2" }]);
		expect(await refFor(docker, choice(), folder)).toEqual({
			by: "name",
			name: "stack-web-1",
		});
	});

	it("is the dev container's definition when it is this folder's and the only one", async () => {
		const config = join(folder, ".devcontainer", "devcontainer.json");
		const dev = {
			id: A,
			name: "eager_turing",
			labels: {
				"devcontainer.local_folder": folder,
				"devcontainer.config_file": config,
			},
			mounts: [bind(folder)],
		};
		await fake([dev]);
		const [listed] = await listAttachable(docker, {
			folder,
			home: undefined,
			current: undefined,
		});
		expect(listed?.refs).toEqual([{ by: "devcontainer", configFile: config }]);
		expect(choiceDetail(listed!)).toBe(`dev container · ${A.slice(0, 12)}`);
		expect(await refFor(docker, listed!, folder)).toEqual({
			by: "devcontainer",
			configFile: config,
		});
		// Another folder's dev container is not this folder's.
		const [other] = await listAttachable(docker, {
			folder: join(state, "src"),
			home: undefined,
			current: containerAttachment({
				ref: { by: "devcontainer", configFile: config },
			}),
		});
		expect(other?.refs).toEqual([]);
		expect(other?.attached).toBe(false);
	});

	it("is the name when Compose did not make it", async () => {
		await fake([{ id: A, name: "plain", mounts: [bind(folder)] }]);
		expect(
			await refFor(docker, choice({ name: "plain", refs: [] }), folder),
		).toEqual({ by: "name", name: "plain" });
	});
});

describe("the attachment a ref makes", () => {
	it("is made for a container that mounts the folder, as an extension asks for it", async () => {
		await fake(
			[{ id: A, name: "app", mounts: [bind(folder)] }],
			[],
			[{ id: A, name: "app" }],
		);
		expect(
			await verifiedAttachment(docker, {
				folder,
				home: undefined,
				ref: { by: "name", name: "app" },
			}),
		).toMatchObject({
			attachment: { ref: { by: "name", name: "app" } },
			container: { id: A, name: "app" },
		});
	});

	it("is refused for one that mounts nothing of the folder, with the reason", async () => {
		await fake(
			[{ id: A, name: "app", mounts: [bind(join(state, "other"))] }],
			[],
			[{ id: A, name: "app" }],
		);
		const refused = await verifiedAttachment(docker, {
			folder,
			home: state,
			ref: { by: "name", name: "app" },
		}).catch((failure: unknown) => failure);
		expect(refused).toBeInstanceOf(PortFailure);
		expect((refused as PortFailure).reason?.message).toMatch(
			/container app on this machine mounts nothing of ~\/src\/app/u,
		);
	});

	it("keeps the id DevHub started only while it is the container found", async () => {
		await fake(
			[{ id: A, name: "app", mounts: [bind(folder)] }],
			[],
			[{ id: A, name: "app" }],
		);
		const attach = (startedId: string) =>
			verifiedAttachment(docker, {
				folder,
				home: undefined,
				ref: { by: "name", name: "app" },
				startedId,
			});
		expect((await attach(A)).attachment.startedId).toBe(A);
		expect((await attach(B)).attachment.startedId).toBeUndefined();
	});

	it("is refused for a container that is gone", async () => {
		await fake([], [], []);
		await expect(
			verifiedAttachment(docker, {
				folder,
				home: undefined,
				ref: { by: "name", name: "app" },
			}),
		).rejects.toThrow(/it is gone/u);
	});
});

describe("the container terminal's command", () => {
	it("is docker exec -it into the container, for this machine and for a host alike", () => {
		const base = {
			containerId: A,
			user: "dev",
			mark: "m1",
		};
		const local = containerTerminalArgv(
			{ ...base, docker: "/usr/bin/docker" },
			"/workspace",
		);
		expect(local.slice(0, 11)).toEqual([
			"/usr/bin/docker",
			"exec",
			"-it",
			"-u",
			"dev",
			"-e",
			"DEVHUB_TERMINAL=m1",
			"-w",
			"/workspace",
			A,
			"/bin/sh",
		]);
		expect(local.slice(11, 13)).toEqual(["-c", CONTAINER_SHELL_SCRIPT]);
		// The host's docker is the one its own machine resolved; nothing else differs.
		const remote = containerTerminalArgv(
			{ ...base, docker: "/home/me/bin/docker" },
			"/workspace",
		);
		expect(remote.slice(1)).toEqual(local.slice(1));
		expect(remote[0]).toBe("/home/me/bin/docker");
	});

	it("keeps the script one word through the quoting a host's exec gives it", () => {
		const out = spawnSync(
			"/bin/sh",
			["-c", `printf %s ${shellQuote(CONTAINER_SHELL_SCRIPT)}`],
			{ encoding: "utf8" },
		).stdout;
		expect(out).toBe(CONTAINER_SHELL_SCRIPT);
	});

	it("names no user when the container's own default is the one", () => {
		const argv = containerTerminalArgv(
			{ docker: "docker", containerId: A, mark: "m1" },
			"/w",
		);
		expect(argv.slice(0, 4)).toEqual(["docker", "exec", "-it", "-e"]);
	});

	it("is asked of its container by what it was made as, read back from its window", () => {
		for (const terminal of [
			{ docker: "/opt/a b/docker", containerId: A, user: "dev", mark: "m1" },
			{ docker: "/usr/bin/docker", containerId: A, mark: "m2" },
		]) {
			const kept = readContainerTerminal(containerTerminalText(terminal));
			expect(kept).toEqual(terminal);
			const made = containerTerminalArgv(terminal, "/w");
			const asked = containerJobsArgv(kept!);
			const { user } = terminal;
			for (const argv of [made, asked]) {
				expect(argv.slice(0, 2)).toEqual([terminal.docker, "exec"]);
				expect(argv).toContain(A);
				expect(argv.includes("-u")).toBe(user !== undefined);
			}
			// The mark the shell is given is the one it is looked for by.
			expect(made).toContain(`DEVHUB_TERMINAL=${terminal.mark}`);
			expect(asked.at(-1)).toBe(terminal.mark);
		}
		expect(readContainerTerminal("container")).toBeUndefined();
		expect(readContainerTerminal("{}")).toBeUndefined();
	});

	it("runs the user's shell from getent, and /bin/sh for no shell or a nologin one", async () => {
		const bin = join(state, "bin");
		await mkdir(bin);
		const run = async (shell: string): Promise<string> => {
			await writeFile(
				join(bin, "getent"),
				`#!/bin/sh\necho 'dev:x:1000:1000::/home/dev:${shell}'\n`,
				{ mode: 0o755 },
			);
			const mine = join(state, "myshell");
			await writeFile(mine, "#!/bin/sh\necho myshell\n", { mode: 0o755 });
			const script = CONTAINER_SHELL_SCRIPT.replace(
				'exec "$s"',
				'echo "$s"',
			).replaceAll("/bin/sh", "SH");
			return spawnSync("/bin/sh", ["-c", script], {
				env: { PATH: `${bin}:/usr/bin:/bin` },
				encoding: "utf8",
			}).stdout.trim();
		};
		const mine = join(state, "myshell");
		await writeFile(mine, "#!/bin/sh\n", { mode: 0o755 });
		expect(await run(mine)).toBe(mine);
		expect(await run("/usr/sbin/nologin")).toBe("SH");
		expect(await run("/no/such/shell")).toBe("SH");
		expect(await run("")).toBe("SH");
	});

	it("is the window of the attached container, in its folder, as its user", async () => {
		await fake(
			[{ id: A, name: "app", mounts: [bind(state, "/workspace")] }],
			[],
			[{ id: A, name: "app", mounts: [bind(state, "/workspace")] }],
		);
		const toolchains = new ContainerToolchains({
			delivery: () => {
				throw new Error("nothing is delivered");
			},
			docker: docker.program,
		});
		const toolchain = await toolchains.toolchainFor({
			machine: new LocalRuntime(),
			folder,
			attachment: containerAttachment({
				ref: { by: "name", name: "app" },
				user: "dev",
			}),
		});
		const window = containerTerminalWindow({
			environment: {
				DOCKER_HOST: "ssh://me@box",
				DOCKER_CONTEXT: "colima",
				PATH: "/usr/bin",
				HOME: "/home/me",
			},
			docker,
			toolchain,
			folder,
			home: undefined,
		});
		expect(window.name).toBe("container app");
		// Only what docker reads, and none of the rest of the environment.
		expect(window.env).toEqual({
			DOCKER_HOST: "ssh://me@box",
			DOCKER_CONTEXT: "colima",
		});
		expect(window.argv.slice(0, 10)).toEqual([
			docker.program,
			"exec",
			"-it",
			"-u",
			"dev",
			"-e",
			expect.stringMatching(/^DEVHUB_TERMINAL=[\w-]{36}$/u),
			"-w",
			"/workspace/src/app",
			A,
		]);
	});

	it("is refused for a toolchain that is the machine", () => {
		expect(() =>
			containerTerminalWindow({
				environment: {},
				docker,
				toolchain: new LocalRuntime(),
				folder,
				home: undefined,
			}),
		).toThrow(PortFailure);
	});
});

describe("the person's docker environment", () => {
	it("reaches every docker command DevHub runs, and a long-lived launch", async () => {
		const seen = join(state, "seen");
		const program = join(state, "docker-env");
		await writeFile(
			program,
			`#!/bin/sh\nprintf '%s' "$DOCKER_HOST" > '${seen}'\n`,
			{ mode: 0o755 },
		);
		const before = process.env["DOCKER_HOST"];
		process.env["DOCKER_HOST"] = "tcp://colima:2375";
		try {
			const local = new DockerOnMachine(new LocalRuntime(), program);
			await local.run(["ps"]);
			expect(await readFile(seen, "utf8")).toBe("tcp://colima:2375");
			const launch = await local.launch(["exec"]);
			expect(launch.env?.["DOCKER_HOST"]).toBe("tcp://colima:2375");
		} finally {
			if (before === undefined) delete process.env["DOCKER_HOST"];
			else process.env["DOCKER_HOST"] = before;
		}
	});

	it("is only the DOCKER_ variables, for the terminal window", () => {
		expect(
			dockerEnvironment({
				DOCKER_HOST: "unix:///x.sock",
				DOCKER_TLS_VERIFY: "1",
				DOCKER_CERT_PATH: "/c",
				DOCKER_CONFIG: "/cfg",
				PATH: "/usr/bin",
				MY_DOCKER_HOST: "no",
			}),
		).toEqual({
			DOCKER_HOST: "unix:///x.sock",
			DOCKER_TLS_VERIFY: "1",
			DOCKER_CERT_PATH: "/c",
			DOCKER_CONFIG: "/cfg",
		});
	});
});
