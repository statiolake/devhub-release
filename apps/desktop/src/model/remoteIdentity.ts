/** Which repository a git remote names, however its URL is written. */

import { withoutQuery } from "./urlText.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import type { RemoteIdentity } from "./location.js";
import {
  parseGitHubRepositoryUrl,
  type RepositoryReference,
  repositoryUrl,
} from "./github.js";

/** A repository's name or path without the `.git` a remote may end it with. */
export function withoutGitSuffix(name: string): string {
  return name.replace(/\.git$/iu, "");
}

type RemoteScheme = "bare" | "scp" | "http" | "https" | "ssh";

const DEFAULT_PORTS: Readonly<Record<RemoteScheme, number | undefined>> = {
  bare: undefined,
  scp: undefined,
  http: 80,
  https: 443,
  ssh: 22,
};

function normalizeAuthority(authority: string): [string, number | undefined] {
  const trimmed = authority.trim();
  const colon = trimmed.lastIndexOf(":");
  if (colon > 0) {
    const host = trimmed.slice(0, colon);
    const port = trimmed.slice(colon + 1);
    if (host.length > 0 && port.length > 0 && /^[0-9]+$/.test(port)) {
      return [host, Number.parseInt(port, 10)];
    }
  }
  if (trimmed.length === 0) {
    throw invalid(DomainErrorCode.InvalidRemote);
  }
  return [trimmed, undefined];
}

/**
 * A normalised remote identity. Credentials, scheme, leading slash and a
 * trailing `.git` are deliberately absent, so HTTPS and SSH aliases compare
 * equal without touching Git or the network.
 */
export function remoteIdentity(input: string): RemoteIdentity {
  const raw = input.trim();
  if (raw.length === 0 || raw.includes("\0")) {
    throw invalid(DomainErrorCode.InvalidRemote);
  }
  const url = withoutQuery(raw);

  let authority: string;
  let path: string;
  let scheme: RemoteScheme;
  const schemeMatch = /^(https|http|ssh):\/\/(.*)$/.exec(url);
  if (!url.includes("://")) {
    // As git reads it: a `:` before any `/` ends a host.
    const colon = /^[^/:]*:/.test(url) ? url.indexOf(":") : -1;
    if (colon >= 0) {
      // The user may be left to ssh's own settings (`gh:acme/app`).
      const at = url.slice(0, colon).lastIndexOf("@");
      authority = url.slice(at + 1, colon);
      path = url.slice(colon + 1);
      scheme = "scp";
    } else {
      const slash = url.indexOf("/");
      if (slash < 0) {
        throw invalid(DomainErrorCode.InvalidRemote);
      }
      authority = url.slice(0, slash);
      path = url.slice(slash + 1);
      scheme = "bare";
    }
  } else if (schemeMatch) {
    scheme = schemeMatch[1] as RemoteScheme;
    const rest = schemeMatch[2] ?? "";
    const slash = rest.indexOf("/");
    if (slash < 0) {
      throw invalid(DomainErrorCode.InvalidRemote);
    }
    const rawAuthority = rest.slice(0, slash);
    const at = rawAuthority.lastIndexOf("@");
    authority = at >= 0 ? rawAuthority.slice(at + 1) : rawAuthority;
    path = rest.slice(slash + 1);
  } else {
    throw invalid(DomainErrorCode.InvalidRemote);
  }

  const [rawHost, rawPort] = normalizeAuthority(authority);
  const defaultPort = DEFAULT_PORTS[scheme];
  const port =
    defaultPort !== undefined && rawPort === defaultPort ? undefined : rawPort;

  const normalizedPath = withoutGitSuffix(
    path.trim().replace(/^\/+/, "").replace(/\/+$/, ""),
  );
  const host = rawHost.trim();
  if (
    host.length === 0 ||
    normalizedPath.length === 0 ||
    /\s/.test(host) ||
    /\s/.test(normalizedPath) ||
    normalizedPath
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    throw invalid(DomainErrorCode.InvalidRemote);
  }

  const lowerHost = host.toLowerCase();
  const finalPath =
    lowerHost === "github.com" ? normalizedPath.toLowerCase() : normalizedPath;
  const finalAuthority =
    port === undefined ? lowerHost : `${lowerHost}:${port}`;
  return `${finalAuthority}/${finalPath}` as RemoteIdentity;
}

/** The identity a clone's remote has when it is this GitHub repository, however its URL is written. */
export function gitHubRemote(repository: RepositoryReference): RemoteIdentity {
  return remoteIdentity(repositoryUrl(repository));
}

/**
 * The GitHub repository a remote is; nothing for any other host (one of the
 * person's own, an ssh alias), so nothing is asked or linked by a guess.
 */
export function gitHubRepositoryOf(
  remote: RemoteIdentity,
): RepositoryReference | undefined {
  return parseGitHubRepositoryUrl(`https://${remote}`);
}
