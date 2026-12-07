// Run by the layout tests (`lineHeight.test.ts`, `autospace.test.ts`) as an
// Electron main script: loads the page the test wrote — the real
// stylesheets, and samples (`[data-sample]`), each drawn in two or more
// variants (`[data-variant]`) — at the device scale factor given, and prints
// each variant's measured element (`[data-measure]`) as one JSON line: its
// box, each child's (`parts`), and what scrolls inside it (`innerScrollers`). With LAYOUT_SHOT set, each
// `[data-shot=NAME]` element is also captured to `$LAYOUT_SHOT-NAME.png`.
// Each `[data-pixels=NAME]` element is captured too, and its painted
// pixels — the row through its middle and the column through its middle,
// each pixel `#rrggbb` — printed as one more JSON line (`PIXELS `).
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
          // What scrolls inside it, apart from it: each one's class. A text
          // field scrolling what is typed in it is its own.
          innerScrollers: [...el.querySelectorAll(":not(textarea)")]
            .filter((one) => {
              const y = getComputedStyle(one).overflowY;
              return (
                (y === "auto" || y === "scroll") &&
                one.scrollHeight > one.clientHeight + 0.5
              );
            })
            .map((one) => one.className || one.tagName),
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
    const pixelBoxes = await win.webContents.executeJavaScript(`
      [...document.querySelectorAll("[data-pixels]")].map((el) => {
        const box = el.getBoundingClientRect();
        return { name: el.dataset.pixels, x: box.x, y: box.y,
          width: box.width, height: box.height };
      })
    `);
    const pixels = {};
    for (const box of pixelBoxes) {
      const image = await win.webContents.capturePage({
        x: Math.floor(box.x),
        y: Math.floor(box.y),
        width: Math.ceil(box.width),
        height: Math.ceil(box.height),
      });
      const { width, height } = image.getSize();
      const bitmap = image.toBitmap();
      // BGRA, row by row.
      const at = (x, y) => {
        const i = (y * width + x) * 4;
        return `#${[bitmap[i + 2], bitmap[i + 1], bitmap[i]]
          .map((one) => one.toString(16).padStart(2, "0"))
          .join("")}`;
      };
      const middleY = Math.floor(height / 2);
      const middleX = Math.floor(width / 2);
      pixels[box.name] = {
        row: Array.from({ length: width }, (_, x) => at(x, middleY)),
        column: Array.from({ length: height }, (_, y) => at(middleX, y)),
      };
    }
    if (pixelBoxes.length > 0) {
      process.stdout.write(`PIXELS ${JSON.stringify(pixels)}\n`);
    }
    process.stdout.write(`LAYOUT ${JSON.stringify(result)}\n`);
    app.exit(0);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    app.exit(1);
  }
});
