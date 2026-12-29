/**
 * A `browser run` script's Worker (`docs/browser.md`, "How Agents drive it: a
 * script"): the API the script sees, and the script.
 *
 * The script is one with this Worker: it can reach whatever is here. So here
 * is nothing worth reaching. The Worker is in a sandboxed renderer
 * (`main/sandboxedPage.ts`) with no Node, no network and no permission, and
 * the one thing it can do is say to DevHub what the API says, which DevHub
 * reads as the script's word and answers by the Agent's own rights
 * (`main/browser/script.ts`). Before the script runs, the Worker's global is
 * brought to the language's own (`LANGUAGE_GLOBALS`): no timers, no `fetch`, nothing
 * that is not in the API.
 */

import type { BrowserTabId } from "../model/browserTabId.js";
import { NOT_IN_DEVHUBS_BROWSER } from "../model/browserAnswerWords.js";
import { escapeRegExp } from "../model/regExp.js";
import {
  type LocatorStep,
  type Answer,
  type LocatorAction,
  type LocatorOperations,
  type LocatorTakes,
  type OnPage,
  type PageOperation,
  type PageOperations,
  type PageTakes,
  type RunOperation,
  type RunOperations,
  type RunTakes,
  type TextMatch,
  WAIT_MS,
  wrapped,
  type FromScript,
  type ScriptStart,
  type ScriptTab,
  type ToScript,
  timedOut,
} from "./protocol.js";
import { Refusal } from "../model/refusal.js";
import { LANGUAGE_GLOBALS } from "./language.js";

/** The Worker's global, as this file uses it (no WebWorker types here). */
interface WorkerScope {
  postMessage(message: FromScript): void;
  addEventListener(
    type: "message",
    listener: (event: { readonly data: unknown }) => void,
  ): void;
  addEventListener(
    type: "unhandledrejection",
    listener: (event: {
      readonly reason: unknown;
      preventDefault(): void;
    }) => void,
  ): void;
}
const scope = globalThis as unknown as WorkerScope;
const post = scope.postMessage.bind(scope);

const SUPPORTED_ELSEWHERE = new Set([
  "then",
  "toJSON",
  "constructor",
  "valueOf",
  "toString",
  "inspect",
  "nodeType",
  "asymmetricMatch",
  "$$typeof",
]);
/** `target`, whose members DevHub does not offer say so. */
function guard<T extends object>(target: T, kind: string): T {
  return new Proxy(target, {
    get(object, name, receiver) {
      if (
        typeof name === "symbol" ||
        name in object ||
        SUPPORTED_ELSEWHERE.has(name)
      )
        return Reflect.get(object, name, receiver) as unknown;
      throw new Refusal(
        kind +
          "." +
          name +
          ` は ${NOT_IN_DEVHUBS_BROWSER} (使えるものは docs/browser.md の "How Agents drive it: a script" にある)。`,
      );
    },
    set(object, name, value) {
      return Reflect.set(object, name, value);
    },
  });
}
interface Waiting {
  readonly resolve: (value: unknown) => void;
  readonly reject: (failure: Error) => void;
}
const pending = new Map<number, Waiting>();
let nextId = 0;
const pages = new Map<number, Page>();
let order: BrowserTabId[] = [];
/** Ask DevHub for `op`; its answer comes back as a `reply`. */
function call<Op extends RunOperation>(
  op: Op,
  args: RunTakes<Op>,
): Promise<Answer<RunOperations, Op>>;
function call<Op extends PageOperation>(
  op: Op,
  args: PageTakes<Op> & OnPage,
): Promise<Answer<PageOperations, Op>>;
function call(op: string, args: unknown): Promise<never> {
  return new Promise((resolve, reject) => {
    nextId += 1;
    pending.set(nextId, {
      resolve: resolve as (value: unknown) => void,
      reject,
    });
    post({ kind: "call", id: nextId, op, args: JSON.stringify(args) });
  });
}
function show(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? String(value);
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  )
    return String(value);
  try {
    const text = JSON.stringify(value) as string | undefined;
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}
const out =
  (level: string) =>
  (...values: unknown[]): void =>
    post({
      kind: "log",
      text: (level === "log" ? "" : `[${level}] `) + values.map(show).join(" "),
    });
const scriptConsole = guard(
  {
    log: out("log"),
    info: out("info"),
    warn: out("warn"),
    error: out("error"),
    debug: out("debug"),
  },
  "console",
);

function quote(text: unknown): string {
  return "'" + String(text).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}
function shown(want: unknown): string {
  return want instanceof RegExp ? String(want) : quote(want);
}
function matcher(want: unknown): TextMatch {
  if (want instanceof RegExp) return { source: want.source, flags: want.flags };
  if (typeof want !== "string")
    throw new Refusal(
      "一致させるテキストは string か RegExp で、" +
        typeof want +
        " ではない。",
    );
  return want;
}
function optionsText(options: Options): string {
  const parts: string[] = [];
  for (const key of Object.keys(options))
    parts.push(
      key +
        ": " +
        (options[key] instanceof RegExp
          ? String(options[key])
          : JSON.stringify(options[key])),
    );
  return parts.length === 0 ? "" : ", { " + parts.join(", ") + " }";
}

/** Whatever a script passes as options: read a member at a time. */
type Options = Readonly<Record<string, unknown>>;

/** What `getByRole` takes beside the role. */
const ROLE_OPTIONS = [
  "name",
  "exact",
  "level",
  "checked",
  "disabled",
  "includeHidden",
];

const timeoutOf = (options: Options): number =>
  options.timeout === undefined ? WAIT_MS : Number(options.timeout);

class Locator {
  constructor(
    private readonly _page: Page,
    private readonly _steps: readonly LocatorStep[],
    private readonly _description: string,
  ) {}
  private _then(step: LocatorStep, text: string): Locator {
    return guard(
      new Locator(
        this._page,
        this._steps.concat([step]),
        this._description === "" ? text : this._description + "." + text,
      ),
      "locator",
    );
  }
  locator(selector: unknown) {
    return this._then(
      { kind: "css", selector: String(selector) },
      "locator(" + quote(selector) + ")",
    );
  }
  getByRole(role: unknown, options: Options = {}) {
    for (const key of Object.keys(options))
      if (options[key] !== undefined && !ROLE_OPTIONS.includes(key))
        throw new Refusal(
          `getByRole の ${key} は ${NOT_IN_DEVHUBS_BROWSER}。使えるのは ${ROLE_OPTIONS.join("・")}。`,
        );
    const { name, level, checked, disabled, includeHidden } = options;
    const step: LocatorStep = {
      kind: "role",
      role: String(role),
      exact: options.exact === true,
      ...(name === undefined ? {} : { name: matcher(name) }),
      ...(level === undefined ? {} : { level: Number(level) }),
      ...(checked === undefined ? {} : { checked: checked === true }),
      ...(disabled === undefined ? {} : { disabled: disabled === true }),
      ...(includeHidden === undefined
        ? {}
        : { includeHidden: includeHidden === true }),
    };
    return this._then(
      step,
      "getByRole(" + quote(role) + optionsText(options) + ")",
    );
  }
  getByText(text: unknown, options: Options = {}) {
    return this._then(
      { kind: "text", text: matcher(text), exact: options.exact === true },
      "getByText(" + shown(text) + optionsText(options) + ")",
    );
  }
  getByLabel(text: unknown, options: Options = {}) {
    return this._then(
      { kind: "label", text: matcher(text), exact: options.exact === true },
      "getByLabel(" + shown(text) + optionsText(options) + ")",
    );
  }
  nth(index: unknown) {
    return this._then(
      { kind: "nth", index: Number(index) },
      "nth(" + String(index) + ")",
    );
  }
  first() {
    return this._then({ kind: "nth", index: 0 }, "first()");
  }
  last() {
    return this._then({ kind: "nth", index: -1 }, "last()");
  }
  private _do<Action extends LocatorAction>(
    action: Action,
    args: LocatorTakes<Action>,
  ): Promise<Answer<LocatorOperations, Action>> {
    return this._page._call("locator", {
      action,
      steps: this._steps,
      description: this._description,
      args: args as object,
    }) as Promise<Answer<LocatorOperations, Action>>;
  }
  count() {
    return this._do("count", {});
  }
  click(options: Options = {}) {
    return this._do("click", {
      button: options.button,
      clickCount: options.clickCount,
      modifiers: options.modifiers,
    }).then(() => undefined);
  }
  dblclick(options: Options = {}) {
    return this._do("click", {
      button: options.button,
      clickCount: 2,
      modifiers: options.modifiers,
    }).then(() => undefined);
  }
  hover() {
    return this._do("hover", {}).then(() => undefined);
  }
  fill(value: unknown) {
    return this._do("fill", { value: String(value) }).then(() => undefined);
  }
  clear() {
    return this._do("fill", { value: "" }).then(() => undefined);
  }
  press(key: unknown) {
    return this._do("press", { key: String(key) }).then(() => undefined);
  }
  type(text: unknown) {
    return this._do("type", { text: String(text) }).then(() => undefined);
  }
  pressSequentially(text: unknown) {
    return this._do("type", { text: String(text) }).then(() => undefined);
  }
  check() {
    return this._do("check", { checked: true }).then(() => undefined);
  }
  uncheck() {
    return this._do("check", { checked: false }).then(() => undefined);
  }
  setChecked(checked: unknown) {
    return this._do("check", { checked: checked === true }).then(
      () => undefined,
    );
  }
  selectOption(values: unknown) {
    const list = (Array.isArray(values) ? (values as unknown[]) : [values]).map(
      (one) => (typeof one === "string" ? { value: one } : one),
    );
    return this._do("selectOption", { values: list });
  }
  textContent() {
    return this._do("textContent", {});
  }
  innerText() {
    return this._do("innerText", {});
  }
  inputValue() {
    return this._do("inputValue", {});
  }
  getAttribute(name: unknown) {
    return this._do("getAttribute", { name: String(name) });
  }
  isVisible() {
    return this._do("isVisible", {});
  }
  isChecked() {
    return this._do("isChecked", {});
  }
  waitFor(options: Options = {}) {
    return this._do("waitFor", {
      state: options.state === undefined ? "visible" : options.state,
      timeout: timeoutOf(options),
    }).then(() => undefined);
  }
  page() {
    return this._page;
  }
  toString() {
    return this._description;
  }
}

type Listener = (value: Page) => unknown;

/** The events of a page a script may listen to. */
const PAGE_EVENTS: readonly string[] = ["popup", "close"];

function refuseUnknownEvent(call: string, event: string): void {
  if (!PAGE_EVENTS.includes(event))
    throw new Refusal(
      "page." +
        call +
        "(" +
        quote(event) +
        `) は ${NOT_IN_DEVHUBS_BROWSER}。使えるのは ` +
        PAGE_EVENTS.map((one) => "'" + one + "'").join(" と ") +
        "。",
    );
}

class Page {
  _closed = false;
  private _listeners: {
    readonly event: string;
    readonly listener: Listener;
  }[] = [];
  private _waiters: {
    readonly event: string;
    readonly resolve: (value: Page) => void;
  }[] = [];
  constructor(
    private readonly _id: BrowserTabId,
    public _url: string,
    readonly _incognito: boolean,
  ) {}
  _call<Op extends PageOperation>(
    op: Op,
    args: PageTakes<Op>,
  ): Promise<Answer<PageOperations, Op>> {
    return call<Op>(op, {
      ...(args as PageTakes<Op> & object),
      page: this._id,
    });
  }
  private _root(step: LocatorStep, text: string) {
    return guard(new Locator(this, [step], text), "locator");
  }
  url() {
    return this._url;
  }
  isClosed() {
    return this._closed;
  }
  context() {
    return scriptContext;
  }
  locator(selector: unknown) {
    return this._root(
      { kind: "css", selector: String(selector) },
      "locator(" + quote(selector) + ")",
    );
  }
  getByRole(role: unknown, options: Options = {}) {
    return guard(new Locator(this, [], ""), "locator").getByRole(role, options);
  }
  getByText(text: unknown, options: Options = {}) {
    return guard(new Locator(this, [], ""), "locator").getByText(text, options);
  }
  getByLabel(text: unknown, options: Options = {}) {
    return guard(new Locator(this, [], ""), "locator").getByLabel(
      text,
      options,
    );
  }
  goto(url: unknown, options: Options = {}) {
    return this._call("goto", {
      url: String(url),
      waitUntil: options.waitUntil === undefined ? "load" : options.waitUntil,
      timeout: timeoutOf(options),
    }).then(() => null);
  }
  reload(options: Options = {}) {
    return this._call("reload", {
      waitUntil: options.waitUntil === undefined ? "load" : options.waitUntil,
      timeout: timeoutOf(options),
    }).then(() => null);
  }
  title() {
    return this._call("title", {});
  }
  content() {
    return this._call("content", {});
  }
  ariaSnapshot() {
    return this._call("ariaSnapshot", {});
  }
  evaluate(fn: unknown, arg?: unknown) {
    const isFunction = typeof fn === "function";
    if (!isFunction && typeof fn !== "string")
      throw new Refusal("page.evaluate は関数か式のテキストを取る。");
    return this._call("evaluate", {
      expression: isFunction ? (fn as () => unknown).toString() : String(fn),
      isFunction,
      arg: arg === undefined ? null : arg,
      hasArg: arg !== undefined,
    });
  }
  fillLogin(options: Options = {}) {
    if ((options as unknown) === null || typeof options !== "object")
      throw new Refusal(
        "page.fillLogin は { user, otp } を取る (どちらも省ける)。",
      );
    if (options.user !== undefined && typeof options.user !== "string")
      throw new Refusal(
        "page.fillLogin の user はユーザー ID の文字列 (browser logins で見られる)。",
      );
    return this._call("fillLogin", {
      user: options.user,
      otp: options.otp === true,
    });
  }
  screenshot(options: Options = {}) {
    return this._call("screenshot", {
      path: options.path,
      fullPage: options.fullPage === true,
      type: options.type === "jpeg" ? "jpeg" : "png",
    });
  }
  waitForTimeout(ms: unknown) {
    return call("sleep", { ms: Number(ms) }).then(() => undefined);
  }
  waitForLoadState(state: unknown = "load", options: Options = {}) {
    return this._call("loadState", { state, timeout: timeoutOf(options) }).then(
      () => undefined,
    );
  }
  async waitForURL(url: unknown, options: Options = {}): Promise<void> {
    let test: (one: string) => boolean;
    if (url instanceof RegExp)
      test = (one) => {
        url.lastIndex = 0;
        return url.test(one);
      };
    else if (typeof url === "string")
      test = (one) => one === url || globMatch(url, one);
    else
      throw new Refusal(
        "DevHub のブラウザの page.waitForURL は string (glob: * と **) か RegExp を取る。",
      );
    const timeout = timeoutOf(options);
    const deadline = Date.now() + timeout;
    for (;;) {
      const now = await this._call("url", {});
      if (test(now)) return;
      if (Date.now() >= deadline)
        throw new Refusal(
          timedOut(
            "page.waitForURL",
            timeout,
            ` waiting for ${String(url)} (the page is at ${now})`,
          ),
        );
      await call("sleep", { ms: 100 });
    }
  }
  on(event: string, listener: Listener): Page {
    refuseUnknownEvent("on", event);
    this._listeners.push({ event, listener });
    return this;
  }
  once(event: string, listener: Listener): Page {
    const wrapped: Listener = (value) => {
      this.off(event, wrapped);
      return listener(value);
    };
    return this.on(event, wrapped);
  }
  off(event: string, listener: Listener): Page {
    this._listeners = this._listeners.filter(
      (one) => !(one.event === event && one.listener === listener),
    );
    return this;
  }
  waitForEvent(event: string, options: Options = {}): Promise<Page> {
    refuseUnknownEvent("waitForEvent", event);
    const timeout = typeof options === "object" ? timeoutOf(options) : WAIT_MS;
    return new Promise((resolve, reject) => {
      const waiter = { event, resolve };
      this._waiters.push(waiter);
      void call("sleep", { ms: timeout }).then(() => {
        if (!this._waiters.includes(waiter)) return;
        this._waiters = this._waiters.filter((one) => one !== waiter);
        reject(
          new Refusal(
            timedOut(
              "page.waitForEvent",
              timeout,
              ` while waiting for event ${quote(event)}`,
            ),
          ),
        );
      });
    });
  }
  _emit(event: string, value: Page): void {
    const waiters = this._waiters.filter((one) => one.event === event);
    this._waiters = this._waiters.filter((one) => one.event !== event);
    for (const waiter of waiters) waiter.resolve(value);
    for (const one of this._listeners.slice())
      if (one.event === event) {
        try {
          const result = one.listener(value);
          if (result instanceof Promise)
            result.catch((error: unknown) => scriptConsole.error(error));
        } catch (error) {
          scriptConsole.error(error);
        }
      }
  }
  bringToFront() {
    return this._call("bringToFront", {}).then(() => undefined);
  }
  close() {
    return this._call("close", {}).then(() => undefined);
  }
}

function globMatch(glob: string, url: string): boolean {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === "*" && glob[i + 1] === "*") {
      pattern += ".*";
      i++;
    } else if (c === "*") pattern += "[^/]*";
    else if (c === "?") pattern += "\\?";
    else pattern += escapeRegExp(c);
  }
  return new RegExp("^" + pattern + "$").test(url);
}

function pageFor(tab: ScriptTab): Page {
  let page = pages.get(tab.id);
  if (page === undefined) {
    page = guard(new Page(tab.id, tab.url, tab.incognito), "page");
    pages.set(tab.id, page);
  } else page._url = tab.url;
  return page;
}
/** The tabs as they are now: new ones get a page, gone ones close theirs. */
function sync(tabs: readonly ScriptTab[]): void {
  const open = new Set<number>();
  for (const tab of tabs) {
    pageFor(tab);
    open.add(tab.id);
  }
  for (const [id, page] of pages)
    if (!open.has(id) && !page._closed) {
      page._closed = true;
      page._emit("close", page);
    }
  order = tabs.map((tab) => tab.id);
}

const pagesInOrder = (): Page[] => order.flatMap((id) => pages.get(id) ?? []);

const scriptContext = guard(
  {
    pages: pagesInOrder,
    newPage() {
      return scriptBrowser.newTab();
    },
    cookies(urls?: unknown) {
      return call("cookies", {
        urls: urls === undefined ? [] : Array.isArray(urls) ? urls : [urls],
      });
    },
  },
  "context",
);

const scriptBrowser = guard(
  {
    tabs() {
      return call("tabs", {}).then(pagesInOrder);
    },
    newTab(options: Options = {}) {
      return call("newTab", {
        url: options.url === undefined ? "about:blank" : String(options.url),
        incognito: options.incognito === true,
        container:
          options.container === undefined
            ? undefined
            : String(options.container),
      }).then((tab) => pageFor(tab));
    },
    contexts() {
      return [scriptContext];
    },
  },
  "browser",
);

/** What the script fails with: its message, and its stack with the file's name. */
function failed(error: unknown, filename: string): FromScript {
  const stack =
    error instanceof Error && typeof error.stack === "string"
      ? error.stack.replaceAll(encodeURI(filename), () => filename)
      : undefined;
  return {
    kind: "done",
    ok: false,
    message: error instanceof Error ? String(error.message) : show(error),
    ...(stack === undefined ? {} : { stack }),
  };
}

function returned(value: unknown): FromScript {
  let text: string | undefined;
  try {
    text =
      value === undefined
        ? undefined
        : (JSON.stringify(value) as string | undefined);
  } catch {
    text = JSON.stringify(String(value));
  }
  return {
    kind: "done",
    ok: true,
    ...(text === undefined ? {} : { value: text }),
  };
}

function start({ source, filename, tabs, current }: ScriptStart): void {
  sync(tabs);
  const page =
    (current === null ? undefined : pages.get(current)) ??
    guard({}, "page (there is no tab open: browser.newTab() opens one)");
  // A promise of the script's that nobody waits for fails the run.
  scope.addEventListener("unhandledrejection", (event) => {
    event.preventDefault();
    post(failed(event.reason, filename));
  });
  const languageOnly = new Set<PropertyKey>(LANGUAGE_GLOBALS);
  for (
    let at: object | null = globalThis;
    at !== null && at !== Object.prototype;
    at = Object.getPrototypeOf(at) as object | null
  )
    for (const name of Reflect.ownKeys(at))
      if (!languageOnly.has(name)) Reflect.deleteProperty(at, name);
  Object.assign(globalThis, {
    page,
    browser: scriptBrowser,
    context: scriptContext,
    console: scriptConsole,
  });
  let run: Promise<unknown>;
  try {
    // Evaluated in the global scope: the script has the API by its globals.
    run = (0, eval)(
      `${wrapped(source)}\n//# sourceURL=${encodeURI(filename)}`,
    ) as Promise<unknown>;
  } catch (error) {
    post(failed(error, filename));
    return;
  }
  run.then(
    (value) => post(returned(value)),
    (error: unknown) => post(failed(error, filename)),
  );
}

function hear(message: ToScript): void {
  sync(message.tabs);
  if (message.kind === "popup") {
    const popup = pages.get(message.page);
    if (popup !== undefined) pages.get(message.opener)?._emit("popup", popup);
    return;
  }
  const one = pending.get(message.id);
  if (one === undefined) return;
  pending.delete(message.id);
  if (message.ok) one.resolve(message.value);
  else one.reject(new Refusal(message.message));
}

let started = false;
scope.addEventListener("message", ({ data }) => {
  if (started) hear(data as ToScript);
  else {
    started = true;
    start(data as ScriptStart);
  }
});
