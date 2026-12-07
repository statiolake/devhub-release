/**
 * How the phone's page learns where it stands before it draws DevHub
 * (`docs/web-ui.md`, "When the page cannot start"): signed in, signed out,
 * or not able to reach DevHub at all.
 *
 * The three are kept apart because each is drawn differently, and because
 * the third is the one a phone meets most: a page reloaded as the phone
 * comes back from the background often asks before its network (Tailscale
 * above all) is back. A request that fails, hangs or meets a server in
 * front of DevHub (`tailscale serve` answering 502 while DevHub restarts) is
 * not a sign-in that ended, and saying "scan a QR code" for it would send
 * the person to the wrong fix; a page that waited on it without a word drew
 * nothing at all, which on a phone in dark mode is a black screen.
 */

import { describeFailure } from "../model/describeFailure";

/** How long a request the page starts with may take before it is said to have failed. */
export const START_TIMEOUT_MS = 15_000;

export type Standing =
  | { readonly kind: "signed-in" }
  | { readonly kind: "signed-out"; readonly message: string }
  | { readonly kind: "unreachable"; readonly message: string };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface StartOptions {
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
}

/** The server's own sentence, if its body has one. */
async function said(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
  };
  return typeof body.error === "string" ? body.error : undefined;
}

/**
 * One request, answered within the time allowed: the response, or why there
 * is none, worded for the page.
 */
async function ask(
  path: string,
  init: RequestInit,
  options: StartOptions,
): Promise<Response | Standing> {
  const fetchImpl = options.fetch ?? ((input, given) => fetch(input, given));
  const timeoutMs = options.timeoutMs ?? START_TIMEOUT_MS;
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, timeoutMs);
  try {
    return await fetchImpl(path, { ...init, signal: abort.signal });
  } catch (error: unknown) {
    return {
      kind: "unreachable",
      message: timedOut
        ? `DevHub did not answer within ${String(timeoutMs / 1000)} s.`
        : `DevHub cannot be reached (${describeFailure(error)}).`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** A status that is not DevHub's answer about the sign-in. */
function unreachable(
  response: Response,
  message: string | undefined,
): Standing {
  return {
    kind: "unreachable",
    message:
      message ??
      `DevHub did not answer (HTTP ${String(response.status)}). It may be restarting.`,
  };
}

/** Redeem the one-time code a QR code carried. */
export async function redeemSignInCode(
  code: string,
  options: StartOptions = {},
): Promise<Standing> {
  const response = await ask(
    "/api/signin",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    },
    options,
  );
  if (!(response instanceof Response)) return response;
  if (response.ok) return { kind: "signed-in" };
  const message = await said(response);
  // 400 and 401 are DevHub's own refusals of the code.
  if (response.status === 400 || response.status === 401)
    return {
      kind: "signed-out",
      message: message ?? "This QR code did not sign in.",
    };
  return unreachable(response, message);
}

/** Whether this phone is signed in; only a 401 says it is not. */
export async function checkSession(
  options: StartOptions = {},
): Promise<Standing> {
  const response = await ask("/api/session", {}, options);
  if (!(response instanceof Response)) return response;
  if (response.ok) return { kind: "signed-in" };
  const message = await said(response);
  if (response.status === 401)
    return {
      kind: "signed-out",
      message: message ?? "Sign in by scanning the QR code in DevHub.",
    };
  return unreachable(response, message);
}
