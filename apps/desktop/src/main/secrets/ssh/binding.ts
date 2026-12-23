/**
 * What a connection to DevHub's SSH agent proves of the host it is for, and
 * of what it asks signed. The one rule, on every road (DevHub's own socket,
 * an Agent's; a key DevHub holds, one another agent holds): what counts as
 * signed for a host is the login of the ssh session bound to that host's key,
 * and nothing else (`docs/decisions/secrets.md`, record 25).
 */

import { WireReader } from "./sshWire.js";

/** A connection's binding to a host, as `session-bind@openssh.com` said it. */
export interface SessionBinding {
	readonly hostKey: Buffer;
	readonly sessionId: Buffer;
	/** The request comes from the far host of an ssh that forwards the agent. */
	readonly forwarding: boolean;
}

/** What a signature is for, as far as its connection proves it. */
export type SignedFor =
	/** The login of the connection's own session, to the host whose key this is. */
	| { readonly kind: "login"; readonly hostKey: Buffer }
	/** No host can be told. */
	| {
			readonly kind: "unknown";
			readonly why: "unbound" | "forwarded" | "not-its-login";
	  };

/** What a signature of `data` with the key `blob` is for, on a connection bound as `binding` says. */
export function signedFor(
	binding: SessionBinding | undefined,
	blob: Buffer,
	data: Buffer,
): SignedFor {
	if (binding === undefined) return { kind: "unknown", why: "unbound" };
	if (binding.forwarding) return { kind: "unknown", why: "forwarded" };
	return isLogin(binding, blob, data)
		? { kind: "login", hostKey: binding.hostKey }
		: { kind: "unknown", why: "not-its-login" };
}

/** `SSH_MSG_USERAUTH_REQUEST` (RFC 4252). */
const USERAUTH_REQUEST = 50;
/** The method whose request names the host's key too (OpenSSH's `PROTOCOL`, 8.9 and later). */
const HOSTBOUND = "publickey-hostbound-v00@openssh.com";

/**
 * Whether `data` is the public key login (RFC 4252, section 7) with the key
 * `blob` in the session `binding` names; one that names the host's key names
 * the bound one.
 */
function isLogin(binding: SessionBinding, blob: Buffer, data: Buffer): boolean {
	try {
		const reader = new WireReader(data);
		if (!reader.string().equals(binding.sessionId)) return false;
		if (reader.byte() !== USERAUTH_REQUEST) return false;
		reader.text(); // the user there
		if (reader.text() !== "ssh-connection") return false;
		const method = reader.text();
		if (method !== "publickey" && method !== HOSTBOUND) return false;
		if (!reader.boolean()) return false;
		reader.text(); // the signature's algorithm
		if (!reader.string().equals(blob)) return false;
		if (method === HOSTBOUND && !reader.string().equals(binding.hostKey))
			return false;
		return reader.left === 0;
	} catch {
		// Not of a login's form: it ends before its fields do.
		return false;
	}
}
