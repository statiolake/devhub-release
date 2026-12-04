/**
 * Stacks that name `src/` lines in the bundles' processes, paid for only when
 * a stack is read.
 *
 * Copied to `out/bundle/sourceMappedStacks.js` by build-main-bundles.mjs and
 * imported by each loader before its bundle. Node's own source-map support
 * (`--enable-source-maps`, `process.setSourceMapsEnabled`) would do the same
 * mapping, but it reads and parses main's map (megabytes of JSON) and scans
 * the bundle's lines as the bundle loads, on every launch, before the first
 * window: the cost this whole build step exists to take off startup. Here the
 * map is read the first time a stack with a frame in that bundle is
 * formatted, and kept.
 *
 * A frame in a bundle reads as it would have unbundled, its location the
 * source file's: `at AppController.send (/…/src/main/shell/appController.ts:4921:51)`.
 * Every other frame, and every stack of a process whose maps are missing, is
 * V8's text unchanged.
 */

import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

/** A bundle's URL → its map once read (`null`: none could be read). */
const maps = new Map();

function mapOf(fileName) {
  let map = maps.get(fileName);
  if (map === undefined) {
    map = null;
    try {
      const path = fileURLToPath(`${fileName}.map`);
      map = new SourceMap(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // No map: the bundle's own locations, still a stack.
    }
    maps.set(fileName, map);
  }
  return map;
}

function frameText(frame) {
  const text = String(frame);
  const fileName = frame.getFileName?.();
  if (typeof fileName !== "string") return text;
  // An ES module's frames name its URL; a few loaders name its path.
  const url = fileName.startsWith("/")
    ? pathToFileURL(fileName).href
    : fileName;
  if (!maps.has(url)) return text;
  const map = mapOf(url);
  const line = frame.getLineNumber();
  const column = frame.getColumnNumber();
  if (map === null || line === null || column === null) return text;
  const entry = map.findEntry(line - 1, column - 1);
  if (typeof entry?.originalSource !== "string") return text;
  let source = entry.originalSource;
  try {
    source = fileURLToPath(new URL(source, url));
  } catch {
    // Not a path: as the map spells it.
  }
  const where = `${fileName}:${String(line)}:${String(column)}`;
  const mapped = `${source}:${String(entry.originalLine + 1)}:${String(entry.originalColumn + 1)}`;
  return text.replace(where, () => mapped);
}

function header(error) {
  try {
    return Error.prototype.toString.call(error);
  } catch {
    return "<error>";
  }
}

/**
 * Map the frames of the bundle at `bundleUrl` (a `file:` URL, as V8 names an
 * ES module's frames) from here on. The first call installs the formatter.
 */
export function mapStacksOf(bundleUrl) {
  if (!maps.has(bundleUrl)) maps.set(bundleUrl, undefined);
  // The loader runs this before any of DevHub's code: what is there is the
  // runtime's own default (Node names it), which this does as well.
  Error.prepareStackTrace = prepareStackTrace;
}

function prepareStackTrace(error, frames) {
  const text = header(error);
  if (frames.length === 0) return text;
  return `${text}\n    at ${frames.map(frameText).join("\n    at ")}`;
}
