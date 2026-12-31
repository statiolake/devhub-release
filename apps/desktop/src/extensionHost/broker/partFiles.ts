import type { WorkspaceId } from "../../model/ids.js";
import { refused } from "../../ipc/extensionHost.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { PartFile, FilesSide } from "../../ipc/extensionBroker.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/**
 * How long an answer about a file coming out is kept: a link that is pointed
 * elsewhere is noticed this much later.
 */
const KEPT_MS = 2_000;

export interface PartFilesPorts {
  /** `ext/files`: the answers in the order of `files`. */
  ask(
    workspaceId: WorkspaceId,
    role: PartRole,
    files: readonly string[],
    to: FilesSide,
  ): Promise<readonly PartFile[]>;
  readonly now: () => number;
}

interface Kept {
  readonly answer: Promise<string | null>;
  /** Until when; none while it is still being asked. */
  until: number | undefined;
}

export class PartFiles {
  readonly #ports: PartFilesPorts;
  readonly #kept = new Map<string, Kept>();

  constructor(ports: PartFilesPorts) {
    this.#ports = ports;
  }

  async inward(
    caller: Pick<Caller, "role">,
    workspaceId: WorkspaceId,
    file: string,
  ): Promise<string> {
    if (!isAbsolutePath(file))
      throw refused(`${file} is not an absolute path: name a file whole`);
    const [found] = await this.#ports.ask(
      workspaceId,
      caller.role,
      [file],
      "machine",
    );
    if (found === undefined) throw refused(`main said nothing of ${file}`);
    if (found.kind === "beyond") throw refused(found.why);
    return found.file;
  }

  /** The machine's `files` as a part of `role` names them; `null` for one beyond its reach. */
  outward(
    role: PartRole,
    workspaceId: WorkspaceId,
    files: readonly string[],
  ): Promise<readonly (string | null)[]> {
    const now = this.#ports.now();
    for (const [key, { until }] of this.#kept)
      if (until !== undefined && until <= now) this.#kept.delete(key);
    const keyOf = (file: string) => JSON.stringify([workspaceId, role, file]);
    const unknown = [...new Set(files)].filter(
      (file) => !this.#kept.has(keyOf(file)),
    );
    if (unknown.length > 0) {
      const asked = this.#ports.ask(workspaceId, role, unknown, "place");
      unknown.forEach((file, index) => {
        const key = keyOf(file);
        const kept: Kept = {
          answer: asked.then((found) => {
            const one = found[index];
            return one?.kind === "within" ? one.file : null;
          }),
          until: undefined,
        };
        this.#kept.set(key, kept);
        kept.answer.then(
          () => {
            kept.until = this.#ports.now() + KEPT_MS;
          },
          // Not answered: asked again by the next, and told to these askers.
          () => this.#kept.delete(key),
        );
      });
    }
    return Promise.all(
      files.map((file) => this.#kept.get(keyOf(file))!.answer),
    );
  }
}
