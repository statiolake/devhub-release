/**
 * General → Phone: signing a phone in to DevHub's page for a phone
 * (`docs/web-ui.md`).
 *
 * "Show QR code" asks main for a one-time sign-in code and draws it as a QR
 * code (`ipc/web.ts`): the phone's camera opens the page with it and the
 * page signs in for a week. The code is good for a few minutes and once; it
 * is replaced by a new one when it runs out while still shown. Below it, the
 * phones signed in and when each one's sign-in ends, and a button that signs
 * them all out. A failure is said under the row it happened in.
 */

import { useCallback, useEffect, useState } from "react";
import type {
  WebCodeWire,
  WebResult,
  WebSignInApi,
  WebStatusWire,
} from "../ipc/web";
import { Group, Row } from "./controls";
import { failureWords } from "../shell/failure";

function when(ms: number): string {
  return new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

function reasonOf(failure: unknown): string {
  return failureWords(failure);
}

/** The QR code, drawn as one path of squares on a white field. */
export function QrCode({ modules }: { readonly modules: readonly string[] }) {
  const size = modules.length;
  const quiet = 4;
  let path = "";
  modules.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "1")
        path += `M${String(x + quiet)} ${String(y + quiet)}h1v1h-1z`;
    }
  });
  const whole = size + quiet * 2;
  return (
    <svg
      className="sf-qr"
      role="img"
      aria-label="QR code for signing in on a phone"
      viewBox={`0 0 ${String(whole)} ${String(whole)}`}
      width={240}
      height={240}
      shapeRendering="crispEdges"
    >
      <rect width={whole} height={whole} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

export function PhoneGroup({ client }: { readonly client: WebSignInApi }) {
  const [status, setStatus] = useState<WebStatusWire>();
  const [statusError, setStatusError] = useState<string>();
  const [code, setCode] = useState<WebCodeWire>();
  const [codeError, setCodeError] = useState<string>();
  const [signOutError, setSignOutError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(() => {
    void client.status().then(
      (next) => {
        setStatus(next);
        setStatusError(undefined);
      },
      (failure: unknown) => {
        setStatusError(reasonOf(failure));
      },
    );
  }, [client]);

  useEffect(load, [load]);

  const show = useCallback(() => {
    setCodeError(undefined);
    void client.showCode().then(
      (result: WebResult<WebCodeWire>) => {
        if (result.ok) {
          setNow(Date.now());
          setCode(result.value);
        } else {
          setCode(undefined);
          setCodeError(result.reason);
        }
      },
      (failure: unknown) => {
        setCode(undefined);
        setCodeError(reasonOf(failure));
      },
    );
  }, [client]);

  // While a code is shown: count down, take a new one when it runs out, and
  // read the phones again so the one that just signed in shows.
  useEffect(() => {
    if (code === undefined) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= code.expiresAt) show();
      load();
    }, 3_000);
    return () => {
      clearInterval(timer);
    };
  }, [code, show, load]);

  if (status === undefined) {
    return statusError === undefined ? null : (
      <Group heading="Phone">
        <Row label="Status" help={statusError}>
          <span>Couldn’t read the page for a phone.</span>
        </Row>
      </Group>
    );
  }

  const left = code === undefined ? 0 : Math.max(0, code.expiresAt - now);
  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);

  return (
    <Group
      heading="Phone"
      note="A phone opens DevHub’s page for a phone (its Agents and the Orchestrator) by reading this QR code with its camera. It stays signed in for 7 days, also across restarts; within the last day the page asks for a new code. The code works once, for 5 minutes, and only this window can show one."
    >
      <Row label="Page" help={status.problem ?? statusError}>
        <span>
          {!status.enabled
            ? "Off — set [web] enabled = true in settings.toml and restart DevHub."
            : status.url !== undefined
              ? status.url
              : "Not running"}
        </span>
      </Row>
      {status.enabled ? (
        <Row label="Sign in" help={codeError ?? code?.warning}>
          {code === undefined ? (
            <button
              type="button"
              className="mac-button"
              disabled={status.listening === undefined}
              onClick={show}
            >
              Show QR code
            </button>
          ) : (
            <div className="sf-qr-box">
              <QrCode modules={code.modules} />
              <span className="mac-caption">
                Good for {String(minutes)}:{String(seconds).padStart(2, "0")}
                {" — "}a new code follows when it runs out.
              </span>
              <button
                type="button"
                className="mac-button"
                onClick={() => {
                  setCode(undefined);
                }}
              >
                Hide
              </button>
            </div>
          )}
        </Row>
      ) : null}
      <Row label="Signed in" help={signOutError}>
        <div className="sf-phone-sessions">
          {status.sessions.length === 0 ? (
            <span>No phone</span>
          ) : (
            <ul>
              {status.sessions.map((each) => (
                <li key={each.createdAt}>
                  Since {when(each.createdAt)}, until {when(each.expiresAt)}
                </li>
              ))}
            </ul>
          )}
          {status.sessions.length > 0 ? (
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                setSignOutError(undefined);
                void client.signOutAll().then(
                  (result) => {
                    if (result.ok) setStatus(result.value);
                    else setSignOutError(result.reason);
                  },
                  (failure: unknown) => {
                    setSignOutError(reasonOf(failure));
                  },
                );
              }}
            >
              Sign out every phone
            </button>
          ) : null}
        </div>
      </Row>
    </Group>
  );
}
