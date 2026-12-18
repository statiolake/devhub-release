/**
 * The Agent panes' zoom, said for a moment when it changes: `150%`, in a
 * small badge at the top of the page, gone after `SHOWN_MS`.
 *
 * Installed by the pages the zoom scales (the terminal pages and the
 * conversations), outside React, as the monospace family is. Only a change
 * is said: the zoom a page loads at is the one it had, and saying it on every
 * load would put a badge on each pane at every launch. The page is itself
 * zoomed (`model/terminalZoom.ts`), so the badge is set at the zoom's inverse
 * to be the same size at every step.
 */

import type { AppearanceBridge } from "../ipc/contract";
import type { AppAppearance } from "../ipc/appShell";
import { pageBridge } from "./bridge";
import { floatLayer } from "./window/floats";

/** How long the badge stays up after the last change. */
export const SHOWN_MS = 900;

/** What the badge says for a zoom factor. */
export function zoomLabel(factor: number): string {
  return `${String(Math.round(factor * 100))}%`;
}

export function installZoomIndicator(document: Document): () => void {
  const bridge = pageBridge<AppearanceBridge>("current");
  let lastSequence = -1;
  let zoom: number | undefined;
  let badge: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (factor: number) => {
    if (badge === undefined) {
      badge = document.createElement("div");
      badge.className = "zoom-indicator";
      badge.setAttribute("role", "status");
      Object.assign(badge.style, {
        position: "fixed",
        top: "0",
        left: "50%",
        zIndex: "var(--z-tooltip)",
        pointerEvents: "none",
        borderRadius: "var(--radius-medium)",
        // Lifted off whatever is under it, in either scheme: the terminal's
        // ground is close to `--surface` in Dark.
        background:
          "color-mix(in srgb, var(--primary, #000) 16%, var(--surface, #fff))",
        border:
          "1px solid color-mix(in srgb, var(--primary, #000) 22%, transparent)",
        color: "var(--primary, #000)",
        boxShadow: "0 1px 2px rgba(0,0,0,.15), 0 2px 6px rgba(0,0,0,.1)",
        fontFamily: "system-ui, sans-serif",
        fontWeight: "600",
        fontVariantNumeric: "tabular-nums",
        transition: "opacity 150ms linear",
      } satisfies Partial<CSSStyleDeclaration>);
      // A float of the window's (`window/floats.ts`).
      floatLayer(document).append(badge);
    }
    // The page is zoomed by `factor`; the badge is not.
    const px = (n: number) => `${String(n / factor)}px`;
    Object.assign(badge.style, {
      fontSize: px(12),
      padding: `${px(3)} ${px(8)}`,
      marginTop: px(8),
      transform: "translateX(-50%)",
      opacity: "1",
    });
    badge.textContent = zoomLabel(factor);
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      if (badge !== undefined) badge.style.opacity = "0";
    }, SHOWN_MS);
  };
  const apply = (appearance: AppAppearance) => {
    if (appearance.sequence < lastSequence) return;
    lastSequence = appearance.sequence;
    const factor = appearance.terminalZoom;
    if (zoom !== undefined && factor !== zoom) show(factor);
    zoom = factor;
  };
  const dispose = bridge.onAppearance(apply);
  void bridge.getAppearance().then(apply);
  return () => {
    dispose();
    if (timer !== undefined) clearTimeout(timer);
    badge?.remove();
  };
}
