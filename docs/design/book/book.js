/*
 * The book's script: the appearance toggle, the contents, and `DH`, what a
 * page draws a figure with. A part of DevHub is never drawn here: `DH` asks
 * for it by name (`drawn`), and the picture is the app's own component's, in
 * `drawn.js`, which `pnpm book` writes (docs/design-language.md, "The book").
 * Here is what no component draws: what a terminal and the Editor show, and
 * panes laid side by side.
 * Nothing is built and nothing fetched: the book opens from disk.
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

  /* ---------------------------------------------------------- contents */
  /** Every page by its group: its file, its name, and what the index says of it. */
  const PAGES = [
    ["Start", [["index.html", "Contents"]]],
    [
      "Foundations",
      [
        ["surfaces.html", "Surfaces and separation", "The grounds, and what parts two things."],
        ["space.html", "Space and shape", "The two alignment lines, and the corners."],
        ["type-colour.html", "Type, colour and states", "The type sizes, the colours, every state on every component."],
        ["content.html", "Content", "What a surface says: necessary and sufficient."],
      ],
    ],
    [
      "Components",
      [
        ["tabs.html", "Tab strip and tab", "A switcher on the chrome."],
        ["sidebar.html", "Sidebar and rows", "The one row; sections, marks, badges."],
        ["panes.html", "Panes, gaps, handle", "Cards, the gap, the handle, stacks, shared pages, zoom."],
        ["bars.html", "Title bar", "The frame’s top edge."],
        ["statusbar.html", "Status bar", "One bar for the window: the items of the page that has the keys."],
        ["pickers.html", "Picker, command line, completion", "With a preview, a question, a history, completions."],
        ["notices.html", "Notices and dialogs", "Said once, out of the way."],
        ["controls.html", "Controls, menus, tooltips", "Buttons, fields, menus, empty states."],
        ["residents.html", "Terminal, Editor, Agent, browser", "What a pane shows."],
        ["settings.html", "Settings", "A window of its own."],
      ],
    ],
    [
      "Compositions",
      [
        ["window-tabs.html", "One pane", "A terminal alone."],
        ["window-splits.html", "Splits, three deep", "Five panes, a stack and a shared page."],
        ["window-zoomed.html", "A zoomed pane", "One pane with the whole body."],
        ["motion.html", "Motion, played", "The main changes, to be watched."],
        ["window-browser.html", "A browser page", "Web tabs inside the pane."],
        ["window-picker.html", "A picker over the window", "The palette."],
        ["window-notice.html", "A notice and a question", ""],
        ["window-narrow.html", "A narrow window", "The Sidebar folded to the rail."],
        ["window-locked.html", "A locked tab", "The Orchestrator’s first tab."],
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
    for (const list of document.querySelectorAll("[data-contents]"))
      list.innerHTML = PAGES.filter(([group]) =>
        list.dataset.contents.split(" ").includes(group),
      )
        .flatMap(([, pages]) => pages)
        .map(
          ([file, name, about]) =>
            `<a href="${file}"><b>${name}</b><span>${about}</span></a>`,
        )
        .join("");
    document.body.prepend(nav);
    for (const button of nav.querySelectorAll("[data-set-theme]"))
      button.addEventListener("click", () => setTheme(button.dataset.setTheme));
    setTheme(root.dataset.theme || "auto");
  }

  /* ------------------------------------------------ the app's parts */
  /** `drawn.<part>(...)`: the app's own drawing of a part, by what is said of it. */
  const drawn = new Proxy(
    {},
    {
      get:
        (_, part) =>
        (...args) => {
          const key = part + JSON.stringify(args);
          const html = window.DRAWN?.[key];
          return html === undefined
            ? `<p class="book-missing">Not drawn yet: ${esc(key)}. Run pnpm book in apps/desktop.</p>`
            : html;
        },
    },
  );

  const esc = (text) =>
    String(text).replace(
      /[&<>]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c],
    );

  /** The first element of `cls` in `html` (its first, with none) as if the
   *  pointer or the keys were on it: `hover`, `pressed` or `focus`, which
   *  `drawn.css` dresses with the app's own rule for it. */
  const held = (html, state, cls) =>
    state
      ? html.replace(
          cls
            ? new RegExp(`(<[a-z]+)([^>]*class="(?:[^"]* )?${cls}[ "])`)
            : /(<[a-z]+)([ >])/,
          `$1 data-held="${state}"$2`,
        )
      : html;

  const icon = (name) => drawn.icon(name);
  const row = ({ held: state, ...said }) => held(drawn.row(said), state);
  const tab = ({ held: state, ...said }) =>
    `<div class="devhub-tabs book-one">${held(drawn.tab(said), state, "devhub-tab")}</div>`;
  const kbd = (...keys) =>
    keys.map((key) => `<kbd class="mac-keycap">${key}</kbd>`).join("");

  function paintIcons(scope) {
    for (const node of scope.querySelectorAll("i[data-i]"))
      node.outerHTML = icon(node.dataset.i);
  }

  /** What stands in the app's frame reads the sizes the frame gives. */
  const framed = (html, style = "") =>
    `<div class="app-shell book-framed" data-title-bar="shown" style="${style}">${html}</div>`;
  /** `keys`: the list has the keys, so its selected row is the current one. */
  const sidebar = ({ keys, ...o } = {}) =>
    framed(
      keys
        ? drawn
            .sidebar(o)
            .replace('aria-selected="true"', 'aria-selected="true" data-current')
        : drawn.sidebar(o),
    );
  /** The window's own buttons, which the system draws in the bar's span. */
  const LIGHTS =
    `<div class="book-lights"><i></i><i></i><i></i></div>`;
  const titlebar = (o = {}) => framed(drawn.titlebar(o) + LIGHTS);

  /* ------------------------------------------------- panes, side by side */
  const seam = (axis, state, bound) =>
    `<div class="mac-sash pane-border book-seam" data-axis="${axis}"${state ? ` data-held="${state}"` : ""}${bound ? ` data-bound${bound === true ? "" : `="${bound}"`}` : ""}></div>`;

  function split(axis, children, o = {}) {
    const flex = o.grow ? ` style="flex-grow:${o.grow}"` : "";
    return `<div class="book-split" data-axis="${axis}"${flex}>${children.join(seam(axis, o.seam, o.bound))}</div>`;
  }

  /** A pane of the app: its page's region, its edge, its handle, and over it
   *  what a drag draws. `handle.at`: `rest`, `mid` (a frame of the way
   *  between), or open. */
  function pane(inner, o = {}) {
    const flex = o.grow ? ` style="flex-grow:${o.grow}"` : "";
    const { at, ...said } = o.handle ?? {};
    const handle = o.handle
      ? `<div class="book-corner"${at ? ` data-at="${at}"` : ""}>${drawn.handle({ ...said, open: at !== "rest" })}</div>`
      : "";
    if (o.placeholder)
      return `<div class="book-pane"${flex}>${inner}${handle}</div>`;
    const focused = (o.focused && !o.alone) || o.zoomed;
    return (
      `<div class="book-pane"${o.focused || o.alone || o.zoomed ? " data-keys" : ""}${flex}>` +
      `<div class="region" data-region="page"><div class="pane-page">${inner}</div></div>` +
      `<div class="pane-edge"${focused ? " data-focused" : ""}${o.broadcast ? " data-broadcast" : ""}></div>` +
      (o.dragged ? `<div class="pane-dim"></div>` : "") +
      handle +
      (o.drop ? `<div class="drop-mark" data-at="${o.drop}"></div>` : "") +
      (o.ghost
        ? `<div class="mac-float drag-words book-ghost">${o.ghost}</div>`
        : "") +
      `</div>`
    );
  }

  /** A second pane of a shared page in the same tab: not live here. */
  const placeholder = (name, where) =>
    `<button type="button" class="pane-placeholder"><span class="mac-empty-title">${name}</span><span class="mac-empty-message">${where ?? "左のペーン"}に表示中です。押すとここに表示します。</span></button>`;

  const strip = (tabs, o = {}) => drawn.strip(tabs, o);
  const conversation = (o = {}) => drawn.conversation(o);
  const graph = (o = {}) => drawn.graph(o);
  const statusbar = ({ left, right } = {}) => {
    const held_ = [...(left ?? []), ...(right ?? [])].find((one) => one.held);
    const bare = (items) => (items ?? []).map(({ held: _, ...said }) => said);
    return held(
      drawn.statusbar({ left: bare(left), right: bare(right) }),
      held_?.held,
      "status-bar-item",
    );
  };

  /** A browser page, and the web page in it. */
  const browser = (o = {}) =>
    drawn.browser(o) +
    `<div class="page-mock"><div class="page-mock-inner"><div class="page-mock-h"></div><div class="page-mock-p"></div><div class="page-mock-p" style="width:72%"></div><div class="page-mock-card"></div><div class="page-mock-p" style="width:64%"></div></div></div>`;

  /** A light page under the handle, as a web page is in either theme. */
  const lightPage = () =>
    `<div class="page-mock" data-words>Settings<br />Appearance, keys and the shell.</div>`;

  /** The Markdown preview of an Editor window's current buffer. */
  const preview = () =>
    `<div class="book-in"><div class="devhub-editor-preview">${drawn.markdown("# Window layout\n\nA tab’s body is a tree of panes. `treePlaces` turns the tree into boxes; the gap between two boxes is `PANE_GAP`.\n\n## Zoom\n\nA zoomed pane has the whole body. See [the design language](https://example.com/) for how it is drawn.")}</div></div>`;

  /** What one drag carries. */
  const dragged = (label) => `<span class="drag-words-name">${label}</span>`;

  /* --- what the panes show: realistic, and short */
  const T = (cls, text) => `<span class="t-${cls}">${text}</span>`;
  const prompt = (dir) =>
    `${T("green", "user@host")} ${T("blue", dir)} ${T("dim", "❯")} `;
  const caret = '<span class="book-caret" data-auto></span>';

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
    return `<pre class="book-term">${TERM[which]}</pre>`;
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
            ? `<span class="book-diagnostic">${drawn.icon("error")}${o.diagnosticText || "Cannot find name 'shares'."}</span>`
            : "";
        return `<div${i === current ? " data-current" : ""}><i>${from + i}</i><span>${text}${i === current ? caret : ""}${diag}</span></div>`;
      })
      .join("");
    return (
      `<div class="book-path">${drawn.icon("file")}src ${drawn.icon("right")} model ${drawn.icon("right")} <b>windowLayout.ts</b></div>` +
      `<div class="book-code">${lines}</div>`
    );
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
  /* ------------------------------------------------- the window, once */
  /** What each kind of page registers in the status bar. */
  const items = {
    editor: (o = {}) => ({
      left: [
        { text: o.mode || "ノーマル", mode: true },
        ...(o.problems
          ? [{ icon: "error", tone: "error", count: o.problems }]
          : []),
      ],
      right: [
        { icon: "check", text: "tsserver" },
        { text: "TypeScript" },
        { text: o.at || "47:14" },
      ],
    }),
    // A terminal: its mode (the keys go to the program, or scrollback
    // with its selection), its title as its tab says it, and broadcast
    // while its tab broadcasts.
    terminal: (o = {}) => ({
      left: [
        { text: o.mode || "ノーマル", mode: true },
        { text: o.title || "zsh · devhub", plain: true },
        ...(o.broadcast
          ? [{ icon: "broadcast", tone: "warning", text: "ブロードキャスト" }]
          : []),
      ],
    }),
    conversation: (o = {}) => ({
      right: [{ text: "直接会話モード", on: Boolean(o.direct) }],
    }),
    plan: (o = {}) => ({
      left: [
        {
          icon: "warning",
          tone: "warning",
          text: "回答待ち",
          count: o.asking ?? 2,
        },
        { mark: "working", text: "メンバー 4/4" },
        { mark: "working", text: "リーダー 1/2" },
      ],
      right: [
        { text: "作業を再開" },
        { text: o.mode ?? "Full" },
        { dot: "active", text: "GitHub" },
      ],
    }),
    // A browser registers nothing: its toolbar is its own.
    browser: () => ({}),
  };

  function win(o) {
    const w = o.width || 1440;
    const h = o.height || 900;
    return (
      `<div class="app-shell book-window" data-title-bar="shown" style="width:${w}px;height:${h}px">` +
      drawn.titlebar({ title: o.title }) +
      LIGHTS +
      `<div class="book-columns">${drawn.sidebar({ ...o.sidebarOptions, collapsed: o.sidebar === "rail" })}` +
      `<div class="book-main">${o.tabs ? strip(o.tabs, o.stripOptions) : ""}<div class="book-body">${o.body}</div>${statusbar(o.status)}</div></div>` +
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
    const at = document.currentScript;
    at.insertAdjacentHTML("beforebegin", html);
    // The app's sheets count siblings: the script is not one.
    at.remove();
  }

  window.DH = {
    ...Object.fromEntries(
      [
        "status",
        "placeChip",
        "itemLink",
        "segmented",
        "notice",
        "history",
        "empty",
        "dialog",
        "picker",
        "commandLine",
        "completion",
        "tooltip",
        "setting",
      ].map((part) => [part, drawn[part]]),
    ),
    put,
    settings: () => drawn.settings() + LIGHTS,
    ruler,
    held,
    icon,
    row,
    kbd,
    tab,
    strip,
    sidebar,
    titlebar,
    split,
    pane,
    seam,
    term,
    editor,
    conversation,
    browser,
    placeholder,
    preview,
    dragged,
    graph,
    statusbar,
    items,
    lightPage,
    win,
    tabsWith,
    esc,
  };

  document.addEventListener("DOMContentLoaded", () => {
    chrome();
    paintIcons(document.body);
    // A figure of a scrolled region: `data-scroll-x` is where it stands.
    for (const one of document.querySelectorAll(
      "[data-scroll-x] .orchestrator-graph",
    ))
      one.scrollLeft = Number(one.closest("[data-scroll-x]").dataset.scrollX);
  });
})();
