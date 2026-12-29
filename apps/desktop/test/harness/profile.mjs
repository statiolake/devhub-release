// The fixed world a harness run starts in (`app.mjs`, `test/perf/`): a
// throwaway HOME, the `harness` profile's settings (fixed fonts, a fixed
// theme), and two sample Workspaces whose files are the same on every run.
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedPaths } from "./isolated.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
export const appDir = join(here, "..", "..");

export const PROFILE = "harness";
export const FONT = "DejaVu Sans Mono";
export const THEME_LIGHT = "DevHub Light";
export const THEME_DARK = "DevHub Dark";

const require = createRequire(import.meta.url);

/**
 * A module of the DevHub that is run, as built (`out/<path>.js`): what it
 * decides, a file's place or a name, is asked of it. Read when asked, so that
 * what needs no build can be imported without one.
 */
export const built = (path) => require(join(appDir, "out", `${path}.js`));

/** Where the profile keeps everything, for an environment with these places. */
export const locations = ({ home, config }) =>
  built("model/profile").profileLocations(PROFILE, home, {
    XDG_CONFIG_HOME: config,
  });

/** Where everything of a run lives, under `root`. */
export function profilePaths(root) {
  const isolated = isolatedPaths(root);
  return {
    root,
    ...isolated,
    workspaceA: join(isolated.home, "work", "alpha"),
    workspaceB: join(isolated.home, "work", "beta"),
    settings: join(
      locations(isolated).configDirectory,
      built("model/workspaceSettings").SETTINGS_FILE_NAME,
    ),
  };
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  // Whole, then renamed: the app's settings watcher never reads half a file.
  writeFileSync(`${path}.partial`, text);
  renameSync(`${path}.partial`, path);
}

/**
 * The harness's fake as the `claude` that DevHub runs besides its Agents
 * (the Orchestrator, its forks): a folder under `root` for PATH's front.
 */
export function fakeClaudeIn(root) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(here, "fake-claude.mjs"), join(bin, "claude"));
  return bin;
}

/** The profile of an Agent that streams at Claude's real rate for as long as it runs. */
export const FAKE_STREAM_PROFILE =
  '\n[[agent_profiles]]\nid = "fakestream"\ndisplay_name = "FakeStream"\nkind = "claude"\n' +
  `command = ${JSON.stringify(join(here, "..", "perf", "fake-claude-stream.mjs"))}\n`;

export function writeSettings(paths, mode) {
  write(
    paths.settings,
    `version = ${built("model/configTables/index").CONFIG_SCHEMA_VERSION}\n\n` +
      "[appearance]\n" +
      `mode = "${mode}"\n` +
      `theme = "light:${THEME_LIGHT},dark:${THEME_DARK}"\n` +
      `terminal_font_family = "'${FONT}'"\n` +
      "terminal_font_size = 13\n\n" +
      // A conversation Agent that is never a model (fake-claude.mjs).
      "[[agent_profiles]]\n" +
      'id = "fake"\n' +
      'display_name = "Fake"\n' +
      'kind = "claude"\n' +
      `command = ${JSON.stringify(join(here, "fake-claude.mjs"))}\n`,
  );
}

const SOURCE = (n) =>
  [
    `// module ${n}: a fixed file for the harness`,
    `export function value${n}(input: number): number {`,
    `  const doubled = input * 2;`,
    `  const shifted = doubled + ${n};`,
    `  return shifted;`,
    `}`,
    ``,
    ...Array.from(
      { length: 60 },
      (_, i) => `export const line${i} = value${n}(${i});`,
    ),
    ``,
  ].join("\n");

function sampleWorkspace(dir, name) {
  write(
    join(dir, "README.md"),
    `# ${name}\n\nThe harness's sample workspace.\n`,
  );
  write(join(dir, "package.json"), `{ "name": "${name}", "private": true }\n`);
  for (const folder of ["core", "ui", "util"]) {
    for (let i = 0; i < 6; i++)
      write(join(dir, "src", folder, `${folder}${i}.ts`), SOURCE(i));
  }
}

export function makeProfile(root) {
  const paths = profilePaths(root);
  for (const dir of [paths.home, paths.config, paths.state, paths.tmux])
    mkdirSync(dir, { recursive: true });
  writeSettings(paths, "dark");
  // No shell start-up files of the person's, and a fixed prompt.
  write(join(paths.home, ".bashrc"), "PS1='$ '\n");
  sampleWorkspace(paths.workspaceA, "alpha");
  sampleWorkspace(paths.workspaceB, "beta");
  return paths;
}
