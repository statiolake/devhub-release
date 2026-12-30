/**
 * DevHub's native helpers, built into `out/native`:
 *
 * - `devhub-footprint`, every process's physical footprint for the Task
 *   Manager (`src/main/native/footprint.c`, see
 *   `src/main/shell/taskManagerReading.ts`); without it the Task Manager
 *   shows the resident set.
 * - `devhub-input-source`, the helper that switches the macOS input source
 *   while a chord is armed (`src/main/native/inputSource.c`, see
 *   `src/main/shell/inputSourceHelper.ts`).
 *
 * - `devhub-exec-clean`, which starts a child with only its stdio open and,
 *   with `--die-with`, ends it with its owner (`src/main/native/execClean.c`,
 *   see `src/main/terminal/cleanSpawn.ts`). Linux and macOS: macOS's
 *   `posix_spawn` already inherits nothing else, but the pty host's tmux
 *   control clients are tied to it through the helper there too. Without it
 *   children are started directly, and a tmux control client can outlive the
 *   pty host that started it.
 *
 * The first two are macOS APIs (Carbon, libproc), so there is nothing to build anywhere
 * but macOS. Elsewhere — the Linux containers DevHub is developed and tested
 * in (scripts/test-local.sh) — the build says so and leaves `out/native`
 * without them; a running app then fails the input source helper's requests
 * with `input_source_unavailable`, the same as a helper that cannot start,
 * and the Task Manager reads `ps`'s resident set, as it does on Linux.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { layout, product } from "./targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * The oldest macOS a helper is built for, as every program DevHub builds. With
 * `-Werror`, a function of the SDK that this macOS lacks is refused where it is
 * called (clang's `-Wunguarded-availability-new`, on by default).
 */
const minimumMacOS = `-mmacosx-version-min=${product.darwinMinimumVersion}`;

mkdirSync(`${root}/${layout.native}`, { recursive: true });

// libghostty-vt, the control-mode terminal's engine (`vendor/libghostty-vt/`,
// `src/main/ptyHost/vt/libghosttyVt.ts`): not native code, but a build input
// that lives outside `src` and has to be in `out`, which is what the packaged
// app carries. Copied on every platform.
mkdirSync(dirname(`${root}/${layout.built.terminalEngine}`), {
  recursive: true,
});
copyFileSync(
  `${root}/vendor/libghostty-vt/ghostty-vt.wasm`,
  `${root}/${layout.built.terminalEngine}`,
);

/** Compiles `src/main/native/<source>` into the helper `name` (`layout.json`). */
function compile(compiler, name, source, ...more) {
  execFileSync(
    compiler,
    [
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      ...(process.platform === "darwin" ? [minimumMacOS] : []),
      ...more,
      "-o",
      `${layout.native}/${layout.helpers[name]}`,
      `src/main/native/${source}`,
    ],
    { cwd: root, stdio: "inherit" },
  );
}

if (process.platform === "linux" || process.platform === "darwin") {
  try {
    compile("cc", "execClean", "execClean.c");
  } catch (error) {
    console.log(
      `build:native: devhub-exec-clean not built (${error.message}); children inherit what their parent has open and do not end with it`,
    );
  }
}

if (process.platform !== "darwin") {
  console.log(
    `build:native: devhub-input-source and devhub-footprint are macOS-only; not built on ${process.platform}`,
  );
  process.exit(0);
}

compile("clang", "inputSource", "inputSource.c", "-framework", "Carbon");
compile("clang", "footprint", "footprint.c");
