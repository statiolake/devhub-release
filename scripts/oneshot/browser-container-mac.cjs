// Disposable macOS check, run by browser-container-mac.sh under DevHub's own
// Electron. Port of the Linux/Xvfb browser-container spike (macOS-relevant
// subset). Not product code; delete once the macOS answer is recorded.
//
// Each row is PASS when macOS behaves as the Linux run did (`want`), FAIL when
// it differs. Baseline <webview> rows are expected to steal the host's focus.
//
// IME composition is synthetic, exactly as in the spike: CDP
// Input.imeSetComposition on the host's webContents, then "did the host see
// focusout/blur/compositionend, still own the focus, still hold 'にほ'".
const { app, BrowserWindow, WebContentsView } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const scratch = process.env.CHECK_SCRATCH;
const outFile = process.env.CHECK_OUT;
const manual = process.env.CHECK_MANUAL === "1";
app.setPath("userData", path.join(scratch, "ud"));

const HOST = `<!doctype html><html><head><meta charset=utf-8><title>HOST</title>
<style>body{margin:0;background:#ddd;font:14px sans-serif}
#person{position:absolute;left:10px;top:10px;width:300px;height:80px}</style></head>
<body><textarea id=person></textarea>
<script>
window.heard=[];
const hear=(e)=>heard.push(e.type+':'+(e.target&&(e.target.id||e.target.nodeName)||'window'));
for (const t of ['focusout','focusin','compositionstart','compositionend']) document.addEventListener(t,hear,true);
window.addEventListener('blur',()=>heard.push('blur:window'));
window.addEventListener('focus',()=>heard.push('focus:window'));
</script></body></html>`;
const TAB = `<!doctype html><html><head><meta charset=utf-8><title>TAB</title>
<style>body{margin:0;background:#cfc;font:14px sans-serif;user-select:text}
#field{position:absolute;left:50px;top:50px;width:200px;height:30px}
#text{position:absolute;left:50px;top:250px;width:600px}</style></head>
<body><input id=field>
<p id=text>Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod</p>
<script>
window.heard=[];window.frames_=0;(function f(){frames_++;requestAnimationFrame(f)})();
for (const t of ['mousedown','mouseup','click','focus','keydown','input'])
  document.addEventListener(t,e=>heard.push(t+':'+(e.target.id||e.target.nodeName)+':'+(e.isTrusted?'T':'F')),true);
</script></body></html>`;
fs.writeFileSync(path.join(scratch, "host.html"), HOST);
fs.writeFileSync(path.join(scratch, "tab.html"), TAB);
const HOST_URL = "file://" + path.join(scratch, "host.html");
const TAB_URL = "file://" + path.join(scratch, "tab.html");
const AREA = { x: 0, y: 200, width: 800, height: 500 };
const A_AREA = { x: 0, y: 200, width: 400, height: 500 };
const B_AREA = { x: 400, y: 200, width: 400, height: 500 };
const AUTOFOCUS =
  "data:text/html,<input id=f autofocus><script>setTimeout(()=>{document.getElementById('f').focus();window.focus()},100)</script>";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
const started = Date.now();
function add(group, name, want, got, detail) {
  const row = { group, name, want, got, pass: want === got, detail };
  rows.push(row);
  process.stdout.write(row.pass ? "." : "F");
}
const withTimeout = (p, ms, what) =>
  Promise.race([
    p,
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error("timeout: " + what)), ms),
    ),
  ]);
async function waitFor(what, f, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      if (await f()) return;
    } catch {}
    if (Date.now() > end) return;
    await sleep(50);
  }
}
const loaded = (wc) =>
  Promise.race([
    new Promise((r) => (wc.isLoading() ? wc.once("did-finish-load", r) : r())),
    sleep(3000),
  ]);

let host, ime;

// ---- candidate a: WebContentsView + focusOnNavigation:false + window-open handler
function wcv(url = TAB_URL, { handler = true } = {}) {
  const v = new WebContentsView({
    webPreferences: { backgroundThrottling: false, focusOnNavigation: false },
  });
  if (handler) v.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  v.webContents.loadURL(url);
  return v;
}
const containers = {
  async webview() {
    const attached = new Promise((r) =>
      host.webContents.once("did-attach-webview", (_e, wc) => r(wc)),
    );
    await host.webContents
      .executeJavaScript(`(() => { const w = document.createElement('webview');
      w.id='wv'; w.src=${JSON.stringify(TAB_URL)};
      w.style.cssText='position:absolute;left:0;top:200px;width:800px;height:500px';
      document.body.append(w); 1 })()`);
    const wc = await attached;
    await loaded(wc);
    const css = (s) =>
      host.webContents.executeJavaScript(
        `document.getElementById('wv').style.visibility=${JSON.stringify(s)};1`,
      );
    return {
      wc,
      show: () => css("visible"),
      hide: () => css("hidden"),
      destroy: () =>
        host.webContents.executeJavaScript(
          `document.getElementById('wv').remove();1`,
        ),
    };
  },
  async wcv() {
    const v = wcv();
    host.contentView.addChildView(v);
    v.setBounds(AREA);
    await loaded(v.webContents);
    return {
      wc: v.webContents,
      show: () => v.setVisible(true),
      hide: () => v.setVisible(false),
      destroy: () => {
        host.contentView.removeChildView(v);
        v.webContents.close();
      },
    };
  },
};

// ---- the measurement
async function composing() {
  if (process.platform === "darwin") app.focus({ steal: true });
  host.focus();
  host.webContents.focus();
  await waitFor("host focused", () => host.isFocused());
  await host.webContents.executeJavaScript(
    `document.getElementById('person').value='';document.getElementById('person').focus();1`,
  );
  await ime.sendCommand("Input.imeSetComposition", {
    text: "にほ",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await host.webContents.executeJavaScript(`heard=[];1`);
}
const hostState = () =>
  host.webContents.executeJavaScript(
    `({ heard: heard.join(' '), active: document.activeElement.id, hasFocus: document.hasFocus(), value: document.getElementById('person').value })`,
  );
const kept = (s) =>
  s.heard === "" && s.active === "person" && s.hasFocus && s.value === "にほ";

async function press(road, wc, x, y, dragTo) {
  const [ux, uy] = dragTo ? [dragTo.x, dragTo.y] : [x, y];
  if (road === "sendInputEvent") {
    wc.sendInputEvent({ type: "mouseMove", x, y });
    wc.sendInputEvent({
      type: "mouseDown",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    if (dragTo)
      for (let i = 1; i <= 5; i++)
        wc.sendInputEvent({
          type: "mouseMove",
          x: x + ((dragTo.x - x) * i) / 5,
          y: dragTo.y,
          button: "left",
          modifiers: ["leftButtonDown"],
        });
    wc.sendInputEvent({
      type: "mouseUp",
      x: ux,
      y: uy,
      button: "left",
      clickCount: 1,
    });
  } else {
    const d = (p) => wc.debugger.sendCommand("Input.dispatchMouseEvent", p);
    await d({ type: "mouseMoved", x, y });
    await d({
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    if (dragTo)
      for (let i = 1; i <= 5; i++)
        await d({
          type: "mouseMoved",
          x: x + ((dragTo.x - x) * i) / 5,
          y: dragTo.y,
          button: "left",
          buttons: 1,
        });
    await d({
      type: "mouseReleased",
      x: ux,
      y: uy,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  }
}
async function typeKey(road, wc, ch) {
  if (road === "sendInputEvent") {
    wc.sendInputEvent({ type: "keyDown", keyCode: ch });
    wc.sendInputEvent({ type: "char", keyCode: ch });
    wc.sendInputEvent({ type: "keyUp", keyCode: ch });
  } else {
    const code = "Key" + ch.toUpperCase(),
      vk = ch.toUpperCase().charCodeAt(0);
    await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: ch,
      code,
      text: ch,
      windowsVirtualKeyCode: vk,
    });
    await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: ch,
      code,
      windowsVirtualKeyCode: vk,
    });
  }
}

// A. trusted press / typing / drag-select on a tab while the host composes.
async function pressCheck(name, shown, road) {
  const c = await containers[name]();
  const wc = c.wc;
  const label = `${name} ${shown ? "visible" : "hidden"} ${road}`;
  try {
    if (road === "cdp") wc.debugger.attach("1.3");
    if (shown) await c.show();
    else await c.hide();
    await sleep(400);
    await wc.executeJavaScript(
      `document.activeElement&&document.activeElement.blur();heard=[];getSelection().removeAllRanges();document.getElementById('field').value='';1`,
    );
    await composing();
    await press(road, wc, 150, 65);
    await sleep(300);
    const h1 = await hostState();
    const t1 = await wc.executeJavaScript(
      `({ heard: heard.splice(0).join(' '), active: document.activeElement.id })`,
    );
    await typeKey(road, wc, "k");
    await sleep(200);
    const h2 = await hostState();
    const typed = await wc.executeJavaScript(
      `document.getElementById('field').value`,
    );
    await press(road, wc, 52, 272, { x: 330, y: 272 });
    await sleep(300);
    const h3 = await hostState();
    const sel = await wc.executeJavaScript(`getSelection().toString()`);
    const hostKept = kept(h1) && kept(h2) && kept(h3);
    const want = name === "wcv"; // the baseline <webview> is expected to take the host's focus
    add("press", label + ": host keeps focus+composition", want, hostKept, {
      h1,
      h2,
      h3,
    });
    const tabOk =
      /mousedown:field:T/.test(t1.heard) &&
      /click:field:T/.test(t1.heard) &&
      t1.active === "field" &&
      typed === "k" &&
      sel.length > 3;
    add(
      "press",
      label + ": tab gets trusted click, typing, drag-select",
      true,
      tabOk,
      { t1, typed, selection: sel },
    );
  } finally {
    try {
      if (road === "cdp") wc.debugger.detach();
    } catch {}
    await c.destroy();
    await sleep(200);
  }
}

// B. things other than a press that might move the keyboard to a tab.
async function probe(step, want, wc) {
  await sleep(400);
  const h = await hostState();
  let wcFocused = null;
  try {
    wcFocused = wc.isFocused();
  } catch {}
  add("non-press", step, want, kept(h), {
    heard: h.heard,
    tabWebContentsFocused: wcFocused,
    hostWebContentsFocused: host.webContents.isFocused(),
  });
  try {
    await withTimeout(
      wc.executeJavaScript(
        `document.querySelectorAll('input').forEach(i=>i.value='');1`,
      ),
      2000,
      "tab cleanup",
    );
  } catch {}
  await composing();
}
async function lifecycle() {
  await composing();
  let v = wcv();
  v.setBounds(AREA);
  host.contentView.addChildView(v);
  await loaded(v.webContents);
  await probe("create+add+load", true, v.webContents);
  v.setVisible(false);
  await probe("setVisible(false)", true, v.webContents);
  v.setVisible(true);
  await probe("setVisible(true)", true, v.webContents);
  v.setBounds({ ...AREA, width: 600 });
  await probe("setBounds", true, v.webContents);
  host.contentView.removeChildView(v);
  await probe("removeChildView", true, v.webContents);
  host.contentView.addChildView(v);
  await probe("re-add", true, v.webContents);
  v.webContents.loadURL(AUTOFOCUS);
  await loaded(v.webContents);
  await probe("page autofocus + focus() + window.focus()", true, v.webContents);
  await v.webContents.executeJavaScript(
    `document.getElementById('f').focus();1`,
  );
  await probe("executeJavaScript focus()", true, v.webContents);
  v.webContents.debugger.attach("1.3");
  const { root } = await v.webContents.debugger.sendCommand("DOM.getDocument");
  const { nodeId } = await v.webContents.debugger.sendCommand(
    "DOM.querySelector",
    { nodeId: root.nodeId, selector: "#f" },
  );
  await v.webContents.debugger.sendCommand("DOM.focus", { nodeId });
  await probe("CDP DOM.focus", true, v.webContents);
  await v.webContents.debugger.sendCommand("Input.insertText", { text: "x" });
  await probe("CDP Input.insertText", true, v.webContents);
  v.webContents.focus();
  await probe("CONTROL webContents.focus() (must steal)", false, v.webContents);
  host.contentView.removeChildView(v);
  v.webContents.close();

  // navigation, one view
  await composing();
  v = wcv();
  v.setBounds(AREA);
  await loaded(v.webContents);
  await probe("loadURL while detached", true, v.webContents);
  host.contentView.addChildView(v);
  await probe("addChildView after load", true, v.webContents);
  v.webContents.loadURL(TAB_URL + "?2");
  await loaded(v.webContents);
  await probe("loadURL attached", true, v.webContents);
  v.webContents.debugger.attach("1.3");
  await v.webContents.debugger.sendCommand("Page.navigate", {
    url: TAB_URL + "?3",
  });
  await loaded(v.webContents);
  await probe("CDP Page.navigate attached", true, v.webContents);
  await v.webContents.executeJavaScript(
    `location.href=${JSON.stringify(TAB_URL + "?4")};1`,
  );
  await sleep(500);
  await loaded(v.webContents);
  await probe("page's own navigation", true, v.webContents);
  v.webContents.reload();
  await sleep(300);
  await loaded(v.webContents);
  await probe("reload()", true, v.webContents);
  v.webContents.navigationHistory.goBack();
  await sleep(300);
  await loaded(v.webContents);
  await probe("goBack()", true, v.webContents);
  await v.webContents
    .executeJavaScript(`window.open(${JSON.stringify(TAB_URL + "?5")});1`)
    .catch(() => {});
  await probe(
    "window.open with setWindowOpenHandler(deny)",
    true,
    v.webContents,
  );
  host.contentView.removeChildView(v);
  v.webContents.close();
  // baseline: the default window.open handler opens a real window
  await composing();
  const d = wcv(TAB_URL, { handler: false });
  d.setBounds(AREA);
  host.contentView.addChildView(d);
  await loaded(d.webContents);
  await composing();
  await d.webContents
    .executeJavaScript(`window.open(${JSON.stringify(TAB_URL + "?6")});1`)
    .catch(() => {});
  await probe(
    "BASELINE window.open, default handler (Linux: steals)",
    false,
    d.webContents,
  );
  for (const w of BrowserWindow.getAllWindows()) if (w !== host) w.destroy();
  host.contentView.removeChildView(d);
  d.webContents.close();
  // fresh view: add before any load, then load
  await composing();
  const v2 = new WebContentsView({
    webPreferences: { focusOnNavigation: false },
  });
  v2.setBounds(AREA);
  host.contentView.addChildView(v2);
  await probe("addChildView, blank", true, v2.webContents);
  v2.webContents.loadURL(TAB_URL);
  await loaded(v2.webContents);
  await probe("first loadURL attached", true, v2.webContents);
  host.contentView.removeChildView(v2);
  v2.webContents.close();
}

// C. the person composing in tab A while an agent presses tab B.
async function tabToTab() {
  for (const shownB of [true, false])
    for (const road of ["sendInputEvent", "cdp"]) {
      const A = wcv(),
        B = wcv();
      host.contentView.addChildView(A);
      A.setBounds(A_AREA);
      host.contentView.addChildView(B);
      B.setBounds(B_AREA);
      B.setVisible(shownB);
      await loaded(A.webContents);
      await loaded(B.webContents);
      await sleep(300);
      if (road === "cdp") B.webContents.debugger.attach("1.3");
      const aDbg = A.webContents.debugger;
      aDbg.attach("1.3");
      if (process.platform === "darwin") app.focus({ steal: true });
      host.focus();
      A.webContents.focus();
      await sleep(200);
      await A.webContents.executeJavaScript(
        `document.getElementById('field').focus();1`,
      );
      await aDbg.sendCommand("Input.imeSetComposition", {
        text: "にほ",
        selectionStart: 2,
        selectionEnd: 2,
      });
      await A.webContents.executeJavaScript(
        `heard=[];['focusout','compositionend','blur'].forEach(t=>document.addEventListener(t,e=>heard.push(t+':'+(e.target.id||e.target.nodeName)),true));window.addEventListener('blur',()=>heard.push('blur:window'));1`,
      );
      await B.webContents.executeJavaScript(`heard=[];1`);
      await press(road, B.webContents, 150, 65);
      await sleep(300);
      const a = await A.webContents.executeJavaScript(
        `({heard:heard.join(' '),active:document.activeElement.id,hasFocus:document.hasFocus(),value:document.getElementById('field').value})`,
      );
      const b = await B.webContents.executeJavaScript(`heard.join(' ')`);
      add(
        "tab-to-tab",
        `press tab B (${shownB ? "visible" : "hidden"}, ${road}): tab A keeps composition`,
        true,
        a.heard === "" &&
          a.active === "field" &&
          a.hasFocus &&
          a.value === "にほ",
        { a, b },
      );
      try {
        if (road === "cdp") B.webContents.debugger.detach();
        aDbg.detach();
      } catch {}
      for (const v of [A, B]) {
        host.contentView.removeChildView(v);
        v.webContents.close();
      }
      await sleep(200);
    }
}

// D. does a tab that is not drawn still run (rAF) and can it be captured?
async function rendering() {
  const park = new BrowserWindow({ show: false, width: 800, height: 500 });
  const cases = [
    ["shown (control)", true, true, true],
    ["setVisible(false)", false, false, false],
    ["detached", false, false, false],
    ["visible, under another opaque view", true, true, true], // Linux: ticks, no occlusion
    ["parked in a hidden window", false, false, false],
    ["setVisible(false) + CDP screencast", false, false, true],
  ];
  for (const bt of [false, true])
    for (const [how, , wantTick, wantCap] of cases) {
      const v = new WebContentsView({
        webPreferences: { focusOnNavigation: false, backgroundThrottling: bt },
      });
      v.webContents.loadURL(TAB_URL);
      v.setBounds(A_AREA);
      if (how === "detached") {
      } else if (how.startsWith("parked")) park.contentView.addChildView(v);
      else host.contentView.addChildView(v);
      if (how.startsWith("setVisible(false)")) v.setVisible(false);
      if (how.includes("under")) {
        const cover = new WebContentsView();
        host.contentView.addChildView(cover);
        cover.setBounds(A_AREA);
        cover.setBackgroundColor("#00f");
        v.__cover = cover;
      }
      await loaded(v.webContents);
      await sleep(300);
      if (how.includes("screencast")) {
        const dbg = v.webContents.debugger;
        dbg.attach("1.3");
        dbg.on("message", (_e, m, p) => {
          if (m === "Page.screencastFrame")
            dbg
              .sendCommand("Page.screencastFrameAck", {
                sessionId: p.sessionId,
              })
              .catch(() => {});
        });
        await dbg.sendCommand("Page.startScreencast", {
          format: "jpeg",
          quality: 1,
          maxWidth: 32,
          maxHeight: 32,
        });
      }
      await sleep(500);
      const f0 = await v.webContents.executeJavaScript(`frames_`);
      await sleep(1000);
      const f1 = await v.webContents.executeJavaScript(`frames_`);
      const vis = await v.webContents.executeJavaScript(
        `document.visibilityState`,
      );
      let cap;
      try {
        const img = await Promise.race([
          v.webContents.capturePage(undefined, { stayHidden: true }),
          sleep(3000).then(() => "timeout"),
        ]);
        cap = img === "timeout" ? "timeout" : img.isEmpty() ? "empty" : "ok";
      } catch (e) {
        cap = "error: " + e.message;
      }
      const tag = `backgroundThrottling=${bt} ${how}`;
      const det = {
        rafPerSec: f1 - f0,
        visibilityState: vis,
        capturePage: cap,
      };
      add("render", tag + ": rAF ticking", wantTick, f1 - f0 > 5, det);
      if (!how.includes("screencast"))
        add("render", tag + ": capturePage works", wantCap, cap === "ok", det);
      if (v.__cover) {
        host.contentView.removeChildView(v.__cover);
        v.__cover.webContents.close();
      }
      try {
        if (how.startsWith("parked")) park.contentView.removeChildView(v);
        else if (how !== "detached") host.contentView.removeChildView(v);
      } catch {}
      v.webContents.close();
      await sleep(200);
    }
  park.destroy();
}

function report(complete, note) {
  const failed = rows.filter((r) => !r.pass).length;
  const lines = [];
  lines.push(
    "",
    `=== browser-container check: ${process.platform}/${process.arch} ${os.release()} Electron ${process.versions.electron} Chrome ${process.versions.chrome} ===`,
  );
  let g = "";
  for (const r of rows) {
    if (r.group !== g) {
      g = r.group;
      lines.push("", `-- ${g}`);
    }
    lines.push(
      `${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.pass ? "" : `   (got ${r.got}, Linux/want ${r.want})`}`,
    );
  }
  lines.push(
    "",
    `${rows.length - failed} PASS, ${failed} FAIL of ${rows.length}${complete ? "" : "  (INCOMPLETE: " + note + ")"}  [${Math.round((Date.now() - started) / 1000)}s]`,
    "PASS = same as the Linux run (wcv rows: host keeps focus; webview/default-handler/control rows: steals).",
  );
  const text = lines.join("\n");
  console.log(text);
  fs.writeFileSync(
    outFile,
    JSON.stringify(
      {
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        versions: process.versions,
        complete,
        note,
        passed: rows.length - failed,
        failed,
        rows,
        table: text,
      },
      null,
      1,
    ),
  );
  console.log(`\nFull JSON: ${outFile}`);
}

// Optional: a real IME at the keyboard (needs a person; not automated).
async function manualStep() {
  console.log(
    "\nMANUAL (60 s): in the window, click the top textarea (host), type with your Japanese IME and leave it",
  );
  console.log(
    "composing (underlined), then see below. The green tab is a WebContentsView; click its field and type, then click back.",
  );
  const v = wcv();
  host.contentView.addChildView(v);
  v.setBounds(AREA);
  await loaded(v.webContents);
  await host.webContents.executeJavaScript(`heard=[];1`);
  await sleep(60000);
  const h = await hostState();
  const tabVal = await v.webContents.executeJavaScript(
    `document.getElementById('field').value`,
  );
  const m = { hostValue: h.value, hostHeard: h.heard, tabFieldValue: tabVal };
  console.log("MANUAL result: " + JSON.stringify(m));
  rows.push({
    group: "manual",
    name: "real IME (informational, see detail)",
    want: true,
    got: true,
    pass: true,
    detail: m,
  });
}

app.whenReady().then(async () => {
  // never quit when the last (host) window goes away mid-run
  host = new BrowserWindow({
    x: 0,
    y: 0,
    width: 1000,
    height: 760,
    webPreferences: { webviewTag: true, backgroundThrottling: false },
  });
  await host.loadURL(HOST_URL);
  host.show();
  host.focus();
  ime = host.webContents.debugger;
  ime.attach("1.3");
  // recommended config: re-assert the host's keyboard focus whenever its window is focused
  host.on("focus", () => host.webContents.focus());
  let complete = true,
    note = "";
  const steps = [
    [
      "press",
      async () => {
        for (const n of ["webview", "wcv"])
          for (const shown of [true, false])
            for (const road of ["sendInputEvent", "cdp"]) {
              try {
                await withTimeout(
                  pressCheck(n, shown, road),
                  40000,
                  `${n} ${shown} ${road}`,
                );
              } catch (e) {
                add(
                  "press",
                  `${n} ${shown ? "visible" : "hidden"} ${road}: ERROR`,
                  true,
                  false,
                  String(e.stack || e),
                );
              }
            }
      },
    ],
    ["lifecycle", () => withTimeout(lifecycle(), 240000, "lifecycle")],
    ["tab-to-tab", () => withTimeout(tabToTab(), 60000, "tab-to-tab")],
    ["render", () => withTimeout(rendering(), 90000, "render")],
  ];
  for (const [name, f] of steps) {
    try {
      await f();
    } catch (e) {
      complete = false;
      note += `${name}: ${e.message}; `;
      add(name, "ERROR", true, false, String(e.stack || e));
    }
  }
  if (manual) {
    try {
      await manualStep();
    } catch (e) {
      note += "manual: " + e.message;
    }
  }
  report(complete, note);
  app.exit(0);
});
setTimeout(() => {
  try {
    report(false, "global timeout");
  } catch {}
  app.exit(2);
}, 660000);
