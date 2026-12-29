/**
 * One jsdom page for many test files, put back between them.
 *
 * The jsdom files share a worker (`vite.config.ts`, the `page` project) so
 * that each does not pay for a worker, a jsdom and React of its own. What a
 * fresh worker gave a file for free is given here instead: the app's modules
 * are forgotten before each file (`freshModules.ts`), so a module-level store
 * starts empty, and after it everything the file can have left on the page is
 * taken back — the document, storage, listeners, timers, and any global or
 * prototype it replaced.
 */

// Before the testing library, which keeps the `act` React has as it is
// imported: the one put in order here.
import { endActs } from "./reactActs.js";
import { configure } from "@testing-library/react";
import { afterAll, afterEach, vi } from "vitest";
import { followMouse, releaseMouse } from "./reactMouse.js";
import { mediaWhere } from "../src/shell/media.testKit.js";

type Restore = () => void;

/** What a file defined for good (not configurable), which nothing can take off the page. */
const left: string[] = [];

/** Monaco's name for the window, which it gives once and reads again after. */
const MONACO_WINDOW = "vscodeWindowId";

/** Prototypes test files patch (`scrollIntoView`, `getBoundingClientRect`, …). */
function patchedPrototypes(): object[] {
  const names = Object.getOwnPropertyNames(globalThis).filter((name) =>
    /^(?:HTML|SVG)?[A-Z]\w*$/u.test(name),
  );
  const found = new Set<object>();
  for (const name of names) {
    const value = (globalThis as Record<string, unknown>)[name];
    if (typeof value === "function" && value.prototype) {
      found.add(value.prototype as object);
    }
  }
  return [...found];
}

function snapshotOwn(target: object, setters = false): Restore {
  const before = new Map(
    Reflect.ownKeys(target).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(target, key)!,
    ]),
  );
  // vitest puts the page's globals on the global object as accessors onto
  // jsdom's window, so `window.matchMedia = …` changes no descriptor: it
  // writes through the setter. Each setter is wrapped to keep what was
  // behind it before the file's first write — the file's and the app's
  // writes only: a library writes once, on its first import, for every file.
  const behind = new Map<string | symbol, unknown>();
  for (const [key, descriptor] of before) {
    const { get, set } = descriptor;
    if (!setters || !get || !set || !descriptor.configurable) continue;
    Object.defineProperty(target, key, {
      ...descriptor,
      set(value: unknown) {
        if (!behind.has(key) && !fromLibrary()) {
          behind.set(key, get.call(target));
        }
        set.call(target, value);
      },
    });
  }
  return () => {
    for (const key of Reflect.ownKeys(target)) {
      if (before.has(key) || key === MONACO_WINDOW) continue;
      if (!Reflect.deleteProperty(target, key)) {
        left.push(String(key));
      }
    }
    for (const [key, descriptor] of before) {
      const now = Object.getOwnPropertyDescriptor(target, key);
      if (
        now?.value === descriptor.value &&
        now?.get === descriptor.get &&
        now?.set === descriptor.set
      ) {
        continue;
      }
      try {
        Object.defineProperty(target, key, descriptor);
      } catch {
        // Not configurable: it came with the page.
      }
    }
    for (const [key, value] of behind) {
      before.get(key)!.set!.call(target, value);
    }
  };
}

const restores: Restore[] = [];

/** Whether the caller of the function that called this is in a library. */
function fromLibrary(): boolean {
  return (new Error().stack?.split("\n")[3] ?? "").includes("/node_modules/");
}

// At the top level, not in a hook: a setup file runs before the test file is
// imported, and the app's modules add their listeners as they are imported.
{
  restores.push(snapshotOwn(globalThis, true));
  for (const prototype of patchedPrototypes()) {
    restores.push(snapshotOwn(prototype));
  }
  restores.push(snapshotOwn(document));
  restores.push(snapshotOwn(window.navigator));

  // What every browser page has and jsdom lacks, that an app module reads
  // as it is imported: `monaco/load.ts` makes Monaco's services then, and
  // its theme service reads `CSS.escape` and the OS colour scheme
  // (`matchMedia`, light here). Given after the snapshot, so taken back
  // with the file and given again to the next. And a `ResizeObserver`, which
  // has nothing to say: jsdom lays nothing out (`shell/resizing.testKit.ts`
  // has one the test speaks for).
  (globalThis as { CSS?: unknown }).CSS ??= {
    escape: (v: string) => v,
  };
  window.matchMedia ??= mediaWhere(() => false);
  // A pointer event is a mouse event with its pointer: without one of its own
  // the testing library makes a bare `Event`, and the page hears a press of no
  // button. It has the members the pages read, not a pen's.
  // eslint-disable-next-line no-restricted-syntax -- a pen is not in it, as said above
  globalThis.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "";
    }
  } as unknown as typeof PointerEvent;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Nor does it scroll, hide or hold a pointer: what is asked for is in sight,
  // and no element has the pointer. A test that tells of one gives its own.
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.checkVisibility ??= () => true;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.hasPointerCapture ??= () => false;

  // Listeners and timers, taken back when the file ends.
  const listeners: [EventTarget, string, unknown, unknown][] = [];
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    // A library is imported once for every file in the worker, so what it
    // listens for from its first import has to stay; the app's modules and
    // the tests are imported again for each file and add theirs again.
    if (!fromLibrary()) {
      listeners.push([this, type, listener, options]);
    }
    add.call(this, type, listener, options);
  };
  // The window is the global object here, and vitest gives it jsdom's
  // `addEventListener` as an own property, so the prototype never sees it.
  // (The global's snapshot above puts the original back.)
  const addToWindow = globalThis.addEventListener;
  globalThis.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (!fromLibrary()) {
      listeners.push([globalThis, type, listener, options]);
    }
    addToWindow.call(
      globalThis,
      type,
      listener as EventListenerOrEventListenerObject,
      options,
    );
  } as typeof globalThis.addEventListener;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const intervals = new Set<ReturnType<typeof setInterval>>();
  const frames = new Set<number>();
  const {
    setTimeout: st,
    setInterval: si,
    requestAnimationFrame: raf,
  } = globalThis;
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    const id = st(...args);
    if (!fromLibrary()) timers.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const id = si(...args);
    if (!fromLibrary()) intervals.add(id);
    return id;
  }) as typeof setInterval;
  if (typeof raf === "function") {
    globalThis.requestAnimationFrame = (callback) => {
      const id = raf(callback);
      if (!fromLibrary()) frames.add(id);
      return id;
    };
  }
  restores.push(() => {
    EventTarget.prototype.addEventListener = add;
    for (const [target, type, listener, options] of listeners) {
      target.removeEventListener(
        type,
        listener as EventListenerOrEventListenerObject,
        options as boolean | EventListenerOptions,
      );
    }
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
    for (const id of frames) cancelAnimationFrame(id);
  });
}

// `findBy…` and `waitFor` give up after one second of their own, which a busy
// machine spends on a few draws: whether what they wait for comes is then the
// machine's answer. They wait as long as the test may take (5 s), short of its
// end so that what did not come is what the failure names.
configure({ asyncUtilTimeout: 4_500 });

followMouse();

// After the test's own hooks: a hook set first is run last.
afterEach(releaseMouse);
afterEach(endActs);

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  // The listeners and timers first, then the globals they were patched on.
  for (const restore of restores.splice(0).reverse()) restore();

  document.head.innerHTML = "";
  document.body.innerHTML = "";
  for (const element of [document.documentElement, document.body]) {
    for (const { name } of [...element.attributes]) {
      element.removeAttribute(name);
    }
  }
  document.documentElement.lang = "";
  document.title = "";
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  if (left.length > 0)
    throw new Error(
      `This file left ${left.splice(0).join(", ")} on the page for good, and every later file in the worker has it. Define it configurable, or in a frame of the test's own.`,
    );
});
