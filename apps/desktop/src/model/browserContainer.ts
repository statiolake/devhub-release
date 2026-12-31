/**
 * What a browser tab's container is, what may be done in it, and its name: one
 * definition, which every tab holds and every road asks (`docs/browser.md`,
 * "Containers").
 * A folder's local files are numbered among the secret containers, but are not
 * one: they are that folder's.
 */

import type { AgentId } from "./ids.js";
import { usesBrowser, type AgentGrant, FULL_SESSION_LABEL } from "./grants.js";
import { baseName } from "./pathNames.js";

/** The name an Agent gives the full session where it names a container. */
export const FULL_SESSION_NAME = "full";

const CONTAINER_NAME_MAX = 32;

/** As a refusal says it (`isContainerName`). */
export const CONTAINER_NAME_SHAPE = `コンテナの名前に使えるのは、英字・数字・'.'・'_'・'-' の ${String(CONTAINER_NAME_MAX)} 文字まで。始めは英字か数字にする。`;
/** The same, of a container of the Agent's own. */
export const CONTAINER_NAME_RULE = `${CONTAINER_NAME_SHAPE}${FULL_SESSION_NAME} は ${FULL_SESSION_LABEL} の名前なので使えない。`;

export function isContainerName(name: string): boolean {
  return (
    name.length <= CONTAINER_NAME_MAX &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name) &&
    name !== FULL_SESSION_NAME
  );
}

export type BrowserContainer =
  | { readonly kind: "full"; readonly number: 0 }
  | {
      readonly kind: "secret";
      readonly number: number;
      /**
       * An Agent's, and its name in that Agent's namespace; absent: the
       * person's.
       */
      readonly of?: { readonly agentId: AgentId; readonly name: string };
    }
  | {
      readonly kind: "local";
      readonly number: number;
      readonly folder: string;
    };

export const FULL_SESSION: BrowserContainer = { kind: "full", number: 0 };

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

/** That folder's files alone: `main/browser/localFiles.ts` holds it to them. */
export function servesFiles(container: BrowserContainer): boolean {
  return container.kind === "local";
}

/** Whether a tab opened beside one of its tabs goes in it. */
export function takesNewTabs(container: BrowserContainer): boolean {
  return container.kind !== "local";
}

export function ownerOf(container: BrowserContainer): AgentId | undefined {
  return container.kind === "secret" ? container.of?.agentId : undefined;
}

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

export function givenContainerName(
  container: BrowserContainer,
): string | undefined {
  return container.kind === "secret" ? container.of?.name : undefined;
}

/**
 * How the strip and the address bar name a container. `owner`: what the Agent
 * whose it is is called now.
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
      const { agentId: agent, name } = container.of;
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
