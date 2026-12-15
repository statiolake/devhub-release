/**
 * What a browser tab's container is, and its name — one definition, read by
 * the strip, the address bar, the Agent's words and the comments
 * (`docs/browser.md`, "Containers").
 *
 * - **The full session** (container 0): DevHub's kept profile, the one the
 *   person signs in with.
 * - **A secret container**: an in-memory profile of its own, nothing of it
 *   kept. It has an owner and a name, `<owner>:<name>`: the person's are
 *   numbered (1, 2, 3 …); an Agent's are in the Agent's own namespace,
 *   named by it, reached by no other Agent, and gone with the Agent.
 * - **A folder's local files**: the in-memory profile 内蔵ブラウザで開く
 *   opened a trusted folder's HTML file in (`main/browser/localFiles.ts`).
 *   It serves that folder's files and no other, and sees no sign-in's
 *   cookies. Numbered among the secret containers (a number names it to an
 *   Agent), but not one: it is that folder's.
 */

/** The fields of a tab that say its container. */
export interface ContainerFacts {
  readonly container: number;
  /** The trusted folder whose files its container serves, by real path. */
  readonly folder?: string;
  /** The Agent whose container it is, as the Sidebar names it; absent: the person's. */
  readonly owner?: string;
  /** An Agent's container's name in its namespace. */
  readonly containerName?: string;
}

/** The name an Agent gives the full session where it names a container. */
export const FULL_SESSION_NAME = "full";

/** What an Agent may call a container of its own. */
export const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u;

export type BrowserContainer =
  | { readonly kind: "full" }
  | {
      readonly kind: "secret";
      readonly number: number;
      /** An Agent's: whose, and its name there. */
      readonly owner?: string;
      readonly name?: string;
    }
  | {
      readonly kind: "local";
      readonly number: number;
      readonly folder: string;
    };

export function containerOf(tab: ContainerFacts): BrowserContainer {
  if (tab.folder !== undefined)
    return { kind: "local", number: tab.container, folder: tab.folder };
  if (tab.container === 0) return { kind: "full" };
  return {
    kind: "secret",
    number: tab.container,
    ...(tab.owner === undefined || tab.containerName === undefined
      ? {}
      : { owner: tab.owner, name: tab.containerName }),
  };
}

/** The last name of a path, as the strip says a folder. */
function folderName(path: string): string {
  const parts = path.split(/[/\\]/u).filter((part) => part.length > 0);
  return parts.at(-1) ?? path;
}

/** How the strip and the address bar name a container: short, and in full. */
export function containerLabel(tab: ContainerFacts): {
  readonly short: string;
  readonly full: string;
} {
  const container = containerOf(tab);
  switch (container.kind) {
    case "full":
      return {
        short: "Full Session",
        full: "Full Session: 保持しているサインインのあるプロファイル",
      };
    case "secret":
      return container.owner === undefined
        ? {
            short: `シークレット ${String(container.number)}`,
            full: `Secret container ${String(container.number)}: このタブの内容は何も残らない`,
          }
        : {
            short: `${container.owner}:${container.name ?? ""}`,
            full: `${container.owner} のシークレットコンテナ ${container.name ?? ""}: このタブの内容は何も残らず、このエージェントが終わると閉じる`,
          };
    case "local":
      return {
        short: `ローカル ${folderName(container.folder)}`,
        full: `${container.folder} のローカルファイル: サインインとは別の領域で、このフォルダのファイルだけを開く。何も残らない`,
      };
  }
}

/** How an Agent is told a tab's container, after "a tab in". */
export function containerWords(tab: ContainerFacts): string {
  const container = containerOf(tab);
  switch (container.kind) {
    case "full":
      return "the full session";
    case "secret":
      return container.name === undefined
        ? `secret container ${String(container.number)}`
        : `your secret container ${container.name}`;
    case "local":
      return `container ${String(container.number)}, the local files of ${container.folder} (only that folder's files, no sign-in)`;
  }
}
