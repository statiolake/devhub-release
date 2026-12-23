/**
 * What a test may have of the environment of whoever started it, by the
 * variable's name: an allowlist, so that a token or cloud credential
 * (GH_TOKEN, AWS_*, ...), the session the run was started from (TMUX, an
 * Agent CLI's) and whatever else is not named here stay out.
 *
 * `node passed.mjs refused` prints the names here that a run of the checks
 * may not have, and `.` after the last, each ended by a NUL:
 * `scripts/test-local.sh` runs on without them.
 */

/** What a DevHub a test starts needs to run (`app.mjs`, `environment`). */
export const APP = [
  /^(PATH|TERM|USER|LOGNAME|TMPDIR)$/,
  /^(LANG|LC_[A-Z]+)$/,
  /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY)$/,
  /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i,
  /^(NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/,
];

/** What a run of the checks needs besides: it installs and builds, too. */
const RUN = [
  ...APP,
  // The shell's own, which it sets again for each program.
  /^(HOME|SHELL|PWD|OLDPWD|SHLVL|_|__CF_USER_TEXT_ENCODING)$/,
  /^(CI|TZ|COLUMNS|LINES|NO_COLOR|FORCE_COLOR)$/,
  // Whom else to trust, and by which proxy, as each tool names it.
  /^(REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|GIT_SSL_CAINFO)$/,
  /^(ELECTRON_GET_USE_PROXY|GLOBAL_AGENT_(HTTPS?|NO)_PROXY)$/,
  /^npm_config_((https?_|no)?proxy|cafile|registry|store_dir)$/i,
  // Where the tools are, what they keep, and what they build for.
  /^(XDG_CACHE_HOME|NODE_OPTIONS|PNPM_HOME|DEVELOPER_DIR|SDKROOT)$/,
  /^COREPACK_(HOME|ENABLE_[A-Z_]+)$/,
  /^(ELECTRON_MIRROR|electron_config_cache)$/,
  /^GO(ROOT|PATH|CACHE|MODCACHE|PROXY|FLAGS|TOOLCHAIN|SUMDB)$/,
  /^DOCKER_(HOST|CONTEXT|CONFIG|TLS_VERIFY|CERT_PATH)$/,
  // What a run is told by whoever starts it.
  /^DEVHUB_(TEST_[A-Z_]+|REBUILD|WALK_SEEDS|EDITOR_TESTS|BROWSER_TESTS)$/,
  /^DEVHUB_(REAL_CLAUDE|WHISPER_CACHE|ZIP_LEVEL)$/,
];

/** Whether one of `allowed` takes the variable's name. */
export const passes = (allowed, name) =>
  allowed.some((pattern) => pattern.test(name));

if (process.argv[2] === "refused") {
  const refused = Object.keys(process.env).filter((name) => !passes(RUN, name));
  // The end is told too: whoever reads this knows that it was told all.
  process.stdout.write([...refused, "."].map((name) => `${name}\0`).join(""));
}
