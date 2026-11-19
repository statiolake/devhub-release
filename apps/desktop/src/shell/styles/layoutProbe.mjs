// Run by the layout tests (`lineHeight.test.ts`, `autospace.test.ts`) as an
// Electron main script: loads the page the test wrote — the real
// stylesheets, and samples (`[data-sample]`), each drawn in two or more
// variants (`[data-variant]`) — at the device scale factor given, and prints
// each variant's measured element (`[data-measure]`) as one JSON line: its
// box, and each child's (`parts`). With LAYOUT_SHOT set, each
// `[data-shot=NAME]` element is also captured to `$LAYOUT_SHOT-NAME.png`.
//
//   electron layoutProbe.mjs <page.html> <scale>
import { writeFileSync } from "node:fs";
import process from "node:process";
import { app, BrowserWindow } from "electron";

const [page, scale] = process.argv.slice(-2);
app.commandLine.appendSwitch("force-device-scale-factor", scale);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 640, height: 900, show: false });
  try {
    await win.loadFile(page);
    await win.webContents.executeJavaScript(
      "document.fonts.ready.then(() => true)",
    );
    const result = await win.webContents.executeJavaScript(`
      [...document.querySelectorAll("[data-sample]")].map((sample) => {
        const measure = (el) => ({
          height: el.getBoundingClientRect().height,
          width: el.getBoundingClientRect().width,
          scrollWidth: el.scrollWidth,
          clipped: el.scrollHeight > el.clientHeight + 0.5,
          lineHeight: parseFloat(getComputedStyle(el).lineHeight) || 0,
          parentWidth: el.parentElement.getBoundingClientRect().width,
          parts: [...el.children].map((child) => {
            const box = child.getBoundingClientRect();
            return {
              top: box.top,
              height: box.height,
              width: box.width,
              words: child.textContent.trim().split(/\\s+/u).length,
            };
          }),
        });
        return {
          name: sample.dataset.sample,
          variants: Object.fromEntries(
            [...sample.querySelectorAll("[data-variant]")].map((variant) => [
              variant.dataset.variant,
              measure(variant.querySelector("[data-measure]")),
            ]),
          ),
        };
      })
    `);
    const shot = process.env.LAYOUT_SHOT;
    if (shot) {
      const boxes = await win.webContents.executeJavaScript(`
        [...document.querySelectorAll("[data-shot]")].map((el) => {
          const box = el.getBoundingClientRect();
          return { name: el.dataset.shot, x: box.x, y: box.y,
            width: box.width, height: box.height };
        })
      `);
      const tall = Math.ceil(Math.max(0, ...boxes.map((b) => b.y + b.height)));
      win.setContentSize(640, Math.max(900, tall));
      for (const box of boxes) {
        const image = await win.webContents.capturePage({
          x: Math.floor(box.x),
          y: Math.floor(box.y),
          width: Math.ceil(box.width),
          height: Math.ceil(box.height),
        });
        writeFileSync(`${shot}-${box.name}.png`, image.toPNG());
      }
    }
    process.stdout.write(`LAYOUT ${JSON.stringify(result)}\n`);
    app.exit(0);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    app.exit(1);
  }
});
