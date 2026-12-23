// A Workspace terminal's scroll, end to end: DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`: its own HOME, XDG directories, tmux
// socket directory and user data, nothing of an enclosing tmux), a pane of
// colour-coded lines, the wheel, and where the content is drawn, frame by
// frame. The history is the view's own (the pty host's engine, `PtyView`;
// tmux only holds the PTY). One scroll is one motion: it moves one way only,
// a notch is one glide (one picture from the view, never a line first and
// the rest a round trip later), no frame goes by before it starts in which
// the page had what it needed, and it rests where its pixels end: a notch's
// 120 px on, a flick where its momentum stops, between rows
// (docs/terminal-mode.md, "The wheel").
//
//   ../../scripts/with-xvfb.sh node test/app/terminal-scroll.mjs     (after the app's build)
//
// The content's place is read from what the page put on screen: line n of
// the pane is printed on the background rgb(n & 255, n >> 8, 77), and each
// frame the colour under the port's top (the canvas, or the ghost beside it,
// at their transforms) says which line is there and how far in — `P`, the
// pixels from the history's first line to the top of the view.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isShellDocument, startApp, freePort } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";
// TypeScript with types only: Node strips them (22.18 and later).
import { macFlick } from "../../src/shell/wheelMomentum.fixture.ts";

const LINES = 800;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Short: the control socket's path has to fit a socket address.
const root = mkdtempSync(join(tmpdir(), "dh-scroll-"));
const paths = makeProfile(root);
const port = await freePort();
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1000, 700],
});

/** A CDP session on one target. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const waiting = pending.get(m.id);
    if (waiting === undefined) return;
    pending.delete(m.id);
    if (m.error) waiting.reject(new Error(JSON.stringify(m.error)));
    else waiting.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    },
    close: () => ws.close(),
  };
}

// Installed in the page: a sample per frame, taken after the frame's own
// callbacks (a timer from the frame), of where the content is.
const SAMPLER = `(() => {
  window.__samples = [];
  const grids = document.querySelector('.control-grids');
  const ty = (el) => {
    const m = /translateY\\((-?[\\d.e-]+)px\\)/.exec(el.style.transform);
    return m ? Number(m[1]) : 0;
  };
  const sample = (frame) => {
    const canvas = grids.querySelector('canvas.grid-canvas:not(.grid-scroll-ghost)');
    if (!canvas) return undefined;
    const port = canvas.parentElement.classList.contains('grid-scroll-port') ? canvas.parentElement : null;
    const ghost = port && port.querySelector('.grid-scroll-ghost');
    const shown = ghost && ghost.style.display !== 'none' ? ghost : null;
    const dpr = window.devicePixelRatio;
    const h = parseFloat(canvas.style.height);
    const c = canvas.getContext('2d');
    const g = shown && shown.getContext('2d');
    const cOff = ty(canvas);
    const gOff = shown ? ty(shown) : 0;
    const x = Math.round(40 * dpr);
    const line = (y) => {
      let d;
      if (y - cOff >= 0 && y - cOff < h) d = c.getImageData(x, Math.floor((y - cOff) * dpr), 1, 1).data;
      else if (g && y - gOff >= 0 && y - gOff < h) d = g.getImageData(x, Math.floor((y - gOff) * dpr), 1, 1).data;
      else return -1;
      return d[2] === 77 ? d[0] + 256 * d[1] : -1;
    };
    // Where the canvas meets the ghost, the lines on each side: the
    // ghost is the picture before, so they follow on, one to the next.
    let seam = null;
    if (shown) {
      const y = gOff > cOff ? cOff + h : cOff;
      const portH = parseFloat(port.style.height);
      if (y > 2 && y < portH - 2) seam = [line(y - 1), line(y + 1)];
    }
    let prev = line(0);
    for (let y = 1 / dpr; y < 80; y += 1 / dpr) {
      const k = line(y);
      if (k !== prev && k > 0) return { t: frame ?? performance.now(), line: k, at: y, ghost: shown ? gOff - cOff : null, seam };
      prev = k;
    }
    return undefined;
  };
  window.__sampleNow = () => sample();
  // Timed by the frame (its rAF time), as the glide is placed by it.
  const loop = () => requestAnimationFrame((frame) => {
    setTimeout(() => { const s = sample(frame); if (s) window.__samples.push(s); }, 0);
    loop();
  });
  loop();
  return true;
})()`;

const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(
      `not ok - ${name}\n${String(error.message).replace(/^/gm, "  ")}`,
    );
  }
};

try {
  /** The window's document, once the Workspace terminal's first picture is drawn. */
  const findPage = async () => {
    app.cli([paths.workspaceA], paths.workspaceA);
    // It starts with nothing: its terminal, as the person starts one.
    app.cli(
      ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
      paths.workspaceA,
    );
    for (let i = 0; i < 120; i += 1) {
      await sleep(500);
      // Asked again now and then: a start still settling can drop the first.
      if (i % 30 === 29) app.cli([paths.workspaceA], paths.workspaceA);
      const targets = await (
        await fetch(`http://127.0.0.1:${String(port)}/json/list`)
      ).json();
      for (const target of targets.filter((t) => t.type === "page")) {
        const session = await cdp(target.webSocketDebuggerUrl).catch(
          () => undefined,
        );
        if (session === undefined) continue;
        const has = await session
          .evaluate("!!document.querySelector('.control-grids .grid-canvas')")
          .catch(() => false);
        if (has) return session;
        session.close();
      }
    }
    return undefined;
  };
  const page = await findPage();
  if (page === undefined) {
    const targets = await (
      await fetch(`http://127.0.0.1:${String(port)}/json/list`)
    ).json();
    // The window's one document, which draws the terminals.
    const pane = targets.find(isShellDocument);
    const seen =
      pane === undefined
        ? ""
        : await cdp(pane.webSocketDebuggerUrl).then((c) =>
            c.evaluate(
              "JSON.stringify({ grids: document.querySelector('.control-grids')?.getBoundingClientRect(), html: document.querySelector('.control-grids')?.outerHTML.slice(0, 300), visibility: document.visibilityState, text: document.body.innerText.slice(0, 200) })",
            ),
          );
    assert.fail(
      `no Workspace terminal came up; pages: ${targets.map((t) => t.url).join(", ")}; the pane: ${seen}`,
    );
  }
  await sleep(1500);
  // The canvas holds the rows under the screen too (`VtFrame.below`), cut
  // off at the screen while it rests on it: the screen is the canvas less
  // what its clip cuts.
  const [width, height] = await page.evaluate(
    "(() => { const c = document.querySelector('.control-grids canvas.grid-canvas'); const cut = /inset\\(\\S+ \\S+ ([\\d.]+)px/.exec(c.style.clipPath); return [parseFloat(c.style.width), parseFloat(c.style.height) - (cut ? Number(cut[1]) : 0)]; })()",
  );
  // The Workspace's pane: the one the page shows, by its size.
  const pane = app
    .tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_width} #{pane_height}")
    .trim()
    .split("\n")
    .map((l) => l.split(" "))
    .find(
      ([, w, h]) =>
        height % Number(h) === 0 &&
        Number.isInteger(width / Number(w)) &&
        height / Number(h) > 10,
    );
  assert.ok(pane, "no pane the page's size");
  const [paneId, cols, rows] = pane;
  const ch = height / Number(rows);
  const fill = join(root, "fill.sh");
  writeFileSync(
    fill,
    `for n in $(seq 1 ${String(LINES)}); do printf '\\033[48;2;%d;%d;77m%-${cols}s\\033[0m\\n' $((n%256)) $((n/256)) "$n"; done\n`,
  );
  app.tmux("send-keys", "-t", paneId, `clear; bash ${fill}`, "Enter");
  await sleep(2500);
  await page.evaluate(SAMPLER);
  const rect = await page.evaluate(
    "(() => { const r = document.querySelector('.control-grids').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()",
  );
  const position = (s) => s.line * ch - s.at;
  const samples = () => page.evaluate("window.__samples.splice(0)");
  const settle = async () => {
    // At rest: the page where it was at two looks before this one, and no
    // ghost beside the canvas (when it was looked at is not part of it).
    let last = "";
    let still = 0;
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      const s = await page.evaluate("window.__sampleNow()");
      const now = s ? `${String(s.line)}:${String(s.at)}` : "";
      still = s && s.ghost === null && now === last ? still + 1 : 0;
      if (still === 2) return;
      last = now;
    }
  };
  await settle();
  await samples();
  const base = await page.evaluate("window.__sampleNow()");
  assert.ok(base, "no frame sampled");
  /** P: pixels from where the view stood at the bottom, before any scroll. */
  const from = (s) => position(s) - position(base);
  /**
   * The frames a check counted, for its failure: each frame's time from the
   * first, its place (P) and the ghost's offset from the canvas (`-` when
   * none is shown).
   */
  const told = (frames) =>
    `${String(frames.length)} frames: ` +
    frames
      .map(
        (s) =>
          `${String(Math.round(s.t - frames[0].t))}ms P${String(Math.round(from(s)))} g${s.ghost === null ? "-" : String(Math.round(s.ghost))}`,
      )
      .join(", ");
  const motion = (frames, dir) => {
    const ps = frames.map(position);
    const back = ps.findIndex((p, i) => i > 0 && dir * (p - ps[i - 1]) < -0.01);
    assert.equal(
      back,
      -1,
      `moved back at frame ${String(back)}: ${ps.slice(Math.max(0, back - 3), back + 3).join(", ")}`,
    );
    // A shift is the ghost taken again: its place from the canvas changes.
    let shifts = 0;
    let ghost = null;
    for (const s of frames) {
      if (s.ghost !== null && s.ghost !== ghost) shifts += 1;
      ghost = s.ghost;
    }
    return shifts;
  };
  // The new picture meets the old one where the lines meet: a picture slid
  // by other than the view moved shows a jump at the seam.
  const seamless = (frames) => {
    for (const s of frames) {
      if (s.seam === null) continue;
      const [above, below] = s.seam;
      if (above < 0 || below < 0) continue;
      assert.equal(
        below - above,
        1,
        `the picture meets the last at lines ${String(above)} and ${String(below)}`,
      );
    }
  };
  /** At rest, the grid alone drawing it (no ghost shown); its place (P). */
  const rests = async (name) => {
    const last = await page.evaluate("window.__sampleNow()");
    assert.equal(last.ghost, null, `${name}: a ghost still shown at rest`);
    return from(last);
  };
  const wheel = (deltaY) =>
    page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: rect.x,
      y: rect.y,
      deltaX: 0,
      deltaY,
    });

  // How soon a notch moves, in the page's own frames, counted from the one
  // that takes the wheel (Chromium hands a page its input as a frame
  // begins). In the history the page holds rows on either side of the
  // screen, so the notch moves in that very frame. From the bottom nothing
  // is above the screen until the view answers, so the lines leave in that
  // frame and what they bring is drawn in the first frame after it comes:
  // no frame goes by in which the page had what it needed. (That the view
  // answers at once, not on its frame timer, is `ptyView.test.ts`'s.)
  await page.evaluate(`(() => {
    window.addEventListener('wheel', () => {
      requestAnimationFrame((frame) => { window.__taken ??= frame; });
    }, { capture: true, passive: true });
    return true;
  })()`);
  const notch = async (delta) => {
    await samples();
    const before = position(await page.evaluate("window.__sampleNow()"));
    await page.evaluate(
      "(() => { window.__taken = undefined; window.__from = Date.now(); return true; })()",
    );
    await wheel(delta);
    await settle();
    const frames = await samples();
    // The trace's times are the clock's whole milliseconds, a frame's the
    // page's own: one set to the other where a millisecond begins.
    const { taken, trace } = await page.evaluate(`(() => {
      const from = Date.now();
      let now = from;
      while (now === from) now = Date.now();
      const clock = now - performance.now();
      return {
        taken: window.__taken,
        trace: window.__devhubKeyTrace()
          .filter((e) => e.t >= window.__from)
          .map((e) => ({ t: e.t - clock, text: e.text })),
      };
    })()`);
    const at = (what) => {
      const entry = trace.find((e) => what.test(e.text));
      assert.ok(entry, `the page's trace says no ${String(what)}`);
      return entry.t;
    };
    const own = frames.findIndex((s) => s.t === taken);
    assert.ok(own >= 0, `no frame took the wheel: ${told(frames)}`);
    const moved = frames.findIndex(
      (s, n) => n >= own && Math.abs(position(s) - before) > 0.4,
    );
    assert.ok(moved >= 0, `nothing moved: ${told(frames)}`);
    const sent = at(/lines sent$/u);
    const came = at(/scrolled \S+ received$/u);
    return {
      /** The frame it moved in: 1 the wheel's own, 2 the next. */
      frame: moved - own + 1,
      /** Frames begun after the wheel's own and before its lines left. */
      held: frames.filter((s, n) => n > own && s.t < sent).length,
      /** Frames begun after the answer came and before one showed it. */
      wasted: frames.filter((s, n) => n < moved && s.t >= came + 1).length,
      /** The view's answer, ms from the lines leaving. */
      answer: Math.round(came - sent),
    };
  };
  const hops = (lines = 20) => {
    try {
      return app
        .cli(["--tell", "debug", "keys"], paths.workspaceA)
        .toString()
        .split("\n")
        .filter((line) => /wheel|scroll|frame|waits/u.test(line))
        .slice(-lines)
        .join("\n");
    } catch (failure) {
      return `(debug keys failed: ${String(failure)})`;
    }
  };
  const BOTTOM = "up from the bottom";
  const notches = new Map();
  for (let round = 0; round < 7; round += 1)
    for (const [name, delta] of [
      [BOTTOM, -120],
      ["up in the history", -120],
      ["down in the history", 120],
      ["down to the bottom", 120],
    ]) {
      const one = await notch(delta);
      await rests(name);
      notches.set(name, [...(notches.get(name) ?? []), one]);
    }
  for (const [name, all] of notches) {
    const each = (what) => all.map((one) => one[what]).join(" ");
    const counted = `the frame each moved in: ${each("frame")}; the view's answer, ms: ${each("answer")}`;
    console.log(`# a notch ${name}: ${counted}`);
    const never = (what, said) =>
      assert.ok(
        all.every((one) => one[what] === 0),
        `${said}: ${each(what)} (${counted}):\n${hops(200)}`,
      );
    await check(`a notch ${name}: no frame is wasted`, () => {
      never("held", "frames gone by before the lines left");
      if (name === BOTTOM)
        never("wasted", "frames gone by with the answer there, not drawn");
      else
        assert.ok(
          all.every((one) => one.frame === 1),
          `not in the wheel's own frame, with rows to show (${counted}):\n${hops(200)}`,
        );
    });
    // The answer inside one frame is the machine's as well as the app's: one
    // notch can lose that to whatever else runs, most of them cannot.
    if (name === BOTTOM)
      await check(`a notch ${name}: most move within two frames`, () => {
        const soon = all.filter((one) => one.frame <= 2).length;
        assert.ok(
          soon > all.length / 2,
          `${String(soon)} of ${String(all.length)} (${counted}):\n${hops(200)}`,
        );
      });
  }
  // The last notches' hops, kept in the log beside the verdicts: what a
  // notch costs at each hop on this machine, pass or fail.
  console.log(
    hops()
      .split("\n")
      .map((line) => `# ${line}`)
      .join("\n"),
  );

  // Notches (a Linux wheel's 120 px): each one glide, one way, its 120 px.
  for (const [i, delta] of [-120, -120, -120, -120, 120, 120].entries()) {
    const before = from(await page.evaluate("window.__sampleNow()"));
    await wheel(delta);
    await settle();
    const frames = await samples();
    const name = `notch ${String(i + 1)} (${delta < 0 ? "up" : "down"})`;
    await check(`${name}: one glide, one way, its pixels`, async () => {
      assert.ok(motion(frames, Math.sign(delta)) <= 1, told(frames));
      seamless(frames);
      const after = await rests(name);
      assert.ok(
        Math.abs(after - before - delta) <= 1,
        `${name}: moved ${String(after - before)} px, not ${String(delta)}`,
      );
    });
  }

  // Trackpad flicks up, replayed at their own times (a Mac's, as
  // `wheelMomentum.fixture.ts` has them): their momentum's lines never come
  // back. The event's time is the gesture's, whatever this page's timers.
  for (const [i, flick] of [
    { peak: 0.8, tau: 220, lift: 33, seed: 1 },
    { peak: 1.4, tau: 220, lift: 33, seed: 1 },
    { peak: 3, tau: 220, lift: 33, seed: 2 },
  ].entries()) {
    const events = macFlick({ ...flick, dir: -1 });
    const before = from(await page.evaluate("window.__sampleNow()"));
    await page.evaluate(`new Promise((resolve) => {
      const el = document.querySelector('.control-grids');
      const r = el.getBoundingClientRect();
      const events = ${JSON.stringify(events)};
      const t0 = performance.now();
      let left = events.length;
      for (const [px, at] of events) setTimeout(() => {
        const e = new WheelEvent('wheel', { deltaY: px, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true });
        Object.defineProperty(e, 'timeStamp', { value: t0 + at });
        el.dispatchEvent(e);
        if (--left === 0) resolve(true);
      }, at);
    })`);
    await settle();
    const frames = await samples();
    const name = `flick ${String(i + 1)} (peak ${String(flick.peak)} px/ms)`;
    await check(`${name}: one way only, every pixel`, async () => {
      assert.ok(frames.length > 2, "no frames");
      motion(frames, -1);
      const total = events.reduce((sum, [px]) => sum + px, 0);
      const after = await rests(name);
      assert.ok(
        Math.abs(after - before - total) <= 1,
        `${name}: moved ${String(after - before)} px, its pixels ${String(total)}`,
      );
    });
  }

  // Output while the view is up in the history, then the wheel down to its
  // end: one glide down onto the live screen, past the lines that came
  // meanwhile.
  await wheel(-120);
  await settle();
  const tty = app.tmux("display", "-p", "-t", paneId, "#{pane_tty}").trim();
  // From the line's start: the prompt's line is written over, not wrapped.
  let out = "\r";
  for (let n = LINES + 1; n <= LINES + 20; n += 1)
    out += `\x1b[48;2;${String(n % 256)};${String(n >> 8)};77m${String(n).padEnd(Number(cols))}\x1b[0m\r\n`;
  writeFileSync(tty, out);
  await sleep(500);
  await samples();
  // Notch by notch, each let come to rest, until a notch moves no more.
  const down = [];
  let at = Number.NaN;
  for (let i = 0; i < 200; i += 1) {
    await wheel(240);
    await settle();
    down.push(await samples());
    const now = from(await page.evaluate("window.__sampleNow()"));
    if (now === at) break;
    at = now;
  }
  await check(
    "down to the live screen after output: each notch one way, onto the lines that came",
    async () => {
      for (const frames of down) {
        motion(frames, 1);
        seamless(frames);
      }
      const rest = await rests("the live screen");
      assert.equal(rest, 20 * ch, `rests at P${String(rest)}, not 20 rows on`);
    },
  );
  page.close();
} catch (error) {
  failures.push(String(error));
  throw error;
} finally {
  app.stop();
  // The app's last writes can still be landing as it goes.
  if (failures.length === 0) {
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    } catch {
      // What the app's last processes still write: the run's own, in tmp.
    }
  } else console.log(`the run's files: ${root}`);
}
if (failures.length > 0) {
  console.log(`${String(failures.length)} failed`);
  process.exit(1);
}
