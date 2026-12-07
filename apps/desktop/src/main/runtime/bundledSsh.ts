/**
 * The OpenSSH client inside DevHub: OpenSSH at the version `product.json`
 * pins (`opensshVersion`), built by `scripts/build_openssh.py` for DevHub's
 * tools release and unpacked into `out/openssh` by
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

import { dirname, join } from "node:path";
import { devhubProduct, type DevhubProduct } from "../product.js";
import { APP_ROOT } from "../shell/appRoot.js";

/** The first tools release that holds OpenSSH (`scripts/build_openssh.py`). */
export const OPENSSH_SINCE_TOOLS = 4;

/**
 * The tools release this build bundles: `toolsDownloadVersion`, or
 * `toolsVersion` when `product.json` states none. They differ between a tools
 * change landing and its release being tagged and pinned
 * (`scripts/fetch-binaries.mjs`).
 */
export function bundledToolsRelease(
	product: DevhubProduct = devhubProduct(),
): string {
	return product.toolsDownloadVersion ?? product.toolsVersion ?? "";
}

/**
 * Whether `product.json` declares a tools release with OpenSSH in it. A
 * build that bundles an earlier one has no ssh, and its SSH Workspaces fail
 * with `bundledSshMissing`'s reason; nothing looks for another ssh.
 */
export function bundlesOpenssh(
	product: DevhubProduct = devhubProduct(),
): boolean {
	return Number(bundledToolsRelease(product)) >= OPENSSH_SINCE_TOOLS;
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
export function bundledSshMissing(
	sshPath: string,
	product: DevhubProduct = devhubProduct(),
): string {
	const lead =
		`This build of DevHub has no ssh (${sshPath} is missing), and SSH ` +
		"Workspaces run DevHub's own OpenSSH, never one from the PATH.";
	if (!bundlesOpenssh(product)) {
		const release = bundledToolsRelease(product);
		return (
			`${lead} It was built with DevHub's tools-${release}, which has no ` +
			`OpenSSH: that comes in tools-${String(OPENSSH_SINCE_TOOLS)}, and ` +
			"SSH Workspaces cannot run until a build bundles it. Local " +
			"Workspaces are unaffected."
		);
	}
	return (
		`${lead} A packaged DevHub carries one; in a checkout, ` +
		"`pnpm --filter @devhub/desktop build:binaries` fetches it."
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
