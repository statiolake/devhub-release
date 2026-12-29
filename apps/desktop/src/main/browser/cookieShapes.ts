/**
 * A cookie between Electron's shape and those outside it: what a CDP client
 * and a script are told (`cdpEndpoint.ts`, `script.ts`), what a client sets,
 * and what another browser's store holds (`cookieImport.ts`).
 */

/** Electron's word for each SameSite, by the word CDP and Playwright say. */
export const SAME_SITE = {
	None: "no_restriction",
	Lax: "lax",
	Strict: "strict",
} as const satisfies Readonly<
	Record<string, NonNullable<Electron.Cookie["sameSite"]>>
>;
export type SameSite = keyof typeof SAME_SITE;

const isSameSite = (word: unknown): word is SameSite =>
	typeof word === "string" && Object.hasOwn(SAME_SITE, word);

export interface OutsideCookie {
	readonly name: string;
	readonly value: string;
	readonly domain: string;
	readonly path: string;
	/** Unix seconds; -1 for a session cookie. */
	readonly expires: number;
	readonly httpOnly: boolean;
	readonly secure: boolean;
	/** Absent when its site named none. */
	readonly sameSite?: SameSite;
}

/** An Electron cookie in the words CDP and Playwright share. */
export function outsideCookie(cookie: Electron.Cookie): OutsideCookie {
	const sameSite = Object.keys(SAME_SITE)
		.filter(isSameSite)
		.find((word) => SAME_SITE[word] === cookie.sameSite);
	return {
		name: cookie.name,
		value: cookie.value,
		domain: cookie.domain ?? "",
		path: cookie.path ?? "/",
		expires: cookie.expirationDate ?? -1,
		httpOnly: cookie.httpOnly ?? false,
		secure: cookie.secure ?? false,
		...(sameSite === undefined ? {} : { sameSite }),
	};
}

/** The host a cookie of `domain` is of: a cookie for its subdomains too is written with a leading dot. */
export function cookieHost(domain: string | undefined): string {
	return (domain ?? "").replace(/^\./u, "");
}

/** A cookie's path as an address has one: from `/`, the whole site for any other text. */
export const cookiePath = (path: string | undefined): string =>
	path?.startsWith("/") === true ? path : "/";

/** The URL a cookie of `domain` (its leading dot or none) is set at. */
export function cookieUrl(
	secure: boolean,
	domain: string,
	path: string | undefined,
): string {
	return `${secure ? "https" : "http"}://${cookieHost(domain)}${cookiePath(path)}`;
}

/** A CDP `CookieParam`, as Electron sets one. */
export function electronCookie(raw: unknown): Electron.CookiesSetDetails {
	const given = (raw ?? {}) as Readonly<Record<string, unknown>>;
	const text = (key: string): string | undefined =>
		typeof given[key] === "string" ? given[key] : undefined;
	const domain = text("domain");
	const path = text("path");
	const secure = given["secure"] === true;
	const { expires, sameSite } = given;
	return {
		url: text("url") ?? cookieUrl(secure, domain ?? "localhost", path),
		name: text("name") ?? "",
		value: text("value") ?? "",
		...(domain === undefined ? {} : { domain }),
		...(path === undefined ? {} : { path }),
		secure,
		httpOnly: given["httpOnly"] === true,
		...(typeof expires === "number" && expires > 0
			? { expirationDate: expires }
			: {}),
		...(isSameSite(sameSite) ? { sameSite: SAME_SITE[sameSite] } : {}),
	};
}
