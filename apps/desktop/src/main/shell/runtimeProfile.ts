/**
 * What `main/runtime/` is told of this profile and this build, once, before
 * any runtime is made (`setRuntimeProfile`): `main/runtime/` is imported by the PTY test
 * program too, so it never asks Electron itself.
 */

import { deliveredDirectory } from "../runtime/machineHome.js";
import { net } from "electron";
import { homedir } from "node:os";
import { bundledSshBuild, bundledSshPath } from "../runtime/bundledSsh.js";
import { BundledToolDelivery } from "../runtime/bundledTool.js";
import { setRuntimeProfile } from "../runtime/registry.js";
import { devhubProduct } from "../product.js";
import { CLI_BUILDS } from "./appRoot.js";
import { hostToolDelivery } from "./hostToolDelivery.js";
import type { SecretsWiring } from "./secretsWiring.js";

/**
 * The one reading of whether this computer has a network, for the machines
 * reached over ssh and for the Orchestrator.
 */
export function online(): boolean {
	return net.isOnline();
}

export function tellRuntimeProfile(
	userDataPath: string,
	ssh: () => SecretsWiring["ssh"] | undefined,
): void {
	setRuntimeProfile({
		userDataDirectory: userDataPath,
		home: homedir(),
		// Out of the app itself, which carries every Linux architecture's.
		tmux: hostToolDelivery("tmux"),
		bash: hostToolDelivery("bash"),
		rg: hostToolDelivery("rg"),
		node: hostToolDelivery("node"),
		devhub: new BundledToolDelivery(
			"devhub",
			deliveredDirectory("devhub"),
			CLI_BUILDS,
		),
		// A build that pins no version is refused at the first ssh, saying so
		// (`sshClient.ts`).
		ssh: {
			path: bundledSshPath(),
			version: devhubProduct().opensshVersion ?? "",
			build: bundledSshBuild(),
		},
		// Asked at each ssh: the secrets are made after this, before any runtime is.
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
