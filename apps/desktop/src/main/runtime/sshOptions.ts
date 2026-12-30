import { join } from "node:path";
import { chooseSocketDirectory, socketFits } from "./socketDirectory.js";

/**
 * Of `%C` as OpenSSH expands it: a SHA-1 of `(local host, remote host, port,
 * user)` in hex. A constant, because the length of the path is decided before
 * any host is contacted.
 */
const CONTROL_TOKEN_LENGTH = 40;

/**
 * `ControlMaster` listens on `<path>.<16 random characters>` and renames that
 * into place (OpenSSH's `muxserver_listen`), so the socket that must fit is
 * seventeen bytes longer than the one named.
 */
const CONTROL_BIND_SUFFIX = `.${"X".repeat(16)}`;

const LONGEST_CONTROL_NAME =
	"C".repeat(CONTROL_TOKEN_LENGTH) + CONTROL_BIND_SUFFIX;

/** How long a master outlives the last command on it. */
const CONTROL_PERSIST = "10m";

/** The master's liveness check: this often, and this many missed. */
const KEEPALIVE_SECONDS = 15;

const KEEPALIVE_MISSES = 3;

/**
 * How long OpenSSH waits on any read during authentication:
 * `ServerAliveInterval` × `ServerAliveCountMax`.
 */
export const AUTHENTICATION_READ_SECONDS = KEEPALIVE_SECONDS * KEEPALIVE_MISSES;

/**
 * Where the control socket for a profile lives. On macOS the folder under
 * `~/Library/Application Support/…` is usually too long, and the short one is
 * taken.
 *
 * It throws where neither fits, because the alternative is `ssh` failing on
 * every command with a message about a listener nobody asked for
 * (`unix_listener: path too long`).
 */
export function chooseControlDirectory(
	userDataDirectory: string,
	home: string,
	platform: NodeJS.Platform = process.platform,
): string {
	const { directory, refusal } = chooseSocketDirectory({
		userDataDirectory,
		home,
		folder: "mux",
		longest: LONGEST_CONTROL_NAME,
		platform,
		use: { message: "ssh control", shown: "ssh の接続に使う" },
	});
	if (refusal !== undefined) throw refusal;
	return directory;
}

export function controlPathOf(directory: string): string {
	return join(directory, LONGEST_CONTROL_NAME);
}

export function fitsControlPath(directory: string): boolean {
	return socketFits(directory, LONGEST_CONTROL_NAME);
}

/**
 * `open`: the one ssh that builds the master. `hold`: the one that waits for a
 * Tailscale sign-in.
 */
export type SshPurpose = "command" | "open" | "hold";

/**
 * What is absent is deliberate. `-F`: the default `~/.ssh/config` is exactly
 * what must be read, because the host is usually an alias and not a hostname.
 * `StrictHostKeyChecking`: that is the person's decision, and a runtime that
 * quietly set it to `no` would be answering a security question on their
 * behalf. `ProxyCommand` and `ProxyJump`: they are how a lot of real hosts are
 * reached.
 *
 * `BatchMode=yes` is not a hardening flag, it is load-bearing: DevHub's own ssh
 * has no pane to prompt in, so it must fail rather than sit at a password
 * prompt no one can see. With an askpass, every prompt goes to DevHub
 * (`docs/secrets.md`, "SSH").
 */
export function sshOptionArgv(
	// `undefined` is a connection beside the master: said out loud rather than
	// left out, because a `~/.ssh/config` that sets `ControlMaster` would
	// otherwise put it back on the master it exists to avoid.
	controlDirectory: string | undefined,
	/**
	 * An opening and a hold have banners on, because a Tailscale check is one. A
	 * hold has no read timeout (`AUTHENTICATION_READ_SECONDS`): a held
	 * authentication reads nothing until the person has signed in.
	 *
	 * These are options and not appended overrides: ssh keeps the *first* value of
	 * a repeated `-o`.
	 */
	purpose: SshPurpose = "command",
	askpass = false,
	/**
	 * Named here because a host's `IdentityAgent` in ssh_config overrides
	 * `SSH_AUTH_SOCK`, and the command line overrides both.
	 */
	identityAgent?: string,
): string[] {
	return [
		"-o",
		askpass ? "BatchMode=no" : "BatchMode=yes",
		...(askpass ? ["-o", "NumberOfPasswordPrompts=1"] : []),
		...(identityAgent === undefined
			? []
			: ["-o", `IdentityAgent="${identityAgent}"`]),
		// A person's `LogLevel ERROR` would hide the banner the check is.
		...(purpose === "command" ? [] : ["-o", "LogLevel=INFO"]),
		...(controlDirectory === undefined
			? ["-o", "ControlMaster=no", "-o", "ControlPath=none"]
			: [
					"-o",
					"ControlMaster=auto",
					"-o",
					controlPathOption(join(controlDirectory, "%C")),
					"-o",
					`ControlPersist=${CONTROL_PERSIST}`,
				]),
		...(purpose === "hold"
			? ["-o", "ServerAliveInterval=0"]
			: [
					"-o",
					`ServerAliveInterval=${String(KEEPALIVE_SECONDS)}`,
					"-o",
					`ServerAliveCountMax=${String(KEEPALIVE_MISSES)}`,
				]),
		"-o",
		"ConnectTimeout=10",
	];
}

/**
 * Quoted, since ssh splits a value at spaces, and the preferred directory is
 * under `~/Library/Application Support`.
 */
export function controlPathOption(socket: string): string {
	return `ControlPath="${socket}"`;
}
