/**
 * An SSH login's origin, `ssh://<host>` (`docs/secrets.md`, "SSH"): the host
 * as ssh's password prompt names it, lower-cased; no user, port or path.
 *
 * It is a DNS name, so its case says nothing. A machine's id keeps the case
 * (`machineId.ts`): it holds what `ssh` is given, and an alias of
 * `~/.ssh/config` written in another case is another alias.
 */

const SCHEME = "ssh://";

/** The origin of the logins of `host`. */
export function sshOrigin(host: string): string {
  return `${SCHEME}${host.toLowerCase()}`;
}

/** The host whose logins `origin` is for; undefined: it is not such an origin. */
export function sshLoginHost(origin: string): string | undefined {
  return /^ssh:\/\/([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])\/?$/u
    .exec(origin)?.[1]
    ?.toLowerCase();
}

/** Whether `text` was meant as one, right or not. */
export function meantForSsh(text: string): boolean {
  return text.startsWith("ssh:");
}
