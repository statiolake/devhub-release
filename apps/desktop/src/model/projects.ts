import { withoutGitSuffix } from "./remoteIdentity.js";
import { withoutQuery } from "./urlText.js";
import {
  type GitHubLogin,
  type RepositoryReference,
  repositoryUrl,
  isRepositorySpelled,
} from "./github.js";
import { joinPath, stripSlashes, isPartName } from "./pathNames.js";
/**
 * What a person means when they name a repository, and what it is called on
 * disk once it is cloned.
 */

/**
 * The directory `git clone <url>` would create; undefined when the URL says no
 * name.
 */
export function cloneDirectoryName(url: string): string | undefined {
  const trimmed = url.trim();
  if (trimmed.length === 0) return undefined;
  // An scp-style remote (`git@host:owner/repo.git`) has a colon where a URL has
  // a slash.
  const withoutTrailingSlashes = withoutQuery(trimmed).replace(/[/\\]+$/u, "");
  const last = withoutTrailingSlashes.split(/[/\\:]/u).at(-1) ?? "";
  const name = withoutGitSuffix(last);
  // A name that would escape the directory it is being put in is not a name.
  return isPartName(name) ? name : undefined;
}

/**
 * Where a folder typed as `name` goes, with `parent` the folder offered: a path
 * from the root is the answer by itself.
 */
export function typedIn(parent: string, name: string): string {
  if (name.startsWith("/") || name.startsWith("~")) return name;
  return joinPath(parent, name);
}

/**
 * `pending` is not `unknown`: DevHub has not been told yet, and a person told
 * "not signed in" would look for the wrong problem.
 */
export type CloneLogin = GitHubLogin | { readonly kind: "pending" };

/**
 * One value for the line under the field and for the call that clones, so that
 * the preview cannot describe one thing while the button does another.
 */
export type CloneTarget =
  | { readonly kind: "clone"; readonly url: string; readonly name: string }
  | { readonly kind: "unreadable"; readonly reason: string };

/** `https://`, `ssh://`, `git://` — anything that names its own transport. */
const HAS_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
/** `git@github.com:owner/repo.git`: scp's shape, which git takes as a remote. */
const SCP_REMOTE = /^[^/\s@]+@[^/\s:]+:/u;

export function githubCloneTarget({
  owner,
  repository,
}: RepositoryReference): CloneTarget {
  const name = withoutGitSuffix(repository);
  if (!isRepositorySpelled({ owner, repository: name })) {
    return {
      kind: "unreadable",
      reason:
        "GitHub のオーナーに使えるのは英字、数字、ダッシュ、アンダースコア (先頭は英字か数字)、リポジトリに使えるのはそれとドットだけです。",
    };
  }
  return {
    kind: "clone",
    url: `${repositoryUrl({ owner, repository: name })}.git`,
    name,
  };
}

/**
 * What `git clone` is handed, read the way `gh repo clone` reads it: a bare
 * name is the person's own repository, one slash is `owner/name` on GitHub, and
 * anything that names its own transport is taken as written.
 */
export function cloneTarget(typed: string, login: CloneLogin): CloneTarget {
  const trimmed = typed.trim();
  if (trimmed.length === 0) {
    return {
      kind: "unreadable",
      reason:
        "リポジトリを入力してください: 名前、owner/name、またはクローン URL。",
    };
  }

  if (HAS_SCHEME.test(trimmed) || SCP_REMOTE.test(trimmed)) {
    const name = cloneDirectoryName(trimmed);
    return name === undefined
      ? {
          kind: "unreadable",
          reason: "その URL はリポジトリを指していません。",
        }
      : { kind: "clone", url: trimmed, name };
  }

  const segments = stripSlashes(trimmed).split("/");
  if (segments.length === 2) {
    return githubCloneTarget({
      owner: segments[0] ?? "",
      repository: segments[1] ?? "",
    });
  }
  if (segments.length > 2) {
    return {
      kind: "unreadable",
      reason:
        "リポジトリ名でも URL でもありません。owner/name を試すか、クローン URL 全体を貼り付けてください。",
    };
  }

  const repository = segments[0] ?? "";
  switch (login.kind) {
    case "pending":
      return {
        kind: "unreadable",
        reason: `あなたの ${withoutGitSuffix(repository)} をクローンするため、サインイン中の GitHub アカウントを確認中…`,
      };
    case "unknown":
      return {
        kind: "unreadable",
        reason: `名前だけの場合は自分のリポジトリを指しますが、サインイン中の GitHub アカウントがわかりません: ${login.reason}。代わりに owner/${withoutGitSuffix(repository)} と入力してください。`,
      };
    case "login":
      return githubCloneTarget({ owner: login.login, repository });
  }
}
