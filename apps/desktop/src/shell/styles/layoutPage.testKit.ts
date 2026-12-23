/**
 * For the layout tests (`lineHeight.test.ts`, `autospace.test.ts`): a page of
 * the real stylesheets and samples, laid out by DevHub's own Electron
 * (`layoutProbe.mjs`), each sample's variants measured.
 *
 * The layout needs a display: on Linux without one it runs under
 * `scripts/with-xvfb.sh` when Xvfb is there (never `xvfb-run`, whose Xvfb
 * outlives a run killed at its timeout). Where it cannot run at all,
 * `lacksLayout` says why, and the tests that need it are skipped for it.
 */
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { failureText } from "../../model/failure";
import type { Lack } from "../../model/needs.testKit";

// From the module's own path, not a `URL`: a page test's jsdom puts its own
// `URL` in the global one's place, which `fileURLToPath` refuses.
export const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const APP = join(SRC, "..");
const REPO = join(APP, "..", "..");
/** Where a layout test's pages and captures go. */
export const LAYOUT_DIR = join(REPO, ".spike", "layout");

/** Electron, and how to start it with a display, or undefined: no layout. */
function electronCommand(): readonly string[] | undefined {
  let electron: string;
  try {
    electron = execFileSync(join(APP, "scripts/electron-path.sh"), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
  const args = [electron, "--no-sandbox"];
  if (process.platform !== "linux" || process.env["DISPLAY"]) return args;
  const xvfb = spawnSync("sh", ["-c", "command -v Xvfb"]);
  return xvfb.status === 0
    ? [join(REPO, "scripts", "with-xvfb.sh"), ...args]
    : undefined;
}

export const layoutCommand = electronCommand();

/** Why a page cannot be laid out here. */
export const lacksLayout: Lack =
  layoutCommand === undefined
    ? "DevHub's own Electron cannot draw here: `pnpm install` brings it, and on Linux without a display `apt-get install xvfb`."
    : undefined;

export interface Measured {
  readonly height: number;
  readonly width: number;
  readonly scrollWidth: number;
  readonly clipped: boolean;
  /** What scrolls inside it, apart from it: each one's class. */
  readonly innerScrollers: readonly string[];
  /** The measured element's line height, in px (0: `normal`). */
  readonly lineHeight: number;
  readonly parentWidth: number;
  /** Each child's box, and how many words it holds. */
  readonly parts: readonly {
    readonly top: number;
    readonly height: number;
    readonly width: number;
    readonly words: number;
  }[];
}

/** What an element painted: its middle row and column, each pixel `#rrggbb`. */
export interface Painted {
  readonly row: readonly string[];
  readonly column: readonly string[];
}

/** A shape under `[data-corners]`: its corners, and the shape it stands in. */
export interface Cornered {
  readonly name: string;
  /** Top left, top right, bottom right, bottom left, in px. */
  readonly radii: readonly [number, number, number, number];
  readonly width: number;
  readonly height: number;
  /** It paints a ground, an edge or a shadow. */
  readonly ground: boolean;
  /** It is the one row or a hit target. */
  readonly row: boolean;
  /** The nearest rounded shape with a ground that holds it. */
  readonly outer?: {
    readonly name: string;
    readonly radii: readonly [number, number, number, number];
    /** Something from it up to `outer` clips what overflows. */
    readonly clipped: boolean;
    /** Per corner, as `radii`: how far in it is, across and down. */
    readonly gaps: readonly (readonly [number, number])[];
  };
}

export interface MeasuredSample {
  readonly name: string;
  readonly variants: Readonly<Record<string, Measured>>;
}

/**
 * Lays out `samples` — each a name and its variants, each variant's HTML
 * holding one `[data-measure]` element — in `sheets` (paths under `src/`) at
 * device scale `scale`, and measures each variant.
 */
export async function layOut(
  name: string,
  sheets: readonly string[],
  samples: readonly {
    readonly name: string;
    readonly variants: Readonly<Record<string, string>>;
  }[],
  scale: string,
  /** Capture each `[data-shot=NAME]` to `<shots>-NAME.png`. */
  shots?: string,
): Promise<{
  readonly samples?: readonly MeasuredSample[];
  /** Each `[data-pixels=NAME]` element's middle row and column, painted. */
  readonly pixels?: Readonly<Record<string, Painted>>;
  /** Each `[data-corners=NAME]` element's shapes. */
  readonly corners?: Readonly<Record<string, readonly Cornered[]>>;
  readonly log: string;
}> {
  const dir = LAYOUT_DIR;
  mkdirSync(dir, { recursive: true });
  const page = join(dir, `${name}-${scale}.html`);
  writeFileSync(
    page,
    `<!doctype html><html lang="ja"><head><meta charset="utf-8">${sheets
      .map(
        (sheet) =>
          `<link rel="stylesheet" href="${pathToFileURL(join(SRC, sheet)).href}">`,
      )
      .join("")}</head><body style="width:600px">${samples
      .map(
        (sample) =>
          `<section data-sample="${sample.name}">${Object.entries(
            sample.variants,
          )
            .map(
              ([variant, html]) =>
                `<div data-variant="${variant}">${html}</div>`,
            )
            .join("")}</section>`,
      )
      .join("")}</body></html>`,
  );
  const [program, ...args] = layoutCommand!;
  // Not spawnSync: a blocked worker misses vitest's own heartbeat.
  const probe = () =>
    promisify(execFile)(
      program!,
      [...args, join(SRC, "shell/styles/layoutProbe.mjs"), page, scale],
      {
        encoding: "utf8",
        timeout: 60_000,
        env:
          shots === undefined
            ? process.env
            : { ...process.env, LAYOUT_SHOT: shots },
      },
    ).catch((error: { stdout?: string; stderr?: string }) => ({
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? failureText(error),
    }));
  // Once more when it came back with nothing: under a loaded machine
  // Electron's GPU process can fail to start (`UnknownVizError`), and the
  // page is then never drawn.
  let run = await probe();
  if (!run.stdout.includes("LAYOUT ")) run = await probe();
  const line = run.stdout.split("\n").find((one) => one.startsWith("LAYOUT "));
  const painted = run.stdout
    .split("\n")
    .find((one) => one.startsWith("PIXELS "));
  const cornered = run.stdout
    .split("\n")
    .find((one) => one.startsWith("CORNERS "));
  return {
    ...(painted === undefined
      ? {}
      : {
          pixels: JSON.parse(painted.slice("PIXELS ".length)) as Record<
            string,
            Painted
          >,
        }),
    ...(cornered === undefined
      ? {}
      : {
          corners: JSON.parse(cornered.slice("CORNERS ".length)) as Record<
            string,
            readonly Cornered[]
          >,
        }),
    ...(line === undefined
      ? {}
      : {
          samples: JSON.parse(
            line.slice("LAYOUT ".length),
          ) as readonly MeasuredSample[],
        }),
    log: run.stderr,
  };
}
