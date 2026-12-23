/*
 * The book's script: the appearance toggle, the contents, the icons, and
 * the one description of the window every composition page draws from.
 * No build step and nothing fetched: it runs from disk.
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------- theme */
  const root = document.documentElement;
  const asked = new URLSearchParams(location.search).get("theme");
  let stored = null;
  try {
    stored = localStorage.getItem("dh-book-theme");
  } catch {
    /* a file: page may have no storage */
  }
  const initial = asked || stored;
  if (initial === "light" || initial === "dark") root.dataset.theme = initial;

  function setTheme(next) {
    if (next === "auto") delete root.dataset.theme;
    else root.dataset.theme = next;
    try {
      if (next === "auto") localStorage.removeItem("dh-book-theme");
      else localStorage.setItem("dh-book-theme", next);
    } catch {
      /* as above */
    }
    for (const button of document.querySelectorAll("[data-set-theme]"))
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.setTheme === (root.dataset.theme || "auto")),
      );
  }

  /* ------------------------------------------------------------- icons
     Line drawings on a 16px grid in currentcolor, standing in for the
     codicons and DevHub's own marks the app ships. */
  const P = {
    sidebar:
      '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M6 3v10"/>',
    back: '<path d="M9.5 3.5 5 8l4.5 4.5"/>',
    forward: '<path d="M6.5 3.5 11 8l-4.5 4.5"/>',
    down: '<path d="M4 6l4 4 4-4"/>',
    right: '<path d="M6 4l4 4-4 4"/>',
    bell: '<path d="M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3z"/><path d="M6.8 14h2.4"/>',
    awake:
      '<path d="M3 6h8v3.5A3.5 3.5 0 0 1 7.5 13h-1A3.5 3.5 0 0 1 3 9.5z"/><path d="M11 7h1.2a1.6 1.6 0 0 1 0 3.2H11M5.5 2v1.6M8.5 2v1.6"/>',
    terminal: '<path d="M3 4.5 6.5 8 3 11.5M8 12h5"/>',
    folder:
      '<path d="M2 5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6.5V11a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11z"/>',
    file: '<path d="M4 2.5h5L12 5.5v8H4z"/><path d="M9 2.5v3h3"/>',
    globe:
      '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c-2 1.6-2 9.4 0 11M8 2.5c2 1.6 2 9.4 0 11"/>',
    agent:
      '<path d="M8 2.5l1.4 3.6L13 7.5 9.4 8.9 8 12.5 6.6 8.9 3 7.5l3.6-1.4z"/><path d="M12.5 11.5v2M11.5 12.5h2"/>',
    code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    search: '<circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/>',
    pull: '<circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="12" r="1.5"/><path d="M4.5 5.5v5M11.5 10.5V7a2 2 0 0 0-2-2H8M9.5 3.5 8 5l1.5 1.5"/>',
    issue:
      '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none"/>',
    orchestrator:
      '<circle cx="8" cy="3.5" r="1.5"/><circle cx="3.5" cy="12" r="1.5"/><circle cx="12.5" cy="12" r="1.5"/><path d="M8 5v3.5M8 8.5l-3.4 2.3M8 8.5l3.4 2.3"/>',
    zoom: '<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>',
    error: '<circle cx="8" cy="8" r="5.5"/><path d="M6 6l4 4M10 6l-4 4"/>',
    warning: '<path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3M8 11.2v.2"/>',
    info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.5V11M8 5v.2"/>',
    check: '<path d="M3.5 8.5l3 3 6-7"/>',
    branch:
      '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.5-7 1.5-7 4"/>',
    reload: '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3"/>',
    lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
    more: '<circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none"/>',
    gear: '<circle cx="8" cy="8" r="2"/><path d="M8 2v2M8 12v2M2 8h2M12 8h2M3.8 3.8l1.4 1.4M10.8 10.8l1.4 1.4M3.8 12.2l1.4-1.4M10.8 5.2l1.4-1.4"/>',
    pin: '<path d="M6 2.5h4l-.4 4 2 2.2v.8H4.4v-.8l2-2.2z"/><path d="M8 9.5v4"/>',
    send: '<path d="M8 13V3M4 7l4-4 4 4"/>',
    group:
      '<circle cx="6" cy="6" r="2.2"/><path d="M2 13c0-2.2 1.8-3.6 4-3.6s4 1.4 4 3.6M10.5 4a2.2 2.2 0 0 1 0 4.2M11.5 9.6c1.5.4 2.5 1.6 2.5 3.4"/>',
    fn: '<path d="M8 2.5 13 5.2v5.6L8 13.5 3 10.8V5.2z"/><path d="M3 5.2 8 8l5-2.8M8 8v5.5"/>',
    key: '<rect x="2" y="4" width="12" height="8" rx="1.5"/><path d="M5 7h.2M8 7h.2M11 7h.2M5 9.5h6"/>',
    layers:
      '<path d="M8 2.5 14 5.5 8 8.5 2 5.5z"/><path d="M2.5 8.5 8 11.3l5.5-2.8M2.5 11 8 13.8 13.5 11"/>',
    shared:
      '<rect x="2.5" y="2.5" width="8" height="8" rx="1.5"/><path d="M5.5 13.5H12a1.5 1.5 0 0 0 1.5-1.5V5.5"/>',
    grip: '<g fill="currentColor" stroke="none"><circle cx="6" cy="4" r="1"/><circle cx="10" cy="4" r="1"/><circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/><circle cx="6" cy="12" r="1"/><circle cx="10" cy="12" r="1"/></g>',
    pop: '<path d="M8 2.5v7M5 7l3 3 3-3M3.5 13h9"/>',
    detach:
      '<rect x="2.5" y="3" width="6" height="10" rx="1.5"/><path d="M10 8h4M12 6l2 2-2 2"/>',
    secret:
      '<path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><path d="M3 13 13 3"/>',
    picture:
      '<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><circle cx="6" cy="6.5" r="1"/><path d="M3 11.5l3.2-3 2.3 2 1.8-1.5 2.7 2.5"/>',
    link: '<path d="M6.5 9.5 9.5 6.5M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1"/>',
    history:
      '<path d="M2.8 8a5.2 5.2 0 1 0 1.6-3.7M2.5 2.8v2.6h2.6M8 5v3.2l2 1.3"/>',
    broadcast:
      '<circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/><path d="M5.4 10.6a3.7 3.7 0 0 1 0-5.2M10.6 5.4a3.7 3.7 0 0 1 0 5.2M3.4 12.6a6.5 6.5 0 0 1 0-9.2M12.6 3.4a6.5 6.5 0 0 1 0 9.2"/>',
    eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  };

  function icon(name) {
    return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ""}</svg>`;
  }

  function paintIcons(scope) {
    for (const node of scope.querySelectorAll("i[data-i]"))
      node.outerHTML = icon(node.dataset.i);
  }

  /* ---------------------------------------------------------- contents */
  const PAGES = [
    ["Start", [["index.html", "Contents"]]],
    [
      "Foundations",
      [
        ["surfaces.html", "Surfaces and separation"],
        ["space.html", "Space, grid and heights"],
        ["type-colour.html", "Type, colour and states"],
        ["content.html", "Content"],
      ],
    ],
    [
      "Components",
      [
        ["tabs.html", "Tab strip and tab"],
        ["sidebar.html", "Sidebar and rows"],
        ["panes.html", "Panes, gaps, handle"],
        ["bars.html", "Title bar"],
        ["statusbar.html", "Status bar"],
        ["pickers.html", "Picker, command line, completion"],
        ["notices.html", "Notices and dialogs"],
        ["controls.html", "Controls, menus, tooltips"],
        ["residents.html", "Terminal, Editor, Agent, browser"],
        ["settings.html", "Settings and the phone"],
      ],
    ],
    [
      "Compositions",
      [
        ["window-tabs.html", "One pane"],
        ["window-splits.html", "Splits, three deep"],
        ["window-zoomed.html", "A zoomed pane"],
        ["motion.html", "Motion, played"],
        ["window-browser.html", "A browser page"],
        ["window-picker.html", "A picker over the window"],
        ["window-notice.html", "A notice and a question"],
        ["window-narrow.html", "A narrow window"],
        ["window-locked.html", "A locked tab"],
      ],
    ],
  ];

  function chrome() {
    const here = location.pathname.split("/").pop() || "index.html";
    const full = document.body.hasAttribute("data-full");
    const nav = document.createElement("nav");
    nav.className = full ? "book-top" : "book-nav";
    nav.innerHTML =
      `<a class="book-brand" href="index.html">DevHub <span>design book</span></a>` +
      (full ? PAGES.slice(3) : PAGES)
        .map(
          ([group, pages]) =>
            `<h2>${group}</h2>` +
            pages
              .map(
                ([file, name]) =>
                  `<a href="${file}"${file === here ? ' aria-current="page"' : ""}>${name}</a>`,
              )
              .join(""),
        )
        .join("") +
      `<div class="book-theme" role="group" aria-label="Appearance">` +
      ["auto", "light", "dark"]
        .map(
          (one) =>
            `<button type="button" data-set-theme="${one}">${one[0].toUpperCase()}${one.slice(1)}</button>`,
        )
        .join("") +
      `</div>`;
    document.body.prepend(nav);
    for (const button of nav.querySelectorAll("[data-set-theme]"))
      button.addEventListener("click", () => setTheme(button.dataset.setTheme));
    setTheme(root.dataset.theme || "auto");
  }

  /* ------------------------------------------------- the window, once
     Every composition is this one description with different arguments,
     so the book cannot draw the same part two ways. */
  const esc = (text) =>
    String(text).replace(
      /[&<>]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c],
    );

  function iconButton(name, attrs = "") {
    return `<button class="dh-hit dh-iconbtn" ${attrs}>${icon(name)}</button>`;
  }

  function row(o) {
    const state = o.state ? ` data-state="${o.state}"` : "";
    const lines = o.detail ? ' data-lines="2"' : "";
    const level = o.level ? ` data-level="${o.level}"` : "";
    const unread = o.unread ? " data-unread" : "";
    // An Agent's row in the Sidebar leads with its status mark (`mark`).
    const glyph = o.mark
      ? `<span class="dh-row-glyph">${o.mark}</span>`
      : o.glyph === undefined
        ? ""
        : `<span class="dh-row-glyph"${o.tone ? ` style="color:var(--${o.tone})"` : ""}>${o.glyph === "spinner" ? '<span class="dh-spinner"></span>' : icon(o.glyph)}</span>`;
    const detail = o.detail
      ? `<span class="dh-row-detail">${o.detail}</span>`
      : o.beside
        ? `<span class="dh-row-beside">${o.beside}</span>`
        : "";
    const accessory = o.accessory
      ? `<span class="dh-row-accessory">${o.accessory}</span>`
      : "";
    const actions = o.actions
      ? `<span class="dh-row-actions">${o.actions
          .map(
            (name) =>
              `<span class="dh-hit dh-iconbtn" data-size="small">${icon(name)}</span>`,
          )
          .join("")}</span>`
      : "";
    return `<div class="dh-hit dh-row ${o.cls || ""}"${state}${lines}${level}${unread}>${glyph}<span class="dh-row-text"><span class="dh-row-label">${o.label}</span>${detail}</span>${accessory}${actions}</div>`;
  }

  const spinner = '<span class="dh-spinner"></span>';
  /** The status vocabulary: one mark per state, each a shape of its own
   *  in the state's colour, so no state is told by colour alone. */
  const STATUS_MARK = {
    waiting: '<circle cx="6" cy="6" r="4" fill="currentColor" stroke="none"/>',
    unread: '<circle cx="6" cy="6" r="2.5" fill="currentColor" stroke="none"/>',
    idle: '<circle cx="6" cy="6" r="3.75"/>',
    done: '<path d="M2.5 6.5 5 9l4.5-5.5"/>',
    error: '<path d="M3 3l6 6M9 3l-6 6"/>',
    held: '<path d="M4.25 3v6M7.75 3v6"/>',
    unloaded: '<circle cx="6" cy="6" r="3.75" stroke-dasharray="2 1.93"/>',
    neglected: '<path d="M6 2.2l4.3 7.6H1.7z"/>',
    gate: '<path d="M6 1.8 10.2 6 6 10.2 1.8 6z"/>',
  };
  const status = (is) =>
    is === "working"
      ? spinner
      : `<span class="dh-status" data-is="${is}"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${STATUS_MARK[is]}</svg></span>`;
  /** A state said in full: its mark and its word. */
  const state = (is, word) =>
    `<span class="dh-state" data-is="${is}">${status(is)}<span>${word}</span></span>`;
  /** A flag: a fact beside a state (queued), never a state. */
  const flag = (word, tone) =>
    `<span class="dh-flag"${tone ? ` data-tone="${tone}"` : ""}>${word}</span>`;
  /** A place chip: a place inside DevHub named by its kind's glyph and its
   *  current name, pressed to go there (a Workspace, an Agent with its
   *  status mark, a file, a task). The app's `DevhubLink` chip. */
  const placeChip = (glyph, name, is, small) =>
    `<a class="dh-hit dh-place"${small ? ' data-size="small"' : ""}>${icon(glyph)}${is ? status(is) : ""}<span>${name}</span></a>`;
  /** An Issue or a pull request named in passing: its state's glyph in the
   *  state's colour, its number, its title. The app's item row
   *  (`ItemRow.tsx`), set in a line. `state`: open, done, closed, quiet. */
  const itemLink = (kind, state, number, title) =>
    `<a class="dh-hit dh-item" data-state="${state}">${icon(kind)}<span class="dh-item-ref">#${number}</span><span class="dh-item-title">${title}</span></a>`;
  const kbd = (...keys) =>
    keys.map((k) => `<kbd class="dh-kbd">${k}</kbd>`).join("");

  function sidebar(o = {}) {
    const sel = o.selected || "devhub";
    const st = (id) => (id === sel ? (o.keys ? "current" : "selected") : "");
    return (
      `<aside class="dh-sidebar"><div class="dh-sidebar-scroll"><div class="dh-sidebar-orchestrator">` +
      row({ glyph: "orchestrator", label: "Orchestrator", state: st("orch") }) +
      // The Orchestrator's work: the Workspaces it manages, their Agents
      // under them, in one column under its row.
      (o.lanes
        ? row({
            level: 1,
            glyph: "folder",
            label: "devhub-strip",
            beside: "strip-rewrite",
          }) +
          row({
            level: 2,
            mark: spinner,
            label: "strip-rewrite",
          }) +
          row({
            level: 1,
            glyph: "folder",
            label: "devhub-borders",
            beside: "border-audit",
          }) +
          row({
            level: 2,
            mark: status("waiting"),
            label: "border-audit",
            unread: true,
          })
        : "") +
      `</div>` +
      row({ glyph: "terminal", label: "Scratch", state: st("scratch") }) +
      `<div class="dh-section"><span>Workspaces</span><span class="dh-hit dh-iconbtn" data-size="small">${icon("issue")}</span><span class="dh-hit dh-iconbtn" data-size="small">${icon("plus")}</span></div>` +
      row({
        glyph: "folder",
        label: "devhub",
        beside: "design-spec",
        state: st("devhub"),
        accessory: '<span class="dh-badge">3</span>',
      }) +
      row({
        level: 1,
        mark: spinner,
        label: "Rewrite the tab strip",
      }) +
      row({
        level: 1,
        mark: status("waiting"),
        label: "Audit borders in shell.css",
        unread: true,
      }) +
      row({
        level: 1,
        mark: status("idle"),
        label: "Fix flaky pty test",
      }) +
      row({
        glyph: "folder",
        label: "dotfiles",
        beside: "main",
        state: st("dotfiles"),
      }) +
      row({
        glyph: "globe",
        label: "api-gateway",
        beside: "build-01 · release/2.4",
        state: st("api"),
        accessory: status("error"),
      }) +
      // Usage against each CLI's limit, at the Sidebar's foot.
      `</div><div class="dh-usage">` +
      [
        ["Claude", 62],
        ["Codex", 18],
      ]
        .map(
          ([name, used]) =>
            `<span>${name}</span><span class="dh-usage-track"><span style="width:${used}%"></span></span><span class="dh-usage-value">${used}%</span>`,
        )
        .join("") +
      `</div>` +
      `</aside>`
    );
  }

  function titlebar(o = {}) {
    return (
      `<header class="dh-titlebar"><span class="dh-lights"><i></i><i></i><i></i></span>` +
      iconButton("sidebar") +
      iconButton("back") +
      iconButton("forward", 'data-state="disabled"') +
      `<span class="dh-title">${o.title || "devhub — DevHub"}</span>` +
      `<button class="dh-hit dh-iconbtn" data-on>${icon("bell")}2</button>` +
      (o.narrow
        ? iconButton("awake")
        : `<button class="dh-hit dh-iconbtn" data-word>${icon("awake")}Awake off</button>`) +
      `</header>`
    );
  }

  function tab(o) {
    const lead = o.busy ? spinner : icon(o.icon || "terminal");
    const mark = o.locked
      ? `<span class="dh-tab-lock"${o.refused ? " data-refused" : ""}>${icon("lock")}</span>`
      : o.modified
        ? `<span class="dh-hit dh-iconbtn" data-size="small"><span class="dh-dot"></span></span>`
        : `<span class="dh-hit dh-iconbtn" data-size="small">${icon("close")}</span>`;
    return `<div class="dh-hit dh-tab" role="tab" aria-selected="${Boolean(o.current)}"${o.modified ? " data-modified" : ""}${o.state ? ` data-state="${o.state}"` : ""}${o.drop ? ` data-drop="${o.drop}"` : ""}${o.dragged ? " data-dragged" : ""}>${lead}<span class="dh-tab-label">${o.label}</span>${o.detail ? `<span class="dh-tab-detail">${o.detail}</span>` : ""}${o.unread ? status("unread") : ""}${mark}</div>`;
  }

  function strip(tabs, o = {}) {
    return (
      `<div class="dh-strip" role="tablist">` +
      tabs.map(tab).join("") +
      `<div class="dh-strip-end">${iconButton("plus")}<span class="dh-grow"></span>` +
      (o.overflow
        ? `<button class="dh-hit dh-iconbtn" data-word>${icon("down")}${o.overflow}</button>`
        : "") +
      `</div></div>`
    );
  }

  /** `bound`: the two panes it parts are bound into one unit (`true`, or
   *  the name of a candidate mark on the decisions page). */
  const seam = (state, bound) =>
    `<div class="dh-seam"${state ? ` data-state="${state}"` : ""}${bound ? ` data-bound${bound === true ? "" : `="${bound}"`}` : ""}></div>`;

  function split(axis, children, o = {}) {
    const flex = o.grow ? ` style="flex-grow:${o.grow}"` : "";
    return `<div class="dh-split" data-axis="${axis}"${flex}>${children.join(seam(o.seam, o.bound))}</div>`;
  }

  /** A pane's handle: one element in two sizes. At rest (`at: "rest"`) it
   *  is a small translucent mark that holds only the pane's state, and is
   *  absent when there is none; asked for, it widens into the handle
   *  (the default); `at: "mid"` is a frame of the way between. `under`: the
   *  icon of the page beneath the one shown; `shared`; `zoomed`. `locked`:
   *  the pane is in a locked tab, so there is no grip and no close. */
  function handle(o = {}) {
    const at = o.at || "shown";
    if (at === "rest" && !o.under && !o.shared && !o.zoomed && !o.broadcast)
      return "";
    const small = (name, attrs = "") =>
      `<span class="dh-hit dh-iconbtn" data-size="small"${attrs}>${icon(name)}</span>`;
    return (
      `<div class="dh-handle"${at === "shown" ? "" : ` data-at="${at}"`}>` +
      (o.locked ? "" : `<span class="dh-handle-grip">${icon("grip")}</span>`) +
      (o.under
        ? `<span class="dh-handle-mark" data-says>${icon("layers")}${icon(o.under)}</span>${small("pop")}${small("detach")}`
        : "") +
      (o.shared
        ? `<span class="dh-handle-mark" data-says>${icon("shared")}</span>`
        : "") +
      (o.broadcast
        ? `<span class="dh-handle-mark" data-says data-tone="warning">${icon("broadcast")}</span>`
        : "") +
      small("zoom", o.zoomed ? " data-on data-says" : "") +
      (o.locked ? "" : small("close")) +
      `</div>`
    );
  }

  function pane(inner, o = {}) {
    const flex = o.grow ? ` style="flex-grow:${o.grow}"` : "";
    const h = o.handle ? handle(o.handle) : "";
    return (
      `<div class="dh-pane"${o.focused || o.alone || o.zoomed ? " data-focused" : ""}${o.alone ? " data-alone" : ""}${o.zoomed ? " data-zoomed" : ""}${o.placeholder ? " data-placeholder" : ""}${o.dragged ? " data-dragged" : ""}${o.broadcast ? " data-broadcast" : ""}${flex}>` +
      `<div class="dh-page">${inner}</div>${h}` +
      (o.drop ? `<div class="dh-drop" data-at="${o.drop}"></div>` : "") +
      (o.ghost ? `<div class="dh dh-float dh-ghost">${o.ghost}</div>` : "") +
      `</div>`
    );
  }

  /* --- what the panes show: realistic, and short */
  const T = (cls, text) => `<span class="t-${cls}">${text}</span>`;
  const prompt = (dir) =>
    `${T("green", "dev@mbp")} ${T("blue", dir)} ${T("dim", "❯")} `;
  const caret = '<span class="dh-caret" data-auto></span>';

  const TERM = {
    test:
      `${prompt("~/src/devhub")}scripts/test-local.sh vitest\n` +
      `${T("dim", "▸ vitest")}  ${T("dim", "(4 workers)")}\n` +
      ` ${T("green", "✓")} src/model/layoutTree.test.ts ${T("dim", "(48 tests) 212ms")}\n` +
      ` ${T("green", "✓")} src/shell/pane/paneSeam.test.tsx ${T("dim", "(9 tests) 96ms")}\n` +
      ` ${T("green", "✓")} src/shell/styles/designLanguage.test.ts ${T("dim", "(41 tests) 388ms")}\n` +
      ` ${T("red", "✗")} src/shell/styles/dividerLayout.test.ts ${T("dim", "(12 tests | 1 failed) 143ms")}\n` +
      `   ${T("red", "→ the strip draws no line under the current tab")}\n` +
      `     ${T("dim", "expected")} 'none' ${T("dim", "received")} 'inset 0 -1px 0 …'\n\n` +
      ` ${T("dim", "Test Files")}  ${T("red", "1 failed")} ${T("dim", "|")} ${T("green", "213 passed")} ${T("dim", "(214)")}\n` +
      ` ${T("dim", "     Tests")}  ${T("red", "1 failed")} ${T("dim", "|")} ${T("green", "3902 passed")} ${T("dim", "(3903)")}\n` +
      ` ${T("dim", "  Duration")}  41.20s\n\n` +
      `${prompt("~/src/devhub")}${caret}`,
    git:
      `${prompt("~/src/devhub")}git status --short\n` +
      ` ${T("yellow", "M")} apps/desktop/src/shell/components/tabStrip/tabStrip.css\n` +
      ` ${T("yellow", "M")} apps/desktop/src/shell/styles/tokens.css\n` +
      `${T("green", "A ")} docs/design/primitives.md\n` +
      `${T("red", "??")} docs/design/book/\n` +
      `${prompt("~/src/devhub")}${caret}`,
    logs:
      `${prompt("~/src/devhub")}pnpm dev\n` +
      `${T("dim", "> @devhub/desktop dev")}\n` +
      `  ${T("green", "VITE")} v6.2.0  ready in 412 ms\n` +
      `  ${T("dim", "➜")}  Local:   ${T("blue", "http://localhost:5173/")}\n` +
      `${T("dim", "10:42:07")} ${T("blue", "[main]")} window ready (38 ms)\n` +
      `${T("dim", "10:42:07")} ${T("blue", "[pty]")} 3 terminals adopted\n` +
      `${T("dim", "10:42:19")} ${T("yellow", "[lsp]")} tsserver: restarting (config changed)\n` +
      `${caret}`,
  };

  function term(which) {
    return `<pre class="dh-term">${TERM[which]}</pre>`;
  }

  const S = (cls, text) => `<span class="s-${cls}">${text}</span>`;
  const CODE = [
    `${S("kw", "export function")} ${S("fn", "treePlaces")}(tree: ${S("ty", "LayoutTree")}, box: ${S("ty", "Box")}): ${S("ty", "Place")}[] {`,
    `  ${S("kw", "const")} tab = tree.tabs[tree.current];`,
    `  ${S("kw", "if")} (tab.zoomed !== ${S("kw", "undefined")}) {`,
    `    ${S("cm", "// A zoomed pane has the whole body.")}`,
    `    ${S("kw", "return")} [{ id: tab.zoomed, ...box }];`,
    `  }`,
    `  ${S("kw", "return")} ${S("fn", "layOut")}(tab.root, box, ${S("nu", "PANE_GAP")});`,
    `}`,
    ``,
    `${S("cm", "/** The gap between two panes: the inset. */")}`,
    `${S("kw", "export const")} ${S("nu", "PANE_GAP")} = ${S("nu", "8")};`,
    ``,
    `${S("kw", "function")} ${S("fn", "layOut")}(node: ${S("ty", "Node")}, box: ${S("ty", "Box")}, seam: ${S("ty", "number")}): ${S("ty", "Place")}[] {`,
    `  ${S("kw", "if")} (node.kind === ${S("st", '"leaf"')}) ${S("kw", "return")} [{ id: node.id, ...box }];`,
    `  ${S("kw", "const")} sizes = ${S("fn", "shares")}(node, box, seam);`,
    `  ${S("kw", "return")} node.children.${S("fn", "flatMap")}((child, i) =>`,
    `    ${S("fn", "layOut")}(child, ${S("fn", "slot")}(node.axis, box, sizes, i, seam), seam),`,
    `  );`,
    `}`,
  ];

  function editor(o = {}) {
    const from = o.from || 41;
    const current = o.current ?? 6;
    const lines = CODE.slice(0, o.lines || CODE.length)
      .map((text, i) => {
        const diag =
          o.diagnostic === i
            ? `<span class="dh-inline-diagnostic">${icon("error")}${o.diagnosticText || "Cannot find name 'shares'."}</span>`
            : "";
        return `<div${i === current ? " data-current" : ""}><i>${from + i}</i><span>${text}${i === current ? caret : ""}${diag}</span></div>`;
      })
      .join("");
    return (
      `<div class="dh-winbar">${icon("file")}src ${icon("right")} model ${icon("right")} <b>windowLayout.ts</b></div>` +
      `<div class="dh-code">${lines}</div>`
    );
  }

  function toolRow(o) {
    return row({
      cls: "dh-tool",
      glyph: o.open ? "down" : "right",
      label: `<span style="display:flex;gap:var(--space-2);align-items:center">${icon(o.icon)}<span>${o.label}</span> <code style="color:var(--secondary);overflow:hidden;text-overflow:ellipsis">${o.detail}</code></span>`,
      accessory:
        o.is === "busy"
          ? spinner
          : `<span class="dh-severity" data-is="${o.is === "error" ? "error" : "hint"}">${icon(o.is === "error" ? "error" : "check")}</span>`,
    });
  }

  function conversation(o = {}) {
    return (
      `<div class="dh-conv"><div class="dh-conv-scroll"><div class="dh-conv-column">` +
      `<div class="dh-turn-user">The tab strip has a line under it that cuts the current tab off from its terminal. Find where it comes from and remove it.</div>` +
      `<p class="dh-prose">The line is drawn twice: once by the strip (<code>.devhub-tabs</code>, an inset shadow) and once by each tab. Only the current tab drops its own, so the strip's still runs under it.</p>` +
      `<div class="dh-tools">` +
      toolRow({
        icon: "search",
        label: "Search",
        detail: "box-shadow: inset 0 -1px — 4 matches in tabStrip.css",
        is: "ok",
      }) +
      toolRow({
        icon: "file",
        label: "Edit",
        detail: "apps/desktop/src/shell/components/tabStrip/tabStrip.css",
        is: "ok",
      }) +
      toolRow({
        icon: "terminal",
        label: "Run",
        detail: "scripts/test-local.sh vitest",
        is: o.done ? "error" : "busy",
        open: Boolean(o.done),
      }) +
      (o.done
        ? `<div class="dh-tool-output"> ${T("red", "✗")} src/shell/styles/dividerLayout.test.ts ${T("dim", "(1 failed)")}\n   ${T("red", "→ the strip draws no line under the current tab")}</div>`
        : "") +
      `</div>` +
      (o.done
        ? `<p class="dh-prose">One guard still expects the old line. It should assert the opposite now: no line anywhere in the strip.</p>`
        : `<div class="dh-working">${spinner}Running the tests · 41s</div>`) +
      (o.question
        ? `<div class="dh-card"><div class="dh-card-title">Update <code style="font-family:var(--font-mono);font-size:var(--text-small)">dividerLayout.test.ts</code> to expect no line?</div><div class="dh-prose" style="color:var(--secondary)">The test encodes the old rule. Changing it changes what the suite guards.</div><div class="dh-dialog-actions"><button class="dh-btn">Show the diff</button><button class="dh-btn" data-kind="default">Update the test</button></div></div>`
        : "") +
      `</div></div>` +
      `<div class="dh-composer-wrap"><div class="dh-composer"${o.focused ? ' data-state="focus"' : ""}><span class="dh-placeholder-text">Reply to the Agent…</span><div class="dh-composer-bar"><button class="dh-btn" data-kind="quiet">Fable 5.2${icon("down")}</button><button class="dh-btn" data-kind="quiet">High${icon("down")}</button><button class="dh-btn" data-kind="quiet">Default${icon("down")}</button><span class="dh-grow"></span>${iconButton("picture")}<button class="dh-hit dh-iconbtn" data-kind="send">${icon("send")}</button></div></div></div></div>`
    );
  }

  /** Tabs inside a page (a browser's web tabs). `groups`: one per
   *  container, in order: `{ kind: "full" | "private" | "agent", owner,
   *  name, tabs: [label…] }`; `current: [group, tab]`; `overflow`: the
   *  count of tabs that left. Each container but the kept session is a
   *  tab group; `folded: true` on a group draws its chip alone. */
  const OWNER_ICON = { private: "secret", agent: "agent" };
  function innerTabs(o) {
    const [cg, ct] = o.current || [0, 0];
    let colour = 0;
    const tab = (label, cur) =>
      `<div class="dh-hit dh-tab" role="tab" aria-selected="${cur}">${icon("globe")}<span class="dh-tab-label">${label}</span><span class="dh-hit dh-iconbtn" data-size="small">${icon("close")}</span></div>`;
    const out = o.groups.map((g, gi) => {
      const tabs = g.tabs.map((label, ti) =>
        tab(label, gi === cg && ti === ct),
      );
      if (g.kind === "full") return tabs.join("");
      const n = (colour++ % 6) + 1;
      const folded = g.folded && gi !== cg;
      const chip = `<span class="dh-hit dh-innertabs-chip" style="--group:var(--group-${n})"${folded ? " data-folded" : ""}>${icon(OWNER_ICON[g.kind])}<span>${g.name}</span></span>`;
      // The chip and the line under the tabs are one shape.
      return folded
        ? `<span class="dh-innertabs-group" data-folded style="--group:var(--group-${n})">${chip}</span>`
        : `<span class="dh-innertabs-group" style="--group:var(--group-${n});flex-grow:${tabs.length}">${chip}${tabs.join("")}</span>`;
    });
    return (
      `<div class="dh-innertabs">${out.join("")}` +
      `<span class="dh-hit dh-iconbtn" data-size="small">${icon("plus")}</span>` +
      (o.overflow
        ? `<span class="dh-hit dh-iconbtn" data-size="small" data-word>${icon("down")}${o.overflow}</span>`
        : "") +
      `</div>`
    );
  }

  const WEB = [
    "Settings — localhost",
    "Electron — WebContentsView",
    "vitest.dev",
  ];

  /** A browser page. `groups`/`current`/`overflow` as innerTabs;
   *  the toolbar's last slot says whose session the current tab is in. */
  function browser(o = {}) {
    const groups = o.groups || [{ kind: "full", tabs: WEB }];
    const g = groups[(o.current || [0])[0]];
    const slot =
      g.kind === "full"
        ? `<button class="dh-btn" data-kind="quiet">Agent may act${icon("down")}</button>`
        : `<span class="dh-toolbar-owner">${icon(OWNER_ICON[g.kind])}${g.kind === "private" ? g.name : `${g.owner} · ${g.name}`}</span>`;
    return (
      innerTabs({ ...o, groups }) +
      `<div class="dh-toolbar">${iconButton("back")}${iconButton("forward", 'data-state="disabled"')}${iconButton("reload")}` +
      `<div class="dh-field">${icon("lock")}<span>${o.address || "localhost:5173/settings.html"}</span></div>` +
      `${slot}${iconButton("more")}</div>` +
      `<div class="page-mock"><div class="page-mock-inner"><div class="page-mock-h"></div><div class="page-mock-p"></div><div class="page-mock-p" style="width:72%"></div><div class="page-mock-card"></div><div class="page-mock-p" style="width:64%"></div></div></div>`
    );
  }

  /** A light page under the handle, as a web page is in either theme. */
  function lightPage() {
    return `<div style="flex:1;padding:8px 16px;background:#ffffff;color:#202020">Settings<br />Appearance, keys and the shell.</div>`;
  }

  /** The Markdown preview of an Editor window's current buffer. */
  function preview() {
    return (
      `<div class="dh-preview"><h1>Window layout</h1>` +
      `<p>A tab's body is a tree of panes. <code>treePlaces</code> turns the tree into boxes; the gap between two boxes is <code>PANE_GAP</code>.</p>` +
      `<h2>Zoom</h2><p>A zoomed pane has the whole body. See <a>the design language</a> for how it is drawn.</p></div>`
    );
  }

  /** What one drag carries when it carries a bound pair. */
  const pairGhost = (a, b, label) =>
    `${icon(a)}<span class="dh-ghost-bond"></span>${icon(b)}<span>${label}</span>`;

  /** The Orchestrator's グラフ page as the app draws it (`planGraph.ts`,
   *  `OrchestratorScreen.tsx`): the open tasks and unmet gates as nodes 260
   *  by 60, from the card's inset (the page has no bar of its own: its
   *  counts are its items in the window's status bar). The first column is what can be worked
   *  on now, in plan order, growing downward; what waits on a node is in
   *  the next column, a line with an arrowhead between. `o.pop`: the node
   *  whose popover is open. */
  const GRAPH = [
    // [id, column, state, title, agent, agent status, flags, waits on]
    [
      41,
      0,
      "answer",
      "Decide the bound-pane mark before the strip rewrite lands",
      "strip-rewrite",
      "waiting",
    ],
    [
      38,
      0,
      "processing",
      "Rewrite the tab strip on the one binding table",
      "strip-rewrite",
      "working",
    ],
    [
      44,
      0,
      "processing",
      "Move the pane handle to the inset and align it with the inner-tab row of every resident",
      "handle-inset",
      "working",
    ],
    [
      45,
      0,
      "checking",
      "Audit borders in shell.css",
      "border-audit",
      "working",
    ],
    [
      47,
      0,
      "processing",
      "Fix flaky pty test under Electron",
      "pty-flake",
      "working",
    ],
    [
      52,
      0,
      "processing",
      "Browser containers: wipe an Agent's on end",
      "containers",
      "working",
    ],
    [
      53,
      0,
      "processing",
      "Settings resolver: typed keys for the Editor",
      null,
      null,
      [["キュー待ち", "queue"]],
    ],
    [
      54,
      0,
      "processing",
      "Completion menu: one widget for command line and Editor",
      null,
      null,
      [["キュー待ち", "queue"]],
    ],
    [
      56,
      0,
      "direct",
      "Notice history: keep the head on the float's inset",
      "notices",
      "waiting",
    ],
    [
      57,
      0,
      "answer",
      "Which Project does the release checklist belong to?",
      "release",
      "waiting",
    ],
    [
      58,
      0,
      "processing",
      "devhub CLI: open a file in the Workspace's editor",
      null,
      null,
      [["キュー待ち", "queue"]],
    ],
    [60, 0, "unread", "Extension API: sidebar view contribution", null, null],
    [61, 0, "neglected", "Sim launcher leaves tmux sockets behind", null, null],
    ["g3", 0, "gate", "PR #412 merged", "確認 14:10 → 次回 15:10"],
    ["g5", 0, "gate", "Design owner chooses the field form", "担当: あなた"],
    [
      39,
      1,
      "waiting",
      "Locked tab: refuse close, split and move",
      null,
      null,
      null,
      [38],
    ],
    [
      40,
      1,
      "waiting",
      "Bound panes: one drag ghost for both members",
      null,
      null,
      null,
      [41, 38],
    ],
    [
      46,
      1,
      "waiting",
      "Guard: no line anywhere in the strip",
      null,
      null,
      null,
      [45],
    ],
    [
      48,
      1,
      "waiting",
      "Run test:pty on the packaged layout",
      null,
      null,
      null,
      [47],
    ],
    [
      55,
      1,
      "waiting",
      "Web tabs: headings for containers",
      null,
      null,
      null,
      [52],
    ],
    [
      59,
      1,
      "waiting",
      "Field primitive: apply the chosen form everywhere a field is drawn",
      null,
      null,
      null,
      ["g5"],
    ],
    [62, 1, "waiting", "Merge strip rewrite", null, null, null, ["g3"]],
    [
      49,
      2,
      "waiting",
      "Simulated use of the new shell",
      null,
      null,
      null,
      [39, 40, 46],
    ],
    [63, 2, "waiting", "Release notes for 2.4", null, null, null, [62, 48]],
    [
      64,
      3,
      "waiting",
      "Tag release/2.4 and publish the packaged builds",
      null,
      null,
      null,
      [49, 63],
    ],
  ];
  const GRAPH_WORDS = {
    answer: "回答待ち",
    processing: "進行中",
    direct: "直接会話中",
    checking: "確認中",
    unread: "未読込",
    waiting: "待機",
    neglected: "放置",
    gate: "ゲート",
  };
  const GRAPH_MARK = {
    answer: "waiting",
    processing: "working",
    direct: "working",
    checking: "working",
    waiting: "held",
    unread: "unloaded",
    neglected: "neglected",
    gate: "gate",
  };
  const stateOf = (st) => state(GRAPH_MARK[st], GRAPH_WORDS[st]);

  function graph(o = {}) {
    const W = 260,
      H = 60,
      GY = 14,
      GX = 48,
      PAD = 8;
    const at = new Map();
    const cols = [[], [], [], []];
    for (const n of GRAPH) cols[n[1]].push(n);
    cols[0].forEach((n, i) => at.set(n[0], { x: PAD, y: PAD + i * (H + GY) }));
    for (let c = 1; c < cols.length; c++) {
      let floor = PAD;
      const want = cols[c]
        .map((n) => {
          const ys = n[7].map((r) => at.get(r).y).sort((a, b) => a - b);
          return [n, ys[Math.floor((ys.length - 1) / 2)]];
        })
        .sort((a, b) => a[1] - b[1]);
      for (const [n, y] of want) {
        const top = Math.max(floor, y);
        at.set(n[0], { x: PAD + c * (W + GX), y: top });
        floor = top + H + GY;
      }
    }
    const width = PAD * 2 + cols.length * W + (cols.length - 1) * GX;
    const height = PAD * 2 + cols[0].length * (H + GY) - GY;
    const edges = GRAPH.flatMap((n) =>
      (n[7] || []).map((r) => {
        const a = at.get(r),
          b = at.get(n[0]);
        const x1 = a.x + W,
          y1 = a.y + H / 2,
          x2 = b.x - 5,
          y2 = b.y + H / 2;
        const lit =
          o.pop === undefined
            ? ""
            : r === o.pop || n[0] === o.pop
              ? ' data-lit="true"'
              : ' data-lit="false"';
        return `<path${lit} d="M${x1},${y1} C${x1 + 24},${y1} ${x2 - 24},${y2} ${x2},${y2}" marker-end="url(#dh-graph-arrow)"/>`;
      }),
    );
    const mark = status;
    const nodes = GRAPH.map((n) => {
      const [id, , state, title, agent, agentStatus, flags] = n;
      const p = at.get(id);
      const gate = state === "gate";
      // The one flag a node has today: queued.
      const shown = (flags || []).map(([w, tone]) => flag(w, tone)).join("");
      const more = "";
      const pinned = id === o.pinned;
      const hover = id === o.hover;
      // The pin at the node's corner: there when the task is pinned, or
      // while the pointer is over the node.
      const pin =
        !gate && (pinned || hover)
          ? `<span class="dh-node-pin"${pinned ? ' aria-pressed="true"' : ""}>${icon("pin")}</span>`
          : "";
      const meta = gate
        ? agent
        : agent
          ? placeChip("agent", agent, agentStatus, true)
          : "";
      return (
        `<div class="dh-node" data-state="${state}"${id === o.pop ? ' aria-expanded="true"' : ""}${pinned ? " data-pinned" : ""}${o.still && state === "answer" ? " data-ripple-still" : ""}${hover ? ' data-state-hover="true"' : ""} style="left:${p.x}px;top:${p.y}px">` +
        pin +
        `<span class="dh-node-head"><span class="dh-node-id">${gate ? "ゲート " + String(id).slice(1) : "%" + id}</span>${id === 38 ? status("idle") : ""}${stateOf(state)}${shown}${more}</span>` +
        `<span class="dh-node-title">${title}</span>` +
        `<span class="dh-node-meta">${meta}</span></div>`
      );
    });
    let pop = "";
    if (o.pop !== undefined) {
      const p = at.get(o.pop);
      const n = GRAPH.find((one) => one[0] === o.pop);
      const asking = n[2] === "answer";
      pop =
        // Placed as the app places it: as wide as the pane allows (600 at
        // most), where it hides the least and never over its node. In a
        // pane this narrow that is under the node.
        `<div class="dh dh-float dh-node-pop" style="left:8px;top:${p.y + H + 10}px">` +
        `<div class="dh-node-pop-head"><span class="dh-node-id">%${n[0]}</span><b>${n[3]}</b><button class="dh-hit dh-iconbtn" data-size="small"${n[0] === o.pinned ? ' aria-pressed="true" data-pinned' : ""}>${icon("pin")}</button></div>` +
        // One line, wrapping: where the task lives and what it is tied to.
        `<div class="dh-node-pop-line">` +
        placeChip("folder", "devhub-strip") +
        placeChip("agent", n[4], asking ? "waiting" : "working") +
        itemLink("issue", "open", 398, "Tab strip: one binding table") +
        (asking ? "" : itemLink("pull", "open", 412, "Rewrite the tab strip")) +
        `</div>` +
        (asking
          ? `<p class="dh-node-pop-question">The tie between two bound panes can be the new yellow or the secondary ink. Which one should the strip rewrite build against?</p>`
          : "") +
        // The one composer, always there: it answers while the task asks,
        // otherwise it instructs.
        `<div class="dh-composer"><span class="dh-placeholder-text">${asking ? "回答を入力…" : `%${n[0]} のメンバーに指示`}</span><div class="dh-composer-bar"><span class="dh-grow"></span>${iconButton("picture")}<button class="dh-hit dh-iconbtn" data-kind="send">${icon("send")}</button></div></div>` +
        `</div>`;
    }
    return (
      `<div class="dh-graph">` +
      `<div class="dh-graph-scroll"${o.scrollX ? ` data-scroll-x="${o.scrollX}"` : ""}><div class="dh-graph-canvas" style="width:${width}px;height:${height}px">` +
      `<svg class="dh-graph-edges" width="${width}" height="${height}"><defs><marker id="dh-graph-arrow" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 z"/></marker></defs>${edges.join("")}</svg>` +
      nodes.join("") +
      pop +
      `</div></div></div>`
    );
  }

  /** A second pane of a shared page in the same tab: not live here. */
  function placeholder(name, where) {
    return `<div class="dh-empty">${icon("shared")}<div class="dh-empty-title">${name}</div><div class="dh-empty-detail">Live in the pane ${where || "to the left"}. Press, or go here, to show it in this one.</div></div>`;
  }

  /* --- the status bar: one for the window, showing the items of the page
     that has the keys. An item: `{ icon?, mark?, dot?, text?, count?,
     tone?, mode?, on?, state?, tip? }`. `mark` is a status mark and `dot`
     a disc in a state's colour; `on` is a toggle (true: lit); `state` is
     drawn as if the pointer or the keys were on it. */
  function statusItem(o) {
    const lead = o.mark
      ? status(o.mark)
      : o.dot
        ? `<span class="dh-status-dot" data-is="${o.dot}"></span>`
        : o.icon
          ? icon(o.icon)
          : "";
    return (
      `<span class="dh-hit dh-status-item"${o.mode ? " data-mode" : ""}${o.tone ? ` data-tone="${o.tone}"` : ""}${o.on === undefined ? "" : ` role="switch" aria-checked="${o.on}"`}${o.state ? ` data-state="${o.state}"` : ""}${o.tip ? ` title="${o.tip}"` : ""}>` +
      lead +
      (o.text ? `<span>${o.text}</span>` : "") +
      (o.count === undefined ? "" : `<b>${o.count}</b>`) +
      `</span>`
    );
  }

  /** The bar. `o.left` and `o.right` are the active page's items; with
   *  none it is empty chrome of the same height. `o.page` names it.
   *  `o.variant`: a placement still being chosen (statusbar.html). */
  function statusbar(o = {}) {
    const side = (items) =>
      `<span class="dh-status-side">${(items || []).map(statusItem).join("")}</span>`;
    return `<div class="dh-statusbar" role="toolbar" aria-label="${o.page ? o.page + " のステータス" : "ステータス"}"${o.variant ? ` data-variant="${o.variant}"` : ""}>${side(o.left)}<span class="dh-grow"></span>${side(o.right)}</div>`;
  }

  /** What each kind of page registers. */
  const items = {
    editor: (o = {}) => ({
      page: "windowLayout.ts",
      left: [
        { text: o.mode || "ノーマル", mode: true },
        { icon: "branch", text: "design-spec" },
      ],
      right: [
        ...(o.problems
          ? [{ icon: "error", tone: "error", count: o.problems }]
          : []),
        { text: o.at || "47:14" },
        { text: "TypeScript" },
        { icon: "check", text: "tsserver" },
      ],
    }),
    // A terminal: its mode (the keys go to the program, or scrollback
    // with its selection), its title as its tab says it, and broadcast
    // while its tab broadcasts.
    terminal: (o = {}) => ({
      page: "zsh",
      left: [
        { text: o.mode || "ノーマル", mode: true },
        { icon: "terminal", text: o.title || "zsh · devhub" },
        ...(o.broadcast
          ? [{ icon: "broadcast", tone: "warning", text: "ブロードキャスト" }]
          : []),
      ],
    }),
    conversation: (o = {}) => ({
      page: "Rewrite the tab strip",
      right: [{ text: "直接会話モード", on: Boolean(o.direct) }],
    }),
    plan: (o = {}) => ({
      page: "Orchestrator",
      left: [
        { mark: "waiting", text: "回答待ち", count: o.asking ?? 2 },
        { mark: "working", text: "メンバー", count: "4/4" },
        { mark: "working", text: "リーダー", count: "1/2" },
      ],
      right: [
        {
          dot: o.mode || "full",
          text: { full: "Full", saving: "Saving", off: "Off" }[
            o.mode || "full"
          ],
        },
        { dot: "active", text: "GitHub" },
      ],
    }),
    // A browser registers nothing: its toolbar is its own.
    browser: () => ({ page: "Settings — localhost" }),
  };

  function win(o) {
    const w = o.width || 1440;
    const h = o.height || 900;
    return (
      `<div class="dh dh-window" data-sidebar="${o.sidebar || "open"}" style="width:${w}px;height:${h}px">` +
      titlebar({ title: o.title, narrow: w < 900 }) +
      sidebar(o.sidebarOptions) +
      `<div class="dh-main">${o.tabs ? strip(o.tabs, o.stripOptions) : ""}<div class="dh-body">${o.body}</div>${statusbar(o.status)}</div>` +
      (o.over || "") +
      `</div>`
    );
  }

  const TABS = [
    { icon: "terminal", label: "zsh", detail: "devhub" },
    { icon: "code", label: "windowLayout.ts", modified: true },
    { icon: "agent", label: "Rewrite the tab strip", busy: true },
    { icon: "globe", label: "Settings — localhost", unread: true },
  ];
  const tabsWith = (current) =>
    TABS.map((one, i) => ({ ...one, current: i === current }));

  /** Writes `html` where the calling script stands (a page's own figure). */
  function put(html) {
    document.currentScript.insertAdjacentHTML("beforebegin", html);
  }

  /** A ruler: `[px, label, "pad"?]` segments, as wide as what they measure. */
  function ruler(parts) {
    return (
      `<div class="ruler">` +
      parts
        .map(([px, label, kind]) =>
          px === "fill"
            ? `<span data-fill>${label || ""}</span>`
            : `<span style="width:${px}px"${kind ? " data-pad" : ""}>${label ?? px}</span>`,
        )
        .join("") +
      `</div>`
    );
  }

  window.DH = {
    put,
    ruler,
    iconButton,
    icon,
    row,
    kbd,
    status,
    spinner,
    tab,
    strip,
    sidebar,
    titlebar,
    split,
    pane,
    handle,
    seam,
    term,
    editor,
    conversation,
    browser,
    innerTabs,
    placeholder,
    preview,
    pairGhost,
    graph,
    statusbar,
    statusItem,
    items,
    state,
    flag,
    placeChip,
    itemLink,
    lightPage,
    win,
    tabsWith,
    esc,
  };

  document.addEventListener("DOMContentLoaded", () => {
    if (!document.body.hasAttribute("data-bare")) chrome();
    paintIcons(document.body);
  });
  // A figure of a scrolled region: `data-scroll-x` is where it stands.
  document.addEventListener("DOMContentLoaded", () => {
    for (const one of document.querySelectorAll("[data-scroll-x]"))
      one.scrollLeft = Number(one.dataset.scrollX);
  });
})();
