import type { ExtensionKey } from "../../model/extensionKey.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";
import { refused, partOf } from "../../ipc/extensionHost.js";
import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import type { MemberServices } from "./subscriptions.js";
import { placedPartKey, placedPartOf } from "./placedPart.js";

export interface FramesBroker extends Pick<MemberServices, "serve" | "ask"> {
  suspended(workspaceId: WorkspaceId): boolean;
}

interface Served extends Omit<PlacedPart, "workspaceId"> {
  readonly name: string;
  readonly workspaceId: WorkspaceId;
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
    if (caller.workspaceId === null) {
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
    const part = placedPartOf(caller);
    const key = placedPartKey(part, directory);
    let id = this.#ids.get(key);
    if (id === undefined) {
      id = `f${String(this.#ids.size + 1)}`;
      this.#ids.set(key, id);
    }
    this.#served.set(id, {
      ...part,
      workspaceId: caller.workspaceId,
      name: caller.extension.manifest.name,
      directory,
      subscription,
    });
    return { served: id, path: "index.html" };
  }

  async read(
    repository: ExtensionKey,
    workspaceId: WorkspaceId,
    id: string,
    path: string,
  ): Promise<string> {
    const served = this.#served.get(id);
    if (
      served === undefined ||
      served.repository !== repository ||
      served.workspaceId !== workspaceId
    ) {
      throw refused(
        `${id} is not a directory served to this Workspace's pages of ${repository}`,
      );
    }
    if (this.#broker.suspended(workspaceId)) {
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
