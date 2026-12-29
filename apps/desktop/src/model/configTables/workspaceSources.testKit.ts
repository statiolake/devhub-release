/** A whole one of what `model/configTables/workspaceSources.ts` declares, for the tests that make them. */

import type { FilesystemSource } from "./workspaceSources.js";

/** A whole `FilesystemSource`: a test names what its case is about. */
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
