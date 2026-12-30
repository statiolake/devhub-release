import { describe, expect, it } from "vitest";
import { AppearanceMode } from "./appearanceMode.js";

function themeSourceWriter(): {
	write: (value: unknown) => void;
	written: string[];
} {
	const written: string[] = [];
	return {
		write: (value) => {
			written.push(String(value));
		},
		written,
	};
}

describe("the appearance DevHub runs in", () => {
	it("starts by reporting the OS, before any config has been read", () => {
		// Until the config is read, DevHub has not been told to overrule anything.
		const mode = new AppearanceMode();
		const writer = themeSourceWriter();
		mode.own(writer.write);
		expect(writer.written).toEqual(["system"]);
		expect(mode.current()).toBe("auto");
	});

	it("maps each appearance onto what Electron understands", () => {
		const mode = new AppearanceMode();
		const writer = themeSourceWriter();
		mode.own(writer.write);
		mode.apply("dark");
		mode.apply("light");
		mode.apply("auto");
		expect(writer.written).toEqual(["system", "dark", "light", "system"]);
	});

	it("writes on every change, so a saved setting needs no restart", () => {
		const mode = new AppearanceMode();
		const writer = themeSourceWriter();
		mode.own(writer.write);
		mode.apply("dark");
		expect(writer.written).toEqual(["system", "dark"]);
		expect(mode.current()).toBe("dark");
	});

	it("applies the config it was given the moment it takes ownership", () => {
		// Nothing in the types says ownership comes before the config is read, and an
		// appearance dropped because it arrived early would be invisible.
		const mode = new AppearanceMode();
		mode.apply("dark");
		const writer = themeSourceWriter();
		mode.own(writer.write);
		expect(writer.written).toEqual(["dark"]);
	});

	it("writes Electron's nativeTheme.themeSource once it owns it", () => {
		const nativeTheme: { themeSource: "system" | "light" | "dark" } = {
			themeSource: "system",
		};
		const mode = new AppearanceMode();
		mode.apply("dark");
		expect(nativeTheme.themeSource).toBe("system");
		mode.ownNativeTheme(nativeTheme);
		expect(nativeTheme.themeSource).toBe("dark");
		mode.apply("light");
		expect(nativeTheme.themeSource).toBe("light");
		mode.apply("auto");
		expect(nativeTheme.themeSource).toBe("system");
	});

	it("refuses a second owner", () => {
		const mode = new AppearanceMode();
		mode.own(themeSourceWriter().write);
		expect(() => mode.own(themeSourceWriter().write)).toThrow(
			/already has an owner/u,
		);
	});
});
