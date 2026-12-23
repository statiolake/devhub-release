// @vitest-environment jsdom
/** The parts that are elements, and the menus, as a frame's script has them. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { templates } from "./templates";
import { installMenus } from "./menus";

const failed: string[] = [];
beforeAll(async () => {
  // What the build puts in the script (`build-frame-parts.mjs`).
  vi.stubGlobal("__DEVHUB_PART_TEMPLATES__", templates());
  vi.stubGlobal("reportError", (error: Error) => failed.push(error.message));
  const { defineElements } = await import("./elements");
  defineElements();
});
afterEach(() => {
  document.body.replaceChildren();
  failed.length = 0;
});

function draw(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
}

describe("a state's mark", () => {
  it("is named by its word, draws it when asked, and says why", () => {
    const mark = draw('<dh-status status="done"></dh-status>');
    expect(mark.textContent).toBe("");
    expect(mark.firstElementChild!.getAttribute("aria-label")).toBe("完了");
    mark.setAttribute("why", "3 件");
    mark.toggleAttribute("worded", true);
    expect(mark.textContent).toBe("完了");
    expect(mark.firstElementChild!.getAttribute("aria-label")).toBe(
      "完了: 3 件",
    );
  });

  it("turns when the state changes, and only then", () => {
    const mark = draw('<dh-status status="working"></dh-status>');
    mark.setAttribute("why", "読み込み");
    expect(mark.querySelector(".mac-status-was")).toBeNull();
    mark.setAttribute("status", "done");
    const was = mark.querySelector(".mac-status-was")!;
    was.dispatchEvent(new Event("animationend"));
    expect(mark.querySelector(".mac-status-was")).toBeNull();
  });

  it("says a state there is none of, with those there are", () => {
    draw('<dh-status status="busy"></dh-status>');
    expect(failed[0]).toContain('status="busy"');
    expect(failed[0]).toContain("working");
  });
});

describe("what an area is without", () => {
  it("draws its words before the page's own answers, which stay the page's", () => {
    const empty = draw(
      '<dh-empty heading="なし" message="まだ"><button>足す</button></dh-empty>',
    );
    const button = empty.querySelector("button")!;
    empty.setAttribute("message", "いまは");
    expect(empty.lastElementChild).toBe(button);
    expect(empty.textContent).toContain("いまは");
    expect(empty.textContent).not.toContain("まだ");
  });

  it("a wait's words change without starting it again", () => {
    const wait = draw('<dh-wait label="一"></dh-wait>');
    const drawn = wait.firstElementChild;
    wait.setAttribute("label", "二");
    expect(wait.firstElementChild).toBe(drawn);
    expect(wait.textContent).toContain("二");
  });
});

describe("a splitter", () => {
  it("resizes the area it names by the arrows, within its limits, and says it", () => {
    draw(
      '<div><div id="side"></div><dh-splitter for="side" min="100" max="110"></dh-splitter></div>',
    );
    const side = document.getElementById("side")!;
    side.getBoundingClientRect = () => ({ width: 100, height: 0 }) as DOMRect;
    side.parentElement!.getBoundingClientRect = () =>
      ({ width: 1000, height: 0 }) as DOMRect;
    let said = 0;
    document.addEventListener(
      "dh-resize",
      () => {
        said += 1;
      },
      { once: true },
    );
    document.querySelector("dh-splitter")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(side.style.flex).toBe("0 0 110px");
    expect(said).toBe(1);
  });

  it("that names nothing says so", () => {
    draw('<dh-splitter for="nowhere"></dh-splitter>');
    document
      .querySelector("dh-splitter")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    expect(failed[0]).toContain('for="nowhere"');
  });
});

describe("a menu", () => {
  it("is away before the page hears the choice, and stays for a checked row", () => {
    const uninstall = installMenus(document);
    const menu = draw(
      '<div popover role="menu"><button role="menuitem">a</button><button role="menuitemcheckbox">b</button></div>',
    );
    const order: string[] = [];
    menu.hidePopover = () => order.push("away");
    const closest = Element.prototype.closest;
    // jsdom knows no `:popover-open`.
    vi.spyOn(Element.prototype, "closest").mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return closest.call(this, selector.replace(":popover-open", ""));
    });
    menu.addEventListener("click", () => order.push("chosen"));
    const [one, checked] = menu.querySelectorAll("button");
    one!.click();
    checked!.click();
    expect(order).toEqual(["away", "chosen", "chosen"]);
    vi.restoreAllMocks();
    uninstall();
  });
});
