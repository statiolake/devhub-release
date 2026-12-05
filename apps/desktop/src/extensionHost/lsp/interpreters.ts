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
 * the server's place names it (`settingPath`). Each of these keys is in
 * `PROGRAM_SETTINGS` (`model/workspaceSettings.ts`): a Workspace's own
 * files set it only when its folder is trusted, and a value naming a
 * program in the folder is taken from no layer unless it is, so the tree
 * this is given has them only then.
 */

import { accessSync, constants } from "node:fs";
import { basename } from "node:path";
import {
  mergeSettings,
  PROGRAM_SETTINGS,
  programTarget,
  programValues,
  settingAt,
  settingPath,
  settingsSection,
  type SettingsTree,
  type SettingValue,
} from "../../model/workspaceSettings.js";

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

/** A `PROGRAM_SETTINGS` key's value a server is given (`host/program`). */
export interface ProgramSetting {
  readonly key: string;
  readonly value: string;
}

/** Each `PROGRAM_SETTINGS` value of `settings` (a list's each), as it is given. */
export function programSettingsOf(settings: SettingsTree): ProgramSetting[] {
  return PROGRAM_SETTINGS.flatMap((key) =>
    programValues(settings, key).map((value) => ({ key, value })),
  );
}

/**
 * The settings a server is answered from: the Workspace's, with what DevHub
 * honours added, and every `PROGRAM_SETTINGS` value the absolute path it
 * names here (`settingPath`), so the server runs what was judged, not what
 * its own folder would make of it.
 */
export function honouredSettings(
  workspace: SettingsTree,
  folder: string,
): SettingsTree {
  let out = workspace;
  for (const key of PROGRAM_SETTINGS) {
    const value = settingsSection(out, key);
    const absolute = (one: unknown): unknown =>
      typeof one === "string" && one !== "" ? settingPath(one, folder) : one;
    if (typeof value === "string" || Array.isArray(value))
      out = mergeSettings(
        out,
        settingAt(
          key,
          (Array.isArray(value)
            ? value.map(absolute)
            : absolute(value)) as SettingValue,
        ),
      );
  }
  const interpreter = settingsSection(out, "python.defaultInterpreterPath");
  if (
    typeof interpreter !== "string" ||
    interpreter === "" ||
    settingsSection(out, "python.pythonPath") !== null
  )
    return out;
  return mergeSettings(out, { python: { pythonPath: interpreter } });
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
    const beside = programTarget("ruff.interpreter", interpreter, folder);
    if (executable(beside))
      return { kind: "program", path: beside, why: "ruff.interpreter" };
  }
  return { kind: "same" };
}
