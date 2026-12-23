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

import { NOT_REACHED, noAnswerIn } from "./linkWords";
import {
  NOT_SIGNED_IN,
  NO_STREAM,
  REFUSED,
  ANOTHER_BUILD,
  CALL_AT,
  SESSION_AT,
  SIGN_IN_AT,
  SIGN_OUT_AT,
  type CallAskWire,
  PHONE_STREAM_CALLS,
  SIGN_IN_BY_CODE,
  type SignedInWire,
  STREAM_ALIVE,
  wireStringify,
} from "../ipc/webWire";
import { failureStack, isAppError } from "../model/failure";
import { failureWords } from "../shell/failure";
import { askDevHub, type Fetch } from "./build";
import { listenedFor } from "./listenedFor";
import { forgetSecret, keepSecret } from "./pageSecret";

/** How long a request the page starts with may take before it is said to have failed. */
export const START_TIMEOUT_MS = 15_000;

export type StartStanding =
  | { readonly kind: "signed-in" }
  | { readonly kind: "signed-out"; readonly message: string }
  /** DevHub is there, and is of another build than the page: it answers nothing the page asks. */
  | { readonly kind: "another-build"; readonly message: string }
  | Unreachable;

export interface Unreachable {
  readonly kind: "unreachable";
  readonly message: string;
  /** Nobody said anything in time. */
  readonly silent?: boolean;
}

export interface StartOptions {
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
  /** Calls the request off. */
  readonly signal?: AbortSignal;
}

/** The server's own sentence, if its body has one. */
async function said(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
  };
  return isAppError(body.error) ? failureWords(body.error) : undefined;
}

/**
 * One request, answered within the time allowed: the response, or why there
 * is none, worded for the page.
 */
export async function askServer(
  path: string,
  init: RequestInit,
  options: StartOptions,
): Promise<Response | Unreachable> {
  const fetchImpl = options.fetch ?? askDevHub;
  const timeoutMs = options.timeoutMs ?? START_TIMEOUT_MS;
  const abort = new AbortController();
  const calledOff = () => {
    abort.abort();
  };
  options.signal?.addEventListener("abort", calledOff);
  let timedOut = false;
  const callOff = listenedFor(timeoutMs, () => {
    timedOut = true;
    abort.abort();
  });
  try {
    return await fetchImpl(path, { ...init, signal: abort.signal });
  } catch (error: unknown) {
    if (!timedOut && options.signal?.aborted !== true)
      console.warn(`${path}:`, failureStack(error));
    return {
      kind: "unreachable",
      message: timedOut ? noAnswerIn(timeoutMs) : NOT_REACHED,
      silent: timedOut,
    };
  } finally {
    options.signal?.removeEventListener("abort", calledOff);
    callOff();
  }
}

/** A status that is not DevHub's answer about the sign-in. */
function notAnswered(
  response: Response,
  message: string | undefined,
): Exclude<StartStanding, { readonly kind: "signed-in" | "signed-out" }> {
  if (response.status === ANOTHER_BUILD && message !== undefined)
    return { kind: "another-build", message };
  return {
    kind: "unreachable",
    message:
      message ??
      `DevHub が応答しませんでした（HTTP ${String(response.status)}）。再起動中かもしれません。`,
  };
}

/** Redeem the one-time code a QR code carried. */
export async function redeemSignInCode(
  code: string,
  options: StartOptions = {},
): Promise<StartStanding> {
  const response = await askServer(
    SIGN_IN_AT,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    },
    options,
  );
  if (!(response instanceof Response)) return response;
  if (response.ok) {
    const { secret } = (await response.json()) as SignedInWire;
    try {
      keepSecret(secret);
    } catch (error: unknown) {
      console.warn("the sign-in could not be kept:", failureStack(error));
      return {
        kind: "signed-out",
        message:
          "このブラウザがページのデータを保存できないため、サインインできませんでした。プライベートブラウズを終了するか、サイトデータの保存を許可してから、DevHub で新しい QR コードを読み取ってください。",
      };
    }
    return { kind: "signed-in" };
  }
  const message = await said(response);
  // DevHub's own refusals of the code.
  if (response.status === REFUSED || response.status === NOT_SIGNED_IN)
    return {
      kind: "signed-out",
      message: message ?? "この QR コードではサインインできませんでした。",
    };
  return notAnswered(response, message);
}

/**
 * Whether the phone is signed in as the page begins, with the code its
 * address carried, if it did. A code refused is no reason to stop a phone
 * that is signed in: the link that signed it in, opened again, is one.
 */
export async function beginSignedIn(
  code: string | undefined,
  options: StartOptions = {},
): Promise<StartStanding> {
  if (code === undefined) return checkSession(options);
  const redeemed = await redeemSignInCode(code, options);
  if (redeemed.kind !== "signed-in" && redeemed.kind !== "signed-out")
    return redeemed;
  const session = await checkSession(options);
  return redeemed.kind === "signed-out" && session.kind === "signed-out"
    ? redeemed
    : session;
}

/** End this phone's sign-in. One that has ended already is ended. */
export async function signOut(
  options: StartOptions = {},
): Promise<StartStanding> {
  const response = await askServer(
    SIGN_OUT_AT,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
    options,
  );
  if (!(response instanceof Response)) return response;
  if (response.ok || response.status === NOT_SIGNED_IN) {
    forgetSecret();
    return { kind: "signed-out", message: "サインアウトしました。" };
  }
  return notAnswered(response, await said(response));
}

/** Whether this phone is signed in; only `NOT_SIGNED_IN` says it is not. */
export async function checkSession(
  options: StartOptions = {},
): Promise<StartStanding> {
  const response = await askServer(SESSION_AT, {}, options);
  if (!(response instanceof Response)) return response;
  return response.ok ? { kind: "signed-in" } : notSignedIn(response);
}

/** Where the page stands by an answer that is a refusal. */
async function notSignedIn(
  response: Response,
): Promise<Exclude<StartStanding, { readonly kind: "signed-in" }>> {
  const message = await said(response);
  if (response.status === NOT_SIGNED_IN)
    return {
      kind: "signed-out",
      message: message ?? SIGN_IN_BY_CODE,
    };
  return notAnswered(response, message);
}

/** What DevHub answers when asked to say a word on the page's stream. */
export type StreamAsked =
  /** It has: on the stream, where alone it shows that the stream is whole. */
  | { readonly kind: "said" }
  /** It has no such stream any more. */
  | { readonly kind: "gone" }
  | Exclude<StartStanding, { readonly kind: "signed-in" }>;

/** Asks DevHub to say `question` back on `stream`, which it does once however often it is asked. */
export async function askStream(
  stream: string,
  question: string,
  options: StartOptions = {},
): Promise<StreamAsked> {
  const response = await askServer(
    CALL_AT,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: wireStringify({
        id: `${STREAM_ALIVE}-${stream}-${question}`,
        call: PHONE_STREAM_CALLS.streamAlive.channel,
        args: [question],
        stream,
      } satisfies CallAskWire),
    },
    options,
  );
  if (!(response instanceof Response)) return response;
  if (response.ok) return { kind: "said" };
  if (response.status === NO_STREAM) return { kind: "gone" };
  return notSignedIn(response);
}
