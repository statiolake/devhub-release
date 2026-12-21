/**
 * Where a `browser run` script runs: a worker thread of its own, and in it a
 * `vm` context with JavaScript's own objects and nothing of Node's — no
 * `require`, `process`, `import()`, `Buffer`, timers or `fetch`
 * (`docs/browser.md`, "How Agents drive it: a script").
 *
 * The worker is the run's boundary. A loop that never yields stops the
 * worker only, never DevHub, and the run's timeout, the person's switch and
 * the CLI going away each end it by terminating the worker — at once, in
 * the middle of whatever the script was doing.
 *
 * The context is the script's boundary. Everything the script can touch was
 * made inside it: the API's objects come from `API_SOURCE`, evaluated in the
 * context, so their prototypes are the context's and climbing
 * `constructor.constructor` from any of them reaches the context's
 * `Function`, which has no Node to give. The one function of the worker's
 * the API holds — `bridge`, which posts a call to DevHub — is kept in the
 * API's closure, is strict, takes and returns only strings and numbers, and
 * never throws into the context; what DevHub answers comes back into the
 * context as strings the API parses there.
 */

/** The API the script sees, as source evaluated in the script's context. */
export const API_SOURCE = String.raw`(function (bridge, initialTabs) {
"use strict";
const SUPPORTED_ELSEWHERE = new Set(["then", "toJSON", "constructor", "valueOf", "toString", "inspect", "nodeType", "asymmetricMatch", "$$typeof"]);
function guard(target, kind) {
  return new Proxy(target, {
    get(object, name, receiver) {
      if (typeof name === "symbol" || name in object || SUPPORTED_ELSEWHERE.has(name)) return Reflect.get(object, name, receiver);
      throw new Error(kind + "." + name + " は DevHub のブラウザでは使えない (使えるものは docs/browser.md の \"How Agents drive it: a script\" にある)。");
    },
    set(object, name, value) { object[name] = value; return true; },
  });
}
const pending = new Map();
let nextId = 0;
const pages = new Map();
let order = [];
function call(op, args) {
  return new Promise((resolve, reject) => {
    nextId += 1;
    pending.set(nextId, { resolve, reject, op });
    bridge(op, JSON.stringify(args === undefined ? {} : args), nextId);
  });
}
function show(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || String(value);
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return String(value);
  try { const text = JSON.stringify(value); return text === undefined ? String(value) : text; } catch (_) { return String(value); }
}
const out = (level) => (...values) => { bridge("log", (level === "log" ? "" : "[" + level + "] ") + values.map(show).join(" "), 0); };
const console = guard({ log: out("log"), info: out("info"), warn: out("warn"), error: out("error"), debug: out("debug") }, "console");

function quote(text) { return "'" + String(text).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'"; }
function shown(want) { return want instanceof RegExp ? String(want) : quote(want); }
function matcher(want) {
  if (want instanceof RegExp) return { source: want.source, flags: want.flags };
  if (typeof want !== "string") throw new Error("一致させるテキストは string か RegExp で、" + typeof want + " ではない。");
  return want;
}
function optionsText(options) {
  const parts = [];
  for (const key of Object.keys(options)) parts.push(key + ": " + (options[key] instanceof RegExp ? String(options[key]) : JSON.stringify(options[key])));
  return parts.length === 0 ? "" : ", { " + parts.join(", ") + " }";
}

class Locator {
  constructor(page, steps, description) { this._page = page; this._steps = steps; this._description = description; }
  _then(step, text) { return guard(new Locator(this._page, this._steps.concat([step]), this._description === "" ? text : this._description + "." + text), "locator"); }
  locator(selector) { return this._then({ kind: "css", selector: String(selector) }, "locator(" + quote(selector) + ")"); }
  getByRole(role, options = {}) {
    const step = { kind: "role", role: String(role), exact: options.exact === true };
    if (options.name !== undefined) step.name = matcher(options.name);
    for (const key of ["checked", "disabled", "expanded", "level", "pressed", "selected", "includeHidden"]) if (options[key] !== undefined) step[key] = options[key];
    return this._then(step, "getByRole(" + quote(role) + optionsText(options) + ")");
  }
  getByText(text, options = {}) { return this._then({ kind: "text", text: matcher(text), exact: options.exact === true }, "getByText(" + shown(text) + optionsText(options) + ")"); }
  getByLabel(text, options = {}) { return this._then({ kind: "label", text: matcher(text), exact: options.exact === true }, "getByLabel(" + shown(text) + optionsText(options) + ")"); }
  nth(index) { return this._then({ kind: "nth", index: Number(index) }, "nth(" + String(index) + ")"); }
  first() { return this._then({ kind: "nth", index: 0 }, "first()"); }
  last() { return this._then({ kind: "nth", index: -1 }, "last()"); }
  _do(action, args) { return this._page._call("locator", { action, steps: this._steps, description: this._description, args: args === undefined ? {} : args }); }
  count() { return this._do("count"); }
  click(options = {}) { return this._do("click", { button: options.button, clickCount: options.clickCount, modifiers: options.modifiers }).then(() => undefined); }
  dblclick(options = {}) { return this._do("click", { button: options.button, clickCount: 2, modifiers: options.modifiers }).then(() => undefined); }
  hover() { return this._do("hover").then(() => undefined); }
  fill(value) { return this._do("fill", { value: String(value) }).then(() => undefined); }
  clear() { return this._do("fill", { value: "" }).then(() => undefined); }
  press(key) { return this._do("press", { key: String(key) }).then(() => undefined); }
  type(text) { return this._do("type", { text: String(text) }).then(() => undefined); }
  pressSequentially(text) { return this._do("type", { text: String(text) }).then(() => undefined); }
  check() { return this._do("check", { checked: true }).then(() => undefined); }
  uncheck() { return this._do("check", { checked: false }).then(() => undefined); }
  setChecked(checked) { return this._do("check", { checked: checked === true }).then(() => undefined); }
  selectOption(values) {
    const list = (Array.isArray(values) ? values : [values]).map((one) => typeof one === "string" ? { value: one } : one);
    return this._do("selectOption", { values: list });
  }
  textContent() { return this._do("textContent"); }
  innerText() { return this._do("innerText"); }
  inputValue() { return this._do("inputValue"); }
  getAttribute(name) { return this._do("getAttribute", { name: String(name) }); }
  isVisible() { return this._do("isVisible"); }
  isChecked() { return this._do("isChecked"); }
  waitFor(options = {}) { return this._do("waitFor", { state: options.state === undefined ? "visible" : options.state, timeout: options.timeout === undefined ? 30000 : Number(options.timeout) }).then(() => undefined); }
  page() { return this._page; }
  toString() { return this._description; }
}

class Page {
  constructor(id, url, incognito) { this._id = id; this._url = url; this._incognito = incognito; this._closed = false; this._listeners = []; this._waiters = []; }
  _call(op, args) { return call(op, Object.assign({ page: this._id }, args)); }
  _root(step, text) { return guard(new Locator(this, [step], text), "locator"); }
  url() { return this._url; }
  isClosed() { return this._closed; }
  context() { return context; }
  locator(selector) { return this._root({ kind: "css", selector: String(selector) }, "locator(" + quote(selector) + ")"); }
  getByRole(role, options = {}) { return guard(new Locator(this, [], ""), "locator").getByRole(role, options); }
  getByText(text, options = {}) { return guard(new Locator(this, [], ""), "locator").getByText(text, options); }
  getByLabel(text, options = {}) { return guard(new Locator(this, [], ""), "locator").getByLabel(text, options); }
  goto(url, options = {}) { return this._call("goto", { url: String(url), waitUntil: options.waitUntil === undefined ? "load" : options.waitUntil, timeout: options.timeout === undefined ? 30000 : Number(options.timeout) }).then(() => null); }
  reload(options = {}) { return this._call("reload", { waitUntil: options.waitUntil === undefined ? "load" : options.waitUntil, timeout: options.timeout === undefined ? 30000 : Number(options.timeout) }).then(() => null); }
  title() { return this._call("title"); }
  content() { return this._call("content"); }
  ariaSnapshot() { return this._call("ariaSnapshot"); }
  evaluate(fn, arg) {
    const isFunction = typeof fn === "function";
    if (!isFunction && typeof fn !== "string") throw new Error("page.evaluate は関数か式のテキストを取る。");
    return this._call("evaluate", { expression: isFunction ? fn.toString() : fn, isFunction, arg: arg === undefined ? null : arg, hasArg: arg !== undefined });
  }
  fillLogin(options = {}) {
    if (options === null || typeof options !== "object") throw new Error("page.fillLogin は { user, otp } を取る (どちらも省ける)。");
    if (options.user !== undefined && typeof options.user !== "string") throw new Error("page.fillLogin の user はユーザー ID の文字列 (browser logins で見られる)。");
    return this._call("fillLogin", { user: options.user, otp: options.otp === true });
  }
  screenshot(options = {}) { return this._call("screenshot", { path: options.path, fullPage: options.fullPage === true, type: options.type === "jpeg" ? "jpeg" : "png" }); }
  waitForTimeout(ms) { return call("sleep", { ms: Number(ms) }).then(() => undefined); }
  waitForLoadState(state = "load", options = {}) { return this._call("loadState", { state, timeout: options.timeout === undefined ? 30000 : Number(options.timeout) }).then(() => undefined); }
  async waitForURL(url, options = {}) {
    let test;
    if (url instanceof RegExp) test = (one) => { url.lastIndex = 0; return url.test(one); };
    else if (typeof url === "string") test = (one) => one === url || globMatch(url, one);
    else throw new Error("DevHub のブラウザの page.waitForURL は string (glob: * と **) か RegExp を取る。");
    const timeout = options.timeout === undefined ? 30000 : Number(options.timeout);
    const deadline = Date.now() + timeout;
    for (;;) {
      const now = await this._call("url");
      if (test(now)) return;
      if (Date.now() >= deadline) throw new Error("page.waitForURL: Timeout " + String(timeout) + "ms exceeded waiting for " + String(url) + " (the page is at " + now + ").");
      await call("sleep", { ms: 100 });
    }
  }
  on(event, listener) {
    if (event !== "popup" && event !== "close") throw new Error("page.on(" + quote(event) + ") は DevHub のブラウザでは使えない。使えるのは 'popup' と 'close'。");
    this._listeners.push({ event, listener });
    return this;
  }
  once(event, listener) {
    const wrapped = (...args) => { this.off(event, wrapped); return listener(...args); };
    return this.on(event, wrapped);
  }
  off(event, listener) { this._listeners = this._listeners.filter((one) => !(one.event === event && one.listener === listener)); return this; }
  waitForEvent(event, options = {}) {
    if (event !== "popup" && event !== "close") throw new Error("page.waitForEvent(" + quote(event) + ") は DevHub のブラウザでは使えない。使えるのは 'popup' と 'close'。");
    const timeout = typeof options === "object" && options.timeout !== undefined ? Number(options.timeout) : 30000;
    return new Promise((resolve, reject) => {
      const waiter = { event, resolve };
      this._waiters.push(waiter);
      call("sleep", { ms: timeout }).then(() => {
        if (!this._waiters.includes(waiter)) return;
        this._waiters = this._waiters.filter((one) => one !== waiter);
        reject(new Error("page.waitForEvent: Timeout " + String(timeout) + "ms exceeded while waiting for event " + quote(event) + "."));
      });
    });
  }
  _emit(event, value) {
    const waiters = this._waiters.filter((one) => one.event === event);
    this._waiters = this._waiters.filter((one) => one.event !== event);
    for (const waiter of waiters) waiter.resolve(value);
    for (const one of this._listeners.slice()) if (one.event === event) {
      try { const result = one.listener(value); if (result && typeof result.catch === "function") result.catch((error) => console.error(error)); } catch (error) { console.error(error); }
    }
  }
  bringToFront() { return this._call("bringToFront").then(() => undefined); }
  close() { return this._call("close").then(() => undefined); }
}

function globMatch(glob, url) {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") { pattern += ".*"; i++; }
    else if (c === "*") pattern += "[^/]*";
    else if (c === "?") pattern += "\\?";
    else pattern += /[.+^$(){}|[\]\\]/.test(c) ? "\\" + c : c;
  }
  return new RegExp("^" + pattern + "$").test(url);
}

function pageFor(tab) {
  let page = pages.get(tab.id);
  if (page === undefined) {
    page = guard(new Page(tab.id, tab.url, tab.incognito), "page");
    pages.set(tab.id, page);
  } else page._url = tab.url;
  return page;
}
function sync(tabs) {
  const open = new Set();
  for (const tab of tabs) { pageFor(tab); open.add(tab.id); }
  for (const [id, page] of pages) if (!open.has(id) && !page._closed) { page._closed = true; page._emit("close", page); }
  order = tabs.map((tab) => tab.id);
}

const context = guard({
  pages() { return order.map((id) => pages.get(id)); },
  newPage() { return browser.newTab(); },
  cookies(urls) { return call("cookies", { urls: urls === undefined ? [] : Array.isArray(urls) ? urls : [urls] }); },
}, "context");

const browser = guard({
  tabs() { return call("tabs").then(() => order.map((id) => pages.get(id))); },
  newTab(options = {}) { return call("newTab", { url: options.url === undefined ? "about:blank" : String(options.url), incognito: options.incognito === true, container: options.container === undefined ? undefined : String(options.container) }).then((tab) => pageFor(tab)); },
  contexts() { return [context]; },
}, "browser");

sync(initialTabs.tabs);
const current = initialTabs.current === null ? undefined : pages.get(initialTabs.current);
const page = current === undefined ? guard({}, "page (there is no tab open: browser.newTab() opens one)") : current;

globalThis.page = page;
globalThis.browser = browser;
globalThis.context = context;
globalThis.console = console;

return {
  reply(id, ok, text) {
    const one = pending.get(id);
    if (one === undefined) return;
    pending.delete(id);
    const answer = JSON.parse(text);
    if (answer.tabs !== undefined) sync(answer.tabs);
    if (ok) one.resolve(answer.value);
    else one.reject(new Error(answer.message));
  },
  event(text) {
    const event = JSON.parse(text);
    if (event.tabs !== undefined) sync(event.tabs);
    if (event.type === "popup") {
      const opener = pages.get(event.opener);
      const popup = pages.get(event.page);
      if (opener !== undefined && popup !== undefined) opener._emit("popup", popup);
    }
  },
  finish(promise) {
    promise.then(
      (value) => {
        let text;
        try { text = value === undefined ? undefined : JSON.stringify(value); } catch (_) { text = JSON.stringify(String(value)); }
        bridge("done", JSON.stringify({ ok: true, value: text }), 0);
      },
      (error) => {
        const message = error instanceof Error ? String(error.message) : show(error);
        const stack = error instanceof Error && typeof error.stack === "string" ? error.stack : undefined;
        bridge("done", JSON.stringify({ ok: false, message, stack }), 0);
      },
    );
  },
};
})`;

/**
 * The worker's own code: it makes the context, gives it the API, runs the
 * script, and carries messages between the API and DevHub.
 */
export const WORKER_SOURCE = String.raw`"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");
const { source, filename, api, tabs } = workerData;
const context = vm.createContext(Object.create(null), {
  name: "devhub browser script",
  codeGeneration: { strings: true, wasm: false },
});
function bridge(op, text, id) {
  if (typeof op !== "string" || typeof text !== "string" || typeof id !== "number") return undefined;
  if (op === "log") parentPort.postMessage({ t: "log", text });
  else if (op === "done") parentPort.postMessage({ t: "done", text });
  else parentPort.postMessage({ t: "call", id, op, text });
  return undefined;
}
let run;
try {
  run = vm.runInContext(api, context, { filename: "devhub-browser-api.js" })(bridge, JSON.parse(tabs));
} catch (error) {
  parentPort.postMessage({ t: "done", text: JSON.stringify({ ok: false, message: "the API did not start: " + String(error && error.message), stack: String(error && error.stack) }) });
}
parentPort.on("message", (message) => {
  if (message.t === "reply") run.reply(message.id, message.ok, message.text);
  else if (message.t === "event") run.event(message.text);
});
if (run !== undefined) {
  let script;
  try {
    // On one line with the script's first, so its line numbers are the file's.
    script = new vm.Script("(async () => {" + source + "\n})()", { filename });
  } catch (error) {
    parentPort.postMessage({ t: "done", text: JSON.stringify({ ok: false, message: String(error && error.message), stack: String(error && error.stack) }) });
  }
  if (script !== undefined) {
    try {
      run.finish(script.runInContext(context));
    } catch (error) {
      parentPort.postMessage({ t: "done", text: JSON.stringify({ ok: false, message: String(error && error.message), stack: String(error && error.stack) }) });
    }
  }
}
`;
