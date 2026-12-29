/**
 * The broker's pages (`docs/extensions.md`, "The page"): an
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
 * - **Failed before it drew.** An `onOpen` that fails while its page has
 *   nothing drawn is told to the surface (`page/failed`), which says why in
 *   the page's place.
 * - **Its members.** `page.render`, `page.setBadge`, `page.setNotices`
 *   (checked whole here) go to the page's surface; `page.reveal` has main
 *   show the page as `pages.show` does, then the surface focus its target;
 *   a part may touch only its own extension's pages.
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
import type { SubscriptionView } from "./subscriptions.js";
import type { BrokerFrames } from "./frames.js";

/** What the pages need of the broker. */
export interface PagesBroker
  extends Pick<MemberServices, "serve" | "publish">,
    Pick<CommandsBroker, "extension" | "workspace"> {
  /** `text` without the secrets handed out: a part's own words can hold one. */
  masked(text: string): string;
  /** Its `ui` part running for `workspace`'s page (started, approved, if need be). */
  openUi(repository: string, workspace: WorkspaceId): Promise<void>;
  /** The page of the caller's extension that is open in `workspace` shown there, with the keys, by main. */
  showPage(caller: Caller, workspace: WorkspaceId): Promise<void>;
  /** A file of a served directory (`BrokerFrames.read`), base64. */
  readonly readServed: BrokerFrames["read"];
}

interface Surface {
  readonly rpc: RpcPeer;
  readonly workspace: WorkspaceId;
}

interface OpenPage {
  /** The part's id for it. */
  readonly id: string;
  /** The surface's id for it. */
  readonly surfaceId: string;
  readonly surface: Surface;
  readonly repository: string;
  /** Its Workspace's facts, once main has said them: its part is told of it from then. */
  info: OpenWorkspaceInfo | undefined;
  shown: boolean;
  /** The `pages.onOpen` registrations told of it. */
  readonly told: Set<string>;
  /** Its part has drawn it. */
  drawn: boolean;
  /** Its surface holds notices a part set (`page.setNotices`). */
  noticed: boolean;
}

/** Whether `one` is of the part that draws `page`: its extension's `ui` part. */
function isItsPart(
  one: Pick<SubscriptionView, "repository" | "role">,
  page: OpenPage,
): boolean {
  return one.repository === page.repository && one.role === "ui";
}

/** The words `page.setNotices` refuses a set with. */
const NOTICES_SHAPE =
  "page.setNotices takes a list of notices: each a unique key, a level of error or info, a summary, and optionally a detail, actions of a label and an action, and a close action";

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** `page.setNotices`'s set, checked whole: the surface draws only what passed. */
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

/** A page's subscriptions, its id their first argument. */
const PAGE_SUBSCRIPTIONS: readonly ApiMemberName[] = [
  ...Object.values(PAGE_EVENTS),
  "frame.onMessage",
];

/** One subscription of a `ui` part: its id is the part's own. */
const subscriptionKey = (repository: string, id: string): string =>
  `${repository}\u0000${id}`;

export class BrokerPages {
  /** The Workspaces `repository` has a page open in. */
  workspacesOf(repository: string): readonly WorkspaceId[] {
    return [
      ...new Set(
        [...this.#pages.values()]
          .filter((page) => page.repository === repository)
          .map((page) => page.surface.workspace),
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
      page.surface.rpc.notify("page/badge", {
        surfacePage: page.surfaceId,
        badge,
      });
      return null;
    });
    broker.serve("page.setNotices", (caller, args) => {
      const page = this.#own(caller, args[0]);
      const notices = checkedPageNotices(args[1]);
      page.noticed = notices.length > 0;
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
      // Its pane's page is the repository's own; any other is drawn over
      // the window while it is open (a status item's card): on screen.
      if (page.surfaceId === page.repository)
        await this.#broker.showPage(caller, page.surface.workspace);
      page.surface.rpc.notify("page/reveal", {
        surfacePage: page.surfaceId,
        target: args[1] ?? null,
      });
      return null;
    });
  }

  /** A Workspace's port for its pages. */
  attach(rpc: RpcPeer, workspace: WorkspaceId): void {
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
      noticed: false,
    };
    // Held before anything is waited for, so a close meanwhile finds it.
    this.#pages.set(page.id, page);
    try {
      page.info = await this.#broker.workspace(surface.workspace);
      if (this.#pages.get(page.id) !== page) return null;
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
   * What `repository`'s pages of `workspace` asked in vain can be answered
   * now: each on screen is said shown again, which is when a page asks for
   * what it shows.
   */
  askAgain(repository: string, workspace: WorkspaceId): void {
    for (const page of this.#pages.values())
      if (
        page.shown &&
        page.repository === repository &&
        page.surface.workspace === workspace
      )
        this.#publish(page, PAGE_EVENTS.show, []);
  }

  /** A file of a page's frame: the extension's `page/`, or a served directory. */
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
          page.surface.workspace,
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

  /** `pages.open` to each registration of its extension not told of it yet. */
  #tell(page: OpenPage): void {
    const { info } = page;
    if (info === undefined) return;
    const told = { any: false };
    this.#broker.publish(
      "pages.onOpen",
      [page.id, { ...info }],
      (s) => {
        if (!isItsPart(s, page)) return false;
        if (page.told.has(s.id)) return false;
        page.told.add(s.id);
        told.any = true;
        return true;
      },
      (failure) => {
        // Drawn, it is the part's to say; closed, nobody's.
        if (page.drawn || this.#pages.get(page.id) !== page) return;
        page.surface.rpc.notify("page/failed", {
          surfacePage: page.surfaceId,
          message: this.#broker.masked(failureText(failure)),
          refused: isRefused(failure),
        });
      },
    );
    // A part started again says its notices again: the last run's go.
    if (told.any && page.noticed) {
      page.noticed = false;
      page.surface.rpc.notify("page/notices", {
        surfacePage: page.surfaceId,
        notices: [],
      });
    }
  }

  /** Whether `s` is what `page` itself subscribed. */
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

  /** The caller's own page, by the part's id. */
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
