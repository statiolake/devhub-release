/**
 * The broker's served directories (`docs/editor-extensions.md`, "Web
 * frames"; XT14). `frames.serve(dir)` from a `machine` or `toolchain` part
 * is a call that holds a subscription: the broker answers the source a
 * `frame` node names (`{ served, path: "index.html" }`) and asks that
 * subscription for each file a frame of the extension's page wants
 * (`frames.read`), so the bytes come from the part's own process, under its
 * own permissions, over the port mesh.
 *
 * - **The id** is the broker's, the same for one extension, role,
 *   Workspace and directory every time: a part started again (a crash, the
 *   Workspace active again, decision 16) serves it again under the id its
 *   page's tree already names.
 * - **Who may read** a served id: a page of the same extension, in the
 *   Workspace whose part served it. Nothing else names it.
 * - **A part that is not running** is said, never waited on: stopped while
 *   its Workspace is inactive, or not running at all.
 * - A `ui` part serves nothing: it has no files (a frame of its own uses
 *   the extension's `page/`, `{ page }`).
 */

import {
  RPC_ERRORS,
  RpcError,
  type JsonValue,
} from "../../ipc/extensionHost.js";
import type { ApiMemberName } from "../../ipc/extensionManifest.js";
import type { Caller, Service, SubscriptionView } from "./broker.js";

function refused(message: string): RpcError {
  return new RpcError({ code: RPC_ERRORS.refused, message });
}

/** What the served directories need of the broker. */
export interface FramesBroker {
  serve(member: ApiMemberName, service: Service): void;
  ask(
    member: ApiMemberName,
    message: string,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    what: string,
  ): Promise<JsonValue>;
  /** Whether `workspace` is inactive and its parts stopped (decision 16). */
  suspended(workspace: string): boolean;
}

interface Served {
  readonly repository: string;
  readonly name: string;
  readonly role: string;
  readonly workspace: string;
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
    if (caller.workspace === null || caller.role === "ui") {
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
    workspace: string,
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
        `the ${served.role} part of ${served.name} that serves this frame is stopped while its Workspace is inactive`,
      );
    }
    const answer = await this.#broker
      .ask(
        "frames.serve",
        "frames.read",
        [path],
        (s) =>
          s.repository === served.repository &&
          s.role === served.role &&
          s.workspace === served.workspace &&
          s.id === served.subscription,
        `the ${served.role} part of ${served.name} serving ${served.directory}`,
      )
      .catch((failure: unknown) => {
        throw refused(
          `${served.directory}/${path} could not be read: ${failure instanceof Error ? failure.message : String(failure)}`,
        );
      });
    if (typeof answer !== "string") {
      throw refused(
        `the ${served.role} part of ${served.name} answered no bytes for ${path}`,
      );
    }
    return answer;
  }
}
