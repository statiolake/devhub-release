/**
 * The page the phone gets: three static files, no framework, no external
 * resource (its content-security-policy allows only itself). Two tabs:
 *
 * - Agents: the ones waiting on the person first, and one opened — what it
 *   asks, as choices to tap; what it said lately; a field to write to it;
 *   an interrupt.
 * - Orchestrator: the questions to the person, oldest first, each with its
 *   task, its pictures, the recommendation and the choices, answered as in
 *   DevHub's window; then the tasks by lane, one opened with its agents and
 *   its open questions.
 *
 * Signing in is reading a QR code DevHub's window shows: the address it
 * opens carries a one-time code (`#signin=…`) the page redeems for a week's
 * session. Within its last day a banner says when it ends and how to get a
 * new one. It polls while it is visible; nothing is pushed.
 *
 * Nothing that goes wrong is dropped: a poll that fails keeps what was shown
 * and says so in a banner with the reason and the time of the last good
 * update; an answer or a message that fails says why where it was written,
 * and keeps what was written. `webPage.test.ts` drives it in a DOM.
 */

export const WEB_INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f6f7f9" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#15171b" media="(prefers-color-scheme: dark)">
<title>DevHub</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<header class="bar">
  <button id="back" class="icon" type="button" aria-label="Back" hidden>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
  </button>
  <div class="heading">
    <h1 id="title">DevHub</h1>
    <p id="subtitle" hidden></p>
  </div>
</header>
<nav id="tabs" class="tabs" aria-label="Views" hidden>
  <button type="button" data-tab="agents" aria-current="page">Agents<span class="badge" id="badge-agents" hidden></span></button>
  <button type="button" data-tab="orch">Orchestrator<span class="badge" id="badge-orch" hidden></span></button>
</nav>
<div id="banner" class="banner" role="alert" hidden></div>
<div id="notice" class="notice" role="status" hidden></div>
<main id="main"></main>
<div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
<script src="/app.js"></script>
</body>
</html>
`;

export const WEB_APP_CSS = `
:root {
  --bg: #f6f7f9; --surface: #ffffff; --sunken: #eef0f3; --line: #dfe2e7;
  --text: #17191d; --muted: #5d6470; --faint: #8a909b;
  --accent: #2f5bd3; --accent-text: #ffffff; --accent-soft: #e7edfb;
  --working: #2f5bd3; --background: #16857a; --waiting: #b26a00; --waiting-soft: #fff3df;
  --error: #c2362b; --error-soft: #fdecea; --idle: #8a909b;
  --radius: 12px; --tap: 48px;
  font: 16px/1.45 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  color: var(--text); background: var(--bg);
  -webkit-text-size-adjust: 100%;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #15171b; --surface: #1e2126; --sunken: #262a30; --line: #32373e;
    --text: #e9ebee; --muted: #a3a9b3; --faint: #7a808a;
    --accent: #7c9cff; --accent-text: #0f1320; --accent-soft: #252e45;
    --working: #7c9cff; --background: #4cc2b4; --waiting: #f0a640; --waiting-soft: #3a2e1c;
    --error: #ff7a6e; --error-soft: #3d2222; --idle: #7a808a;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; min-height: 100vh; }
button, input, textarea { font: inherit; color: inherit; }
button { cursor: pointer; -webkit-tap-highlight-color: transparent; }
svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

.bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 4px;
  min-height: 56px; padding: env(safe-area-inset-top) 12px 0 max(12px, env(safe-area-inset-left));
  background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--line); }
.bar .heading { min-width: 0; padding: 6px 4px; }
.bar h1 { margin: 0; font-size: 18px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar p { margin: 0; font-size: 13px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.icon { width: var(--tap); height: var(--tap); margin-left: -8px; display: grid; place-items: center;
  border: 0; border-radius: 50%; background: none; color: var(--accent); }
.icon:active { background: var(--sunken); }

body.tabbed .banner { top: 108px; }
.banner { position: sticky; top: 56px; z-index: 9; display: flex; gap: 12px; align-items: flex-start;
  padding: 12px 16px; background: var(--error-soft); color: var(--text); border-bottom: 1px solid var(--line); font-size: 14px; }
.banner strong { display: block; color: var(--error); }
.banner .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.banner button { flex: none; min-height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--error); background: none; color: var(--error); font-weight: 600; }

main { padding: 8px 16px calc(32px + env(safe-area-inset-bottom)); max-width: 720px; margin: 0 auto; }
main.with-composer { padding-bottom: calc(120px + env(safe-area-inset-bottom)); }
.section-title { margin: 20px 4px 8px; font-size: 13px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
.section-title .count { color: var(--faint); font-weight: 500; margin-left: 6px; }
.empty { margin: 48px 8px; text-align: center; color: var(--muted); }

.list { display: grid; gap: 8px; }
.agent { display: grid; grid-template-columns: 12px 1fr auto; gap: 4px 12px; align-items: center; width: 100%;
  min-height: 72px; padding: 12px 14px; text-align: left; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
.agent:active { background: var(--sunken); }
.agent .dot { grid-row: 1 / span 3; align-self: start; margin-top: 7px; }
.agent .name { font-weight: 620; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent .since { font-size: 13px; color: var(--faint); justify-self: end; }
.agent .meta { grid-column: 2 / 4; font-size: 14px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; }
.agent .activity { grid-column: 2 / 4; font-size: 14px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent.needs { border-color: color-mix(in srgb, var(--waiting) 45%, var(--line)); }
.agent.failed { border-color: color-mix(in srgb, var(--error) 45%, var(--line)); }

.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--idle); flex: none; }
.s-working .dot, .dot.s-working { background: var(--working); }
.s-background .dot, .dot.s-background { background: var(--background); }
.s-waiting .dot, .dot.s-waiting { background: var(--waiting); }
.s-error .dot, .dot.s-error { background: var(--error); }
.label { font-weight: 600; }
.s-working .label { color: var(--working); }
.s-background .label { color: var(--background); }
.s-waiting .label { color: var(--waiting); }
.s-error .label { color: var(--error); }
.pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 650; }
.pill.ask { background: var(--waiting-soft); color: var(--waiting); }
.pill.new { background: var(--accent-soft); color: var(--accent); }

.status { display: flex; align-items: center; gap: 10px; margin: 12px 0 4px; padding: 10px 12px 10px 14px;
  border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); }
.status .what { flex: 1; min-width: 0; font-size: 14px; }
.status .what span { display: block; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.status .what span.failure { color: var(--error); white-space: normal; }
.danger { min-height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); background: none; color: var(--error); font-weight: 600; font-size: 14px; }
.danger.armed { background: var(--error); border-color: var(--error); color: var(--surface); }

.card { margin: 12px 0; padding: 16px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); }
.card.ask { border-color: color-mix(in srgb, var(--waiting) 50%, var(--line)); box-shadow: 0 1px 0 var(--line); }
.card h2 { margin: 0 0 4px; font-size: 13px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; color: var(--waiting); }
.card .note { margin: 8px 0 0; font-size: 14px; color: var(--muted); }
.card .summary { margin: 4px 0 0; overflow-wrap: anywhere; }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
fieldset + fieldset { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--line); }
legend { padding: 0; margin-bottom: 10px; font-size: 17px; font-weight: 600; line-height: 1.4; }
legend .chip { display: inline-block; margin: 0 0 4px; padding: 1px 8px; border-radius: 6px; background: var(--sunken); color: var(--muted); font-size: 12px; font-weight: 650; }
legend .ask-text { display: block; }
legend .hint { display: block; font-size: 13px; font-weight: 400; color: var(--muted); }
.option { display: flex; gap: 12px; align-items: flex-start; min-height: var(--tap); margin-top: 8px; padding: 12px 14px;
  border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
.option:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
.option input { flex: none; width: 20px; height: 20px; margin: 2px 0 0; accent-color: var(--accent); }
.option span { display: block; min-width: 0; overflow-wrap: anywhere; }
.option small { display: block; color: var(--muted); font-size: 14px; }
.other { margin-top: 10px; }

textarea, input[type=password], input[type=text] { width: 100%; min-height: var(--tap); padding: 12px 14px; font-size: 16px;
  border: 1px solid var(--line); border-radius: 10px; background: var(--bg); resize: none; }
textarea:focus, input:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
.primary { width: 100%; min-height: var(--tap); margin-top: 16px; border: 0; border-radius: 10px; background: var(--accent); color: var(--accent-text); font-weight: 650; }
.primary:disabled { opacity: .45; cursor: default; }
.inline-error { margin: 10px 0 0; padding: 10px 12px; border-radius: 8px; background: var(--error-soft); color: var(--error); font-size: 14px; overflow-wrap: anywhere; }

.log { display: grid; gap: 10px; margin-top: 8px; }
.entry { overflow-wrap: anywhere; white-space: pre-wrap; }
.entry.user, .entry.answer { justify-self: end; max-width: 88%; padding: 10px 14px; border-radius: 16px 16px 4px 16px; background: var(--accent-soft); }
.entry.assistant { padding: 2px 2px; }
.entry.tool, .entry.command { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
  padding: 6px 10px; border-radius: 8px; background: var(--sunken); color: var(--muted); font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
.entry.notice { color: var(--waiting); font-size: 14px; }
.entry.mark { text-align: center; color: var(--faint); font-size: 12px; }
.entry .cut { color: var(--faint); font-size: 12px; }

.composer { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  background: color-mix(in srgb, var(--bg) 92%, transparent); backdrop-filter: blur(12px); border-top: 1px solid var(--line); }
.composer form { display: flex; gap: 8px; align-items: flex-end; max-width: 720px; margin: 0 auto; }
.composer textarea { max-height: 40vh; background: var(--surface); }
.send { flex: none; width: var(--tap); height: var(--tap); border: 0; border-radius: 50%; display: grid; place-items: center; background: var(--accent); color: var(--accent-text); }
.send:disabled { opacity: .45; cursor: default; }
.composer .inline-error { max-width: 720px; margin: 0 auto 8px; }

.signin { max-width: 420px; margin: 12vh auto 0; }
.signin h2 { margin: 0 0 8px; font-size: 22px; }
.signin p { margin: 0 0 20px; color: var(--muted); }
.signin code { font-size: 14px; padding: 1px 5px; border-radius: 4px; background: var(--sunken); color: var(--text); }

.tabs { position: sticky; top: 56px; z-index: 9; display: flex; gap: 4px; padding: 6px 12px;
  background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(12px); border-bottom: 1px solid var(--line); }
.tabs button { flex: 1; min-height: 40px; border: 0; border-radius: 10px; background: none; color: var(--muted); font-weight: 600; font-size: 15px;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.tabs button[aria-current=page] { background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--line); }
.badge { min-width: 20px; padding: 0 6px; border-radius: 999px; background: var(--waiting); color: var(--surface); font-size: 12px; font-weight: 700; line-height: 20px; }
.notice { display: flex; gap: 12px; align-items: flex-start; padding: 12px 16px; background: var(--waiting-soft); border-bottom: 1px solid var(--line); font-size: 14px; }
.notice strong { display: block; color: var(--waiting); }
.notice .text { flex: 1; min-width: 0; }

.task { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; width: 100%; min-height: 60px; padding: 12px 14px; text-align: left;
  border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
.task:active { background: var(--sunken); }
.task .id { color: var(--faint); font-size: 14px; font-variant-numeric: tabular-nums; }
.task .name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.task .meta { grid-column: 2; font-size: 14px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; }
.task.answer { border-color: color-mix(in srgb, var(--waiting) 45%, var(--line)); }

.question .task-ref { display: block; margin: 0 0 6px; font-size: 13px; color: var(--muted); }
.question h3 { margin: 0 0 8px; font-size: 18px; line-height: 1.35; overflow-wrap: anywhere; }
.question .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.md { overflow-wrap: anywhere; font-size: 15px; }
.md p, .md ul, .md ol, .md pre, .md blockquote { margin: 0 0 10px; }
.md h4 { margin: 14px 0 6px; font-size: 15px; }
.md ul, .md ol { padding-left: 22px; }
.md pre { padding: 10px 12px; border-radius: 8px; background: var(--sunken); overflow-x: auto; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; }
.md code { padding: 1px 4px; border-radius: 4px; background: var(--sunken); font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
.md pre code { padding: 0; background: none; }
.md blockquote { padding-left: 10px; border-left: 3px solid var(--line); color: var(--muted); }
.md a, .links a { color: var(--accent); }
.md table { border-collapse: collapse; display: block; overflow-x: auto; margin: 0 0 10px; font-size: 14px; }
.md th, .md td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; }
.collapsed { max-height: 280px; overflow: hidden; -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
.more { min-height: 40px; padding: 0 4px; border: 0; background: none; color: var(--accent); font-weight: 600; }
.pictures { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; margin: 10px 0; }
.pictures a { display: block; border-radius: 8px; overflow: hidden; border: 1px solid var(--line); background: var(--sunken); color: var(--muted); font-size: 12px; text-decoration: none; }
.pictures img { display: block; width: 100%; height: 120px; object-fit: cover; object-position: top; }
.pictures span { display: block; padding: 4px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.recommend { margin: 10px 0; padding: 10px 12px; border-radius: 10px; background: var(--accent-soft); font-size: 14px; }
.recommend strong { color: var(--accent); }
.links { display: flex; flex-direction: column; gap: 4px; margin: 8px 0; font-size: 14px; }
.links a { overflow-wrap: anywhere; min-height: 32px; display: flex; align-items: center; }
.chiprow { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.chipbtn { min-height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); font-size: 14px; }
.footer { margin: 32px 4px 0; font-size: 13px; color: var(--faint); display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: center; }
.footer button { min-height: 40px; padding: 0 12px; border: 0; background: none; color: var(--accent); font-weight: 600; font-size: 13px; }
.signin .steps { margin: 0 0 20px; padding-left: 22px; color: var(--muted); }
.signin .steps li { margin-bottom: 6px; }

.toast { position: fixed; left: 50%; bottom: calc(96px + env(safe-area-inset-bottom)); transform: translateX(-50%); z-index: 20;
  padding: 10px 16px; border-radius: 999px; background: var(--text); color: var(--bg); font-size: 14px; font-weight: 600; }
.skeleton { height: 72px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); opacity: .6; }
`;

export const WEB_APP_JS = String.raw`
"use strict";
(function () {
const POLL_MS = 4000;
const READ_LAST = 30;
const main = document.getElementById("main");
const title = document.getElementById("title");
const subtitle = document.getElementById("subtitle");
const back = document.getElementById("back");
const banner = document.getElementById("banner");
const toast = document.getElementById("toast");
const tabs = document.getElementById("tabs");
const notice = document.getElementById("notice");
const SESSION_CHECK_MS = 5 * 60 * 1000;

const STATUS = {
  working: "Working", background: "Working in background", waiting: "Waiting",
  idle: "Idle", error: "Error", unknown: "Unknown",
};

const state = {
  view: "loading",
  agents: [],
  agent: null,        // the open Agent's id
  lastOk: null,       // when the last poll succeeded
  timer: null,
  drafts: {},         // per Agent, the unsent message
  choices: {},        // per request id, what is picked: { [question]: { options: [], text: "" } }
  requestsKey: "",
  logKey: "",
  tab: "agents",      // the tab a list view is under: agents | orch
  orch: null,         // the last /api/orchestrator
  task: null,         // the open task's id
  answers: {},        // per question id, what is picked and written: { option, text }
  questionsKey: "",
  session: null,      // { expiresAt, warnAt }
  sessionCheckedAt: 0,
};

function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}

// replaceChildren with the nulls a condition leaves dropped (it would write "null").
function put(node, ...kids) {
  node.replaceChildren(...kids.flat().filter((kid) => kid !== null && kid !== undefined && kid !== false));
}

function svg(path) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(ns, "path");
  shape.setAttribute("d", path);
  icon.append(shape);
  return icon;
}

class ApiError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

async function api(path, body) {
  let response;
  try {
    response = await fetch(path, body === undefined ? { cache: "no-store" } : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError("Can't reach DevHub. Is it running, and is this phone on the tailnet?", "network");
  }
  let data = null;
  try { data = await response.json(); } catch (error) { data = null; }
  if (response.status === 401 && path !== "/api/signin") {
    showSignIn(data && typeof data.error === "string" ? data.error : "");
    throw new ApiError("Signed out.", "signed-out");
  }
  if (!response.ok) {
    const reason = data && typeof data.error === "string" ? data.error
      : "DevHub answered " + response.status + (response.statusText ? " " + response.statusText : "") + ".";
    throw new ApiError(reason, "refused");
  }
  if (data === null) throw new ApiError("DevHub sent something that is not JSON.", "refused");
  return data;
}

// --- time ---------------------------------------------------------------

function ago(iso) {
  if (!iso) return "";
  const ms = Date.now() - (typeof iso === "number" ? iso : Date.parse(iso));
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return minutes + " min";
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + " h";
  return Math.round(hours / 24) + " d";
}

function clock(date) {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function day(ms) {
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function hoursLeft(ms) {
  const hours = Math.max(0, Math.floor((ms - Date.now()) / 3600000));
  if (hours < 1) return "less than an hour";
  return hours === 1 ? "1 hour" : hours + " hours";
}

// --- feedback -------------------------------------------------------------

function sentence(text) {
  const trimmed = String(text).trim();
  return /[.!?。]$/.test(trimmed) ? trimmed : trimmed + ".";
}

// A failure the page cannot put next to a field: a poll, an interrupt.
function showProblem(error, retry, heading) {
  if (error && error.kind === "signed-out") return;
  const when = state.lastOk ? "Showing what was there at " + clock(state.lastOk) + "." : "Nothing could be loaded yet.";
  banner.replaceChildren(
    el("div", { class: "text" },
      el("strong", { text: heading || (error && error.kind === "network" ? "Not connected" : "Couldn't update") }),
      el("span", { text: sentence(error && error.message ? error.message : String(error)) + " " + when })),
    el("button", { type: "button", text: "Retry", onclick: retry }));
  banner.hidden = false;
}

function clearProblem() {
  banner.hidden = true;
  banner.replaceChildren();
}

let toastTimer = null;
function say(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
}

function setHeader(text, sub, canGoBack) {
  title.textContent = text;
  subtitle.textContent = sub || "";
  subtitle.hidden = !sub;
  back.hidden = !canGoBack;
  document.title = text === "DevHub" ? "DevHub" : text + " · DevHub";
  const tabbed = state.view === "list" || state.view === "orch";
  tabs.hidden = !tabbed;
  document.body.classList.toggle("tabbed", tabbed);
  for (const button of tabs.querySelectorAll("button")) {
    if (button.dataset.tab === state.tab) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function badge(id, count) {
  const node = document.getElementById(id);
  node.textContent = String(count);
  node.hidden = !(count > 0);
}

// --- the session ------------------------------------------------------------

// Within its last day the sign-in says when it ends and how to get a new one;
// nothing on the page extends it (a new code comes from DevHub's window).
function renderNotice() {
  const session = state.session;
  if (!session || state.view === "signin" || Date.now() < session.warnAt) {
    notice.hidden = true;
    notice.replaceChildren();
    return;
  }
  notice.replaceChildren(el("div", { class: "text" },
    el("strong", { text: "Sign-in ends in " + hoursLeft(session.expiresAt) }),
    el("span", { text: "Until " + day(session.expiresAt) + ". To stay signed in, open DevHub on the computer, go to Settings → General → Phone, choose Show QR code and scan it with this phone." })));
  notice.hidden = false;
}

async function checkSession(force) {
  if (!force && Date.now() - state.sessionCheckedAt < SESSION_CHECK_MS) { renderNotice(); return; }
  const session = await api("/api/session");
  state.session = session;
  state.sessionCheckedAt = Date.now();
  renderNotice();
}

async function signOut() {
  try {
    await api("/api/signout", {});
    state.session = null;
    showSignIn("Signed out. Scan a new QR code in DevHub to sign in again.");
  } catch (error) {
    showProblem(error, refresh, "Not signed out");
  }
}

function footer() {
  return el("p", { class: "footer" },
    state.session ? el("span", { text: "Signed in until " + day(state.session.expiresAt) }) : null,
    el("button", { type: "button", text: "Sign out", onclick: signOut }));
}

// --- polling ----------------------------------------------------------------

function schedule() {
  clearTimeout(state.timer);
  if (document.hidden || state.view === "signin") return;
  state.timer = setTimeout(refresh, POLL_MS);
}

async function refresh() {
  clearTimeout(state.timer);
  try {
    await checkSession(false);
    if (state.view === "agent") await refreshAgent();
    else if (state.view === "orch") await refreshOrch();
    else if (state.view === "task") await refreshTask();
    else await refreshList();
    state.lastOk = new Date();
    clearProblem();
  } catch (error) {
    showProblem(error, refresh);
    const waiting = main.querySelector(".skeleton");
    if (waiting) waiting.parentElement.replaceChildren(el("p", { class: "empty", text: "Couldn't load this yet. It is tried again every few seconds." }));
  }
  schedule();
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.view !== "signin") refresh();
});

// --- sign-in ------------------------------------------------------------

function showSignIn(message) {
  clearTimeout(state.timer);
  state.view = "signin";
  state.session = null;
  clearProblem();
  setHeader("DevHub", "", false);
  renderNotice();
  main.className = "";
  main.replaceChildren(el("section", { class: "signin" },
    el("h2", { text: "Sign in" }),
    message ? el("p", { class: "inline-error", role: "alert", text: message }) : null,
    el("p", { text: "This phone signs in by scanning a QR code that DevHub shows on the computer:" }),
    el("ol", { class: "steps" },
      el("li", { text: "In DevHub, open Settings → General → Phone." }),
      el("li", { text: "Choose Show QR code." }),
      el("li", { text: "Scan it with this phone's camera and open the link." })),
    el("p", { text: "The phone then stays signed in for 7 days. A code works once, for 5 minutes." })));
}

async function signIn(code) {
  setHeader("DevHub", "Signing in…", false);
  main.replaceChildren(el("div", { class: "list" }, el("div", { class: "skeleton" })));
  try {
    state.session = await api("/api/signin", { code });
    state.sessionCheckedAt = 0;
    say("Signed in");
    showList();
  } catch (error) {
    showSignIn(error.kind === "network" ? error.message : "Not signed in: " + sentence(error.message));
  }
}

// --- the Agents ---------------------------------------------------------------

function needsYou(agent) {
  return agent.status === "waiting" || agent.status === "error" || agent.failed || (agent.requests || 0) > 0;
}

function group(agent) {
  if (needsYou(agent)) return 0;
  if (agent.status === "working" || agent.status === "background") return 1;
  return 2;
}

function agentRow(agent) {
  const requests = agent.requests || 0;
  return el("button", {
    type: "button",
    class: "agent s-" + agent.status + (needsYou(agent) ? (agent.status === "error" || agent.failed ? " failed" : " needs") : ""),
    "data-agent": agent.id,
    onclick: () => showAgent(agent.id),
  },
    el("span", { class: "dot" }),
    el("span", { class: "name", text: agent.name }),
    el("span", { class: "since", text: ago(agent.since) }),
    el("span", { class: "meta" },
      el("span", { class: "label", text: STATUS[agent.status] || agent.status }),
      el("span", { text: agent.workspace || "" }),
      requests > 0 ? el("span", { class: "pill ask", text: requests === 1 ? "1 question" : requests + " questions" }) : null,
      agent.unread > 0 ? el("span", { class: "pill new", text: agent.unread + " new" }) : null),
    agent.activity ? el("span", { class: "activity", text: agent.activity }) : null);
}

function renderList() {
  const groups = [[], [], []];
  for (const agent of state.agents) groups[group(agent)].push(agent);
  const names = ["Needs you", "Working", "Idle"];
  const sections = [];
  groups.forEach((agents, index) => {
    if (agents.length === 0) return;
    sections.push(el("h2", { class: "section-title" }, names[index], el("span", { class: "count", text: String(agents.length) })));
    sections.push(el("div", { class: "list" }, agents.map(agentRow)));
  });
  main.replaceChildren(...(sections.length > 0 ? sections
    : [el("p", { class: "empty", text: "No Agents are open in DevHub." })]), footer());
}

async function refreshList() {
  const [{ agents }, orch] = await Promise.all([api("/api/agents"), api("/api/orchestrator").catch(() => null)]);
  state.agents = Array.isArray(agents) ? agents : [];
  if (orch) { state.orch = orch; badge("badge-orch", (orch.questions || []).length); }
  badge("badge-agents", state.agents.filter(needsYou).length);
  if (state.view === "list") renderList();
}

function showList() {
  state.lastOk = null;
  state.view = "list";
  state.tab = "agents";
  state.agent = null;
  main.className = "";
  setHeader("Agents", "", false);
  if (state.agents.length > 0) renderList();
  else main.replaceChildren(el("div", { class: "list" }, el("div", { class: "skeleton" }), el("div", { class: "skeleton" })));
  refresh();
}

// --- one Agent --------------------------------------------------------------

function current() {
  return state.agents.find((agent) => agent.id === state.agent) || { id: state.agent, name: state.agent, status: "unknown" };
}

function agentPath(action) {
  return "/api/agents/" + encodeURIComponent(state.agent) + "/" + action;
}

function showAgent(id) {
  state.lastOk = null;
  state.view = "agent";
  state.agent = id;
  state.requestsKey = "";
  state.logKey = "";
  const agent = current();
  setHeader(agent.name, agent.workspace || "", true);
  main.className = "with-composer";
  main.replaceChildren(
    el("div", { id: "status" }),
    el("div", { id: "requests" }),
    el("h2", { class: "section-title", text: "Latest" }),
    el("div", { id: "log", class: "log" }, el("div", { class: "skeleton" })),
    composer());
  refresh().then(() => {
    if (state.view === "agent" && !document.querySelector("#requests .card")) window.scrollTo(0, document.body.scrollHeight);
  });
}

async function refreshAgent() {
  const [read, open, list] = await Promise.all([
    api(agentPath("read") + "?last=" + READ_LAST),
    api(agentPath("requests")),
    api("/api/agents").catch(() => null),
  ]);
  if (list && Array.isArray(list.agents)) state.agents = list.agents;
  if (state.view !== "agent") return;
  const agent = current();
  const status = read.status || agent.status;
  setHeader(agent.name, [agent.workspace, STATUS[status] || status].filter(Boolean).join(" · "), true);
  renderStatus(status, agent);
  renderRequests(Array.isArray(open.requests) ? open.requests : []);
  renderLog(Array.isArray(read.entries) ? read.entries : []);
}

function renderStatus(status, agent) {
  const box = document.getElementById("status");
  if (!box) return;
  const busy = status === "working" || status === "background";
  const key = [status, agent.activity || "", ago(agent.since), agent.failed].join("|");
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  let armed = null;
  const stop = busy ? el("button", {
    type: "button", class: "danger", text: "Interrupt",
    onclick: async () => {
      if (!armed) {
        stop.classList.add("armed");
        stop.textContent = "Tap to confirm";
        armed = setTimeout(() => { armed = null; stop.classList.remove("armed"); stop.textContent = "Interrupt"; }, 3000);
        return;
      }
      clearTimeout(armed);
      armed = null;
      stop.disabled = true;
      stop.textContent = "Interrupting…";
      try {
        await api(agentPath("interrupt"), {});
        say("Interrupted");
        box.dataset.key = "";
        refresh();
      } catch (error) {
        stop.disabled = false;
        stop.classList.remove("armed");
        stop.textContent = "Interrupt";
        showProblem(error, refresh, "Not interrupted");
      }
    },
  }) : null;
  box.replaceChildren(el("div", { class: "status s-" + status },
    el("span", { class: "dot" }),
    el("div", { class: "what" },
      el("strong", { class: "label", text: (STATUS[status] || status) + (agent.since ? " · " + ago(agent.since) : "") }),
      agent.activity ? el("span", { text: agent.activity }) : null,
      agent.failed ? el("span", { class: "failure", text: "Its last turn failed; the details are in DevHub." }) : null),
    stop));
}

// What is picked in each question of a request survives the poll redrawing it.
function choicesOf(requestId) {
  if (!state.choices[requestId]) state.choices[requestId] = {};
  return state.choices[requestId];
}

function questionField(request, question, onChange) {
  const picked = choicesOf(request.id);
  if (!picked[question.index]) picked[question.index] = { options: [], text: "" };
  const mine = picked[question.index];
  const name = "q-" + request.id + "-" + question.index;
  const options = (question.options || []).map((option) => el("label", { class: "option" },
    el("input", {
      type: question.multiSelect ? "checkbox" : "radio", name, value: String(option.n),
      checked: mine.options.includes(option.n),
      onchange: (event) => {
        if (question.multiSelect) {
          mine.options = event.target.checked ? mine.options.concat(option.n) : mine.options.filter((n) => n !== option.n);
        } else {
          mine.options = [option.n];
        }
        onChange();
      },
    }),
    el("span", {}, option.label, option.description ? el("small", { text: option.description }) : null)));
  const other = question.allowsOther ? el("textarea", {
    class: "other", rows: 1, name: name + "-text", value: mine.text,
    placeholder: (question.options || []).length > 0 ? "Or write your own answer" : "Your answer",
    "aria-label": "Your own answer to: " + question.text,
    oninput: (event) => { mine.text = event.target.value; grow(event.target); onChange(); },
  }) : null;
  return el("fieldset", {},
    el("legend", {},
      question.header ? el("span", { class: "chip", text: question.header }) : null,
      el("span", { class: "ask-text", text: question.text }),
      question.multiSelect ? el("span", { class: "hint", text: "Choose any that apply." }) : null),
    options, other);
}

function complete(request) {
  const picked = choicesOf(request.id);
  return (request.questions || []).every((question) => {
    const mine = picked[question.index];
    return mine && (mine.options.length > 0 || mine.text.trim() !== "");
  });
}

function requestCard(request) {
  if (!request.answerable) {
    return el("section", { class: "card", "data-request": request.id },
      el("h2", { text: request.kind === "elicitation" ? "Server request" : "Permission prompt" }),
      el("p", { class: "summary", text: request.summary || "" }),
      el("p", { class: "note", text: "This kind of request is answered in DevHub on the computer." }));
  }
  const submit = el("button", { class: "primary", type: "submit", text: "Send answer" });
  const error = el("p", { class: "inline-error", role: "alert", hidden: true });
  const update = () => { submit.disabled = !complete(request); };
  const fields = (request.questions || []).map((question) => questionField(request, question, update));
  update();
  const form = el("form", {
    onsubmit: async (event) => {
      event.preventDefault();
      if (!complete(request)) return;
      const picked = choicesOf(request.id);
      const questions = request.questions.map((question) => {
        const mine = picked[question.index];
        return Object.assign({ question: question.index, options: mine.options },
          mine.text.trim() ? { text: mine.text } : {});
      });
      submit.disabled = true;
      submit.textContent = "Sending…";
      error.hidden = true;
      try {
        await api(agentPath("answer"), { request: request.id, questions });
        delete state.choices[request.id];
        state.requestsKey = "";
        say("Answer sent");
        refresh();
      } catch (failure) {
        error.textContent = "The answer was not sent: " + failure.message;
        error.hidden = false;
        submit.textContent = "Send answer";
        update();
      }
    },
  }, fields, submit, error);
  return el("section", { class: "card ask", "data-request": request.id },
    el("h2", { text: (request.questions || []).length > 1 ? "Questions for you" : "Question for you" }), form);
}

function renderRequests(requests) {
  const box = document.getElementById("requests");
  if (!box) return;
  const key = JSON.stringify(requests);
  if (state.requestsKey === key) return;
  state.requestsKey = key;
  const open = new Set(requests.map((request) => request.id));
  for (const id of Object.keys(state.choices)) if (!open.has(id)) delete state.choices[id];
  box.replaceChildren(...requests.map(requestCard));
}

function entryNode(entry) {
  const text = typeof entry.text === "string" ? entry.text : "";
  switch (entry.kind) {
    case "user":
      return el("div", { class: "entry user", text: text.replace(/^> /, "") });
    case "answer":
      return el("div", { class: "entry answer", text: text.replace(/^> \(answered\) /, "Answered: ") });
    case "assistant":
      return el("div", { class: "entry assistant" }, text, entry.truncated ? el("span", { class: "cut", text: " … (shortened)" }) : null);
    case "tool":
    case "command":
      return el("div", { class: "entry " + entry.kind, text });
    case "notice":
      return el("div", { class: "entry notice", text: text.replace(/^! /, "") });
    case "turn-end":
    case "compaction":
      return el("div", { class: "entry mark", text: text.replace(/^-- | --$/g, "") });
    default:
      return text ? el("div", { class: "entry", text }) : null;
  }
}

function renderLog(entries) {
  const box = document.getElementById("log");
  if (!box) return;
  const key = entries.map((entry) => entry.id + ":" + (entry.text || "").length).join(",");
  if (state.logKey === key) return;
  const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
  state.logKey = key;
  const nodes = entries.map(entryNode).filter(Boolean);
  box.replaceChildren(...(nodes.length > 0 ? nodes : [el("p", { class: "empty", text: "Nothing said yet." })]));
  if (atBottom) window.scrollTo(0, document.body.scrollHeight);
}

function grow(area) {
  area.style.height = "auto";
  area.style.height = Math.min(area.scrollHeight + 2, window.innerHeight * 0.4) + "px";
}

function composer() {
  const id = state.agent;
  const input = el("textarea", {
    rows: 1, name: "message", placeholder: "Message " + current().name, "aria-label": "Message",
    value: state.drafts[id] || "",
    oninput: () => { state.drafts[id] = input.value; grow(input); button.disabled = !input.value.trim(); },
  });
  const button = el("button", { class: "send", type: "submit", "aria-label": "Send", disabled: !(state.drafts[id] || "").trim() },
    svg("M5 12h13M13 6l6 6-6 6"));
  const error = el("p", { class: "inline-error", role: "alert", hidden: true });
  const form = el("form", {
    onsubmit: async (event) => {
      event.preventDefault();
      const text = input.value;
      if (!text.trim()) return;
      button.disabled = true;
      input.readOnly = true;
      error.hidden = true;
      try {
        await api(agentPath("send"), { text });
        input.value = "";
        delete state.drafts[id];
        grow(input);
        say("Sent");
        refresh();
      } catch (failure) {
        error.textContent = "Not sent: " + failure.message;
        error.hidden = false;
        button.disabled = false;
      } finally {
        input.readOnly = false;
      }
    },
  }, input, button);
  return el("div", { class: "composer" }, error, form);
}

// --- the Orchestrator -------------------------------------------------------

const LANES = [
  ["answer", "Needs your answer"],
  ["inProgress", "In progress"],
  ["waiting", "Waiting"],
];
const TASK_STATUS = { answer: "Needs your answer", in_progress: "In progress", waiting: "Waiting" };
const TICK = "\x60";

// Markdown as far as a question needs it, built as nodes (never as HTML):
// paragraphs, headings, lists, quotes, code, tables, links, bold, code spans.
function inline(text) {
  const out = [];
  const pattern = new RegExp("(" + TICK + "[^" + TICK + "]+" + TICK + ")|\\*\\*([^*]+)\\*\\*|!\\[([^\\]]*)\\]\\([^)]*\\)|\\[([^\\]]+)\\]\\((https?://[^)\\s]+)\\)|(https?://[^\\s<>()]+)", "g");
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[1]) out.push(el("code", { text: match[1].slice(1, -1) }));
    else if (match[2]) out.push(el("strong", { text: match[2] }));
    else if (match[3] !== undefined) out.push(el("em", { text: "[picture" + (match[3] ? ": " + match[3] : "") + "]" }));
    else if (match[4]) out.push(el("a", { href: match[5], target: "_blank", rel: "noopener noreferrer", text: match[4] }));
    else out.push(el("a", { href: match[6], target: "_blank", rel: "noopener noreferrer", text: match[6] }));
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function markdown(source) {
  const box = el("div", { class: "md" });
  const lines = String(source || "").replace(/\r/g, "").split("\n");
  let i = 0;
  const fence = TICK + TICK + TICK;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") { i++; continue; }
    if (line.trim().startsWith(fence)) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) body.push(lines[i++]);
      i++;
      box.append(el("pre", {}, el("code", { text: body.join("\n") })));
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) { box.append(el("h4", {}, inline(heading[1]))); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      box.append(el("blockquote", {}, inline(body.join(" "))));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const cells = (row) => row.trim().slice(1, -1).split("|").map((cell) => cell.trim());
      const body = rows.filter((row) => !/^\s*\|[\s:|-]+\|\s*$/.test(row));
      box.append(el("table", {}, body.map((row, index) => el("tr", {},
        cells(row).map((cell) => el(index === 0 ? "th" : "td", {}, inline(cell)))))));
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && (bullet.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length > 0))) {
        if (bullet.test(lines[i])) items.push(lines[i].replace(bullet, ""));
        else items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
      box.append(el(ordered ? "ol" : "ul", {}, items.map((item) => el("li", {}, inline(item)))));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^#{1,6}\s/.test(lines[i]) && !bullet.test(lines[i])
      && !lines[i].trim().startsWith(fence) && !/^\s*[>|]/.test(lines[i])) para.push(lines[i++].trim());
    box.append(el("p", {}, inline(para.join(" "))));
  }
  return box;
}

// A long question is folded to its start, with a button for the rest.
function foldable(node) {
  const wrap = el("div", {}, node);
  if (String(node.textContent || "").length < 600) return wrap;
  node.classList.add("collapsed");
  const more = el("button", { type: "button", class: "more", text: "Show all",
    onclick: () => { node.classList.remove("collapsed"); more.remove(); } });
  wrap.append(more);
  return wrap;
}

function linksOf(links) {
  if (!links || links.length === 0) return null;
  return el("div", { class: "links" }, links.map((link) =>
    el("a", { href: link.url, target: "_blank", rel: "noopener noreferrer", text: link.label ? link.label + " — " + link.url : link.url })));
}

function picturesOf(question) {
  if (!question.pictures || question.pictures.length === 0) return null;
  return el("div", { class: "pictures" }, question.pictures.map((picture) => {
    const src = "/api/orchestrator/escalations/" + question.id + "/pictures/" + picture.n;
    return el("a", { href: src, target: "_blank", rel: "noopener" },
      el("img", { src, alt: picture.caption || picture.name, loading: "lazy" }),
      el("span", { text: picture.caption || picture.name }));
  }));
}

function answerOf(id) {
  if (!state.answers[id]) state.answers[id] = { option: null, text: "" };
  return state.answers[id];
}

// A choice as the window labels it: the recommended option marked 推奨,
// and "yes" with no option of its own named by what it does.
function choiceLabel(question, option) {
  const recommended = question.recommendation;
  if (!recommended) return option;
  if (option === question.yes) return "推奨: " + recommended.text;
  return option === recommended.option ? option + " (推奨)" : option;
}

function questionCard(question) {
  const mine = answerOf(question.id);
  const submit = el("button", { class: "primary", type: "submit", text: "Send answer" });
  const error = el("p", { class: "inline-error", role: "alert", hidden: true });
  const update = () => { submit.disabled = !(mine.option || mine.text.trim()); };
  const name = "esc-" + question.id;
  const options = (question.options || []).map((option) => el("label", { class: "option" },
    el("input", { type: "radio", name, value: option, checked: mine.option === option,
      onchange: () => { mine.option = option; update(); } }),
    el("span", { text: choiceLabel(question, option) })));
  const note = el("textarea", {
    class: "other", rows: 1, name: name + "-text", value: mine.text,
    placeholder: options.length > 0 ? "Or write an answer, or add a note" : "Your answer",
    "aria-label": "Your answer to: " + question.title,
    oninput: (event) => { mine.text = event.target.value; grow(event.target); update(); },
  });
  update();
  const form = el("form", {
    onsubmit: async (event) => {
      event.preventDefault();
      const text = [mine.option, mine.text.trim()].filter(Boolean).join("\n\n");
      if (!text) return;
      submit.disabled = true;
      submit.textContent = "Sending…";
      error.hidden = true;
      try {
        await api("/api/orchestrator/escalations/" + question.id + "/answer", { text, choice: mine.option || undefined });
        delete state.answers[question.id];
        state.questionsKey = "";
        say("Answer sent");
        refresh();
      } catch (failure) {
        error.textContent = "The answer was not sent: " + sentence(failure.message);
        error.hidden = false;
        submit.textContent = "Send answer";
        update();
      }
    },
  }, options, note, submit, error);
  const recommended = question.recommendation;
  return el("section", { class: "card ask question", "data-escalation": String(question.id) },
    el("button", { type: "button", class: "task-ref more", text: "%" + question.taskId + " · " + question.taskTitle,
      onclick: () => showTask(question.taskId) }),
    el("h3", { text: question.title }),
    el("div", { class: "chips" },
      question.review ? el("span", { class: "pill new", text: "Review" }) : null,
      question.byDevhub ? el("span", { class: "pill ask", text: "From DevHub" }) : null,
      el("span", { class: "pill", text: ago(question.at) })),
    foldable(markdown(question.body)),
    picturesOf(question),
    linksOf(question.links),
    recommended ? el("div", { class: "recommend" },
      el("strong", { text: "Recommended: " }), recommended.text,
      el("div", { text: recommended.reversible ? "Can be undone" + (recommended.undo ? ": " + recommended.undo : ".") : "Cannot be undone." })) : null,
    form);
}

function taskRow(task) {
  const live = (task.agents || []).filter((agent) => agent.live);
  return el("button", { type: "button", class: "task" + (task.status === "answer" ? " answer" : ""), "data-task": String(task.id),
    onclick: () => showTask(task.id) },
    el("span", { class: "id", text: "%" + task.id }),
    el("span", { class: "name", text: task.title }),
    el("span", { class: "meta" },
      task.questions > 0 ? el("span", { class: "pill ask", text: task.questions === 1 ? "1 question" : task.questions + " questions" }) : null,
      live.length > 0 ? el("span", { text: live.map((agent) => agent.name).join(", ") }) : null,
      task.needsAction ? el("span", { class: "label s-error", text: task.needsAction }) : null),
);
}

// The questions are redrawn only when they change, so that a poll never
// takes the field being written in (or the keyboard) away; the lanes are
// redrawn every time.
function renderOrch() {
  const orch = state.orch;
  if (!orch) return;
  if (!orch.lanes) {
    main.replaceChildren(el("p", { class: "empty", text: "DevHub's Orchestrator has not started." }), footer());
    state.questionsKey = "";
    return;
  }
  let questions = document.getElementById("questions");
  let lanes = document.getElementById("lanes");
  if (!questions || !lanes) {
    questions = el("div", { id: "questions" });
    lanes = el("div", { id: "lanes" });
    main.replaceChildren(questions, lanes);
    state.questionsKey = "";
  }
  const key = JSON.stringify(orch.questions.map((question) => [question.id, question.state, question.body.length]));
  if (state.questionsKey !== key) {
    state.questionsKey = key;
    const open = new Set(orch.questions.map((question) => question.id));
    for (const id of Object.keys(state.answers)) if (!open.has(Number(id))) delete state.answers[id];
    questions.replaceChildren(
      el("h2", { class: "section-title" }, "Questions for you", el("span", { class: "count", text: String(orch.questions.length) })),
      ...(orch.questions.length === 0 ? [el("p", { class: "empty", text: "Nothing is waiting on you." })] : orch.questions.map(questionCard)));
  }
  const sections = [];
  for (const [lane, label] of LANES) {
    const tasks = orch.lanes[lane] || [];
    if (tasks.length === 0) continue;
    const head = el("h2", { class: "section-title" }, label, el("span", { class: "count", text: String(tasks.length) }));
    const list = el("div", { class: "list" }, tasks.map(taskRow));
    sections.push(head, list);
  }
  lanes.replaceChildren(...sections, footer());
}

async function refreshOrch() {
  const [orch, list] = await Promise.all([api("/api/orchestrator"), api("/api/agents").catch(() => null)]);
  state.orch = orch;
  if (list && Array.isArray(list.agents)) { state.agents = list.agents; badge("badge-agents", state.agents.filter(needsYou).length); }
  badge("badge-orch", (orch.questions || []).length);
  if (state.view !== "orch") return;
  const mode = orch.running ? (orch.paused ? "Paused" : "Mode: " + orch.mode) : "Not running";
  setHeader("Orchestrator", mode, false);
  renderOrch();
}

function showOrch() {
  state.lastOk = null;
  state.view = "orch";
  state.tab = "orch";
  state.task = null;
  state.questionsKey = "";
  main.className = "";
  setHeader("Orchestrator", "", false);
  main.replaceChildren();
  if (state.orch && state.orch.questions) renderOrch();
  else main.replaceChildren(el("div", { class: "list" }, el("div", { class: "skeleton" }), el("div", { class: "skeleton" })));
  refresh();
}

function showTask(id) {
  state.lastOk = null;
  state.view = "task";
  state.tab = "orch";
  state.task = id;
  state.questionsKey = "";
  main.className = "";
  setHeader("%" + id, "", true);
  main.replaceChildren(el("div", { class: "list" }, el("div", { class: "skeleton" })));
  window.scrollTo(0, 0);
  refresh();
}

async function refreshTask() {
  const detail = await api("/api/orchestrator/tasks/" + state.task);
  if (state.view !== "task") return;
  const task = detail.task;
  setHeader("%" + task.id + " " + task.title, TASK_STATUS[task.status] || task.status, true);
  const open = detail.escalations.filter((each) => each.state === "open");
  let top = document.getElementById("task-top");
  let questions = document.getElementById("questions");
  let rest = document.getElementById("task-rest");
  if (!top || !questions || !rest) {
    top = el("div", { id: "task-top" });
    questions = el("div", { id: "questions" });
    rest = el("div", { id: "task-rest" });
    main.replaceChildren(top, questions, rest);
    state.questionsKey = "";
  }
  const agents = task.agents || [];
  put(top,
    linksOf(detail.links),
    agents.length > 0 ? el("h2", { class: "section-title", text: "Agents" }) : null,
    agents.length > 0 ? el("div", { class: "list" }, agents.map((agent) => agent.live
      ? el("button", { type: "button", class: "agent s-" + (agent.status || "idle"), "data-agent": agent.id, onclick: () => showAgent(agent.id) },
          el("span", { class: "dot" }), el("span", { class: "name", text: agent.name }), el("span", { class: "since", text: "" }),
          el("span", { class: "meta" }, el("span", { class: "label", text: STATUS[agent.status] || agent.status || "Open" })))
      : el("div", { class: "agent s-idle" }, el("span", { class: "dot" }), el("span", { class: "name", text: agent.name }), el("span", { class: "since", text: "" }),
          el("span", { class: "meta" }, el("span", { text: "Stopped" }))))) : null);
  const key = JSON.stringify(open.map((question) => [question.id, question.body.length]));
  if (state.questionsKey !== key) {
    state.questionsKey = key;
    questions.replaceChildren(
      ...(open.length > 0 ? [el("h2", { class: "section-title" }, "Questions for you", el("span", { class: "count", text: String(open.length) }))] : []),
      ...open.map(questionCard));
  }
  put(rest,
    open.length === 0 && agents.length === 0 ? el("p", { class: "empty", text: "Nothing recorded for this task yet." }) : null);
}

back.addEventListener("click", () => {
  if (state.view === "task" || state.tab === "orch") showOrch();
  else showList();
});
for (const button of tabs.querySelectorAll("button")) {
  button.addEventListener("click", () => {
    if (button.dataset.tab === "orch") showOrch();
    else showList();
    window.scrollTo(0, 0);
  });
}

// --- start ------------------------------------------------------------------

// A link from DevHub's QR code ends in #signin=<code>: redeemed once, then
// cleaned from the address bar (and from the history).
const code = new URLSearchParams(location.hash.slice(1)).get("signin");
if (code) {
  history.replaceState(null, "", location.pathname);
  signIn(code);
} else {
  showList();
}
})();
`;
