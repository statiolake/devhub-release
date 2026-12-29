/**
 * What a browser tab's container is, what may be done in it, and its name —
 * one definition, which every tab holds and every road asks
 * (`docs/browser.md`, "The decisions, in one table").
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

import type { AgentId } from "./ids.js";
import { usesBrowser, type AgentGrant, FULL_SESSION_LABEL } from "./grants.js";
import { baseName } from "./pathNames.js";

/** The name an Agent gives the full session where it names a container. */
export const FULL_SESSION_NAME = "full";

/** How long a name an Agent gives a container of its own may be. */
const CONTAINER_NAME_MAX = 32;

/** What an Agent may call a container of its own (`isContainerName`), as a refusal says it. */
export const CONTAINER_NAME_RULE = `コンテナの名前に使えるのは、英字・数字・'.'・'_'・'-' の ${String(CONTAINER_NAME_MAX)} 文字まで。始めは英字か数字にする。${FULL_SESSION_NAME} は ${FULL_SESSION_LABEL} の名前なので使えない。`;

export function isContainerName(name: string): boolean {
  return (
    name.length <= CONTAINER_NAME_MAX &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name) &&
    name !== FULL_SESSION_NAME
  );
}

/** A tab's container, held by every tab in it. `number` names it among its browser's. */
export type BrowserContainer =
  | { readonly kind: "full"; readonly number: 0 }
  | {
      readonly kind: "secret";
      readonly number: number;
      /** An Agent's: whose, by id, and its name in that Agent's namespace; absent: the person's. */
      readonly of?: { readonly agent: AgentId; readonly name: string };
    }
  | {
      readonly kind: "local";
      readonly number: number;
      /** The trusted folder whose files it serves, by real path. */
      readonly folder: string;
    };

export const FULL_SESSION: BrowserContainer = { kind: "full", number: 0 };

/** Whether two of one browser's tabs are in the same container. */
export const sameContainer = (a: BrowserContainer, b: BrowserContainer) =>
  a.number === b.number;

/**
 * Whether what is done in it is kept: its sign-ins, a site's zoom and
 * permissions for good, its closed pages, its tabs across a restart, a
 * comment on a page of it; and handed to an extension. One that is not kept
 * goes, wiped, with its last tab.
 */
export function keeps(container: BrowserContainer): boolean {
  return container.kind === "full";
}

/**
 * Whether an Agent may have a page's certificates go unchecked: never where
 * the person's sign-ins are, which a page passing for another would be sent.
 */
export function mayIgnoreCertificates(container: BrowserContainer): boolean {
  return container.kind !== "full";
}

/** Whether a page in it may go to a file: what its profile serves is held to the folder there (`localFiles.ts`). */
export function servesFiles(container: BrowserContainer): boolean {
  return container.kind === "local";
}

/**
 * Whether a tab opened beside one of its tabs goes in it: a folder's local
 * files' is for that folder's pages, and a new tab is not one of them.
 */
export function takesNewTabs(container: BrowserContainer): boolean {
  return container.kind !== "local";
}

/** The Agent whose it is, by id; undefined: the person's. */
export function ownerOf(container: BrowserContainer): AgentId | undefined {
  return container.kind === "secret" ? container.of?.agent : undefined;
}

/** Whether it is in Agent `agentId`'s reach, with `grants`. */
export function inReach(
  container: BrowserContainer,
  agentId: AgentId,
  grants: readonly AgentGrant[],
): boolean {
  switch (container.kind) {
    case "full":
      return grants.includes("full_session");
    case "secret":
      return grants.includes("private") && ownerOf(container) === agentId;
    case "local":
      return usesBrowser(grants);
  }
}

/** The name its Agent gave a private container; none for any other. */
export function givenContainerName(
  container: BrowserContainer,
): string | undefined {
  return container.kind === "secret" ? container.of?.name : undefined;
}

/**
 * How the strip and the address bar name a container: short, and in full.
 * `owner`: what the Agent whose it is is called now.
 */
export function containerLabel(
  container: BrowserContainer,
  owner?: string,
): {
  readonly short: string;
  readonly full: string;
} {
  switch (container.kind) {
    case "full":
      return {
        short: FULL_SESSION_LABEL,
        full: `${FULL_SESSION_LABEL}: 保持しているサインインのあるプロファイル`,
      };
    case "secret": {
      if (container.of === undefined)
        return {
          short: `プライベート ${String(container.number)}`,
          full: `プライベートコンテナ ${String(container.number)}: このタブの内容は何も残らない`,
        };
      const { agent, name } = container.of;
      return {
        short: `${owner ?? agent}:${name}`,
        full: `${owner ?? agent} のプライベートコンテナ ${name}: このタブの内容は何も残らず、このエージェントが終わると閉じる`,
      };
    }
    case "local":
      return {
        short: `ローカル ${baseName(container.folder)}`,
        full: `${container.folder} のローカルファイル: サインインとは別の領域で、このフォルダのファイルだけを開く。何も残らない`,
      };
  }
}

/** How an Agent is told a tab's container, before 「のタブ」. */
export function containerWords(container: BrowserContainer): string {
  switch (container.kind) {
    case "full":
      return FULL_SESSION_LABEL;
    case "secret":
      return container.of === undefined
        ? `プライベートコンテナ ${String(container.number)}`
        : `あなたのプライベートコンテナ ${container.of.name}`;
    case "local":
      return `コンテナ ${String(container.number)} (${container.folder} のローカルファイル。そのフォルダのファイルだけで、サインインなし)`;
  }
}
