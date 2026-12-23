/**
 * What `main/runtime/` is told of this profile and this build, once, before
 * any runtime is made (`setRuntimeProfile`): `main/runtime/` is imported by the PTY test
 * program too, so it never asks Electron itself.
 */

import { deliveredDirectory } from "../runtime/machineHome.js";
import { net } from "electron";
import { homedir } from "node:os";
import { bundledSshBuild, bundledSshPath } from "../runtime/bundledSsh.js";
import { bundledToolDelivery } from "../runtime/bundledTool.js";
import { setRuntimeProfile } from "../runtime/registry.js";
import { devhubProduct } from "../product.js";
import { CLI_BUILDS } from "./appRoot.js";
import { hostToolDelivery } from "./hostToolDelivery.js";
import type { SecretsWiring } from "./secretsWiring.js";

/**
 * Whether this computer has a network now: the one reading, for the machines
 * reached over ssh (`RuntimeProfile.online`) and for the Orchestrator
 * (`networkWatch.ts`).
 */
export function online(): boolean {
	return net.isOnline();
}

/** `ssh`: the SSH secrets, once there are any (`secretsWiring.ts`). */
export function tellRuntimeProfile(
	userDataPath: string,
	ssh: () => SecretsWiring["ssh"] | undefined,
): void {
	setRuntimeProfile({
		userDataDirectory: userDataPath,
		home: homedir(),
		// Where the tmux, the bash and the `devhub` DevHub puts on a host
		// come from: the app itself, which carries every Linux
		// architecture's. Facts about the build, not things a person
		// configures — and read here for the same reason the profile is
		// passed in at all.
		tmux: hostToolDelivery("tmux"),
		// The bash Claude Code runs in there.
		bash: hostToolDelivery("bash"),
		// The ripgrep the Editor's search runs there.
		rg: hostToolDelivery("rg"),
		// The Node the extension host runs on there.
		node: hostToolDelivery("node"),
		// The `devhub` command, from this app's own build of it.
		devhub: bundledToolDelivery(
			"devhub",
			deliveredDirectory("devhub"),
			CLI_BUILDS,
		),
		// The ssh every SSH Workspace runs: the app's own OpenSSH, at the
		// version this build pins. A build that pins none is refused at the
		// first ssh, saying so (`sshClient.ts`).
		ssh: {
			path: bundledSshPath(),
			version: devhubProduct().opensshVersion ?? "",
			build: bundledSshBuild(),
		},
		// `[[ssh.keys]]` and the askpass for every SSH Workspace's ssh
		// (`secrets/ssh/sshSecrets.ts`), asked at each ssh: they are
		// made after this, before any runtime is.
		sshSecrets: {
			connection: (host, names, hostKeys, identityAgent) =>
				ssh()?.connection(host, names, hostKeys, identityAgent) ?? {
					askpass: false,
					environment: {},
				},
			opening: (host, asks) =>
				ssh()?.opening(host, asks) ?? {
					standing: () => false,
					again: () => false,
					unasked: () => false,
					end: () => undefined,
				},
			askAgain: (host) => ssh()?.askAgain(host),
		},
		online,
	});
}
