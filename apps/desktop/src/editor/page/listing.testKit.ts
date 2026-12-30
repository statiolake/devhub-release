import type { EditorListingWire } from "../../ipc/editorFiles";

/** What is in `dir` of a machine whose files are `paths`: a folder is any path's prefix. */
export function listingOf(
  paths: Iterable<string>,
  dir: string,
): EditorListingWire {
  const names = new Map<string, boolean>();
  for (const path of paths) {
    if (!path.startsWith(`${dir}/`)) continue;
    const [name, ...rest] = path.slice(dir.length + 1).split("/");
    names.set(name!, rest.length > 0 || (names.get(name!) ?? false));
  }
  return {
    kind: "entries",
    entries: [...names].map(([name, directory]) => ({ name, directory })),
  };
}
