import type { ExtensionKey } from "../../model/extensionKey.js";
import type { RegisteredCommand } from "../../model/registeredCommand.js";
import { byCodeUnit } from "../../model/nameOrder.js";
import type { WorkspaceId } from "../../model/ids.js";
import { stringsIn } from "../../model/record.js";
import { hears } from "../../ipc/extensionAccess.js";
import { refused } from "../../ipc/extensionHost.js";
import type {
  CommandContext,
  FileTreeContext,
  PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  type BrokerExtension,
  type PartAddress,
  partKey,
  type OpenWorkspaceInfo,
} from "../../ipc/extensionBroker.js";
import {
  type ExtensionCommandWire,
  extensionCommandWire,
} from "../../ipc/extensionCommands.js";
import type { PartFiles } from "./partFiles.js";
import type { SubscriptionView, MemberServices } from "./subscriptions.js";

export interface CommandsBroker
  extends Pick<MemberServices, "serve" | "ask" | "subscriptionsOf"> {
  /** Once main has said what may run. */
  readonly ready: Promise<void>;
  extensions(): Iterable<BrokerExtension>;
  /** Refused when it is none of the enabled ones. */
  extension(repository: ExtensionKey): BrokerExtension;
  start(part: PartAddress, workspaceId: WorkspaceId): Promise<void>;
  workspace(workspaceId: WorkspaceId): Promise<OpenWorkspaceInfo>;
  readonly files: PartFiles;
}

type Takes = (subscription: SubscriptionView) => boolean;

function isCommand(mine: Takes, id: string | undefined): Takes {
  return (s) => mine(s) && s.args[0] === id;
}

export class BrokerCommands {
  readonly #ports: CommandsBroker;

  constructor(ports: CommandsBroker) {
    this.#ports = ports;
    ports.serve("commands.register", () => null);
  }

  list(): { readonly commands: readonly ExtensionCommandWire[] } {
    return {
      commands: [...this.#ports.extensions()].flatMap(
        (extension) => extensionCommandWire(extension) ?? [],
      ),
    };
  }

  /** The part that registers an extension's subcommands, started if need be. */
  async #commandPart(
    workspaceId: WorkspaceId,
    repository: ExtensionKey,
  ): Promise<{ extension: BrokerExtension; part: PartAddress }> {
    await this.#ports.ready;
    const extension = this.#ports.extension(repository);
    const { command } = extension.manifest;
    if (command === undefined) {
      throw refused(`${extension.manifest.name} has no command`);
    }
    const part = { repository, role: command.part };
    await this.#ports.start(part, workspaceId);
    return { extension, part };
  }

  #registered(part: PartAddress, workspaceId: WorkspaceId): Takes {
    return (s) => partKey(s) === partKey(part) && hears(s, workspaceId);
  }

  async run(
    workspaceId: WorkspaceId,
    repository: ExtensionKey,
    words: readonly string[],
    context?: CommandContext,
  ): Promise<null> {
    const { extension, part } = await this.#commandPart(
      workspaceId,
      repository,
    );
    const [id, ...args] = words;
    const mine = this.#registered(part, workspaceId);
    const known = this.#ids(mine);
    const name = extension.manifest.title;
    if (id === undefined) {
      throw refused(
        known.length === 0
          ? `${name} has no subcommands`
          : `${name} needs a subcommand: ${known.join(", ")}`,
      );
    }
    if (!known.includes(id)) {
      throw refused(
        `${name} has no subcommand ${id}${known.length === 0 ? "" : ` (${known.join(", ")})`}`,
      );
    }
    if (context !== undefined) {
      const [kind, entries] =
        "task" in context
          ? (["command.task", extension.manifest.command?.task] as const)
          : ([
              "command.fileTree",
              extension.manifest.command?.fileTree,
            ] as const);
      if (!(entries ?? []).some((entry) => entry.id === id))
        throw refused(
          `${name} ${id} is not a ${kind} entry: it takes no ${"task" in context ? "task" : "paths"}`,
        );
    }
    const given =
      context === undefined || !("fileTree" in context)
        ? context
        : {
            fileTree: await this.#treeFor(
              part.role,
              workspaceId,
              context.fileTree,
              `${name} ${id}`,
            ),
          };
    await this.#ports.ask(
      "commands.register",
      "commands.run",
      given === undefined ? [args] : [args, given as unknown as JsonValue],
      isCommand(mine, id),
      `${name} ${id}`,
    );
    return null;
  }

  /**
   * The rows an entry was chosen on, as the part names them. A tree that shows
   * more than the part reaches is, to the part, the Workspace's folder.
   */
  async #treeFor(
    role: PartRole,
    workspaceId: WorkspaceId,
    tree: FileTreeContext,
    what: string,
  ): Promise<FileTreeContext> {
    const { folder } = await this.#ports.workspace(workspaceId);
    const [root, top, ...paths] = await this.#ports.files.outward(
      role,
      workspaceId,
      [tree.root, folder, ...tree.paths],
    );
    const reached = paths.filter((path) => path !== null);
    const beyond = tree.paths.find((_, index) => paths[index] === null);
    if (beyond !== undefined)
      throw refused(
        `このファイルはワークスペースのフォルダの外にあるため、拡張機能からは使えません: ${beyond}（${what} は実行していません）。このファイルのあるフォルダをワークスペースとして開くと使えます。`,
      );
    return { root: root ?? top ?? folder, paths: reached };
  }

  /**
   * Undefined for a part with nothing approved for its role, which is not
   * started to register or complete anything.
   */
  async #registering(
    workspaceId: WorkspaceId,
    repository: ExtensionKey,
  ): Promise<Takes | undefined> {
    const { manifest, approved } = this.#ports.extension(repository);
    const part = manifest.command?.part;
    if (part === undefined || approved[part] === undefined) return undefined;
    const running = await this.#commandPart(workspaceId, repository);
    return this.#registered(running.part, workspaceId);
  }

  #ids(mine: Takes): readonly string[] {
    return this.#ports
      .subscriptionsOf("commands.register", mine)
      .map((s) => String(s.args[0]))
      .sort();
  }

  async registered(
    workspaceId: WorkspaceId,
    repository: ExtensionKey,
  ): Promise<readonly RegisteredCommand[]> {
    const mine = await this.#registering(workspaceId, repository);
    if (mine === undefined) return [];
    return this.#ports
      .subscriptionsOf("commands.register", mine)
      .map((s) => {
        const [id, title] = s.args;
        return {
          id: String(id),
          ...(typeof title === "string" ? { title } : {}),
        };
      })
      .sort((a, b) => byCodeUnit(a.id, b.id));
  }

  async complete(
    workspaceId: WorkspaceId,
    repository: ExtensionKey,
    words: readonly string[],
  ): Promise<{ readonly candidates: readonly string[] }> {
    const mine = await this.#registering(workspaceId, repository);
    if (mine === undefined) return { candidates: [] };
    const [id, ...args] = words;
    if (words.length === 0) {
      return {
        candidates: this.#ids(mine),
      };
    }
    const answer = await this.#ports.ask(
      "commands.register",
      "commands.complete",
      [args],
      isCommand(mine, id),
      `${repository} ${String(id)}`,
    );
    return {
      candidates: stringsIn(answer),
    };
  }
}
