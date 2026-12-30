import { isHomeOrAbsolutePath, HOME_OR_ABSOLUTE_WORDS } from "../homePath.js";
import { setting, type ConfigTable } from "./declare.js";

export const PROJECTS = {
  kind: "table",
  name: "projects",
  keys: {
    directory: setting(
      { type: "string" },
      {
        rule: (value) =>
          isHomeOrAbsolutePath(value)
            ? undefined
            : { code: "invalid_project_directory" },
        means:
          "新しいプロジェクトが始まる場所、クローンが最初に示すフォルダ。なし: 最初の filesystem ソースのパス（か ~）。",
        example: "~/dev/new",
        machine: true,
        row: {
          label: "フォルダ",
          name: "プロジェクトのフォルダ",
          help: `${HOME_OR_ABSOLUTE_WORDS}。`,
          placeholder: "最初のフォルダソースから",
          mono: true,
        },
      },
    ),
  },
} as const satisfies ConfigTable;
