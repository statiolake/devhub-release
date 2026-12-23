import { arrive, leave } from "/.devhub/parts.js";

const $ = (id) => document.getElementById(id);

/** Chooses one of a set, as its `click` says. */
function choose(set, member, attribute) {
  for (const one of set.querySelectorAll(`[${attribute}]`))
    one.setAttribute(attribute, String(one === member));
}

$("layout").addEventListener("click", (event) => {
  const one = event.target.closest("[role=radio]");
  if (one !== null) choose($("layout"), one, "aria-checked");
});

document.querySelector(".dh-tabs").addEventListener("click", (event) => {
  const one = event.target.closest("[role=tab]");
  if (one === null) return;
  choose(event.currentTarget, one, "aria-selected");
  for (const tab of event.currentTarget.children)
    tab.toggleAttribute("data-current", tab.contains(one));
});

$("tree").addEventListener("click", (event) => {
  const item = event.target.closest("[role=treeitem]");
  if (item === null) return;
  if (item.hasAttribute("aria-expanded")) {
    const open = item.getAttribute("aria-expanded") === "true";
    item.setAttribute("aria-expanded", String(!open));
    item.querySelector("[role=group]").hidden = open;
    return;
  }
  choose($("tree"), item, "aria-selected");
  for (const one of $("tree").querySelectorAll("[role=treeitem]"))
    one.toggleAttribute("data-current", one === item);
});
$("tree").querySelector("[role=treeitem]").tabIndex = 0;

document.querySelector("[data-toggle]").addEventListener("click", (event) => {
  const row = event.currentTarget;
  row.setAttribute(
    "aria-checked",
    String(row.getAttribute("aria-checked") !== "true"),
  );
});

$("ask").addEventListener("click", () => $("dialog").showModal());

$("busy").addEventListener("click", (event) => {
  const button = event.currentTarget;
  button.setAttribute("data-busy", "");
  setTimeout(() => button.removeAttribute("data-busy"), 1500);
});

const STATES = ["working", "asking", "done", "failed", "unread", "idle"];
for (const status of STATES) {
  const mark = document.createElement("dh-status");
  mark.setAttribute("status", status);
  mark.toggleAttribute("worded", true);
  $("statuses").append(mark);
}
$("reload").addEventListener("click", () => {
  const mark = $("turning");
  mark.setAttribute(
    "status",
    mark.getAttribute("status") === "done" ? "working" : "done",
  );
});

let made = 0;
$("add").addEventListener("click", () => {
  made += 1;
  const row = document.createElement("button");
  row.className = "dh-row";
  row.textContent = `行 ${String(made)}（押すと去る）`;
  row.addEventListener("click", () => {
    row.inert = true;
    const going = leave(row);
    if (going === undefined) row.remove();
    else void going.finished.then(() => row.remove());
  });
  $("rows").append(row);
  arrive(row);
});
