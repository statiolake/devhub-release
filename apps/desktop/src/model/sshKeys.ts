/**
 * `[[ssh.keys]]` (`docs/secrets.md`, "SSH"; `docs/decisions/secrets.md`,
 * records 2 and 3): the SSH keys DevHub uses, typed by one schema
 * (`SSH_KEY_SCHEMA`, the one schema language of `schema.ts`) and the few
 * rules between its keys that a schema does not say (`sshKeyProblem`).
 *
 *     [[ssh.keys]]
 *     key = "devhub://ssh/deploy"             # a private key, held only in memory
 *     passphrase = "devhub://ssh/deploy-pass" # when the stored key is encrypted
 *     hosts = ["build.example.com"]           # the only hosts it signs for
 *
 *     [[ssh.keys]]
 *     file = "~/.ssh/id_ed25519"              # a key on disk, read where it is
 *     passphrase = "op://Private/Laptop SSH/passphrase"
 *
 * - `key`: a secret reference to the private key's text. DevHub's own SSH
 *   agent holds it in memory and signs with it (`main/secrets/ssh/`).
 * - `file`: a key file on this machine. With a `passphrase`, DevHub's
 *   agent reads and decrypts it itself and signs with it, so ssh never asks
 *   for the passphrase and the passphrase never leaves DevHub; without one,
 *   it is ssh's to read as ever.
 * - `passphrase`: a reference to the key's passphrase.
 * - `hosts`: for a `key`, the only hosts it signs for, as ssh names them
 *   in known_hosts. Not (yet) for a `file`.
 */

import { secretRefProblem } from "./secretRef.js";
import type { Schema, ValueOf } from "./schema.js";

export const SSH_KEY_SCHEMA = {
  type: "object",
  description:
    "One SSH key DevHub uses: `key` (a reference) or `file` (a path).",
  keys: {
    key: {
      schema: {
        type: "string",
        description:
          "A secret reference to the private key's text (OpenSSH's own format or PEM).",
      },
      optional: true,
    },
    file: {
      schema: {
        type: "string",
        description:
          "The path of a private key file; with `passphrase`, DevHub's agent decrypts it and signs with it.",
      },
      optional: true,
    },
    passphrase: {
      schema: {
        type: "string",
        description: "A secret reference to the key's passphrase.",
      },
      optional: true,
    },
    hosts: {
      schema: {
        type: "list",
        of: { type: "string" },
        description: "For `key`: the only hosts it signs for.",
      },
      optional: true,
    },
  },
} as const satisfies Schema;

/** One `[[ssh.keys]]` entry, as the schema admits it. */
export type SshKeyEntry = ValueOf<typeof SSH_KEY_SCHEMA>;

/**
 * `[ssh]`: how DevHub's own ssh authenticates, beside what it needs no
 * setting for (a password is a login of origin `ssh://<host>`; a host
 * reached through Tailscale SSH authenticates on the server's side).
 *
 * - `keys`: the keys DevHub's own agent holds.
 * - `agent`: the person's ssh-agent DevHub's own ssh passes everything
 *   else through to (1Password's, say), in place of the `SSH_AUTH_SOCK`
 *   DevHub was started with. For DevHub's own connections only: an
 *   Agent's socket passes through to `SSH_AUTH_SOCK` as ever
 *   (`docs/decisions/secrets.md`, record 9).
 */
export interface SshConfig {
  readonly keys: readonly SshKeyEntry[];
  /** An absolute or `~/` path of a Unix socket; undefined: `SSH_AUTH_SOCK`. */
  readonly agent: string | undefined;
}

export const DEFAULT_SSH_CONFIG: SshConfig = { keys: [], agent: undefined };

export const SSH_CONFIG_KEYS = ["agent", "keys"] as const;

/** What is wrong with `[ssh] agent`, or undefined. */
export function sshAgentProblem(agent: string): string | undefined {
  if (!/^(\/|~\/)./u.test(agent))
    return `agent ${JSON.stringify(agent)} は、ssh-agent のソケットの絶対パスか ~/ で始まるパスで書いてください (例: 1Password の SSH エージェントなら "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock")。`;
  if (/[\0\n]/u.test(agent))
    return "agent のパスに改行や NUL は書けません。ssh-agent のソケットのパスを 1 行で書いてください。";
  return undefined;
}

/** A host name as `hosts` takes one: no spaces, no pattern, no user or port. */
const HOST = /^[A-Za-z0-9._:\-[\]]+$/u;

/**
 * What is wrong with an entry the schema admitted, with the key it is
 * about (`key`, `hosts[1]`), or undefined.
 */
export function sshKeyProblem(
  entry: SshKeyEntry,
): { readonly at: string; readonly problem: string } | undefined {
  if ((entry.key === undefined) === (entry.file === undefined))
    return {
      at: "",
      problem:
        'key (秘密鍵の参照) か file (鍵のファイルのパス) のどちらか一方を書いてください: key = "devhub://ssh/<名前>" か file = "~/.ssh/id_ed25519"。',
    };
  if (entry.key !== undefined) {
    const problem = secretRefProblem(entry.key);
    if (problem !== undefined) return { at: ".key", problem };
  }
  if (entry.passphrase !== undefined) {
    const problem = secretRefProblem(entry.passphrase);
    if (problem !== undefined) return { at: ".passphrase", problem };
  }
  if (entry.file !== undefined && !/^(\/|~\/)/u.test(entry.file))
    return {
      at: ".file",
      problem: `file ${JSON.stringify(entry.file)} は絶対パスか ~/ で始まるパスで書いてください (ssh がパスフレーズを聞くときに見せるパスと照らし合わせるため)。`,
    };
  if (entry.file !== undefined && entry.hosts !== undefined)
    return {
      at: ".hosts",
      problem:
        "hosts は key の鍵にだけ書けます (file の鍵をホストで限ることは、まだできません)。ホストで限るなら、鍵を DevHub の保存先に入れて key で指してください。",
    };
  const hosts = entry.hosts ?? [];
  for (const [index, host] of hosts.entries())
    if (!HOST.test(host) || host.includes("@"))
      return {
        at: `.hosts[${String(index)}]`,
        problem: `hosts の ${JSON.stringify(host)} はホスト名ではありません。ssh の known_hosts に載る名前 (build.example.com、10.0.0.5) を、ユーザーやパターンなしで書いてください。`,
      };
  if (entry.hosts !== undefined && hosts.length === 0)
    return {
      at: ".hosts",
      problem:
        "hosts が空です。どのホストにも使うなら hosts を書かず、限るならホスト名を 1 つ以上書いてください。",
    };
  return undefined;
}

/** `~/` of a `file` (or of `[ssh] agent`) against `home`. */
export function expandHomePath(file: string, home: string): string {
  return file.startsWith("~/") ? `${home}/${file.slice(2)}` : file;
}

/** The secret references the entries name, each with its settings path. */
export function sshReferences(
  keys: readonly SshKeyEntry[],
): { readonly ref: string; readonly path: string }[] {
  return keys.flatMap((entry, index) => [
    ...(entry.key === undefined
      ? []
      : [{ ref: entry.key, path: `ssh.keys[${String(index)}].key` }]),
    ...(entry.passphrase === undefined
      ? []
      : [
          {
            ref: entry.passphrase,
            path: `ssh.keys[${String(index)}].passphrase`,
          },
        ]),
  ]);
}
