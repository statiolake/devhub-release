/**
 * The extensions' pages, between the `ui` part that renders each and the
 * surface it is drawn on (`docs/extensions.md`, "Drawing a page, and its
 * surfaces").
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import type { CommandsBroker } from "./commands.js";
import type { WorkspaceId } from "../../model/ids.js";
import { isRecord } from "../../model/record.js";
import type { PageNotice } from "../../../../../packages/extension-api/devhub.js";
import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { join } from "node:path";
import type {
  FrameMessageParams,
  FrameReadParams,
  PageEventParams,
  PageOpenParams,
  OpenWorkspaceInfo,
} from "../../ipc/extensionBroker.js";
import { isRefused, refused, type RpcPeer } from "../../ipc/extensionHost.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import { frameBase64, readConfined } from "../frames.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import type { MemberServices } from "./subscriptions.js";
import { isNoticeLevel } from "../../model/notice.js";
import { badgeText } from "../../model/pageBadge.js";
import type { SubscriptionView } from "./subscriptions.js";
import type { BrokerFrames } from "./frames.js";

export interface PagesBroker
  extends Pick<MemberServices, "serve" | "publish">,
    Pick<CommandsBroker, "extension" | "workspace"> {
  masked(text: string): string;
  openUi(repository: ExtensionKey, workspaceId: WorkspaceId): Promise<void>;
  showPage(caller: Caller, workspaceId: WorkspaceId): Promise<void>;
  readonly readServed: BrokerFrames["read"];
}

interface Surface {
  readonly rpc: RpcPeer;
  readonly workspaceId: WorkspaceId;
}

interface OpenPage {
  /** The part's id for it. */
  readonly id: string;
  /** The surface's id for it. */
  readonly surfaceId: string;
  readonly surface: Surface;
  readonly repository: ExtensionKey;
  /**
   * Its Workspace's facts, once main has said them: its part is told of it only
   * then.
   */
  info: OpenWorkspaceInfo | undefined;
  shown: boolean;
  /** The `pages.onOpen` registrations told of it, by the part's id. */
  readonly told: Set<string>;
  drawn: boolean;
  /** Its surface shows notices or a badge its part set. */
  said: boolean;
}

function isItsPart(
  one: Pick<SubscriptionView, "repository" | "role">,
  page: OpenPage,
): boolean {
  return one.repository === page.repository && one.role === "ui";
}

const NOTICES_SHAPE =
  "page.setNotices takes a list of notices: each a unique key, a level of error or info, a summary, and optionally a detail, actions of a label and an action, and a close action";

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

export function checkedPageNotices(value: unknown): readonly PageNotice[] {
  if (!Array.isArray(value)) throw refused(NOTICES_SHAPE);
  const keys = new Set<string>();
  return value.map((one: unknown): PageNotice => {
    if (!isRecord(one)) throw refused(NOTICES_SHAPE);
    const notice = one as Record<string, unknown>;
    const { key, level, summary, detail, actions, close } = notice;
    if (
      !isText(key) ||
      keys.has(key) ||
      !isNoticeLevel(level) ||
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

const PAGE_SUBSCRIPTIONS: readonly ApiMemberName[] = [
  ...Object.values(PAGE_EVENTS),
  "frame.onMessage",
];

const subscriptionKey = (repository: ExtensionKey, id: string): string =>
  `${repository}\u0000${id}`;

export class BrokerPages {
  workspacesOf(repository: ExtensionKey): readonly WorkspaceId[] {
    return [
      ...new Set(
        [...this.#pages.values()]
          .filter((page) => page.repository === repository)
          .map((page) => page.surface.workspaceId),
      ),
    ];
  }

  readonly #broker: PagesBroker;
  readonly #pages = new Map<string, OpenPage>();
  /** The part's page id, by `subscriptionKey`. */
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
          subscriptionKey(page.repository, subscription),
          page.id,
        );
        if (member === "page.onDidShow" && page.shown) {
          setTimeout(() => {
            this.#broker.publish(
              member,
              [],
              (s) => isItsPart(s, page) && s.id === subscription,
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
      page.drawn = true;
      page.surface.rpc.notify("page/render", {
        surfacePage: page.surfaceId,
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
      page.said = true;
      page.surface.rpc.notify("page/badge", {
        surfacePage: page.surfaceId,
        badge: badge === null ? null : (badgeText(badge) ?? null),
      });
      return null;
    });
    broker.serve("page.setNotices", (caller, args) => {
      const page = this.#own(caller, args[0]);
      const notices = checkedPageNotices(args[1]);
      page.said = true;
      page.surface.rpc.notify("page/notices", {
        surfacePage: page.surfaceId,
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
        surfacePage: page.surfaceId,
        frame,
        message: args[2] ?? null,
      });
      return null;
    });
    broker.serve("page.reveal", async (caller, args) => {
      const page = this.#own(caller, args[0]);
      // A pane's page has the repository as its id; any other is over the
      // window while it is open (a status item's card), so on screen.
      if (page.surfaceId === page.repository)
        await this.#broker.showPage(caller, page.surface.workspaceId);
      page.surface.rpc.notify("page/reveal", {
        surfacePage: page.surfaceId,
        target: args[1] ?? null,
      });
      return null;
    });
  }

  attach(rpc: RpcPeer, workspaceId: WorkspaceId): void {
    const surface: Surface = { rpc, workspaceId };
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

  #isOpen(page: OpenPage): boolean {
    return this.#pages.get(page.id) === page;
  }

  async #open(surface: Surface, params: PageOpenParams): Promise<null> {
    const extension = this.#broker.extension(params.repository);
    const declared = extension.manifest.page;
    if (declared === undefined) {
      throw refused(`${extension.manifest.name} has no page`);
    }
    if (this.#find(surface, params.surfacePage) !== undefined) {
      throw refused(`page ${params.surfacePage} is open already`);
    }
    const page: OpenPage = {
      id: `p${String(this.#next++)}`,
      surfaceId: params.surfacePage,
      surface,
      repository: extension.repository,
      info: undefined,
      shown: false,
      told: new Set(),
      drawn: false,
      said: false,
    };
    // Held before anything is waited for, so a close meanwhile finds it.
    this.#pages.set(page.id, page);
    try {
      page.info = await this.#broker.workspace(surface.workspaceId);
      if (!this.#isOpen(page)) return null;
      await this.#broker.openUi(extension.repository, surface.workspaceId);
    } catch (failure: unknown) {
      this.#pages.delete(page.id);
      throw failure;
    }
    if (this.#isOpen(page)) this.#tell(page);
    return null;
  }

  #event(surface: Surface, params: PageEventParams): void {
    const page = this.#find(surface, params.surfacePage);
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

  /**
   * Something the pages asked in vain can be answered now: each on screen is
   * said shown again, which is when a page asks for what it shows.
   */
  askAgain(repository: ExtensionKey, workspaceId: WorkspaceId): void {
    for (const page of this.#pages.values())
      if (
        page.shown &&
        page.repository === repository &&
        page.surface.workspaceId === workspaceId
      )
        this.#publish(page, PAGE_EVENTS.show, []);
  }

  async #readFrame(
    surface: Surface,
    params: FrameReadParams,
  ): Promise<{ readonly bytes: string }> {
    const page = this.#find(surface, params.surfacePage);
    if (page === undefined)
      throw refused(`page ${params.surfacePage} is not open`);
    const { source, path } = params;
    if ("served" in source) {
      return {
        bytes: await this.#broker.readServed(
          page.repository,
          page.surface.workspaceId,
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
        `page/${path} of ${extension.manifest.name} could not be read: ${failureText(failure)}`,
      );
    }
  }

  #frameMessage(surface: Surface, params: FrameMessageParams): void {
    const page = this.#find(surface, params.surfacePage);
    if (page === undefined) return;
    this.#broker.publish(
      "frame.onMessage",
      [params.message],
      (s) => this.#hears(s, page) && s.args[1] === params.frame,
    );
  }

  #close(page: OpenPage): void {
    this.#publish(page, "page.onDidClose", []);
    this.#pages.delete(page.id);
    for (const [key, id] of [...this.#subscriptions]) {
      if (id === page.id) this.#subscriptions.delete(key);
    }
  }

  #tell(page: OpenPage): void {
    const { info } = page;
    if (info === undefined) return;
    this.#broker.publish(
      "pages.onOpen",
      [page.id, { ...info }],
      (s) => {
        if (!isItsPart(s, page)) return false;
        if (page.told.has(s.id)) return false;
        page.told.add(s.id);
        return true;
      },
      (failure) => {
        // Drawn, it is the part's to say; closed, nobody's.
        if (page.drawn || !this.#isOpen(page)) return;
        page.surface.rpc.notify("page/failed", {
          surfacePage: page.surfaceId,
          message: this.#broker.masked(failureText(failure)),
          refused: isRefused(failure),
        });
      },
    );
  }

  /**
   * The `ui` part's run is over: its notices and badges go with it, and the
   * next run, whose registrations have the same ids, is told every page.
   */
  ended(repository: ExtensionKey): void {
    for (const page of this.#pages.values()) {
      if (page.repository !== repository) continue;
      page.told.clear();
      if (!page.said) continue;
      page.said = false;
      const { rpc } = page.surface;
      const surfacePage = page.surfaceId;
      rpc.notify("page/notices", { surfacePage, notices: [] });
      rpc.notify("page/badge", { surfacePage, badge: null });
    }
  }

  #hears(s: SubscriptionView, page: OpenPage): boolean {
    return (
      isItsPart(s, page) &&
      this.#subscriptions.get(subscriptionKey(s.repository, s.id)) === page.id
    );
  }

  #publish(
    page: OpenPage,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): void {
    this.#broker.publish(member, args, (s) => this.#hears(s, page));
  }

  #find(surface: Surface, surfaceId: string): OpenPage | undefined {
    for (const page of this.#pages.values()) {
      if (page.surface === surface && page.surfaceId === surfaceId) {
        return page;
      }
    }
    return undefined;
  }

  #own(caller: Caller, id: JsonValue | undefined): OpenPage {
    const page = typeof id === "string" ? this.#pages.get(id) : undefined;
    if (
      page === undefined ||
      !isItsPart(
        { repository: caller.extension.repository, role: caller.role },
        page,
      )
    ) {
      throw refused(`${String(id)} is not a page of ${caller.label}`);
    }
    return page;
  }
}
