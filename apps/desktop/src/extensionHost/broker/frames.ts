/**
 * The broker's served directories (`docs/extensions.md`, "Web
 * frames"). `frames.serve(dir)` from a `machine` or `toolchain` part
 * is a call that holds a subscription: the broker answers the source a
 * `frame` node names (`{ served, path: "index.html" }`) and asks that
 * subscription for each file a frame of the extension's page wants
 * (`frames.read`), so the bytes come from the part's own process, under its
 * own permissions, over the port mesh.
 *
 * - **The id** is the broker's, the same for one extension, role,
 *   Workspace and directory every time: a part started again (a crash, the
 *   Workspace active again) serves it again under the id its
 *   page's tree already names.
 * - **Who may read** a served id: a page of the same extension, in the
 *   Workspace whose part served it. Nothing else names it.
 * - **A part that is not running** is said, never waited on: stopped while
 *   its Workspace is inactive, or not running at all.
 * - A `ui` part serves nothing: it has no files (a frame of its own uses
 *   the extension's `page/`, `{ page }`).
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";
import { refused, partOf } from "../../ipc/extensionHost.js";
import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import type { Service } from "./access.js";
import type { Subscriptions } from "./subscriptions.js";
import { placedPartKey } from "./placedPart.js";

/** What the served directories need of the broker. */
export interface FramesBroker extends Pick<Subscriptions, "ask"> {
  serve(member: ApiMemberName, service: Service): void;
  /** Whether `workspace` is inactive and its parts stopped. */
  suspended(workspace: WorkspaceId): boolean;
}

interface Served extends Omit<PlacedPart, "workspace"> {
  readonly name: string;
  readonly workspace: WorkspaceId;
  readonly directory: string;
  /** The part's subscription of its latest `frames.serve`. */
  subscription: string | undefined;
}

export class BrokerFrames {
  readonly #broker: FramesBroker;
  readonly #served = new Map<string, Served>();
  readonly #ids = new Map<string, string>();

  constructor(broker: FramesBroker) {
    this.#broker = broker;
    broker.serve("frames.serve", (caller, args, subscription) =>
      this.#serve(caller, args, subscription),
    );
  }

  #serve(
    caller: Caller,
    args: readonly JsonValue[],
    subscription: string | undefined,
  ): JsonValue {
    const directory = args[0];
    if (caller.workspace === null) {
      throw refused(
        `frames.serve is a machine or toolchain part's: a ui part has no files (a frame of its own is { page } in the extension's page/ directory)`,
      );
    }
    if (typeof directory !== "string" || directory === "") {
      throw refused("frames.serve takes a directory");
    }
    if (subscription === undefined) {
      throw refused("frames.serve came without its subscription");
    }
    const key = [
      caller.extension.repository,
      caller.role,
      caller.workspace,
      directory,
    ].join("\u0000");
    let id = this.#ids.get(key);
    if (id === undefined) {
      id = `f${String(this.#ids.size + 1)}`;
      this.#ids.set(key, id);
    }
    this.#served.set(id, {
      repository: caller.extension.repository,
      name: caller.extension.manifest.name,
      role: caller.role,
      workspace: caller.workspace,
      directory,
      subscription,
    });
    return { served: id, path: "index.html" };
  }

  /** A file of served directory `id` for a page of `repository` in `workspace`: base64. */
  async read(
    repository: string,
    workspace: WorkspaceId,
    id: string,
    path: string,
  ): Promise<string> {
    const served = this.#served.get(id);
    if (
      served === undefined ||
      served.repository !== repository ||
      served.workspace !== workspace
    ) {
      throw refused(
        `${id} is not a directory served to this Workspace's pages of ${repository}`,
      );
    }
    if (this.#broker.suspended(workspace)) {
      throw refused(
        `${partOf(served.role, served.name)} that serves this frame is stopped while its Workspace is inactive`,
      );
    }
    const answer = await this.#broker
      .ask(
        "frames.serve",
        "frames.read",
        [path],
        (s) =>
          placedPartKey(s) === placedPartKey(served) &&
          s.id === served.subscription,
        `${partOf(served.role, served.name)} serving ${served.directory}`,
      )
      .catch((failure: unknown) => {
        throw refused(
          `${served.directory}/${path} could not be read: ${failureText(failure)}`,
        );
      });
    if (typeof answer !== "string") {
      throw refused(
        `${partOf(served.role, served.name)} answered no bytes for ${path}`,
      );
    }
    return answer;
  }
}
