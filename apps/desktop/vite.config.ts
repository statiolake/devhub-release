/// <reference types="vitest/config" />
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// What `import 'electron'` means to a test: there is no Electron under vitest.
// See the stub for why it is not DevHub's own `electron` package.
const electronStub = fileURLToPath(
  new URL("./test/stubs/electron.cjs", import.meta.url),
);

const DESKTOP = fileURLToPath(new URL(".", import.meta.url));

/**
 * The files that wait more than they compute: measured alone, each spends
 * well under half its time on the CPU (ssh 15 s for about 8 s of CPU,
 * controlClient 14 s for 2 s, tmux 11 s for 6 s, headWatcher 9 s for 1 s,
 * hostLink 7 s for 3 s, std's place and watch about 5 s each, mostly asleep).
 */
const WAITING = [
  "src/main/runtime/ssh.test.ts",
  "test/terminal/controlClient.real.test.ts",
  "test/terminal/tmux.real.test.ts",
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
 *   `vi.stubGlobal` and the like). vitest forgets the modules and the mocks
 *   before each file, so a replacement never reaches the next one.
 * - `page`: jsdom files. One jsdom for all of them; vitest forgets the app's
 *   modules before each file, and `test/sharedPage.ts` puts the page back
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
      } else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(entry.name)) {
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
  const waiting = node.filter((file) => WAITING.includes(file));
  return {
    node: node.filter((file) => !WAITING.includes(file)),
    mocked,
    page,
    waiting,
  };
}

/** One worker for a whole project; `isolate` is whether modules start afresh per file. */
function oneWorker(isolate: boolean) {
  return {
    threads: {
      singleThread: true,
      isolate,
      execArgv: ["--no-experimental-webstorage"],
    },
  };
}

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

export default defineConfig({
  base: "./",
  plugins: [react()],
  // A measurement build only (`src/shell/perfProbe.ts`); `false` everywhere else.
  define: {
    __DEVHUB_PERF_PROBE__: JSON.stringify(
      process.env.DEVHUB_PERF_PROBE === "1",
    ),
  },
  build: {
    outDir: "dist/shell",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        toasts: fileURLToPath(new URL("./toasts.html", import.meta.url)),
        picker: fileURLToPath(new URL("./picker.html", import.meta.url)),
        sidebar: fileURLToPath(new URL("./sidebar.html", import.meta.url)),
        agents: fileURLToPath(new URL("./agents.html", import.meta.url)),
        conversations: fileURLToPath(
          new URL("./conversations.html", import.meta.url),
        ),
        pane: fileURLToPath(new URL("./pane.html", import.meta.url)),
        tooltip: fileURLToPath(new URL("./tooltip.html", import.meta.url)),
        side: fileURLToPath(new URL("./side.html", import.meta.url)),
        settings: fileURLToPath(new URL("./settings.html", import.meta.url)),
        "task-manager": fileURLToPath(
          new URL("./task-manager.html", import.meta.url),
        ),
        "token-manager": fileURLToPath(
          new URL("./token-manager.html", import.meta.url),
        ),
        editor: fileURLToPath(new URL("./editor.html", import.meta.url)),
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
    // Node's own Web Storage stays off in the test workers. From Node 25 it is
    // on by default and puts a `localStorage` getter on `globalThis` that, with
    // no `--localstorage-file`, answers `undefined`; vitest's jsdom environment
    // does not replace a global that is already there, so `window.localStorage`
    // in a jsdom suite would be Node's empty one instead of jsdom's.
    poolOptions: {
      forks: { execArgv: ["--no-experimental-webstorage"] },
      // `scripts/test-local.sh` runs on threads: a file still gets a worker of
      // its own, started more cheaply than a process.
      threads: { execArgv: ["--no-experimental-webstorage"] },
    },
    globalSetup: [
      fileURLToPath(new URL("./test/tmuxSockets.ts", import.meta.url)),
    ],
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: files.node,
          poolOptions: oneWorker(false),
          setupFiles: [sharedProcess],
        },
      },
      {
        extends: true,
        test: {
          name: "waiting",
          include: files.waiting,
          poolOptions: oneWorker(false),
          setupFiles: [sharedProcess],
        },
      },
      {
        extends: true,
        test: {
          name: "mocked",
          include: files.mocked,
          poolOptions: oneWorker(true),
          setupFiles: [sharedProcess],
        },
      },
      {
        extends: true,
        test: {
          name: "page",
          include: files.page,
          poolOptions: oneWorker(true),
          setupFiles: [sharedPage],
        },
      },
    ],
  },
});
