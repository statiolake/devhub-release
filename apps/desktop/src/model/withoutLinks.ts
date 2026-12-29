/**
 * Links cut out of text that is logged, thrown or read in a diagnostic: a
 * sign-in link is a one-time credential (`docs/remote-ssh.md`). Pure, so
 * every layer cuts them by this one rule.
 */
import { failureText } from "./failure.js";
import { escapeRegExp } from "./regExp.js";

/**
 * A link with its scheme, to the next space: more than the link, never less.
 * Not `urlText.ts`'s rule, which finds what a click opens and stops short
 * where in doubt: here a doubt is cut too.
 */
export const LINK = /https?:\/\/\S+/giu;

/** Tailscale's own domain, whose links sign a person in. */
export const TAILSCALE_DOMAIN = "tailscale.com";

/** A Tailscale link written without its scheme: `login.tailscale.com/a/…`. */
const BARE_TAILSCALE_LINK = new RegExp(
  `(?<![\\w/.:-])((?:[a-z0-9-]+\\.)*${escapeRegExp(TAILSCALE_DOMAIN)})/\\S+`,
  "giu",
);

/** A match without the sentence's own full stop or closing bracket. */
export const linkOf = (match: string): string =>
  match.replace(/[.,;:!?)\]]+$/u, "");

/**
 * `text` with every link cut to its host: what a log line or a failure may
 * say, because a sign-in link is a one-time credential.
 */
export function withoutLinks(
  text: string,
  options: { readonly bare?: boolean } = {},
): string {
  const cut = text.replace(LINK, (match) => {
    const link = linkOf(match);
    const rest = match.slice(link.length);
    try {
      return `${new URL(link).origin}/…${rest}`;
    } catch {
      return `<link>${rest}`;
    }
  });
  return options.bare === false
    ? cut
    : cut.replace(
        BARE_TAILSCALE_LINK,
        (match, host: string) =>
          `${host}/…${match.slice(linkOf(match).length)}`,
      );
}

/** What failed, whole and with no link, for the log and for whoever asked. */
export function failureWithoutLinks(failure: unknown): string {
  return withoutLinks(failureText(failure));
}
