/**
 * An SSH login's origin, `ssh://<host>` (`docs/secrets.md`, "SSH"): the host
 * as ssh's password prompt names it, lower-cased; no user, port or path.
 *
 * It is a DNS name, so its case says nothing. A machine's id keeps the case
 * (`machineId.ts`): it holds what `ssh` is given, and an alias of
 * `~/.ssh/config` written in another case is another alias.
 */

const SCHEME = "ssh://";

export function sshOrigin(host: string): string {
  return `${SCHEME}${host.toLowerCase()}`;
}

/** Undefined: `origin` is not an ssh login's. */
export function sshLoginHost(origin: string): string | undefined {
  return /^ssh:\/\/([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])\/?$/u
    .exec(origin)?.[1]
    ?.toLowerCase();
}

/** Whether `text` is written as an ssh login's origin, a good one or not. */
export function meantForSsh(text: string): boolean {
  return text.startsWith("ssh:");
}
