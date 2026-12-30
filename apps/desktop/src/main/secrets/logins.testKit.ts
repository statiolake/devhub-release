import type { LoginEntry } from "./logins.js";

/** A whole `LoginEntry`: a test names what its case is about. */
export const aLoginEntry = (over: Partial<LoginEntry> = {}): LoginEntry => ({
	origins: ["https://console.example.com"],
	user: "alice",
	hints: [],
	ref: "devhub://web/console",
	...over,
});
