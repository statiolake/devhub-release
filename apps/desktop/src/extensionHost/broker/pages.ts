/**
 * The broker's pages (`docs/editor-extensions.md`, "The page"): an
 * extension's page drawn on a surface — the Editor page of a Workspace (a
 * `page` buffer) or a Workspace's page host (a `side` tab) — from the
 * trees its `ui` part renders.
 *
 * - **Open.** A surface asks `page/open` with its own page id. The broker
 *   keys the page by the surface's port and that id, gives the part an id
 *   of its own (`p<n>`), starts the part (the approval may wait on the
 *   person) and sends `pages.open` to its `pages.onOpen`.
 * - **Told once per registration.** Each open page is sent to every
 *   `pages.onOpen` registration of its extension once. A part that starts
 *   again (a crash, a new version) registers again and is told every page
 *   still open: a page drawn before a restart is drawn again.
 * - **Its members.** `page.render`, `page.setBadge`, `page.setNotices`
 *   (checked whole here) and `page.reveal` go to the page's surface; a part may touch only its own extension's pages.
 *   `page.onAction`, `onDidShow`, `onDidHide`, `onDidClose` are
 *   subscriptions of one page: the surface's `page/event` is sent to them
 *   alone. A page on screen when `onDidShow` is subscribed is said shown
 *   at once.
 * - **Its frames**. `frame.post` goes to the page's surface
 *   (`frame/post`); the surface's `frame/message` goes to the page's
 *   `frame.onMessage` subscriptions of that frame alone. A surface's
 *   `frame/read` is a file of its page's frame: from the extension's
 *   `page/` directory, read here, or from a directory one of its parts
 *   served for the surface's Workspace (`frames.ts`).
 * - **Close.** A surface's `page/event` `close`, or its port closing,
 *   closes its pages: `page.close` to the part, and the page is forgotten.
 */

import { join } from "node:path";
import type {
  BrokerExtension,
  FrameMessageParams,
  FrameReadParams,
  PageEventParams,
  PageNoticeWire,
  PageOpenParams,
  WorkspaceInfoWire,
} from "../../ipc/extensionBroker.js";
import {
  RPC_ERRORS,
  RpcError,
  type JsonValue,
  type RpcPeer,
} from "../../ipc/extensionHost.js";
import type { ApiMemberName, PartRole } from "../../ipc/extensionManifest.js";
import { frameBase64, readConfined } from "../frames.js";
import type { Caller, Service } from "./broker.js";

/** What the pages need of the broker. */
export interface PagesBroker {
  serve(member: ApiMemberName, service: Service): void;
  publish(
    member: ApiMemberName,
    args: readonly JsonValue[],
    filter: (subscription: {
      repository: string;
      role: PartRole;
      id: string;
      args: readonly JsonValue[];
    }) => boolean,
  ): void;
  /** The extension, configured and enabled (refused otherwise). */
  extension(repository: string): BrokerExtension;
  /** Its `ui` part running for `workspace`'s page (started, approved, if need be). */
  openUi(repository: string, workspace: string): Promise<void>;
  /** A Workspace's facts, from main. */
  workspace(workspace: string): Promise<WorkspaceInfoWire>;
  /** A file of a served directory (`BrokerFrames.read`), base64. */
  readServed(
    repository: string,
    workspace: string,
    id: string,
    path: string,
  ): Promise<string>;
}

interface Surface {
  readonly rpc: RpcPeer;
  readonly workspace: string;
}

interface OpenPage {
  /** The part's id for it. */
  readonly id: string;
  /** The surface's id for it. */
  readonly surfaceId: string;
  readonly surface: Surface;
  readonly repository: string;
  readonly info: WorkspaceInfoWire;
  shown: boolean;
  /** The `pages.onOpen` registrations told of it. */
  readonly told: Set<string>;
  /** Its surface holds notices a part set (`page.setNotices`). */
  noticed: boolean;
}

function refused(message: string): RpcError {
  return new RpcError({ code: RPC_ERRORS.refused, message });
}

/** The words `page.setNotices` refuses a set with. */
const NOTICES_SHAPE =
  "page.setNotices takes a list of notices: each a unique key, a level of error or info, a summary, and optionally a detail, actions of a label and an action, and a close action";

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** `page.setNotices`'s set, checked whole: the surface draws only what passed. */
export function pageNotices(value: unknown): readonly PageNoticeWire[] {
  if (!Array.isArray(value)) throw refused(NOTICES_SHAPE);
  const keys = new Set<string>();
  return value.map((one: unknown): PageNoticeWire => {
    if (typeof one !== "object" || one === null) throw refused(NOTICES_SHAPE);
    const notice = one as Record<string, unknown>;
    const { key, level, summary, detail, actions, close } = notice;
    if (
      !isText(key) ||
      keys.has(key) ||
      (level !== "error" && level !== "info") ||
      !isText(summary) ||
      (detail !== undefined && typeof detail !== "string") ||
      (close !== undefined && !isText(close)) ||
      (actions !== undefined && !Array.isArray(actions))
    )
      throw refused(NOTICES_SHAPE);
    keys.add(key);
    const buttons = ((actions ?? []) as unknown[]).map((button) => {
      const { label, action } = (button ?? {}) as Record<string, unknown>;
      if (!isText(label) || !isText(action)) throw refused(NOTICES_SHAPE);
      return { label, action };
    });
    return {
      key,
      level,
      summary,
      ...(detail === undefined || detail === "" ? {} : { detail }),
      ...(buttons.length === 0 ? {} : { actions: buttons }),
      ...(close === undefined ? {} : { close }),
    };
  });
}

const PAGE_EVENTS = {
  action: "page.onAction",
  show: "page.onDidShow",
  hide: "page.onDidHide",
  close: "page.onDidClose",
} as const satisfies Record<PageEventParams["event"], ApiMemberName>;

/** A page's subscriptions, its id their first argument. */
const PAGE_SUBSCRIPTIONS: readonly ApiMemberName[] = [
  ...Object.values(PAGE_EVENTS),
  "frame.onMessage",
];

export class BrokerPages {
  /** The Workspaces `repository` has a page open in. */
  workspacesOf(repository: string): readonly string[] {
    return [
      ...new Set(
        [...this.#pages.values()]
          .filter((page) => page.repository === repository)
          .map((page) => page.info.id),
      ),
    ];
  }

  readonly #broker: PagesBroker;
  readonly #pages = new Map<string, OpenPage>();
  /** `repository\0subscription` → the part's page id. */
  readonly #subscriptions = new Map<string, string>();
  #next = 1;

  constructor(broker: PagesBroker) {
    this.#broker = broker;
    broker.serve("pages.onOpen", (caller, _args, subscription) => {
      if (subscription !== undefined) {
        // After the answer: the part has its registration by then.
        setTimeout(() => {
          for (const page of this.#pages.values()) {
            if (page.repository === caller.extension.repository) {
              this.#tell(page);
            }
          }
        }, 0);
      }
      return null;
    });
    for (const member of PAGE_SUBSCRIPTIONS) {
      broker.serve(member, (caller, args, subscription) => {
        const page = this.#own(caller, args[0]);
        if (subscription === undefined) return null;
        this.#subscriptions.set(
          `${page.repository}\u0000${subscription}`,
          page.id,
        );
        if (member === "page.onDidShow" && page.shown) {
          setTimeout(() => {
            this.#broker.publish(
              member,
              [],
              (s) =>
                s.repository === page.repository &&
                s.role === "ui" &&
                s.id === subscription,
            );
          }, 0);
        }
        return null;
      });
    }
    broker.serve("page.render", (caller, args) => {
      const page = this.#own(caller, args[0]);
      const regions = args[1];
      if (!Array.isArray(regions)) {
        throw refused("page.render takes the page's regions, a list of nodes");
      }
      page.surface.rpc.notify("page/render", {
        pageId: page.surfaceId,
        regions,
      });
      return null;
    });
    broker.serve("page.setBadge", (caller, args) => {
      const page = this.#own(caller, args[0]);
      const badge = args[1] ?? null;
      if (
        badge !== null &&
        typeof badge !== "number" &&
        typeof badge !== "string"
      ) {
        throw refused("page.setBadge takes a number, a string or nothing");
      }
      page.surface.rpc.notify("page/badge", { pageId: page.surfaceId, badge });
      return null;
    });
    broker.serve("page.setNotices", (caller, args) => {
      const page = this.#own(caller, args[0]);
      const notices = pageNotices(args[1]);
      page.noticed = notices.length > 0;
      page.surface.rpc.notify("page/notices", {
        pageId: page.surfaceId,
        notices,
      });
      return null;
    });
    broker.serve("frame.post", (caller, args) => {
      const page = this.#own(caller, args[0]);
      const frame = args[1];
      if (typeof frame !== "string") {
        throw refused("frame.post takes the frame's id");
      }
      page.surface.rpc.notify("frame/post", {
        pageId: page.surfaceId,
        frame,
        message: args[2] ?? null,
      });
      return null;
    });
    broker.serve("page.reveal", (caller, args) => {
      const page = this.#own(caller, args[0]);
      page.surface.rpc.notify("page/reveal", {
        pageId: page.surfaceId,
        target: args[1] ?? null,
      });
      return null;
    });
  }

  /** A Workspace's port for its pages. */
  attach(rpc: RpcPeer, workspace: string): void {
    const surface: Surface = { rpc, workspace };
    rpc.handle("page/open", (params) => this.#open(surface, params));
    rpc.on("page/event", (params) => {
      this.#event(surface, params);
    });
    rpc.handle("frame/read", (params) => this.#readFrame(surface, params));
    rpc.on("frame/message", (params) => {
      this.#frameMessage(surface, params);
    });
    rpc.onClose(() => {
      for (const page of [...this.#pages.values()]) {
        if (page.surface === surface) this.#close(page);
      }
    });
  }

  async #open(surface: Surface, params: PageOpenParams): Promise<null> {
    const extension = this.#broker.extension(params.extension);
    const declared = extension.manifest.page;
    if (declared === undefined) {
      throw refused(`${extension.manifest.name} has no page`);
    }
    if (this.#find(surface, params.pageId) !== undefined) {
      throw refused(`page ${params.pageId} is open already`);
    }
    const info = await this.#broker.workspace(surface.workspace);
    const page: OpenPage = {
      id: `p${String(this.#next++)}`,
      surfaceId: params.pageId,
      surface,
      repository: extension.repository,
      info,
      shown: false,
      told: new Set(),
      noticed: false,
    };
    this.#pages.set(page.id, page);
    try {
      await this.#broker.openUi(extension.repository, surface.workspace);
    } catch (failure: unknown) {
      this.#pages.delete(page.id);
      throw failure;
    }
    // Closed while it started: nothing to tell.
    if (this.#pages.get(page.id) === page) this.#tell(page);
    return null;
  }

  #event(surface: Surface, params: PageEventParams): void {
    const page = this.#find(surface, params.pageId);
    if (page === undefined) return;
    if (params.event === "close") {
      this.#close(page);
      return;
    }
    if (params.event === "show") page.shown = true;
    if (params.event === "hide") page.shown = false;
    this.#publish(
      page,
      PAGE_EVENTS[params.event],
      params.event === "action" ? [params.name, params.item] : [],
    );
  }

  /** A file of a page's frame: the extension's `page/`, or a served directory. */
  async #readFrame(
    surface: Surface,
    params: FrameReadParams,
  ): Promise<{ readonly bytes: string }> {
    const page = this.#find(surface, params.pageId);
    if (page === undefined) throw refused(`page ${params.pageId} is not open`);
    const { source, path } = params;
    if ("served" in source) {
      return {
        bytes: await this.#broker.readServed(
          page.repository,
          page.info.id,
          source.served,
          path,
        ),
      };
    }
    const extension = this.#broker.extension(page.repository);
    try {
      return {
        bytes: frameBase64(
          await readConfined(join(extension.directory, "page"), path),
        ),
      };
    } catch (failure: unknown) {
      throw refused(
        `page/${path} of ${extension.manifest.name} could not be read: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    }
  }

  #frameMessage(surface: Surface, params: FrameMessageParams): void {
    const page = this.#find(surface, params.pageId);
    if (page === undefined) return;
    this.#broker.publish(
      "frame.onMessage",
      [params.message],
      (s) =>
        s.repository === page.repository &&
        s.role === "ui" &&
        this.#subscriptions.get(`${s.repository}\u0000${s.id}`) === page.id &&
        s.args[1] === params.frame,
    );
  }

  #close(page: OpenPage): void {
    this.#publish(page, "page.onDidClose", []);
    this.#pages.delete(page.id);
    for (const [key, id] of [...this.#subscriptions]) {
      if (id === page.id) this.#subscriptions.delete(key);
    }
  }

  /** `pages.open` to each registration of its extension not told of it yet. */
  #tell(page: OpenPage): void {
    const told = { any: false };
    this.#broker.publish("pages.onOpen", [page.id, page.info], (s) => {
      if (s.repository !== page.repository || s.role !== "ui") return false;
      if (page.told.has(s.id)) return false;
      page.told.add(s.id);
      told.any = true;
      return true;
    });
    // A part started again says its notices again: the last run's go.
    if (told.any && page.noticed) {
      page.noticed = false;
      page.surface.rpc.notify("page/notices", {
        pageId: page.surfaceId,
        notices: [],
      });
    }
  }

  #publish(
    page: OpenPage,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): void {
    this.#broker.publish(
      member,
      args,
      (s) =>
        s.repository === page.repository &&
        s.role === "ui" &&
        this.#subscriptions.get(`${s.repository}\u0000${s.id}`) === page.id,
    );
  }

  #find(surface: Surface, surfaceId: string): OpenPage | undefined {
    for (const page of this.#pages.values()) {
      if (page.surface === surface && page.surfaceId === surfaceId) {
        return page;
      }
    }
    return undefined;
  }

  /** The caller's own page, by the part's id. */
  #own(caller: Caller, id: JsonValue | undefined): OpenPage {
    const page = typeof id === "string" ? this.#pages.get(id) : undefined;
    if (
      page === undefined ||
      page.repository !== caller.extension.repository ||
      caller.role !== "ui"
    ) {
      throw refused(`${String(id)} is not a page of ${caller.label}`);
    }
    return page;
  }
}
