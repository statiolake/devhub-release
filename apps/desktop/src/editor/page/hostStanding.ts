/**
 * How the language servers of the page's hosts stand for a buffer
 * (`docs/language-servers.md`), and what is said of a host that has dropped or
 * will not say its servers.
 */

import type { ExtensionKey } from "../../model/extensionKey";
import { limitLength } from "../../model/amounts";
import { UNTRUSTED_WORD } from "../../model/trust";
import {
  takesLanguage,
  type LspStanding,
  SERVERS_GIVE,
} from "../../model/languageServerStanding";
import { failureText } from "../../model/failure";
import { knownServerFor } from "../../model/knownLanguageServers";
import type { LspInfoView, LspServerRow } from "../core/context";
import { NO_SERVERS_AWAY, type ServersAway } from "../core/languageFeatures";
import {
  LSP_SERVERS_TIMEOUT_MS,
  RPC_ERRORS,
  RpcError,
  type ExtensionHostStateWire,
  type LspProgress,
  type LspServerInfo,
  type LspServerStatus,
  rolesText,
} from "../../ipc/extensionHost";
import type { HostDocument } from "./hosts";
import type { StatusNote, UntrustedStatus } from "./frames";
import type { Notice } from "../../model/notice";

/**
 * Its servers are not known, so unused (another host's may serve): said with
 * why in the person's terms, and the one thing that starts its hosts again.
 */
export function serversUnsaid(name: string, failure: unknown): Notice {
  const words = failureText(failure);
  const timedOut =
    failure instanceof RpcError && failure.code === RPC_ERRORS.timedOut;
  return {
    summary: "拡張機能のホストから言語サーバーの一覧を受け取れませんでした。",
    detail: `拡張機能のホストが${
      timedOut
        ? ` ${limitLength(LSP_SERVERS_TIMEOUT_MS)}待っても言語サーバーを知らせなかった`
        : " DevHub から言語サーバーの設定を受け取れなかった"
    }ため、そのホストの言語サーバーによる${SERVERS_GIVE}は使えません。DevHub を再起動すると、ホストを起動し直してもう一度用意します。`,
    technical: `${name}: lsp/servers failed: ${words}`,
  };
}

export interface HostConnection {
  readonly key: string;
  readonly ui: boolean;
  /** It runs where the toolchain is, and reads its paths (`FileRef.on`). */
  readonly toolchain: boolean;
  servers: readonly LspServerInfo[] | undefined;
  problems: readonly string[];
  readonly standings: Map<number, ReadonlyMap<string, LspStanding>>;
  /** The work in progress (`$/progress`) by server and token. */
  readonly progress: Map<string, Map<string, LspProgress>>;
}

/**
 * A server's icon in the status bar. The worst first, for the one item that
 * stands for many servers. `off` is also waiting for the folder's trust, which
 * the status bar says apart (未信頼).
 */
export const SERVER_ITEM_STATES = [
  "error",
  "warning",
  "busy",
  "off",
  "serving",
] as const;
export type ServerItemState = (typeof SERVER_ITEM_STATES)[number];

export interface ServerItem {
  readonly name: string;
  readonly state: ServerItemState;
  readonly detail: string;
  /**
   * What a press runs (`HostedServer.statusCommand`). Without one (nor a page),
   * a press runs `:lsp info`.
   */
  readonly command?: string;
  readonly page?: ExtensionKey;
}

export interface HostsStatus {
  /** Absent: no server takes the buffer's language, and nothing keeps one away. */
  readonly servers?: {
    readonly items: readonly ServerItem[];
    /**
     * The language item's tooltip: every server's standing and what keeps
     * servers away.
     */
    readonly detail: string;
    /**
     * The language item warns: something keeps servers away until somebody
     * acts.
     */
    readonly problems: boolean;
  };
  readonly hosts?: StatusNote;
  /** A server of the buffer waits for the trust of a folder that is not the Workspace's own. */
  readonly waits?: UntrustedStatus;
  /** The server DevHub can add (`:lsp add`) for a language with none. */
  readonly addable?: string;
}

export interface StandingHosts {
  readonly connections: ReadonlyMap<string, HostConnection>;
  readonly states: ReadonlyMap<string, ExtensionHostStateWire>;
  /** Undefined for a buffer the hosts are not sent. */
  document(doc: number): HostDocument | undefined;
}

export class HostStanding {
  readonly #hosts: StandingHosts;

  constructor(hosts: StandingHosts) {
    this.#hosts = hosts;
  }

  /**
   * What the hosts said of it (`lsp/standing`), decided where its serving is
   * decided. `unsent`: why the page gives the buffer to no host.
   */
  view(
    doc: number,
    language: string,
    unsent?: string,
  ): Omit<LspInfoView, "buffer"> {
    const rows: LspServerRow[] = [];
    const problems: string[] = [];
    const waits: string[] = [];
    const document = this.#hosts.document(doc);
    for (const connection of workspaceFirst(this.#hosts.connections)) {
      const host = connection.key;
      if (connection.servers === undefined) {
        waits.push(`${host}: 言語サーバーをまだ知らせていません`);
        continue;
      }
      for (const one of connection.problems) problems.push(`${host}: ${one}`);
      for (const server of connection.servers) {
        const row = {
          name: server.name,
          host,
          ...(server.from === undefined ? {} : { from: server.from }),
          ...(server.ignored === undefined ? {} : { ignored: server.ignored }),
        };
        if (!takesLanguage(server, language)) {
          rows.push({
            ...row,
            state: "none",
            reason: `${language} 用ではありません（対応: ${server.languages.join(", ")}）`,
            forLanguage: false,
          });
          continue;
        }
        rows.push({
          ...row,
          ...this.#standing(connection, server, doc, document, unsent),
          forLanguage: true,
        });
      }
    }
    for (const [key, state] of this.#hosts.states) {
      if (state.state === "running" && this.#hosts.connections.has(key))
        continue;
      (HOST_COMES[state.state] ? waits : problems).push(
        `${key}: ${HOST_STATE_WORDS[state.state]}${state.message === undefined ? "" : `: ${state.message}`}`,
      );
    }
    return { language, rows, problems, waits };
  }

  #standing(
    connection: HostConnection,
    server: LspServerInfo,
    doc: number,
    document: HostDocument | undefined,
    unsent: string | undefined,
  ): Omit<LspServerRow, "name" | "host" | "from" | "forLanguage"> {
    if (unsent !== undefined) return { state: "none", reason: unsent };
    if (document === undefined)
      return {
        state: "none",
        reason: "このバッファは言語サーバーに渡していません",
      };
    if (!wants(connection, document))
      return {
        state: "none",
        reason: `ファイルがコンテナの中にあるため、読めるのはツールチェーンのホストの言語サーバーだけです`,
      };
    const standing = connection.standings.get(doc)?.get(server.name);
    if (standing === undefined)
      return {
        state: "starting",
        reason: "ホストに送っているところです",
      };
    const work = [...(connection.progress.get(server.name)?.values() ?? [])].at(
      -1,
    );
    const { name: _name, ...rest } = standing;
    // The host was told what is off, not where it is set.
    const off = standing.state === "off" ? offOf(document, server) : undefined;
    if (off !== undefined)
      return { ...rest, reason: `${rest.reason ?? ""}（${off}）` };
    if (standing.state === "running" && work !== undefined)
      return { ...rest, reason: progressText(work) };
    // The part's word; its detail is the tooltip's (`status`), not the bar's.
    if (standing.state === "running" && server.status !== undefined)
      return { ...rest, reason: server.status.text };
    return rest;
  }

  /**
   * `undefined`: no server takes the language, once every host has said its
   * servers (one that has not, or something that keeps servers away, may still
   * be why).
   */
  away(doc: number): ServersAway | undefined {
    const document = this.#hosts.document(doc);
    if (document === undefined) return NO_SERVERS_AWAY;
    const view = this.view(doc, document.language);
    if (none(view)) return undefined;
    const servers = ofLanguage(view);
    const named = (are: (row: LspServerRow) => boolean) =>
      servers.filter(are).map(({ name }) => name);
    // One starting for very long may never come (`late`).
    const coming = ({ state, late }: LspServerRow) =>
      late !== true && (state === "starting" || state === "installing");
    return {
      coming: [
        ...named(coming),
        ...(servers.length === 0 ? view.waits.map(() => "") : []),
      ],
      down: named(
        (row) =>
          row.late === true ||
          row.state === "failed" ||
          row.state === "stopping" ||
          row.state === "stopped",
      ),
      untrusted: named(({ state }) => state === "untrusted"),
    };
  }

  status(language: string, doc: number, unsent?: string): HostsStatus {
    const view = this.view(doc, language, unsent);
    const servers = ofLanguage(view);
    const lost = [...this.#hosts.states.values()].filter(
      (one) => !HOST_COMES[one.state],
    );
    const statuses = new Map<string, LspServerStatus>();
    const working = new Set<string>();
    const commands = new Map<string, string>();
    const pages = new Map<string, ExtensionKey>();
    for (const connection of this.#hosts.connections.values()) {
      for (const one of connection.servers ?? []) {
        if (one.status !== undefined) statuses.set(one.name, one.status);
        if (one.statusCommand !== undefined)
          commands.set(one.name, one.statusCommand);
        if (one.statusPage !== undefined) pages.set(one.name, one.statusPage);
      }
      for (const [name, work] of connection.progress)
        if (work.size > 0) working.add(name);
    }
    // A part's detail is the tooltip's, under its server's line; one its part
    // turned off has it in its reason (`LspClient`).
    const said = (one: LspServerRow) => {
      const more =
        one.state === "off" ? undefined : statuses.get(one.name)?.detail;
      return `${one.name}（${SERVER_STATE_WORDS[one.state]}、${one.host}）${one.reason === undefined ? "" : `: ${one.reason}`}${more === undefined ? "" : `\n${more}`}`;
    };
    const addable = none(view) ? knownServerFor(language) : undefined;
    const waits = servers.find((one) => one.folder !== undefined);
    return {
      ...(waits?.folder === undefined
        ? {}
        : { waits: { reason: waits.reason ?? "", folder: waits.folder } }),
      ...(addable === undefined ? {} : { addable: addable.name }),
      ...([servers, view.problems, view.waits].every((one) => one.length === 0)
        ? {}
        : {
            servers: {
              items: servers.map((one) => {
                const command = commands.get(one.name);
                const page = pages.get(one.name);
                return {
                  name: one.name,
                  state: serverState(
                    one,
                    statuses.get(one.name),
                    working.has(one.name),
                  ),
                  detail: said(one),
                  ...(command === undefined ? {} : { command }),
                  ...(page === undefined ? {} : { page }),
                };
              }),
              detail: [
                ...servers.map(said),
                ...view.problems,
                ...view.waits,
              ].join("\n"),
              problems: view.problems.length > 0,
            },
          }),
      ...(lost.length === 0
        ? {}
        : {
            hosts: {
              label: lost.some((one) => one.state === "down")
                ? "ホスト停止"
                : "ホスト切断",
              detail: lost
                .map(
                  (one) =>
                    `${rolesText(one.roles)} ホストが${one.state === "down" ? "停止" : "切断"}${one.message === undefined ? "" : `: ${one.message}`}。${one.state === "disconnected" ? `${COMES_BACK}。` : ""}`,
                )
                .join("\n"),
            },
          }),
    };
  }
}

const ofLanguage = (view: Pick<LspInfoView, "rows">): readonly LspServerRow[] =>
  view.rows.filter((row) => row.forLanguage);

/** No server takes the language, and nothing may bring one. */
function none(view: Pick<LspInfoView, "rows" | "problems" | "waits">): boolean {
  return (
    view.problems.length === 0 &&
    view.waits.length === 0 &&
    ofLanguage(view).length === 0
  );
}

export function workspaceFirst<C extends HostConnection>(
  connections: ReadonlyMap<string, C>,
): C[] {
  return [...connections.values()].sort((a, b) => Number(a.ui) - Number(b.ui));
}

export function wants(
  connection: Pick<HostConnection, "toolchain" | "servers">,
  doc: HostDocument,
): boolean {
  // A container file is the toolchain's alone: a host on the
  // machine would read its path as the machine's.
  if (doc.file.on === "toolchain" && !connection.toolchain) return false;
  return (connection.servers ?? []).some((server) =>
    takesLanguage(server, doc.language),
  );
}

const SERVER_STATE_WORDS: Readonly<Record<LspServerRow["state"], string>> = {
  running: "実行中",
  starting: "起動中",
  stopping: "停止中",
  stopped: "停止",
  failed: "失敗",
  installing: "インストール中",
  untrusted: UNTRUSTED_WORD,
  off: "オフ",
  none: "未起動",
};

const COMES_BACK = "次のリクエストで再び起動します";

const HOST_STATE_WORDS: Readonly<
  Record<ExtensionHostStateWire["state"], string>
> = {
  starting: "ホストを起動しています。言語サーバーはまだわかりません",
  running: "ホストは動いていますが、このページにはまだつながっていません",
  disconnected: `ホストとの接続が切れています。${COMES_BACK}`,
  down: "ホストは止まっています",
};

/** Whether a host leaves the state by itself, with nothing for anybody to do. */
const HOST_COMES: Readonly<Record<ExtensionHostStateWire["state"], boolean>> = {
  starting: true,
  running: true,
  disconnected: false,
  down: false,
};

/** Where its gate is off; `undefined`: it is on. */
export function offOf(
  doc: HostDocument,
  server: LspServerInfo,
): string | undefined {
  if (server.enabledBy === undefined || doc.offBy === undefined)
    return undefined;
  return doc.offBy(server.enabledBy);
}

function serverState(
  one: LspServerRow,
  status: LspServerStatus | undefined,
  working: boolean,
): ServerItemState {
  if (status?.tone === "error" || one.state === "failed") return "error";
  if (one.late === true) return "warning";
  if (
    one.state === "starting" ||
    one.state === "stopping" ||
    one.state === "installing" ||
    (one.state === "running" && working)
  )
    return "busy";
  if (status?.tone === "warning" || one.state === "none") return "warning";
  if (
    one.state === "off" ||
    one.state === "stopped" ||
    one.state === "untrusted"
  )
    return "off";
  return "serving";
}

/** Reads as `Indexing: 12/40 40%`. */
function progressText(progress: LspProgress): string {
  return [
    progress.title,
    progress.message === undefined ? "" : `: ${progress.message}`,
    progress.percentage === undefined
      ? ""
      : ` ${String(Math.round(progress.percentage))}%`,
  ].join("");
}
