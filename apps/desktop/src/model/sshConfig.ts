/**
 * The hosts a person has already written down in `~/.ssh/config`, for the
 * picker to offer: typing `deploy@build.example.com` to reach a machine they
 * already call `build` would be saying it twice.
 *
 * This reads the file's *shape*, not its meaning. `Host` and `Include` are the
 * only keywords that shape it, `HostName` and `User` are read to be shown, and
 * everything else is a line it steps over. That is deliberate: OpenSSH's
 * grammar is large, its precedence rules are subtle, and a parser that
 * half-understood `Match` would quietly offer the wrong machine. Offering a
 * name that turns out not to work is a mistake the person can see and correct;
 * offering the wrong machine is not.
 *
 * Nothing here touches the filesystem: `Include` is resolved by the caller,
 * which hands the contents back in.
 */

import type { Mutable } from "./mutable.js";

/**
 * The alias is what travels back when the row is chosen: `ssh` resolves it, and
 * DevHub resolving it too would be a second answer that can disagree the first
 * time somebody edits a `ProxyJump` or a `HostName`. The rest is shown, never
 * sent, so a person with six aliases can tell which is which.
 */
export interface SshConfigHost {
  readonly alias: string;
  readonly hostName?: string;
  readonly user?: string;
}

export interface SshConfigInclude {
  readonly pattern: string;
}

export interface SshConfigContents {
  readonly hosts: readonly SshConfigHost[];
  readonly includes: readonly SshConfigInclude[];
}

/**
 * The way OpenSSH splits a `Host`'s patterns and an `Include`'s: on whitespace,
 * with double quotes grouping (`Include "~/.ssh/my configs/*"`).
 */
function splitArguments(rest: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;
  for (const character of rest) {
    if (character === '"') {
      quoted = !quoted;
      started = true;
      continue;
    }
    if (!quoted && /\s/.test(character)) {
      if (started) values.push(current);
      current = "";
      started = false;
      continue;
    }
    current += character;
    started = true;
  }
  if (started) values.push(current);
  return values;
}

/**
 * Nothing for a blank line or a comment.
 *
 * OpenSSH accepts `Host foo`, `Host=foo` and `Host = foo` alike, and its
 * keywords are case-insensitive. A comment is a line whose first non-blank
 * character is `#`: to OpenSSH one in the middle of a line is none.
 */
function keywordOf(
  line: string,
): { keyword: string; rest: string } | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) return undefined;
  const match = /^([A-Za-z][A-Za-z0-9-]*)\s*=?\s*(.*)$/.exec(trimmed);
  if (!match) return undefined;
  return { keyword: match[1]!.toLowerCase(), rest: match[2] ?? "" };
}

/**
 * `Host *` is settings for everything, and `Host *.example.com` settings for a
 * family: neither is a machine anybody can connect to. A negation (`!build`) is
 * a subtraction from a pattern, and no name either.
 */
function isPattern(alias: string): boolean {
  return alias.includes("*") || alias.includes("?") || alias.startsWith("!");
}

/**
 * `HostName` and `User` belong to every alias the block's `Host` line named, by
 * OpenSSH's own rule: `Host a b` is two rows with the same hostname.
 */
export function parseSshConfig(text: string): SshConfigContents {
  const hosts: SshConfigHost[] = [];
  const includes: SshConfigInclude[] = [];
  let open: Mutable<SshConfigHost>[] = [];

  for (const line of text.split(/\r?\n/)) {
    const parsed = keywordOf(line);
    if (!parsed) continue;
    if (parsed.keyword === "host") {
      open = [];
      for (const alias of splitArguments(parsed.rest)) {
        if (isPattern(alias)) continue;
        const entry = { alias };
        open.push(entry);
        hosts.push(entry);
      }
      continue;
    }
    if (parsed.keyword === "include") {
      for (const pattern of splitArguments(parsed.rest)) {
        includes.push({ pattern });
      }
      continue;
    }
    if (parsed.keyword === "hostname" || parsed.keyword === "user") {
      const value = splitArguments(parsed.rest)[0];
      if (value === undefined) continue;
      for (const entry of open) {
        // The first one wins, which is OpenSSH's rule for every keyword.
        if (parsed.keyword === "hostname") entry.hostName ??= value;
        else entry.user ??= value;
      }
    }
  }

  return { hosts, includes };
}

/**
 * The first mention of an alias wins, in the order the files were read:
 * OpenSSH's own precedence, so `build` in the picker is the one `ssh build`
 * would reach. `Include` is usually the *first* line of a config for exactly
 * that reason.
 */
export function collectSshHosts(
  files: readonly SshConfigContents[],
): readonly SshConfigHost[] {
  const byAlias = new Map<string, SshConfigHost>();
  for (const file of files) {
    for (const host of file.hosts) {
      if (!byAlias.has(host.alias)) byAlias.set(host.alias, host);
    }
  }
  return [...byAlias.values()];
}
