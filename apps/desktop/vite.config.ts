/// <reference types="vitest/config" />
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { TEST_FILE } from "./test/testFiles";

// What `import 'electron'` means to a test: there is no Electron under vitest.
// See the stub for why it is not DevHub's own `electron` package.
const electronStub = fileURLToPath(
  new URL("./test/stubs/electron.cjs", import.meta.url),
);

const DESKTOP = fileURLToPath(new URL(".", import.meta.url));

/**
 * The files that wait more than they compute: measured alone, each spends
 * well under half its time on the CPU (ssh 15 s for about 8 s of CPU,
 * tmux 11 s for 6 s, headWatcher 9 s for 1 s, hostLink 7 s for 3 s, std's
 * place and watch about 5 s each, mostly asleep).
 */
const WAITING = [
  "src/main/runtime/deliveredTools.test.ts",
  "src/main/runtime/hostLauncher.test.ts",
  "src/main/runtime/muxSessions.test.ts",
  "src/main/runtime/remoteScript.test.ts",
  "src/main/runtime/remoteShellRuntime.test.ts",
  "src/main/runtime/ssh.test.ts",
  "src/main/runtime/sshOptions.test.ts",
  "src/main/runtime/realSshd.test.ts",
  "test/terminal/tmux.real.test.ts",
  "test/terminal/agentHosts.real.test.ts",
  "test/terminal/agentPtys.real.test.ts",
  "test/terminal/launchScripts.real.test.ts",
  "test/terminal/ownedSessions.real.test.ts",
  "test/terminal/tmuxServer.real.test.ts",
  "src/main/shell/headWatcher.test.ts",
  "src/main/agent/conversation/hostLink.test.ts",
  "src/main/extensionHosts/hosts.real.test.ts",
  "test/extensionApi/stdPlace.test.ts",
  "test/extensionApi/stdWatch.test.ts",
];

/**
 * Which worker each test file runs in.
 *
 * A worker of its own per file is the expensive part of a run: a thread, the
 * modules it imports, and for a page a jsdom. So files share a worker, in
 * three groups, and what a fresh worker used to give a file is given back to
 * it between files instead:
 *
 * - `node`: Node files against real modules. They keep the modules they
 *   import between them; `test/sharedProcess.ts` puts the environment
 *   variables and globals back after each.
 * - `mocked`: Node files that replace a module or a global (`vi.mock`,
 *   `vi.stubGlobal` and the like). The modules are forgotten before each
 *   file (`test/freshModules.ts`) and the mocks after it, so a replacement
 *   never reaches the next one.
 * - `page`: jsdom files. One jsdom for all of them; the app's modules are
 *   forgotten before each file, and `test/sharedPage.ts` puts the page back
 *   after it.
 * - `waiting`: the Node files that spend their time waiting on a real tmux,
 *   ssh or git rather than computing (`WAITING`). The same as `node`,
 *   as a project of its own so `scripts/test-local.sh` can run it beside the
 *   rest: a second worker that mostly sleeps.
 */
function testFiles(): {
  node: string[];
  mocked: string[];
  page: string[];
  waiting: string[];
} {
  const node: string[] = [];
  const mocked: string[] = [];
  const page: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (TEST_FILE.test(entry.name)) {
        const text = readFileSync(path, "utf8");
        const group = text.includes("@vitest-environment jsdom")
          ? page
          : /\bvi\.(?:mock|doMock|unmock|stubGlobal|stubEnv)\(/u.test(text)
            ? mocked
            : node;
        group.push(relative(DESKTOP, path));
      }
    }
  };
  for (const root of ["src", "test"]) walk(join(DESKTOP, root));
  // `scripts/test-local.sh --changed`: only the files a change reaches
  // (`scripts/related-tests.mjs`), one per line.
  const only = process.env.DEVHUB_VITEST_ONLY;
  if (only) {
    const wanted = new Set(readFileSync(only, "utf8").split("\n"));
    for (const group of [node, mocked, page]) {
      group.splice(0, group.length, ...group.filter((f) => wanted.has(f)));
    }
  }
  // The computing files are shared out together, the waiting ones apart:
  // `scripts/test-local.sh` runs each kind in processes of its own.
  const computing = new Set(
    share([...node, ...mocked, ...page].filter((f) => !WAITING.includes(f))),
  );
  const waiting = new Set(share(node.filter((f) => WAITING.includes(f))));
  return {
    node: node.filter((file) => computing.has(file)),
    mocked: mocked.filter((file) => computing.has(file)),
    page: page.filter((file) => computing.has(file)),
    waiting: node.filter((file) => waiting.has(file)),
  };
}

/**
 * This run's share of `files`, when `DEVHUB_VITEST_SHARD` is `<i>/<n>`
 * (`scripts/test-local.sh` starts n vitest processes side by side, each one
 * running its share with the projects' own one-worker layout). The shares are
 * balanced by how long each file took last time (`DEVHUB_VITEST_TIMINGS`, a
 * JSON object of file → milliseconds); a file with no timing counts as the
 * median. Every process computes the same split from the same inputs, so each
 * file runs in exactly one of them.
 */
function share(files: readonly string[]): string[] {
  const spec = process.env.DEVHUB_VITEST_SHARD;
  if (!spec) return [...files];
  const match = /^(\d+)\/(\d+)$/u.exec(spec);
  if (!match) throw new Error(`DEVHUB_VITEST_SHARD=${spec}: expected <i>/<n>`);
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (count < 1 || index < 1 || index > count) {
    throw new Error(`DEVHUB_VITEST_SHARD=${spec}: expected 1 <= i <= n`);
  }
  let timings: Record<string, number> = {};
  const path = process.env.DEVHUB_VITEST_TIMINGS;
  if (path && existsSync(path)) {
    timings = JSON.parse(readFileSync(path, "utf8")) as Record<string, number>;
  }
  const known = Object.values(timings).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)]! : 1;
  const cost = (file: string) => timings[file] ?? median;
  // Longest first, each to the share with the least so far.
  const loads = Array.from({ length: count }, () => 0);
  const mine: string[] = [];
  for (const file of [...files].sort(
    (a, b) => cost(b) - cost(a) || a.localeCompare(b),
  )) {
    let least = 0;
    for (let at = 1; at < count; at += 1) {
      if (loads[at]! < loads[least]!) least = at;
    }
    loads[least] = loads[least]! + cost(file);
    if (least === index - 1) mine.push(file);
  }
  return mine;
}

const freshModules = fileURLToPath(
  new URL("./test/freshModules.ts", import.meta.url),
);
const sharedProcess = fileURLToPath(
  new URL("./test/sharedProcess.ts", import.meta.url),
);
const sharedPage = fileURLToPath(
  new URL("./test/sharedPage.ts", import.meta.url),
);

// The App Shell page is loaded from disk by the shell BrowserWindow, so the
// build has to be relative: there is no server root to be absolute against.
//
// One entry per page, because a page *is* its own page: its own script, its
// own subscriptions, its own preload, its own root failure handler. DevHub
// used to serve three surfaces from `index.html` under a `?window=` role,
// which meant every surface loaded every other surface's code and took every
// other surface's subscriptions — and it is why the modal layer's `onModals`
// was on the bridge for pages that could never receive it, and why one
// provider had to grow props to say which role it was in.
//
// `index.html` is the window's own page and nothing else now. There is no
// role left to switch on: which page this is, is which file was loaded.
const files = testFiles();

/**
 * A package's `worker` export, where it has one, for the render workers'
 * bundle. Vite resolves a worker's imports by the document's conditions
 * (`browser` first), and a `browser` build may use the document: one that did
 * stopped the worker at its first line ("document is not defined").
 */
function workerEntries(): Plugin {
  return {
    name: "worker-entries",
    // Before Vite's own resolving, which would answer by `browser` first.
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!/^(?:@[^/]+\/)?[^./][^/]*$/u.test(source) || importer === undefined)
        return null;
      // The package's own entry, by the document's conditions; its manifest
      // is in the nearest directory above it that has one.
      const found = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      if (found === null) return null;
      let directory = dirname(found.id);
      while (!existsSync(join(directory, "package.json"))) {
        const up = dirname(directory);
        if (up === directory) return null;
        directory = up;
      }
      const manifest = JSON.parse(
        readFileSync(join(directory, "package.json"), "utf8"),
      ) as { exports?: unknown };
      const exports = manifest.exports;
      const root =
        typeof exports === "object" && exports !== null && "." in exports
          ? (exports as Record<string, unknown>)["."]
          : exports;
      const entry =
        typeof root === "object" && root !== null
          ? (root as Record<string, unknown>)["worker"]
          : undefined;
      return typeof entry === "string" ? join(directory, entry) : null;
    },
  };
}

export default defineConfig({
  base: "./",
  // A measurement build only (`src/shell/perfProbe.ts`); `false` everywhere else.
  define: {
    __DEVHUB_PERF_PROBE__: JSON.stringify(
      process.env.DEVHUB_PERF_PROBE === "1",
    ),
  },
  // The conversation's render workers (`src/shell/conversation/render/`)
  // load Shiki's grammars on demand: a worker with chunks of its own, which
  // only an ES module worker can be. A worker has no document, so a package
  // that ships one build for a document and another for a worker
  // (`decode-named-character-reference`, `hast-util-from-html-isomorphic`)
  // is given its worker's (`workerEntries`).
  worker: { format: "es", plugins: () => [workerEntries()] },
  build: {
    outDir: "dist/shell",
    emptyOutDir: true,
    // The oldest browsers that draw the pages as they are written. The
    // window's are drawn by DevHub's own Electron, far newer; the phone's
    // page (`web.html`) by the phone's browser. For an older target the CSS
    // minifier rewrites what that browser does not know, and two rewrites
    // are not the same page:
    // - `light-dark()`, every colour of the design tokens, whose side is
    //   chosen while the page runs (`color-scheme` on the root,
    //   `model/palette.ts`), becomes variables that follow only the
    //   `color-scheme` written in the same stylesheet;
    // - a list with a `:has()` in it becomes one `:is()`, so each selector
    //   of the list weighs as much as its heaviest.
    target: ["chrome123", "firefox121", "safari17.5", "ios17.5"],
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        settings: fileURLToPath(new URL("./settings.html", import.meta.url)),
        "task-manager": fileURLToPath(
          new URL("./task-manager.html", import.meta.url),
        ),
        "token-manager": fileURLToPath(
          new URL("./token-manager.html", import.meta.url),
        ),
        // A browser page's overlay (`src/pageOverlay/main.tsx`).
        "page-overlay": fileURLToPath(
          new URL("./page-overlay.html", import.meta.url),
        ),
        // The window's diagrams frame (`src/shell/conversation/mermaid.ts`).
        "mermaid-frame": fileURLToPath(
          new URL("./mermaid-frame.html", import.meta.url),
        ),
        // The phone's page, served by `main/web/webServer.ts`.
        web: fileURLToPath(new URL("./web.html", import.meta.url)),
      },
    },
  },
  test: {
    // `out/` is the main process's compiled output. Vitest's default include
    // finds the compiled copy of every test as well as its source, which runs
    // each suite twice — against code that is only as fresh as the last build.
    // The sources are the tests; the build output is not.
    exclude: ["**/node_modules/**", "out/**", "dist/**"],
    alias: { electron: electronStub },
    // A run owns its tmux socket directory. Without this the suites that start
    // a real tmux server drop their sockets in the shared `/tmp/tmux-<uid>/`
    // next to the developer's own, and tmux leaves a dead file there whenever
    // a server does not exit through `kill-server`. See the file.
    globalSetup: [
      fileURLToPath(new URL("./test/tmuxSockets.ts", import.meta.url)),
    ],
    // One worker for all the files of a project, one project after another
    // (`testFiles`): a thread, which is started more cheaply than a process.
    pool: "threads",
    maxWorkers: 1,
    isolate: false,
    // In the order they are listed: `freshModules` before the one after it.
    sequence: { setupFiles: "list" },
    // Node's own Web Storage stays off in the test workers. From Node 25 it is
    // on by default and puts a `localStorage` getter on `globalThis` that, with
    // no `--localstorage-file`, answers `undefined`; vitest's jsdom environment
    // does not replace a global that is already there, so `window.localStorage`
    // in a jsdom suite would be Node's empty one instead of jsdom's.
    execArgv: ["--no-experimental-webstorage"],
    // A group of its own for each (`groupOrder`): vitest gives a worker the
    // files of one project only where the group holds no other's.
    projects: [
      {
        test: {
          name: "node",
          include: files.node,
          sequence: { groupOrder: 1 },
          setupFiles: [sharedProcess],
        },
      },
      {
        test: {
          name: "waiting",
          include: files.waiting,
          sequence: { groupOrder: 2 },
          setupFiles: [sharedProcess],
        },
      },
      {
        test: {
          name: "mocked",
          include: files.mocked,
          sequence: { groupOrder: 3 },
          setupFiles: [freshModules, sharedProcess],
        },
      },
      {
        test: {
          name: "page",
          include: files.page,
          sequence: { groupOrder: 4 },
          setupFiles: [freshModules, sharedPage],
        },
      },
    ],
  },
});
