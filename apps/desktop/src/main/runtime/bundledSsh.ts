/**
 * DevHub's own OpenSSH client, `out/openssh` (`docs/remote-ssh.md`, "DevHub's
 * own ssh").
 */

import { hostToolsManifest } from "./toolDelivery.js";
import { appLacksBuilt } from "./appPrograms.js";
import { dirname, join } from "node:path";
import {
	APP_ROOT,
	builtProgramPath,
	HOST_TOOLS,
	sshPkcs11HelperPath,
} from "../shell/appRoot.js";

/**
 * The key `scripts/build_tools.py` names the client's build by, or "" where the
 * app build's manifest is not there. One OpenSSH version can be built again
 * with other options, and the key tells the two apart.
 */
export function bundledSshBuild(): string {
	return hostToolsManifest(HOST_TOOLS)?.opensshKey ?? "";
}

export function bundledSshPath(appRoot = APP_ROOT): string {
	return builtProgramPath("openssh", appRoot);
}

/**
 * Names the client's helpers (`docs/remote-ssh.md`, "Its helpers are its own"),
 * `ssh-sk-helper` too, though none is shipped: unnamed, ssh would run Apple's.
 */
export function sshHelperEnvironment(
	sshPath: string,
): Readonly<Record<"SSH_PKCS11_HELPER" | "SSH_SK_HELPER", string>> {
	const pkcs11 = sshPkcs11HelperPath(sshPath);
	return {
		SSH_PKCS11_HELPER: pkcs11,
		SSH_SK_HELPER: join(dirname(pkcs11), "ssh-sk-helper"),
	};
}

export function bundledSshMissing(sshPath: string): string {
	return appLacksBuilt(
		"ssh",
		sshPath,
		", and SSH Workspaces run DevHub's own OpenSSH, never one from the PATH",
	).message;
}

export function bundledSshSpaced(sshPath: string): string {
	return (
		`DevHub's ssh is at ${sshPath}, and that path has a space in it: OpenSSH ` +
		"puts its own path into a ProxyJump hop's command unquoted, so every jump " +
		"host would fail. Move DevHub to a folder whose path has no spaces."
	);
}
