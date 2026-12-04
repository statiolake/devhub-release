/**
 * The one piece of the Workspace's browser on the phone (`docs/web-ui.md`,
 * "The browser"): what its Agents may do with it — Full Access, Secret
 * Containers Only or OFF, as the right area's tab row offers it — and a
 * stop, now, of what they are doing with it (the mode to OFF: the browser's
 * kill switch, `docs/browser.md`). The pages themselves are the desktop's.
 *
 * A button in the conversation's bar says the mode; it opens the panel
 * under the bar.
 */

import { useEffect, useId, useState } from "react";
import type { BrowserChromeWire } from "../ipc/contract";
import { pageBridge } from "../shell/bridge";
import { BROWSER_MODES } from "../shell/side/browserModes";
import type { WebBridge } from "./bridge";

function web(): WebBridge["web"] {
  return pageBridge<WebBridge>("web").web;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Workspace's browser as it is now, kept current by its pushes. */
function useBrowser(workspaceId: string): {
  readonly browser: BrowserChromeWire | undefined;
  readonly problem: string | undefined;
  readonly setProblem: (problem: string | undefined) => void;
} {
  const [browser, setBrowser] = useState<BrowserChromeWire | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    setBrowser(undefined);
    const api = web();
    const off = api.onBrowser(workspaceId, (next) => {
      if (live) setBrowser(next);
    });
    api.browser(workspaceId).then(
      (first) => {
        if (live) setBrowser((now) => now ?? first);
      },
      (error: unknown) => {
        if (live) setProblem(message(error));
      },
    );
    return () => {
      live = false;
      off();
    };
  }, [workspaceId]);
  return { browser, problem, setProblem };
}

/** The mode in a word, for the bar. */
const SHORT: Readonly<Record<BrowserChromeWire["mode"], string>> = {
  full: "Full",
  secret: "Secret",
  off: "OFF",
};

/** The bar's button and, open, its panel. */
export function BrowserControl({
  workspaceId,
}: {
  readonly workspaceId: string;
}) {
  const [open, setOpen] = useState(false);
  const { browser, problem, setProblem } = useBrowser(workspaceId);
  const panel = useId();
  const using = browser?.driving === true && browser.holder === "agent";
  return (
    <>
      <button
        type="button"
        className="web-button web-browser-button"
        aria-expanded={open}
        aria-controls={panel}
        data-using={using ? "" : undefined}
        onClick={() => setOpen((now) => !now)}
      >
        Browser
        {browser === undefined ? null : (
          <span className="web-browser-mode-tag">{SHORT[browser.mode]}</span>
        )}
      </button>
      {open ? (
        <div
          id={panel}
          className="web-browser-panel"
          role="region"
          aria-label="Browser"
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
        >
          {problem === undefined ? null : (
            <p className="web-browser-problem" role="alert">
              {problem}
            </p>
          )}
          {browser === undefined ? (
            problem === undefined ? (
              <p className="web-browser-note">Reading the browser…</p>
            ) : null
          ) : (
            <BrowserPanel
              workspaceId={workspaceId}
              browser={browser}
              fail={(error) => setProblem(message(error))}
              clear={() => setProblem(undefined)}
            />
          )}
        </div>
      ) : null}
    </>
  );
}

function BrowserPanel({
  workspaceId,
  browser,
  fail,
  clear,
}: {
  readonly workspaceId: string;
  readonly browser: BrowserChromeWire;
  readonly fail: (error: unknown) => void;
  readonly clear: () => void;
}) {
  const name = useId();
  const using = browser.driving && browser.holder === "agent";
  return (
    <>
      <fieldset className="web-modes">
        <legend>What Agents may do with this Workspace's browser</legend>
        {BROWSER_MODES.map((one) => (
          <label key={one.mode} className="web-mode">
            <input
              type="radio"
              name={name}
              value={one.mode}
              checked={browser.mode === one.mode}
              onChange={() => {
                clear();
                web().setBrowserMode(workspaceId, one.mode).catch(fail);
              }}
            />
            {one.label}
          </label>
        ))}
      </fieldset>
      <p className="web-browser-note">
        {browser.holder === "person"
          ? "You have the browser on the desktop."
          : using
            ? `${browser.actor ?? "An Agent"} is using it${browser.lastAction === undefined ? "" : `: ${browser.lastAction}`}.`
            : "No Agent is using it now."}
      </p>
      <button
        type="button"
        className="web-button web-browser-stop"
        data-tone="danger"
        disabled={browser.mode === "off"}
        onClick={() => {
          clear();
          web().stopBrowser(workspaceId).catch(fail);
        }}
      >
        Stop browser use now
      </button>
      <p className="web-browser-note">
        {browser.mode === "off"
          ? "Agents cannot use this browser: it is OFF."
          : "Stops what this Workspace's Agents are doing with the browser at once and switches it OFF. Its tabs stay as they are."}
      </p>
    </>
  );
}
