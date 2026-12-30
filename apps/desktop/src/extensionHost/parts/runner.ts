/**
 * A `machine` or `toolchain` part's own process: the host program run with
 * `--part` (`processes.ts` forks it), given `@devhub/api` and `std` by a load
 * hook (`docs/extensions.md`, "The standard library").
 */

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
import { servePart } from "./serve.js";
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
 * and 24): `docs/extensions.md` says why not by `import()`. An ES module with
 * a top-level `await` cannot be required, and is imported.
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
  // The host let go, or died: no part outlives its host on a machine.
  rpc.onClose(() => process.exit(0));
  const deactivate = servePart(
    rpc,
    (given) => {
      init = given;
      return loadPart(given.main);
    },
    // A served directory is the part's own (its folder is its cwd), read
    // under its `--permission`.
    async (directory, path) =>
      frameBase64(await readConfined(resolve(directory), path)),
  );
  rpc.handle("part/deactivate", async () => {
    await deactivate();
    return null;
  });
}
