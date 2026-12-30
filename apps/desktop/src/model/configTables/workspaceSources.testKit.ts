import type { FilesystemSource } from "./workspaceSources.js";

export const aFilesystemSource = (
  over: Partial<FilesystemSource> = {},
): FilesystemSource => ({
  type: "filesystem",
  path: "~/dev",
  id: "all",
  min_depth: 1,
  kinds: ["directory"],
  include_hidden: false,
  exclude_names: [],
  ...over,
});
