// The fixed world a harness run starts in (`app.mjs`, `test/perf/`): a
// throwaway HOME, the `harness` profile's settings (fixed fonts, a fixed
// theme), and two sample Workspaces whose files are the same on every run.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const appDir = join(here, "..", "..");

export const PROFILE = "harness";
export const FONT = "DejaVu Sans Mono";
export const THEME_LIGHT = "DevHub Light";
export const THEME_DARK = "DevHub Dark";

export function configSchemaVersion() {
  const config = readFileSync(
    join(appDir, "out", "model", "config.js"),
    "utf8",
  );
  const match = /CONFIG_SCHEMA_VERSION = (\d+)/.exec(config);
  if (!match)
    throw new Error("no CONFIG_SCHEMA_VERSION in out/model/config.js");
  return Number(match[1]);
}

/** Where everything of a run lives, under `root`. */
export function profilePaths(root) {
  return {
    root,
    home: join(root, "home"),
    config: join(root, "config"),
    state: join(root, "state"),
    tmux: join(root, "tmux"),
    workspaceA: join(root, "home", "work", "alpha"),
    workspaceB: join(root, "home", "work", "beta"),
    settings: join(root, "config", `devhub-${PROFILE}`, "settings.toml"),
  };
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  // Whole, then renamed: the app's settings watcher never reads half a file.
  writeFileSync(`${path}.partial`, text);
  renameSync(`${path}.partial`, path);
}

export function writeSettings(paths, mode) {
  write(
    paths.settings,
    `version = ${configSchemaVersion()}\n\n` +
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
      `command = ${JSON.stringify(join(here, "fake-claude.mjs"))}\n` +
      'presentation = "gui"\n',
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
  // No clock on the status line: a minute ticking over is a change no step made.
  write(
    join(paths.config, `devhub-${PROFILE}`, "tmux.conf"),
    'set -g status-right ""\n',
  );
  // No shell start-up files of the person's, and a fixed prompt.
  write(join(paths.home, ".bashrc"), "PS1='$ '\n");
  sampleWorkspace(paths.workspaceA, "alpha");
  sampleWorkspace(paths.workspaceB, "beta");
  return paths;
}
