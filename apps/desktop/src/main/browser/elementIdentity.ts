/**
 * How DevHub names an element of a page the person commented on
 * (`docs/browser.md`, "Comments on a page"), and finds it again.
 *
 * Both are function sources, run by the debugger in an isolated world of
 * DevHub's own (`DEVHUB_WORLD`, `Page.createIsolatedWorld`): the page's DOM is
 * shared with that world, its JavaScript is not, so the page sees no global,
 * no node and no listener of DevHub's, and nothing it defines (an overridden
 * `querySelectorAll`) reaches these. Plain JavaScript with no outside name,
 * because a source is all that crosses; a test runs the same text in jsdom.
 */

/** DevHub's isolated world in a tab's page: neither the page's nor an Agent's (`worlds.ts`). */
export const DEVHUB_WORLD = "DevHub Comments";

/** An element, as `IDENTIFY_SOURCE` names it. */
export interface ElementIdentity {
	/** A CSS selector that matched this element alone when it was picked. */
	readonly selector: string;
	/** Its XPath from the document's root, indexed where siblings share the tag. */
	readonly xpath: string;
	/** `button`, `div`, … */
	readonly tag: string;
	/** What it says (or its label), whitespace folded, at most 200 characters. */
	readonly text: string;
	/** Its box in the viewport, in CSS pixels. */
	readonly box: {
		readonly x: number;
		readonly y: number;
		readonly width: number;
		readonly height: number;
	};
	/** How far the page was scrolled: the box plus this is its place in the document. */
	readonly scroll: { readonly x: number; readonly y: number };
}

/**
 * `function () { … }` called on the element (`Runtime.callFunctionOn`):
 * its `ElementIdentity`.
 *
 * The selector prefers what a person or a test gave the element to be found
 * by — a test id (`data-testid`, `data-test`, `data-test-id`, `data-cy`), its
 * `id`, an `aria-label`, a form field's `name` — when it matches this element
 * alone; else the path of child steps (`tag:nth-of-type(n)` where siblings
 * share the tag) from the nearest ancestor that has one, or from `body`:
 * anchored, so that it does not match elsewhere once the page changes a
 * little. Every attribute is checked against the whole document.
 * A field's value is never read: it may be a secret.
 */
export const IDENTIFY_SOURCE = `function () {
  var el = this;
  var doc = el.ownerDocument;
  var esc = function (v) {
    if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(v);
    return String(v).replace(/[^a-zA-Z0-9_-]/g, function (c) { return "\\\\" + c; });
  };
  var quote = function (v) { return '"' + String(v).replace(/["\\\\]/g, "\\\\$&") + '"'; };
  var unique = function (sel, node) {
    try {
      var all = doc.querySelectorAll(sel);
      return all.length === 1 && all[0] === node;
    } catch (e) { return false; }
  };
  var ATTRS = ["data-testid", "data-test", "data-test-id", "data-cy"];
  var named = function (node) {
    var tag = node.localName;
    for (var i = 0; i < ATTRS.length; i++) {
      var v = node.getAttribute(ATTRS[i]);
      if (v) { var s = "[" + ATTRS[i] + "=" + quote(v) + "]"; if (unique(s, node)) return s; }
    }
    if (node.id) { var byId = "#" + esc(node.id); if (unique(byId, node)) return byId; }
    var label = node.getAttribute("aria-label");
    if (label) { var byLabel = tag + "[aria-label=" + quote(label) + "]"; if (unique(byLabel, node)) return byLabel; }
    var name = node.getAttribute("name");
    if (name) { var byName = tag + "[name=" + quote(name) + "]"; if (unique(byName, node)) return byName; }
    return undefined;
  };
  var step = function (node) {
    var tag = node.localName;
    var parent = node.parentElement;
    if (!parent) return tag;
    var same = 0, index = 0;
    for (var c = parent.firstElementChild; c; c = c.nextElementSibling) {
      if (c.localName === tag) { same++; if (c === node) index = same; }
    }
    return same > 1 ? tag + ":nth-of-type(" + index + ")" : tag;
  };
  var selector = named(el);
  if (!selector) {
    var path = [];
    var node = el;
    while (node && node.nodeType === 1) {
      if (node !== el) {
        var anchor = named(node);
        if (anchor) { path.unshift(anchor); break; }
      }
      if (node.localName === "body" || node.localName === "html" || !node.parentElement) {
        path.unshift(node.localName);
        break;
      }
      path.unshift(step(node));
      node = node.parentElement;
    }
    selector = path.join(" > ");
  }
  var parts = [];
  for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
    var ln = n.localName;
    var nameTest = n.namespaceURI === "http://www.w3.org/1999/xhtml" ? ln : "*[local-name()='" + ln + "']";
    var total = 0, at = 0;
    if (n.parentElement) {
      for (var s = n.parentElement.firstElementChild; s; s = s.nextElementSibling) {
        if (s.localName === ln) { total++; if (s === n) at = total; }
      }
    }
    parts.unshift(total > 1 ? nameTest + "[" + at + "]" : nameTest);
  }
  var raw = (typeof el.innerText === "string" ? el.innerText : el.textContent) || "";
  var text = raw.replace(/\\s+/g, " ").trim();
  if (!text) text = (el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("title") || "").trim();
  var r = el.getBoundingClientRect();
  var view = doc.defaultView;
  return {
    selector: selector,
    xpath: "/" + parts.join("/"),
    tag: el.localName,
    text: text.slice(0, 200),
    box: { x: r.x, y: r.y, width: r.width, height: r.height },
    scroll: { x: view ? view.scrollX : 0, y: view ? view.scrollY : 0 }
  };
}`;

/** Where `LOCATE_SOURCE` found an element: its box in the viewport, CSS pixels. */
export type Located = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
} | null;

/**
 * `function (wanted) { … }`, `wanted` a list of `[selector, xpath]`: each
 * element's box in the viewport now, or `null` when neither finds it (the
 * page changed). The selector first; the XPath when the selector finds
 * nothing.
 */
export const LOCATE_SOURCE = `function (wanted) {
  var doc = document;
  return wanted.map(function (pair) {
    var el = null;
    try { el = doc.querySelector(pair[0]); } catch (e) { el = null; }
    if (!el && pair[1]) {
      try { el = doc.evaluate(pair[1], doc, null, 9, null).singleNodeValue; } catch (e) { el = null; }
    }
    if (!el || el.nodeType !== 1) return null;
    var r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}`;
