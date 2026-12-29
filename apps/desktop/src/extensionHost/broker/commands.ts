/**
 * An extension's subcommands (`commands.register`): run and completed by
 * `:{Ex} id args…`, a palette entry, a task's or the file tree's, each in the
 * part that registers them, started if need be.
 */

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

/** What the commands need of the broker. */
export interface CommandsBroker
  extends Pick<MemberServices, "serve" | "ask" | "subscriptionsOf"> {
  /** Once main has said what may run. */
  readonly ready: Promise<void>;
  /** The extensions configured and enabled. */
  extensions(): Iterable<BrokerExtension>;
  /** One of them (refused otherwise). */
  extension(repository: string): BrokerExtension;
  /** Its part running for `workspace`, started if need be. */
  start(part: PartAddress, workspace: WorkspaceId): Promise<void>;
  /** A Workspace's facts, from main. */
  workspace(workspace: WorkspaceId): Promise<OpenWorkspaceInfo>;
  readonly files: PartFiles;
}

/** Which subscriptions are some part's commands for a Workspace. */
type Takes = (subscription: SubscriptionView) => boolean;

/** The one of those `mine` takes that registers the command `id`. */
function isCommand(mine: Takes, id: string | undefined): Takes {
  return (s) => mine(s) && s.args[0] === id;
}

export class BrokerCommands {
  readonly #ports: CommandsBroker;

  constructor(ports: CommandsBroker) {
    this.#ports = ports;
    ports.serve("commands.register", () => null);
  }

  /** The enabled extensions' commands: palette entries, and an Editor extension's ex command. */
  list(): { readonly commands: readonly ExtensionCommandWire[] } {
    return {
      commands: [...this.#ports.extensions()].flatMap(
        (extension) => extensionCommandWire(extension) ?? [],
      ),
    };
  }

  /** The part that registers an extension's subcommands, started if need be. */
  async #commandPart(
    workspace: WorkspaceId,
    repository: string,
  ): Promise<{ extension: BrokerExtension; part: PartAddress }> {
    await this.#ports.ready;
    const extension = this.#ports.extension(repository);
    const { command } = extension.manifest;
    if (command === undefined) {
      throw refused(`${extension.manifest.name} has no command`);
    }
    const part = { repository, role: command.part };
    await this.#ports.start(part, workspace);
    return { extension, part };
  }

  #registered(part: PartAddress, workspace: WorkspaceId): Takes {
    return (s) => partKey(s) === partKey(part) && hears(s, workspace);
  }

  /** `:{Ex} id args…`: its part started (the first command activates it), then `commands.run`. */
  async run(
    workspace: WorkspaceId,
    repository: string,
    words: readonly string[],
    context?: CommandContext,
  ): Promise<null> {
    const { extension, part } = await this.#commandPart(workspace, repository);
    const [id, ...args] = words;
    const mine = this.#registered(part, workspace);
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
    // A context is a task entry's task, or a file tree entry's paths: only
    // for an entry of that kind.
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
              workspace,
              context.fileTree,
              `${name} ${id}`,
            ),
          };
    // `run(args, context)`: the words after the id, and an entry's context.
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
   * The file tree's rows an entry was chosen on, in the part's place; refused
   * when one is beyond its reach. A tree that shows more than the part reaches
   * is, to the part, the Workspace's folder.
   */
  async #treeFor(
    role: PartRole,
    workspace: WorkspaceId,
    tree: FileTreeContext,
    what: string,
  ): Promise<FileTreeContext> {
    const { folder } = await this.#ports.workspace(workspace);
    const [root, top, ...paths] = await this.#ports.files.outward(
      role,
      workspace,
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
   * Which subscriptions are the commands of `repository`'s part for
   * `workspace`, once it runs; undefined for one with nothing approved for its
   * role, which registers and completes nothing.
   */
  async #registering(
    workspace: WorkspaceId,
    repository: string,
  ): Promise<Takes | undefined> {
    const { manifest, approved } = this.#ports.extension(repository);
    const part = manifest.command?.part;
    if (part === undefined || approved[part] === undefined) return undefined;
    const running = await this.#commandPart(workspace, repository);
    return this.#registered(running.part, workspace);
  }

  /** The ids of the commands among the subscriptions `mine` takes, in order. */
  #ids(mine: Takes): readonly string[] {
    return this.#ports
      .subscriptionsOf("commands.register", mine)
      .map((s) => String(s.args[0]))
      .sort();
  }

  /** The commands `repository`'s part registers for `workspace`, by id, each with the title it gives. */
  async registered(
    workspace: WorkspaceId,
    repository: string,
  ): Promise<readonly RegisteredCommand[]> {
    const mine = await this.#registering(workspace, repository);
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

  /** Tab on the word after `words` of `:{Ex}`: none before it, the ids of its subcommands; else the part's `complete` for the id's arguments typed so far. */
  async complete(
    workspace: WorkspaceId,
    repository: string,
    words: readonly string[],
  ): Promise<{ readonly candidates: readonly string[] }> {
    const mine = await this.#registering(workspace, repository);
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
