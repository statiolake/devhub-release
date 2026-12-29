/**
 * What DevHub sets on every ssh it runs, and where a host's control socket
 * is: arithmetic and argv, with nothing held.
 */

import { join } from "node:path";
import { chooseSocketDirectory, socketFits } from "./socketDirectory.js";

/**
 * How long OpenSSH expands `%C` to.
 *
 * A SHA-1 of `(local host, remote host, port, user)` in hex. It is a constant
 * because the length of the path is decided before any host is contacted.
 */
const CONTROL_TOKEN_LENGTH = 40;

/**
 * What the master adds to the path while it binds.
 *
 * `ControlMaster` listens on `<path>.<16 random characters>` and renames that
 * into place (OpenSSH's `muxserver_listen`), so the socket that must fit is
 * seventeen bytes longer than the one named.
 */
const CONTROL_BIND_SUFFIX = `.${"X".repeat(16)}`;

/** The longest name OpenSSH puts in the directory: `%C` expanded, and what it binds under first. */
const LONGEST_CONTROL_NAME =
	"C".repeat(CONTROL_TOKEN_LENGTH) + CONTROL_BIND_SUFFIX;

/** How long the multiplexed connection outlives the last command on it. */
const CONTROL_PERSIST = "10m";

/** The master's liveness check: a keepalive this often, this many missed. */
const KEEPALIVE_SECONDS = 15;

const KEEPALIVE_MISSES = 3;

/**
 * How long OpenSSH waits on any read during authentication: the keepalive's
 * whole budget. A check held on a connection that keeps its keepalive — the
 * master's own, when a rule checks every connection — is lost after this.
 */
export const AUTHENTICATION_READ_SECONDS = KEEPALIVE_SECONDS * KEEPALIVE_MISSES;

/**
 * Where the control socket for a profile lives, or why it cannot.
 *
 * `<userData>/mux/%C` is the first choice, because every other resource DevHub
 * keys on the profile and a second DevHub must not adopt the first one's
 * connection. On macOS that is well over a hundred characters under
 * `~/Library/Application Support/…` once the master's bind suffix is counted,
 * so `~/.devhub/mux/<profile>/%C` is the named fallback — short on any
 * machine. If even that does not fit, this throws and says both numbers,
 * because the alternative is `ssh` failing on every command with a message
 * about a listener nobody asked for.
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
		// `/`, 40 bytes of `%C` and 17 of the bind suffix follow the directory.
		longest: LONGEST_CONTROL_NAME,
		platform,
		use: { message: "ssh control", shown: "ssh の接続に使う" },
	});
	if (refusal !== undefined) throw refusal;
	return directory;
}

/**
 * The longest path OpenSSH will actually bind: `%C` at its expanded length,
 * plus the temporary suffix the master binds under first.
 */
export function controlPathOf(directory: string): string {
	return join(directory, LONGEST_CONTROL_NAME);
}

/** Whether a master can bind there: OpenSSH fails per command with `unix_listener: path too long` where it cannot. */
export function fitsControlPath(directory: string): boolean {
	return socketFits(directory, LONGEST_CONTROL_NAME);
}

/** What an ssh is started for: a command, the connection opened, or one held for a sign-in. */
export type SshPurpose = "command" | "open" | "hold";

/**
 * The options DevHub sets on every ssh it runs, and why each one is here.
 *
 * `-F` is deliberately absent: the default `~/.ssh/config` is exactly what must
 * be read, because the host is usually an alias and not a hostname.
 * `StrictHostKeyChecking` is deliberately absent too — that is the person's
 * decision, and a runtime that quietly set it to `no` would be answering a
 * security question on their behalf. `ProxyCommand` and `ProxyJump` are left
 * alone because they are how a lot of real hosts are reached.
 *
 * `BatchMode=yes` is not a hardening flag, it is load-bearing: DevHub's own ssh
 * has no pane to prompt in, so it must fail rather than sit at a password
 * prompt no one can see. With DevHub's SSH secrets (`askpass`,
 * `docs/secrets.md`, "SSH") it runs with `BatchMode=no` and the askpass
 * forced instead (`SSH_ASKPASS_REQUIRE=force`, in the environment
 * `SshRuntimeSecrets` gives), so every prompt goes to DevHub, which
 * answers it, puts it to the person while they wait on the opening, or
 * refuses at once — never to a terminal. One password prompt: a refused or
 * wrong answer is not asked again.
 */
export function sshOptionArgv(
	// `undefined` is the one-off connection: no master, and said out loud
	// rather than left out, because a `~/.ssh/config` that sets `ControlMaster`
	// would otherwise put DevHub back on the master this call exists to avoid.
	// See `#run`'s mux retry.
	controlDirectory: string | undefined,
	/**
	 * What the ssh is for. `command`: a command, over the master. `open`: the
	 * one ssh that builds the master (`SshRuntime#open`) — banners on, because
	 * a Tailscale check is one. `hold`: the connection that waits for a
	 * Tailscale sign-in — banners on, and no read timeout, because OpenSSH
	 * bounds every read during authentication by `ServerAliveInterval` ×
	 * `ServerAliveCountMax` (`AUTHENTICATION_READ_SECONDS`) and a held authentication reads
	 * nothing until the person has signed in. Options, not appended
	 * overrides: ssh keeps the *first* value of a repeated `-o`.
	 */
	purpose: SshPurpose = "command",
	askpass = false,
	/**
	 * DevHub's agent socket for the host (`SshRuntimeSecrets.connection`):
	 * named here because a host's `IdentityAgent` in ssh_config overrides
	 * `SSH_AUTH_SOCK`, and the command line overrides both. DevHub's socket
	 * passes through to the one ssh_config names.
	 */
	identityAgent?: string,
): string[] {
	return [
		"-o",
		askpass ? "BatchMode=no" : "BatchMode=yes",
		...(askpass ? ["-o", "NumberOfPasswordPrompts=1"] : []),
		// Quoted, as `ControlPath` below: the directory may have a space.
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

/** A socket path as an `-o` value: quoted, since ssh splits a
 * value at spaces, and the preferred directory is under
 * `~/Library/Application Support`. */
export function controlPathOption(socket: string): string {
	return `ControlPath="${socket}"`;
}
