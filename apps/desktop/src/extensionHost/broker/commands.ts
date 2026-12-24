/**
 * An extension's subcommands (`commands.register`): run and completed by
 * `:{Ex} id args…`, a palette entry, a task's or the file tree's, each in the
 * part that registers them, started if need be.
 */

import type {
  CommandContext,
  FileTreeContext,
  PartRole,
  WorkspaceInfo,
} from "../../../../../packages/extension-api/devhub.js";
import type { ExtensionCommandWire } from "../../ipc/extensionCommands.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type {
  BrokerExtension,
  RegisteredCommandWire,
} from "../../ipc/extensionBroker.js";
import { extensionCommandWire } from "../../ipc/extensionCommands.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import { refused } from "../../ipc/extensionAccess.js";
import type { Service } from "./access.js";
import type { PartFiles } from "./partFiles.js";
import type { SubscriptionView, Subscriptions } from "./subscriptions.js";

/** What the commands need of the broker. */
export interface CommandsBroker
  extends Pick<Subscriptions, "ask" | "subscriptionsOf"> {
  serve(member: ApiMemberName, service: Service): void;
  /** Once main has said what may run. */
  readonly ready: Promise<void>;
  /** The extensions configured and enabled. */
  extensions(): Iterable<BrokerExtension>;
  /** One of them (refused otherwise). */
  extension(repository: string): BrokerExtension;
  /** Its part running for `workspace`, started if need be. */
  start(repository: string, role: PartRole, workspace: string): Promise<void>;
  /** A Workspace's facts, from main. */
  workspace(workspace: string): Promise<WorkspaceInfo>;
  readonly files: PartFiles;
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
    workspace: string,
    repository: string,
  ): Promise<{ extension: BrokerExtension; role: PartRole }> {
    await this.#ports.ready;
    const extension = this.#ports.extension(repository);
    const { command } = extension.manifest;
    if (command === undefined) {
      throw refused(`${extension.manifest.name} has no command`);
    }
    await this.#ports.start(repository, command.part, workspace);
    return { extension, role: command.part };
  }

  #registered(
    repository: string,
    role: PartRole,
    workspace: string,
  ): (subscription: SubscriptionView) => boolean {
    return (s) =>
      s.repository === repository &&
      s.role === role &&
      (role === "ui" || s.workspace === workspace);
  }

  /** `:{Ex} id args…`: its part started (the first command activates it), then `commands.run`. */
  async run(
    workspace: string,
    repository: string,
    words: readonly string[],
    context?: CommandContext,
  ): Promise<null> {
    const { extension, role } = await this.#commandPart(workspace, repository);
    const [id, ...args] = words;
    const mine = this.#registered(repository, role, workspace);
    const known = this.#ports
      .subscriptionsOf("commands.register", mine)
      .map((s) => String(s.args[0]));
    const name = extension.manifest.title;
    if (id === undefined) {
      throw refused(
        known.length === 0
          ? `${name} has no subcommands`
          : `${name} needs a subcommand: ${known.sort().join(", ")}`,
      );
    }
    if (!known.includes(id)) {
      throw refused(
        `${name} has no subcommand ${id}${known.length === 0 ? "" : ` (${known.sort().join(", ")})`}`,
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
              role,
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
      (s) => mine(s) && s.args[0] === id,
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
    workspace: string,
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

  /** The commands `repository`'s part registers for `workspace`, by id, each with the title it gives. */
  async registered(
    workspace: string,
    repository: string,
  ): Promise<readonly RegisteredCommandWire[]> {
    // A part with nothing approved for its role registers nothing.
    const candidate = this.#ports.extension(repository);
    const part = candidate.manifest.command?.part;
    if (part === undefined || candidate.approved[part] === undefined) return [];
    const { role } = await this.#commandPart(workspace, repository);
    const mine = this.#registered(repository, role, workspace);
    return this.#ports
      .subscriptionsOf("commands.register", mine)
      .map((s) => {
        const [id, title] = s.args;
        return {
          id: String(id),
          ...(typeof title === "string" ? { title } : {}),
        };
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Tab on the word after `words` of `:{Ex}`: none before it, the ids of its subcommands; else the part's `complete` for the id's arguments typed so far. */
  async complete(
    workspace: string,
    repository: string,
    words: readonly string[],
  ): Promise<{ readonly candidates: readonly string[] }> {
    // A part with nothing approved for its role completes nothing.
    const candidate = this.#ports.extension(repository);
    const part = candidate.manifest.command?.part;
    if (part === undefined || candidate.approved[part] === undefined) {
      return { candidates: [] };
    }
    const { role } = await this.#commandPart(workspace, repository);
    const mine = this.#registered(repository, role, workspace);
    const [id, ...args] = words;
    if (words.length === 0) {
      return {
        candidates: this.#ports
          .subscriptionsOf("commands.register", mine)
          .map((s) => String(s.args[0]))
          .sort(),
      };
    }
    const answer = await this.#ports.ask(
      "commands.register",
      "commands.complete",
      [args],
      (s) => mine(s) && s.args[0] === id,
      `${repository} ${String(id)}`,
    );
    return {
      candidates: Array.isArray(answer)
        ? answer.filter((a): a is string => typeof a === "string")
        : [],
    };
  }
}
