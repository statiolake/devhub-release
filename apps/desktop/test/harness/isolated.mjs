// What a DevHub started to be tested may have of the machine it runs on, and
// where everything it owns goes instead: asked here by the harness
// (`app.mjs`) and by scripts/smoke_packaged_app.py, which runs
//
//     node isolated.mjs <profile> <root>     prints the environment, as JSON
//
// The environment is an allowlist (`passed.mjs`), not a copy of the host's.
// A caller that wants anything else names it.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PROFILE_ENVIRONMENT_VARIABLE } from "../../src/model/profile.ts";
import { APP, passes } from "./passed.mjs";

/** The directories of a run whose everything is under `root`. */
export function isolatedPaths(root) {
  return {
    home: join(root, "home"),
    config: join(root, "config"),
    state: join(root, "state"),
    tmux: join(root, "tmux"),
  };
}

/**
 * The environment of a DevHub of `profile` in `paths`. The profile names its
 * tmux socket and its data directories (`model/profile.ts`).
 */
export function isolatedEnvironment(paths, profile, source = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && passes(APP, name)) env[name] = value;
  }
  return Object.assign(env, {
    HOME: paths.home,
    XDG_CONFIG_HOME: paths.config,
    XDG_STATE_HOME: paths.state,
    XDG_DATA_HOME: join(paths.home, ".local", "share"),
    XDG_CACHE_HOME: join(paths.home, ".cache"),
    TMUX_TMPDIR: paths.tmux,
    [PROFILE_ENVIRONMENT_VARIABLE]: profile,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [profile, root] = process.argv.slice(2);
  if (profile === undefined || root === undefined) {
    console.error("usage: isolated.mjs <profile> <root>");
    process.exit(2);
  }
  console.log(
    JSON.stringify(isolatedEnvironment(isolatedPaths(root), profile)),
  );
}
