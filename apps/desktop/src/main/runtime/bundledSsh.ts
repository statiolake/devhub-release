/**
 * The OpenSSH client inside DevHub: OpenSSH at the version `product.json`
 * pins (`opensshVersion`), built by `scripts/build_openssh.py` with DevHub's
 * other tools (`scripts/build_tools.py`) and unpacked into `out/openssh` by
 * `scripts/fetch-binaries.mjs` at build time — `apps/desktop/out/openssh` in
 * a checkout, `Contents/Resources/app/out/openssh` in the packaged app, where
 * packaging signs it (`scripts/package-nightly.py`).
 *
 * Every ssh an SSH Workspace runs is this one, never one found on the PATH
 * (`docs/bundled-binaries.md`, `docs/remote-ssh.md`): `SshRuntime` is given
 * this path (`registry.ts`), and a build without it has SSH Workspaces that
 * fail, saying so. It runs on this machine only and never goes to a host.
 *
 *     out/openssh/bin/ssh
 *     out/openssh/libexec/ssh-pkcs11-helper
 *     out/openssh/licenses/{openssh,libressl,zlib}.txt
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { APP_ROOT } from "../shell/appRoot.js";

/**
 * Which build of DevHub's tools that client came from: the key
 * `scripts/build_tools.py` names it by, as the app build recorded it in
 * `out/host-tools/manifest.json` (`toolsKey`), or "" when that file is not
 * there. One OpenSSH version can be built again with other options, and
 * the key tells the two builds apart (`controlStamp`).
 */
export function bundledSshBuild(appRoot = APP_ROOT): string {
	try {
		const manifest = JSON.parse(
			readFileSync(join(appRoot, "out", "host-tools", "manifest.json"), "utf8"),
		) as { readonly toolsKey?: unknown };
		return typeof manifest.toolsKey === "string" ? manifest.toolsKey : "";
	} catch {
		return "";
	}
}

/** The directory the tarball is unpacked into: `bin/`, `libexec/`, `licenses/`. */
export function bundledSshDirectory(appRoot = APP_ROOT): string {
	return join(appRoot, "out", "openssh");
}

/** `out/openssh/bin/ssh`, whether or not this build has one. */
export function bundledSshPath(appRoot = APP_ROOT): string {
	return join(bundledSshDirectory(appRoot), "bin", "ssh");
}

/**
 * The environment that names the client's helpers, for every ssh DevHub runs.
 *
 * ssh execs a helper for a `PKCS11Provider` (`ssh-pkcs11-helper`) and for a
 * FIDO key on disk (`ssh-sk-helper`), from the path compiled into it unless
 * the environment names one. The compiled-in path is `/usr/libexec/…`, which
 * on a Mac is Apple's helper, of another version and protocol: so DevHub
 * always names its own, beside `bin/ssh` in `libexec/`. Phase 1 ships no
 * `ssh-sk-helper` (no FIDO keys on disk; a key in an agent needs none): the
 * variable still names where it would be, so such a key fails with ssh
 * saying it cannot run that file, never by reaching Apple's.
 */
export function sshHelperEnvironment(
	sshPath: string,
): Readonly<Record<"SSH_PKCS11_HELPER" | "SSH_SK_HELPER", string>> {
	const libexec = join(dirname(dirname(sshPath)), "libexec");
	return {
		SSH_PKCS11_HELPER: join(libexec, "ssh-pkcs11-helper"),
		SSH_SK_HELPER: join(libexec, "ssh-sk-helper"),
	};
}

/** What a build without one is told. */
export function bundledSshMissing(sshPath: string): string {
	return (
		`This build of DevHub has no ssh (${sshPath} is missing), and SSH ` +
		"Workspaces run DevHub's own OpenSSH, never one from the PATH. A " +
		"packaged DevHub carries one; in a checkout, " +
		"`pnpm --filter @devhub/desktop build:binaries` builds it."
	);
}

/**
 * What DevHub at a path with whitespace in it is told.
 *
 * OpenSSH builds a `ProxyJump` hop's command from its own `argv[0]`, unquoted
 * (`ssh.c`), and runs it with the shell: a space in the path breaks every
 * jump host, as a mysterious connection failure. So it is refused up front.
 */
export function bundledSshSpaced(sshPath: string): string {
	return (
		`DevHub's ssh is at ${sshPath}, and that path has a space in it: OpenSSH ` +
		"puts its own path into a ProxyJump hop's command unquoted, so every jump " +
		"host would fail. Move DevHub to a folder whose path has no spaces."
	);
}
