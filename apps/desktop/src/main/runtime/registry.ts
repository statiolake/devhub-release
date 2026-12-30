/**
 * The one switch on where a Workspace's folder is.
 *
 * **`kind === "ssh"` appears in exactly one place in `main/`: `runtimeFor`.**
 * If a feature works locally and not remotely, the difference has to be
 * nameable inside the remote runtime, not scattered across its callers.
 *
 * `runtimeFor` is asked anew each time, because a Workspace can be relocated: a
 * runtime a caller stored would be a second answer to "which machine", with no
 * way to tell which of the two had gone stale.
 */

import {
	type SshProgram,
	type SshRuntimeOptions,
	SshRuntime,
	type SshRuntimeSecrets,
} from "./ssh.js";
import {
	workspaceRoot,
	locationOnMachine,
	type RequestedLocation,
	type WorkspaceLocation,
} from "../../model/location.js";
import {
	isThisMachine,
	type MachineId,
	machineIdOf,
} from "../../model/machineId.js";
import type { ContainerAttachment } from "../../model/container.js";
import {
	ContainerToolchains,
	type ContainerStarted,
	type DockerOnMachine,
} from "./container.js";
import { LocalRuntime } from "./local.js";
import type { Runtime, ToolchainRuntime } from "./runtime.js";
import { chooseControlDirectory } from "./sshOptions.js";
import type { ToolDeliveries } from "./toolDelivery.js";

/**
 * One instance: its counters are its own, and a second one would split what
 * `devhub --metrics` reads in half.
 */
const LOCAL = new LocalRuntime();

/** By host. Two for one host would be two masters. */
const SSH = new Map<string, SshRuntime>();

/**
 * By host, what is being let go of, until its master is gone
 * (`SshRuntimeOptions.former`), as when a Workspace is opened on a host just
 * after its last one closed.
 */
const LEAVING = new Map<string, Promise<void>>();

/** From then on, for good. */
let quitting = false;

/**
 * What a runtime needs that is not in the location.
 *
 * It is told rather than read from `app.getPath("userData")` because the PTY
 * test program imports this module by way of `pty.ts`'s callers and runs
 * without Electron's named exports: a module that needs Electron *at import
 * time* makes every importer of it need one too.
 */
export interface RuntimeProfile
	extends ToolDeliveries,
		Pick<SshRuntimeOptions, "online"> {
	/**
	 * The control sockets are bound under it. Their names (`%C`) hash the
	 * connection and nothing about DevHub, so a second DevHub in the same folder
	 * would adopt the first one's.
	 */
	readonly userDataDirectory: string;
	/** `$HOME` on this machine, for the short control-path fallback. */
	readonly home: string;
	/** DevHub's own OpenSSH (`bundledSsh.ts`), never one from the PATH. */
	readonly ssh: Required<SshProgram>;
	/** Absent: none (tests). */
	readonly sshSecrets?: SshRuntimeSecrets;
}

let profile: RuntimeProfile | undefined;

const CONTAINERS = new ContainerToolchains({
	delivery: (tool) => {
		if (profile === undefined) {
			throw new Error(
				"a container toolchain was asked for a tool before the runtime profile was set",
			);
		}
		return profile[tool];
	},
});

/**
 * Once, before anything asks for a runtime. A second call is refused: a control
 * socket that moved would leave a master nothing can reach and no way to tell
 * that had happened.
 */
export function setRuntimeProfile(next: RuntimeProfile): void {
	if (profile !== undefined) {
		throw new Error("the runtime profile has already been set");
	}
	profile = next;
	LOCAL.keepFilesUnder(next.userDataDirectory);
}

/** For tests, which need a second profile in the same process. */
export function forgetRuntimeProfile(): void {
	profile = undefined;
	SSH.clear();
	LEAVING.clear();
	quitting = false;
	CONTAINERS.clear();
}

/**
 * The local arm needs no profile. The remote arm refuses without one rather
 * than guessing: a control socket under a directory nobody chose is a master a
 * second DevHub would find and adopt.
 */
export function runtimeFor(location: WorkspaceLocation): Runtime {
	return machineRuntimeFor(location);
}

function machineRuntimeFor(
	location: WorkspaceLocation,
): LocalRuntime | SshRuntime {
	switch (location.kind) {
		case "local":
			return LOCAL;
		case "ssh": {
			const existing = SSH.get(location.host);
			if (existing) return existing;
			if (profile === undefined) {
				throw new Error(
					"a runtime was asked for before the runtime profile was set",
				);
			}
			const runtime = new SshRuntime({
				host: location.host,
				controlDirectory: chooseControlDirectory(
					profile.userDataDirectory,
					profile.home,
				),
				tmux: profile.tmux,
				bash: profile.bash,
				devhub: profile.devhub,
				rg: profile.rg,
				node: profile.node,
				ssh: profile.ssh,
				...(profile.sshSecrets === undefined
					? {}
					: { secrets: profile.sshSecrets }),
				...(profile.online === undefined ? {} : { online: profile.online }),
				hub: process.env["DEVHUB_HOST_HUB"] !== "0",
				former: LEAVING.get(location.host),
			});
			// Asked for by what outlives the quit's own steps.
			if (quitting) void runtime.letGo("quitting");
			SSH.set(location.host, runtime);
			return runtime;
		}
	}
}

interface ToolchainPlace {
	readonly location: WorkspaceLocation;
	readonly container?: ContainerAttachment | undefined;
}

function toolchainAsked(workspace: ToolchainPlace) {
	const machine = machineRuntimeFor(workspace.location);
	return workspace.container === undefined
		? machine
		: {
				machine,
				folder: workspace.location.path,
				attachment: workspace.container,
			};
}

/**
 * The runtime a Workspace's toolchain runs on (`docs/container-workspaces.md`,
 * "The toolchain runtime"); with no container attached, `runtimeFor(location)`
 * itself.
 *
 * A container is never answered with the machine: a build meant for the
 * container must not quietly run beside it.
 */
export async function toolchainFor(
	workspace: ToolchainPlace,
): Promise<ToolchainRuntime> {
	const asked = toolchainAsked(workspace);
	return "folder" in asked ? CONTAINERS.toolchainFor(asked) : asked;
}

/** Without opening it; `undefined` when its container's toolchain is not open. */
export async function heldToolchainFor(
	workspace: ToolchainPlace,
): Promise<ToolchainRuntime | undefined> {
	const asked = toolchainAsked(workspace);
	return "folder" in asked ? CONTAINERS.held(asked) : asked;
}

export function dockerFor(
	location: WorkspaceLocation,
): Promise<DockerOnMachine> {
	return CONTAINERS.docker(machineRuntimeFor(location));
}

export function onContainerStarted(
	listener: ((started: ContainerStarted) => void) | undefined,
): void {
	CONTAINERS.onStarted(listener);
}

/**
 * For the path a person just typed: the step that resolves it is the one step
 * where there is no location yet, and building one out of `~/src` throws before
 * anything can catch it.
 */
export function runtimeForRequested(requested: RequestedLocation): Runtime {
	switch (requested.kind) {
		case "local":
			return LOCAL;
		case "ssh":
			return runtimeById(machineIdOf(requested));
	}
}

export function runtimeById(id: MachineId): Runtime {
	if (isThisMachine(id)) return LOCAL;
	// Any path would do: `runtimeFor` does not read it.
	return runtimeFor(locationOnMachine(id, workspaceRoot("/")));
}

/**
 * Only the model knows when the last Workspace on a host has gone: a runtime
 * that disposed itself on an idle timer would be closing a connection the next
 * reconcile round is about to reopen. Nothing when there is none.
 */
export async function disposeRuntime(id: MachineId): Promise<void> {
	for (const [host, runtime] of SSH) {
		if (runtime.id !== id) continue;
		SSH.delete(host);
		CONTAINERS.forgetMachine(id);
		// What is told of it as it goes may have the host asked for again: its
		// next runtime begins where this one has ended, from here on.
		const gone = Promise.resolve().then(() => runtime.dispose());
		LEAVING.set(host, gone);
		await gone;
		// A runtime made meanwhile may be leaving too by now.
		if (LEAVING.get(host) === gone) LEAVING.delete(host);
		return;
	}
}

/**
 * DevHub is quitting: what runs on every machine is ended and waited for, and
 * one asked for later is let go of too. The masters are left
 * (`SshRuntime.letGo`).
 */
export async function letGoOfMachines(): Promise<void> {
	quitting = true;
	await Promise.all(
		[...SSH.values()].map((runtime) => runtime.letGo("quitting")),
	);
}

/**
 * For the sites that have no Workspace to ask about (`devhub --metrics`, a
 * folder probe on a path a person has just typed). A caller that *has* a
 * location must use `runtimeFor`: one that reaches for this instead keeps
 * working when the folder moves to another machine, and is wrong.
 */
export function localRuntime(): Runtime {
	return LOCAL;
}

/**
 * This machine first, then the hosts in the order they were first asked for, so
 * that two readings can be compared.
 */
export function liveRuntimes(): readonly Runtime[] {
	return [LOCAL, ...SSH.values()];
}

/**
 * `undefined` for one DevHub has nothing to do with: it is not begun with to
 * ask.
 */
export function liveRuntime(machine: MachineId): Runtime | undefined {
	return liveRuntimes().find((runtime) => runtime.id === machine);
}
