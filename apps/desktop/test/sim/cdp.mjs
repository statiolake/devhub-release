#!/usr/bin/env node
// Drives a running isolated DevHub (`launch.mjs`) over CDP with Playwright
// and runs one step script against it:
//
//   node cdp.mjs <root> <step.mjs>
//
// The step default-exports `async ({ page, pageOf, ctx, shot, tell, cli,
// sleep, state, root }) => {}`. `page` is the window's shell
// (`index.html`); every other view of the window is a page of its own
// (`agents.html` the board, `sidebar.html`, `conversations.html`, the
// tooltip and toast layers, ...): `pageOf("agents")` finds one by its file,
// and `ctx.pages()` has them all. `shot(name)` saves <root>/<name>.png
// (`shot(name, pageOf("agents"))` for one view);
// `tell(args)` / `cli(args)` run `devhub --tell ...` / `devhub ...` as the
// person would, from the scratch HOME, and return the output. Console errors
// and page errors are printed at the end. A step reads state; to act as a
// person would, use real X input (`x.sh`) rather than page.click where the
// thing under test is focus, chords or hit areas.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const root = resolve(process.argv[2] ?? "");
const stepFile = resolve(process.argv[3] ?? "");
const state = JSON.parse(readFileSync(`${root}/state.json`, "utf8"));
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${state.port}`);
const ctx = browser.contexts()[0];
const pages = ctx.pages().filter((p) => !p.url().startsWith("devtools"));
// The views are pages in any order (the tooltip layer is often first).
const pageOf = (name) =>
  pages.find((p) => new URL(p.url()).pathname === `/${name}.html`);
const page = pageOf("index") ?? pages[0] ?? ctx.pages()[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name, p = page) => {
  await p.screenshot({ path: `${root}/${name}.png` });
  console.log("shot", `${root}/${name}.png`);
};
const run =
  (extra) =>
  (args, cwd = state.paths.home) => {
    try {
      return execFileSync(state.cliPath, [...extra, ...args], {
        cwd,
        env: state.env,
        timeout: 30_000,
      }).toString();
    } catch (e) {
      return `ERR ${e.status}: ${e.stdout}${e.stderr}`;
    }
  };
const errs = [];
for (const p of pages) {
  const view = new URL(p.url()).pathname.slice(1);
  p.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      errs.push(`${view} ${m.type()}: ${m.text()}`);
  });
  p.on("pageerror", (e) => errs.push(`${view} pageerror: ${e.message}`));
}
const step = await import(`${pathToFileURL(stepFile).href}?t=${Date.now()}`);
try {
  await step.default({
    page,
    pageOf,
    ctx,
    browser,
    shot,
    sleep,
    state,
    root,
    tell: run(["--tell"]),
    cli: run([]),
  });
} catch (e) {
  console.log("STEP ERROR", String(e.message).slice(0, 1500));
}
if (errs.length) console.log("CONSOLE:", errs.slice(0, 30).join("\n"));
await browser.close().catch(() => {});
process.exit(0);
