// Run by `popoverScroll.test.ts` as an Electron main script: loads the page
// the test wrote (the real stylesheets; the Orchestrator's diagram pane,
// scrolled, and a node's popover with more in it than it shows), drives it
// with real wheel and key events, and prints what moved as one JSON line.
//
//   electron popoverScrollProbe.mjs <page.html>
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow } from "electron";

const [page] = process.argv.slice(-1);
// The window must keep drawing whatever lies over it. macOS reports a window
// another one covers as occluded, and Chromium then stops producing its
// frames: a wheel sent meanwhile scrolls nothing, which reads as "held still"
// where that is asserted and as a failure where scrolling is.
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 640,
    height: 480,
    show: true,
    webPreferences: { backgroundThrottling: false },
  });
  const run = (code) => win.webContents.executeJavaScript(code);
  const state = () =>
    run(`(() => {
      const pane = document.querySelector(".orchestrator-graph");
      const canvas = document.querySelector(".orchestrator-graph-canvas");
      const popover = document.querySelector(".orchestrator-graph-popover");
      const rect = canvas.getBoundingClientRect();
      // What is measured on a page that is not drawn says nothing.
      if (document.visibilityState !== "visible")
        throw new Error("the page is " + document.visibilityState);
      return {
        pane: pane.scrollTop,
        popover: popover === null ? null : popover.scrollTop,
        popoverEnd: popover === null ? null : popover.scrollHeight - popover.clientHeight,
        canvas: [rect.left, rect.top, rect.width, rect.height],
        paneWidth: pane.clientWidth,
      };
    })()`);
  const wheel = async ([x, y]) => {
    win.webContents.sendInputEvent({ type: "mouseMove", x, y });
    for (let step = 0; step < 6; step += 1) {
      win.webContents.sendInputEvent({
        type: "mouseWheel",
        x,
        y,
        deltaX: 0,
        deltaY: -120,
        canScroll: true,
      });
      await sleep(30);
    }
    await sleep(600);
  };
  const point = (selector, dx, dy) =>
    run(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return [Math.round(r.left + ${dx}), Math.round(r.top + ${dy})];
    })()`);
  try {
    await win.loadFile(page);
    // Scrolled once the page is laid out with its stylesheets, not while it is
    // still being parsed, where the pane may not scroll yet and keeps 0.
    await run(
      `document.querySelector(".orchestrator-graph").scrollTop = 200; true`,
    );
    await sleep(300);
    const result = {};
    result.closed = await state();
    // Open: the popover arrives over the diagram the pane has scrolled.
    await run(`document.querySelector(".orchestrator-graph-canvas").append(
      document.querySelector("template").content.cloneNode(true)); true`);
    await sleep(300);
    result.opened = await state();
    // At the popover's own bottom, a wheel over it.
    await run(
      `(() => { const p = document.querySelector(".orchestrator-graph-popover"); p.scrollTop = p.scrollHeight; p.focus(); return true; })()`,
    );
    await sleep(100);
    await wheel(await point(".orchestrator-graph-popover", 40, 40));
    result.wheelAtPopoverBottom = await state();
    // A wheel over the diagram, outside the popover.
    await wheel(await point(".orchestrator-graph", 460, 60));
    result.wheelOutside = await state();
    // Page Down and Space with the keyboard in the popover.
    for (const keyCode of ["PageDown", "Space", "End"]) {
      win.webContents.sendInputEvent({ type: "keyDown", keyCode });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode });
    }
    await sleep(600);
    result.keys = await state();
    // A code snippet in a question's text: a wheel over it scrolls the
    // popover, as one beside it does (#67).
    await run(`(() => {
      document.querySelector(".orchestrator-graph-popover").remove();
      const lines = Array.from({ length: 40 }, (_, i) => "<p>line " + i + "</p>").join("");
      const code = (header) => '<div class="conversation-code"><div class="conversation-code-header"><span>js</span></div><pre><code>' + Array.from({ length: 3 }, (_, i) => "x".repeat(300) + i).join("\\n") + "</code></pre></div>";
      const box = document.createElement("div");
      box.className = "orchestrator-graph-popover";
      box.setAttribute("style", "left:20px;top:240px;width:300px;max-height:200px");
      box.innerHTML = '<div class="orchestrator-popover-body orchestrator-popover-question"><div class="orchestrator-popover-text conversation-selectable conversation-typeset" tabindex="0"><div class="orchestrator-entry-body conversation-markdown">' + code() + lines + "</div></div></div>";
      document.querySelector(".orchestrator-graph-canvas").append(box);
      return true; })()`);
    await sleep(300);
    result.snippet = {};
    for (const part of [
      ".conversation-code-header",
      ".conversation-code pre",
    ]) {
      await run(
        `document.querySelector(".orchestrator-graph-popover").scrollTop = 0; true`,
      );
      await wheel(await point(part, 20, 6));
      result.snippet[part] = await run(
        `document.querySelector(".orchestrator-graph-popover").scrollTop`,
      );
    }
    // Closed: the diagram scrolls again, from where it was.
    await run(
      `document.querySelector(".orchestrator-graph-popover").remove(); true`,
    );
    await sleep(300);
    result.reclosed = await state();
    await wheel(await point(".orchestrator-graph", 460, 60));
    result.wheelAfterClose = await state();
    process.stdout.write(`SCROLL ${JSON.stringify(result)}\n`);
    app.exit(0);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    app.exit(1);
  }
});
