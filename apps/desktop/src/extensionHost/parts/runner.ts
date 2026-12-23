/**
 * A `machine` or `toolchain` part's own process: the host program run with
 * `--part` (`processes.ts` forks it), under the part's seat belt.
 *
 * - **`@devhub/api` and `std` are provided here** (`docs/extensions.md`,
 *   "The standard library"): a part's bundle marks them external, and a
 *   resolve hook (`module.registerHooks`, Node 22.15 and 24) answers each
 *   with the module bundled into the host program, for `import` and
 *   `require` alike: the std a part runs with is the DevHub it runs in.
 *   A std module this DevHub does not have is refused by name.
 * - **Its IPC channel is its host**: a channel that closes (the host ended
 *   or died) ends the part, so no part outlives its host on a machine.
 * - **`activate`** gets the context (`context.ts`); another part's call
 *   reaches its `handle`d methods; `deactivate` runs when it is stopped.
 *
 * **How a part's `.js` is read** is decided inside the extension's own
 * directory, never above it: by a `package.json` the extension ships, else
 * by its syntax (an `import` or `export` makes it an ES module, as Node's
 * own detection). Node would otherwise take the nearest `package.json`
 * above, which `--permission` does not stop it reading (checked: a
 * `~/package.json` saying `"module"` made a CommonJS bundle fail).
 */

import type { JsonValue } from "../../model/jsonValue.js";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PartModule } from "../../../../../packages/extension-api/devhub.js";
import * as stdDocker from "../../../../../packages/extension-api/std/docker/index.js";
import * as stdExec from "../../../../../packages/extension-api/std/exec/index.js";
import * as stdLog from "../../../../../packages/extension-api/std/log/index.js";
import * as stdPages from "../../../../../packages/extension-api/std/pages/index.js";
import * as stdWatch from "../../../../../packages/extension-api/std/watch/index.js";
import {
  type PartInit,
  PART_CALL_TIMEOUT_MS,
} from "../../ipc/extensionBroker.js";
import { RpcPeer } from "../../ipc/extensionHost.js";
import * as api from "./api.js";
import { PartContext } from "./context.js";
import { frameBase64, readConfined } from "../frames.js";
import { ownFormat } from "./format.js";
import {
  isApiSpecifier,
  notProvided,
  PROVIDED_REGISTRY,
  providedSource,
} from "./provided.js";
import { ipcChannel } from "./processes.js";
import { isWithin } from "../../model/pathWithin.js";

/** The modules a part may import from DevHub, by specifier. */
export const PROVIDED_MODULES: Readonly<Record<string, object>> = {
  "@devhub/api": api,
  "@devhub/api/std/docker": stdDocker,
  "@devhub/api/std/exec": stdExec,
  "@devhub/api/std/log": stdLog,
  "@devhub/api/std/pages": stdPages,
  "@devhub/api/std/watch": stdWatch,
};

const SCHEME = "devhub-api:";

/**
 * `@devhub/api` and `std` for the part's `import` and `require`, and its own
 * `.js` files read by what is inside `directory()` alone.
 */
export function provideApi(directory: () => string | undefined): void {
  (globalThis as Record<symbol, unknown>)[PROVIDED_REGISTRY] = PROVIDED_MODULES;
  registerHooks({
    resolve(specifier, context, next) {
      if (isApiSpecifier(specifier)) {
        if (!(specifier in PROVIDED_MODULES)) {
          throw notProvided(specifier, PROVIDED_MODULES);
        }
        return {
          url: `${SCHEME}${specifier}`,
          format: "module",
          shortCircuit: true,
        };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.startsWith(SCHEME)) {
        return {
          format: "module",
          source: providedSource(url.slice(SCHEME.length), PROVIDED_MODULES),
          shortCircuit: true,
        };
      }
      const root = directory();
      if (
        root !== undefined &&
        url.startsWith("file:") &&
        url.endsWith(".js")
      ) {
        const file = fileURLToPath(url);
        if (isWithin(file, root)) {
          const format = ownFormat(file, root);
          if (format !== undefined) {
            return {
              format,
              source: readFileSync(file, "utf8"),
              shortCircuit: true,
            };
          }
        }
      }
      return next(url, context);
    },
  });
}

/**
 * The part's `main`, by `require` (which takes an ES module too, Node 22.12
 * and 24): an `import()` of a CommonJS file whose source a hook gave
 * resolves that file's own `require`s outside the hooks, through
 * `package.json` lookups `--permission` refuses (checked). An ES module
 * with a top-level `await` cannot be required, and is imported.
 */
async function loadPart(main: string): Promise<Partial<PartModule>> {
  try {
    return createRequire(main)(main) as Partial<PartModule>;
  } catch (failure: unknown) {
    if ((failure as { code?: unknown }).code !== "ERR_REQUIRE_ASYNC_MODULE") {
      throw failure;
    }
    return (await import(pathToFileURL(main).href)) as Partial<PartModule>;
  }
}

export function runPart(): void {
  delete process.env["ELECTRON_RUN_AS_NODE"];
  let init: PartInit | undefined;
  provideApi(() => init?.extension.directory);
  const rpc = new RpcPeer(ipcChannel(process), {
    name: "the part's host",
    anomaly: (text) => process.stderr.write(`${text}\n`),
    timeoutMs: PART_CALL_TIMEOUT_MS,
  });
  // The host let go, or died: nothing is left to serve.
  rpc.onClose(() => process.exit(0));
  let context: PartContext | undefined;
  let module: Partial<PartModule> | undefined;
  rpc.handle("part/activate", async (given) => {
    if (context !== undefined)
      throw new Error("this part is activated already");
    init = given;
    const extension = init.extension.repository;
    const role = init.role;
    context = new PartContext(
      init,
      {
        call: (member, args, subscription) =>
          rpc.request("ext/call", {
            extension,
            role,
            member,
            args,
            ...(subscription === undefined ? {} : { subscription }),
          }),
        notify: (member, args) =>
          rpc.notify("ext/notify", { extension, role, member, args }),
        unsubscribe: (subscription) =>
          rpc.notify("ext/unsubscribe", { extension, role, subscription }),
        callPart: (to, method, args, workspace) =>
          rpc.request("part/call", {
            extension,
            from: role,
            to,
            method,
            args,
            ...(workspace === undefined ? {} : { workspace }),
          }),
      },
      // A served directory is the part's own (its folder is its cwd), read
      // under its `--permission`.
      async (directory, path) =>
        frameBase64(await readConfined(resolve(directory), path)),
    );
    module = await loadPart(init.main);
    if (typeof module.activate !== "function") {
      throw new Error(`${init.main} exports no activate(ctx)`);
    }
    await module.activate(context.ctx);
    return null;
  });
  rpc.handle("part/call", (params): Promise<JsonValue> => {
    if (context === undefined) throw new Error("the part is not activated");
    return context.callHandler(params.method, params.args);
  });
  rpc.handle("part/event", (params): Promise<JsonValue> => {
    if (context === undefined) throw new Error("the part is not activated");
    return context.event(params.message, params.subscription, params.args);
  });
  rpc.handle("part/deactivate", async () => {
    await module?.deactivate?.();
    return null;
  });
}
