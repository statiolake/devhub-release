/**
 * The files of the Editor a part reaches (`docs/extensions.md`, "The Editor
 * API"): the one question every member asks that takes a file or gives one.
 * They are the files of its Workspace's folder, and for a container's part
 * those of the folders its container mounts, by where each file really is on
 * the Workspace's machine; main answers it, which has that machine's file
 * system (`main/extensions/partFiles.ts`).
 *
 * A buffer the person opened from anywhere else is theirs alone: no member
 * lists it, reads it, changes it or tells of it.
 */

import type { WorkspaceId } from "../../model/ids.js";
import { refused } from "../../ipc/extensionHost.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { PartFile, FilesSide } from "../../ipc/extensionBroker.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/**
 * How long an answer about a file coming out is kept. A buffer's changes and
 * the cursor's moves each ask, and the answer may be an ssh round trip away;
 * a link that is pointed elsewhere is noticed this much later.
 */
const KEPT_MS = 2_000;

export interface PartFilesPorts {
  /** Main's answer for each of `files`, in order (`ext/files`). */
  ask(
    workspace: WorkspaceId,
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

  /** `file`, as `caller` names it, by its name on the machine; refused when it is beyond the part's reach. */
  async inward(
    caller: Pick<Caller, "role">,
    workspace: WorkspaceId,
    file: string,
  ): Promise<string> {
    // A relative name would be read against the session's root on the page
    // and against another directory on the disk.
    if (!isAbsolutePath(file))
      throw refused(`${file} is not an absolute path: name a file whole`);
    const [found] = await this.#ports.ask(
      workspace,
      caller.role,
      [file],
      "machine",
    );
    if (found === undefined) throw refused(`main said nothing of ${file}`);
    if ("beyond" in found) throw refused(found.beyond);
    return found.file;
  }

  /** The machine's `files` as a part of `role` names them; `null` for one beyond its reach. */
  outward(
    role: PartRole,
    workspace: WorkspaceId,
    files: readonly string[],
  ): Promise<readonly (string | null)[]> {
    const now = this.#ports.now();
    for (const [key, { until }] of this.#kept)
      if (until !== undefined && until <= now) this.#kept.delete(key);
    const keyOf = (file: string) => JSON.stringify([workspace, role, file]);
    const unknown = [...new Set(files)].filter(
      (file) => !this.#kept.has(keyOf(file)),
    );
    if (unknown.length > 0) {
      const asked = this.#ports.ask(workspace, role, unknown, "place");
      unknown.forEach((file, index) => {
        const key = keyOf(file);
        const kept: Kept = {
          answer: asked.then((found) => {
            const one = found[index];
            return one === undefined || "beyond" in one ? null : one.file;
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
