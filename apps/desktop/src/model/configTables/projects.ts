import { isHomeOrAbsolutePath } from "../homePath.js";
import { setting, type ConfigTable } from "./declare.js";

/** `[projects]`: where new projects go. */
export const PROJECTS = {
  name: "projects",
  keys: {
    /**
     * An absolute or `~/` path, taken as written (no date tokens). Unset, the
     * folder is derived from the workspace sources: see
     * `defaultProjectDirectory` in `main/shell/projects.ts`.
     */
    directory: setting(
      { type: "string" },
      {
        rule: (value) =>
          isHomeOrAbsolutePath(value)
            ? undefined
            : { code: "invalid_project_directory" },
        means:
          "新しいプロジェクトが始まる場所、クローンが最初に示すフォルダ。なし: 最初の filesystem ソースのパス（か ~）。",
        typeNote: ": 絶対パスか ~/ のパス",
        example: "~/dev/new",
        machine: true,
        row: {
          label: "フォルダ",
          name: "プロジェクトのフォルダ",
          help: "絶対パス、または ~/ で始まるパス。",
          placeholder: "最初のフォルダソースから",
          mono: true,
        },
      },
    ),
  },
} as const satisfies ConfigTable;
