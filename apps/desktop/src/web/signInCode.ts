import { SIGN_IN_FRAGMENT } from "../ipc/webWire";

/**
 * The one-time code a QR code carried (`docs/web-ui.md`, "Signing in a phone"),
 * taken out of the address and the history entry before anything else reads
 * either.
 */
export function takeSignInCode(window: Window): string | undefined {
  const { hash } = window.location;
  const code = hash.slice(SIGN_IN_FRAGMENT.length);
  if (!hash.startsWith(SIGN_IN_FRAGMENT) || !/^[^&]+$/u.test(code))
    return undefined;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  try {
    return decodeURIComponent(code);
  } catch {
    return undefined;
  }
}
