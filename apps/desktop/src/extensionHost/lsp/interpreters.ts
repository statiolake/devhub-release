/**
 * What DevHub's own client honours of the VS Code settings that name a program
 * or an interpreter (`docs/language-servers.md`, "The settings tree"); the rest
 * is an extension's (`languages.resolveLaunch`).
 */

import { filledStringsIn } from "../../model/record.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { basename } from "node:path";
import {
  mergeSettings,
  PROGRAM_SETTINGS,
  programTarget,
  settingAt,
  settingPath,
  settingsSection,
  type SettingsTree,
} from "../../model/workspaceSettings.js";
import { isRunnable } from "../../main/runtime/runnable.js";

/**
 * The settings a server is answered from: the Workspace's, with what DevHub
 * honours added, and every `PROGRAM_SETTINGS` value the absolute path it names
 * here, so the server runs what was judged, not what its own folder would make
 * of it.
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
            : absolute(value)) as JsonValue,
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
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly detail: string;
    };

export function settingsProgram(
  command: readonly string[],
  workspace: SettingsTree,
  folder: string,
): LaunchProgram {
  const program = command[0] ?? "";
  if (basename(program) !== "ruff") return { kind: "same" };
  const paths = filledStringsIn(settingsSection(workspace, "ruff.path"));
  if (paths.length > 0) {
    const resolved = paths.map((one) => settingPath(one, folder));
    const found = resolved.find(isRunnable);
    if (found === undefined)
      return {
        kind: "failed",
        reason: "設定 ruff.path のプログラムがありません",
        detail: `（探した場所: ${resolved.join(", ")}）`,
      };
    return { kind: "program", path: found, why: "ruff.path" };
  }
  const [interpreter] = filledStringsIn(
    settingsSection(workspace, "ruff.interpreter"),
  );
  if (interpreter !== undefined) {
    const beside = programTarget(
      { key: "ruff.interpreter", value: interpreter },
      folder,
    );
    if (isRunnable(beside))
      return { kind: "program", path: beside, why: "ruff.interpreter" };
  }
  return { kind: "same" };
}
