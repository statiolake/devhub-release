/**
 * `[[ssh.keys]]` (`docs/secrets.md`, "SSH"; `docs/decisions/secrets.md`,
 * records 2 and 3): the rules of the SSH keys DevHub uses, which are
 * declared in `configTables/ssh.ts`.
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

import type { SshKeyEntry } from "./configTables/ssh.js";
import type { ValueRefusal } from "./configTables/declare.js";
import {
  isAbsoluteOrBelowHome,
  ABSOLUTE_OR_BELOW_HOME_WORDS,
} from "./homePath.js";

/** A key of an entry, as a sentence names it: only one it has. */
const named = (key: keyof SshKeyEntry) => `\`${key}\``;

/** What an entry takes, as its refusal says it. */
export const SSH_KEYS_RULE = `\`[[ssh.keys]]\` の各項目は ${named("key")}（秘密鍵の参照）か ${named("file")}（鍵のファイル: ${ABSOLUTE_OR_BELOW_HOME_WORDS}）のどちらか一方と、要るなら ${named("passphrase")}（パスフレーズの参照）を書きます。${named("hosts")} は ${named("key")} の鍵だけに書け、ホスト名（build.example.com）を 1 つ以上並べます。`;

/**
 * A host name as `hosts` takes one: no spaces, no pattern, no user or port.
 * It is the name ssh keeps the host's key under, which is not what `ssh` is
 * given to reach it (`sshHost`: an alias, a user, a port), nor what its
 * password prompt says (`sshLogin.ts`): three names, each with its own shape.
 */
const HOST = /^[A-Za-z0-9._:\-[\]]+$/u;

/**
 * What is wrong with an entry whose values are each of their kind, its references references, with the key it is
 * about (`key`, `hosts[1]`), or undefined.
 */
export function sshKeyProblem(
  entry: SshKeyEntry,
): Required<Pick<ValueRefusal, "at" | "hint">> | undefined {
  if ((entry.key === undefined) === (entry.file === undefined))
    return {
      at: [],
      hint: 'key (秘密鍵の参照) か file (鍵のファイルのパス) のどちらか一方を書いてください: key = "devhub://ssh/<名前>" か file = "~/.ssh/id_ed25519"。',
    };
  if (entry.file !== undefined && !isAbsoluteOrBelowHome(entry.file))
    return {
      at: ["file"],
      hint: `file ${JSON.stringify(entry.file)} は${ABSOLUTE_OR_BELOW_HOME_WORDS}で書いてください（ssh がパスフレーズを聞くときに見せるパスと照らし合わせるため）。`,
    };
  if (entry.file !== undefined && entry.hosts !== undefined)
    return {
      at: ["hosts"],
      hint: "hosts は key の鍵にだけ書けます（file の鍵をホストで限ることは、まだできません）。ホストで限るなら、鍵を DevHub の保存先に入れて key で指してください。",
    };
  const hosts = entry.hosts ?? [];
  for (const [index, host] of hosts.entries())
    if (!HOST.test(host) || host.includes("@"))
      return {
        at: ["hosts", index],
        hint: `hosts の ${JSON.stringify(host)} はホスト名ではありません。ssh の known_hosts に載る名前（build.example.com、10.0.0.5）を、ユーザーやパターンなしで書いてください。`,
      };
  if (entry.hosts !== undefined && hosts.length === 0)
    return {
      at: ["hosts"],
      hint: "hosts が空です。どのホストにも使うなら hosts を書かず、限るならホスト名を 1 つ以上書いてください。",
    };
  return undefined;
}
