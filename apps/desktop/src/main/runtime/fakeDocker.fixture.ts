import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { containerAttachment } from "../../model/container.js";
import { ContainerToolchains, type ContainerMachine } from "./container.js";
import { noDelivery } from "./toolDelivery.testKit.js";

/**
 * A `docker` that is a script, over a state directory (`container.test.ts`,
 * the Editor's container files' test): `ps` and `inspect` answer what a test
 * wrote there, `start` clears a stopped container, and `exec -i [-u <user>]
 * <id> /bin/sh -c <script>` runs the script on this machine, with the
 * container's own `$HOME`. What Docker itself says was checked against a live
 * Engine 29.9.3 and is written into the script's sentences.
 *
 * The state directory: `log` (every argv), `ps` (`docker ps`'s rows),
 * `ps-all` (`docker ps --all`'s),
 * `inspect-<id>.json`, and the markers `down` (no daemon), `stopped-<id>`
 * and `gone-<id>`.
 */

/** `docker` on the machine, as a script over a state directory. */
function fakeDockerScript(state: string): string {
	return `#!/bin/sh
state='${state}'
printf '%s\\n' "$*" >> "$state/log"
if [ -f "$state/down" ]; then
  echo 'failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /var/run/docker.sock: connect: no such file or directory' >&2
  exit 1
fi
command="$1"; shift
case "$command" in
  ps)
    case "$*" in *--all*) cat "$state/ps-all";; *) cat "$state/ps";; esac 2>/dev/null
    exit 0;;
  inspect)
    shift 2
    printf '['; sep=''
    for id in "$@"; do
      [ -f "$state/inspect-$id.json" ] || { echo "Error response from daemon: No such container: $id" >&2; exit 1; }
      if [ -f "$state/stopped-$id" ]; then running=false; status=exited; else running=true; status=running; fi
      printf '%s' "$sep"; sep=','
      sed -e "s/__RUNNING__/$running/" -e "s/__STATUS__/$status/" "$state/inspect-$id.json"
    done
    printf ']'
    exit 0;;
  start) rm -f "$state/stopped-$1"; echo "$1"; exit 0;;
  exec)
    user=''
    while :; do case "$1" in -i) shift;; -u) user="$2"; shift 2;; *) break;; esac; done
    id="$1"; shift
    [ ! -f "$state/gone-$id" ] || { echo "Error response from daemon: No such container: $id" >&2; exit 1; }
    [ ! -f "$state/stopped-$id" ] || { echo "Error response from daemon: container $id is not running" >&2; exit 1; }
    printf '%s\\n' "$user" > "$state/exec-user"
    mkdir -p "$state/home"
    HOME="$state/home" SHELL=/bin/sh exec "$@";;
esac
echo "fake docker: no $command" >&2
exit 2
`;
}

/** A container the fake `docker` answers for. */
export interface FakeContainer {
	readonly id: string;
	readonly name: string;
	readonly stopped?: boolean;
	readonly user?: string;
	readonly labels?: Record<string, string>;
	readonly mounts?: readonly {
		readonly Type: string;
		readonly Source: string;
		readonly Destination: string;
	}[];
}

/**
 * Write what the fake `docker` answers: `listed` in `docker ps`, `evenStopped`
 * in `docker ps --all`, and every one of `all` to `docker inspect` (a stopped
 * one marked so).
 */
export async function fakeContainers(
	state: string,
	listed: readonly FakeContainer[],
	all: readonly FakeContainer[] = listed,
	evenStopped: readonly FakeContainer[] = listed,
): Promise<void> {
	const rows = (containers: readonly FakeContainer[]) =>
		containers
			.map((each) => `${JSON.stringify({ ID: each.id, Names: each.name })}\n`)
			.join("");
	await writeFile(join(state, "ps"), rows(listed));
	await writeFile(join(state, "ps-all"), rows(evenStopped));
	for (const each of all) {
		await writeFile(
			join(state, `inspect-${each.id}.json`),
			JSON.stringify({
				Id: each.id,
				Name: `/${each.name}`,
				State: {
					Status: "__STATUS__",
					Running: "__RUNNING__",
					Paused: false,
				},
				Config: { User: each.user ?? "", Labels: each.labels ?? {} },
				Mounts: each.mounts ?? [],
			}).replace(/"__RUNNING__"/gu, "__RUNNING__"),
		);
		if (each.stopped === true) {
			await writeFile(join(state, `stopped-${each.id}`), "");
		}
	}
}

/** The fake `docker` in `state` (made when it is not there), and the toolchains DevHub makes with it. */
export async function fakeDocker(state: string) {
	await mkdir(state, { recursive: true });
	const docker = join(state, "docker");
	await writeFile(docker, fakeDockerScript(state), { mode: 0o755 });
	const toolchains = new ContainerToolchains({ delivery: noDelivery, docker });
	return {
		docker,
		toolchains,
		/** The toolchain of the container named `name`, for a Workspace at `folder` of `machine`. */
		named: (name: string, machine: ContainerMachine, folder = "/src/api") =>
			toolchains.toolchainFor({
				machine,
				folder,
				attachment: containerAttachment({ ref: { by: "name", name } }),
			}),
		/** Every argv it was run with, a line each. */
		log: () => readFile(join(state, "log"), "utf8"),
	};
}
