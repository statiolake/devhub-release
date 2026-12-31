/**
 * How the phone's page learns where it stands before it draws DevHub
 * (`docs/web-ui.md`, "When the page cannot start, or stops").
 */

import { ok, refused, type Result } from "../model/result";
import { NOT_REACHED, noAnswerBut, noAnswerIn } from "./linkWords";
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
  SCAN_ANOTHER_CODE,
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

export const START_TIMEOUT_MS = 15_000;

export type StartStanding =
  | { readonly kind: "signed-in" }
  | { readonly kind: "signed-out"; readonly message: string }
  /** It answers nothing the page asks. */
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
  readonly signal?: AbortSignal;
}

async function said(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
  };
  return isAppError(body.error) ? failureWords(body.error) : undefined;
}

/** The response, or why there is none, worded for the page. */
export async function askServer(
  path: string,
  init: RequestInit,
  options: StartOptions,
): Promise<Result<Response, Unreachable>> {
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
    return ok(await fetchImpl(path, { ...init, signal: abort.signal }));
  } catch (error: unknown) {
    if (!timedOut && options.signal?.aborted !== true)
      console.warn(`${path}:`, failureStack(error));
    return refused({
      kind: "unreachable",
      message: timedOut ? noAnswerIn(timeoutMs) : NOT_REACHED,
      silent: timedOut,
    });
  } finally {
    options.signal?.removeEventListener("abort", calledOff);
    callOff();
  }
}

function notAnswered(
  response: Response,
  message: string | undefined,
): Exclude<StartStanding, { readonly kind: "signed-in" | "signed-out" }> {
  if (response.status === ANOTHER_BUILD && message !== undefined)
    return { kind: "another-build", message };
  return {
    kind: "unreachable",
    message:
      message ?? `${noAnswerBut(response.status)}再起動中かもしれません。`,
  };
}

export async function redeemSignInCode(
  code: string,
  options: StartOptions = {},
): Promise<StartStanding> {
  const asked = await askServer(
    SIGN_IN_AT,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    },
    options,
  );
  if (asked.kind === "refused") return asked.refusal;
  const response = asked.value;
  if (response.ok) {
    const { secret } = (await response.json()) as SignedInWire;
    try {
      keepSecret(secret);
    } catch (error: unknown) {
      console.warn("the sign-in could not be kept:", failureStack(error));
      return {
        kind: "signed-out",
        message: `このブラウザがページのデータを保存できないため、サインインできませんでした。プライベートブラウズを終了するか、サイトデータの保存を許可してから、${SCAN_ANOTHER_CODE}`,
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

/** One that has ended already is ended. */
export async function signOut(
  options: StartOptions = {},
): Promise<StartStanding> {
  const asked = await askServer(
    SIGN_OUT_AT,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
    options,
  );
  if (asked.kind === "refused") return asked.refusal;
  const response = asked.value;
  if (response.ok || response.status === NOT_SIGNED_IN) {
    forgetSecret();
    return { kind: "signed-out", message: "サインアウトしました。" };
  }
  return notAnswered(response, await said(response));
}

export async function checkSession(
  options: StartOptions = {},
): Promise<StartStanding> {
  const asked = await askServer(SESSION_AT, {}, options);
  if (asked.kind === "refused") return asked.refusal;
  const response = asked.value;
  return response.ok ? { kind: "signed-in" } : notSignedIn(response);
}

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

export type StreamAsked =
  /** On the stream, where alone it shows that the stream is whole. */
  | { readonly kind: "said" }
  | { readonly kind: "gone" }
  | Exclude<StartStanding, { readonly kind: "signed-in" }>;

/** DevHub says `question` back on `stream` once, however often it is asked. */
export async function askStream(
  stream: string,
  question: string,
  options: StartOptions = {},
): Promise<StreamAsked> {
  const asked = await askServer(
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
  if (asked.kind === "refused") return asked.refusal;
  const response = asked.value;
  if (response.ok) return { kind: "said" };
  if (response.status === NO_STREAM) return { kind: "gone" };
  return notSignedIn(response);
}
