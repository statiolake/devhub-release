/**
 * What DevHub's own client honours of the VS Code settings that name a
 * program or an interpreter (decision 23), where it is simple; the rest is
 * an extension's (`languages.resolveLaunch`):
 *
 * - **`ruff.path`** (a list of executables, as the Ruff extension reads
 *   it): for a server whose program is `ruff`, the first that exists is
 *   run instead; none existing fails the server, naming them.
 * - **`ruff.interpreter`** (a list, the first an interpreter): with no
 *   `ruff.path`, the `ruff` beside that interpreter (its environment's
 *   `bin/`) when there is one; else the server's own, as the Ruff
 *   extension falls back to its bundled one.
 * - **`python.defaultInterpreterPath`**: answered as `python.pythonPath`
 *   when the settings have none, which Pyright and basedpyright read from
 *   `workspace/configuration`.
 *
 * `${workspaceFolder}` and a relative path are the Workspace's folder, as
 * the server's place names it.
 */

import { accessSync, constants } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  mergeSettings,
  settingsSection,
  type SettingsTree,
} from "../../model/workspaceSettings.js";

/** A setting's path, with `${workspaceFolder}` and a relative path resolved. */
export function settingPath(value: string, folder: string): string {
  const expanded = value.replaceAll("${workspaceFolder}", folder);
  return isAbsolute(expanded) ? expanded : join(folder, expanded);
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function texts(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (one): one is string => typeof one === "string" && one !== "",
      )
    : [];
}

/** The settings a server is answered from: the Workspace's, with what DevHub honours added. */
export function honouredSettings(
  workspace: SettingsTree,
  folder: string,
): SettingsTree {
  const interpreter = settingsSection(
    workspace,
    "python.defaultInterpreterPath",
  );
  if (
    typeof interpreter !== "string" ||
    interpreter === "" ||
    settingsSection(workspace, "python.pythonPath") !== null
  )
    return workspace;
  return mergeSettings(workspace, {
    python: { pythonPath: settingPath(interpreter, folder) },
  });
}

export type LaunchProgram =
  | { readonly kind: "same" }
  | { readonly kind: "program"; readonly path: string; readonly why: string }
  | { readonly kind: "failed"; readonly message: string };

/** The program the settings choose for `command` (its first word), if they choose one. */
export function settingsProgram(
  command: readonly string[],
  workspace: SettingsTree,
  folder: string,
): LaunchProgram {
  const program = command[0] ?? "";
  if (basename(program) !== "ruff") return { kind: "same" };
  const paths = texts(settingsSection(workspace, "ruff.path"));
  if (paths.length > 0) {
    const resolved = paths.map((one) => settingPath(one, folder));
    const found = resolved.find(executable);
    if (found === undefined)
      return {
        kind: "failed",
        message: `ruff.path names ${resolved.join(", ")}, and none of them is an executable here`,
      };
    return { kind: "program", path: found, why: "ruff.path" };
  }
  const [interpreter] = texts(settingsSection(workspace, "ruff.interpreter"));
  if (interpreter !== undefined) {
    const beside = join(dirname(settingPath(interpreter, folder)), "ruff");
    if (executable(beside))
      return { kind: "program", path: beside, why: "ruff.interpreter" };
  }
  return { kind: "same" };
}
