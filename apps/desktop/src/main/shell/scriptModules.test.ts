// The build's scripts and the runs of the app are plain Node, which loads a
// source of the app's only while everything it imports is there under the name
// it says: a `./other.js` is not, only `./other.ts` is. Vitest and tsc resolve
// both, so nothing else here says so before a build is made. Nor does tsc read
// what a script takes of the modules it loads built.
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";
import { treeOf } from "../../model/sourceImports.testKit.js";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = join(DESKTOP, "src");
const SOURCE = /from "((?:\.\.?\/)+src\/[^"]+\.ts)"/gu;

const loaded = new Set(
	globSync("{scripts,test}/**/*.mjs", { cwd: DESKTOP }).flatMap((script) => {
		const file = join(DESKTOP, script);
		return [...readFileSync(file, "utf8").matchAll(SOURCE)].map((found) =>
			resolve(dirname(file), found[1] ?? ""),
		);
	}),
);

test("the scripts load sources of the app's", () => {
	expect(loaded.size).toBeGreaterThan(3);
});

test.for([...loaded].map((file) => relative(DESKTOP, file)))(
	"Node loads %s as it is",
	(source) => {
		const url = pathToFileURL(join(DESKTOP, source)).href;
		execFileSync(process.execPath, [
			"--input-type=module",
			"--eval",
			`await import(${JSON.stringify(url)})`,
		]);
	},
);

/** Where a script says a built module from: `src`, or the browser's folder of it. */
const SAID_FROM = ["", "main/browser/"];
/** What a script writes before a built module's path. */
const BUILT_UNDER = /^(?:(?:\.\.\/)+out\/(?:test-[a-z]+\/)?)?(?:main-out\/)?/u;

/** The source of a built module as a script names it. */
function sourceOf(named: string): string | undefined {
	const path = named.replace(BUILT_UNDER, "").replace(/\.js$/u, "");
	return SAID_FROM.flatMap((from) =>
		[".ts", ".tsx"].map((end) => posix.join(from, `${path}${end}`)),
	).find((one) => existsSync(join(SRC, one)));
}

/** What the source at `path` exports, by name. */
function exportsOf(path: string): ReadonlySet<string> {
	const tree = treeOf({ path, text: readFileSync(join(SRC, path), "utf8") });
	const names = new Set<string>();
	for (const one of tree.statements) {
		if (ts.isExportDeclaration(one)) {
			if (one.exportClause === undefined) {
				const from = (one.moduleSpecifier as ts.StringLiteral).text;
				for (const name of exportsOf(
					posix.join(posix.dirname(path), from.replace(/\.js$/u, ".ts")),
				))
					names.add(name);
			} else if (ts.isNamedExports(one.exportClause))
				for (const each of one.exportClause.elements) names.add(each.name.text);
			continue;
		}
		if (
			!ts.canHaveModifiers(one) ||
			!ts
				.getModifiers(one)
				?.some((each) => each.kind === ts.SyntaxKind.ExportKeyword)
		)
			continue;
		if (ts.isVariableStatement(one))
			for (const { name } of one.declarationList.declarations)
				names.add(name.getText());
		else names.add((one as ts.FunctionDeclaration).name?.text ?? "default");
	}
	return names;
}

/** The names a script takes of the modules it loads built: `[module, name]`. */
function takenBuilt(script: string): (readonly [string, string])[] {
	const tree = treeOf({
		path: script,
		text: readFileSync(join(DESKTOP, script), "utf8"),
	});
	const taken: (readonly [string, string])[] = [];
	const moduleIn = (node: ts.Node | undefined): string | undefined => {
		const call = node && ts.isAwaitExpression(node) ? node.expression : node;
		if (call === undefined || !ts.isCallExpression(call)) return undefined;
		const [first] = call.arguments;
		if (first !== undefined && ts.isStringLiteral(first))
			return first.text.endsWith(".js") || call.expression.getText() === "built"
				? first.text
				: undefined;
		return /^new URL\(\s*"([^"]+\.js)",/u.exec(first?.getText() ?? "")?.[1];
	};
	const visit = (node: ts.Node): void => {
		if (
			ts.isImportDeclaration(node) &&
			ts.isStringLiteral(node.moduleSpecifier) &&
			node.moduleSpecifier.text.includes("/out/") &&
			node.importClause?.namedBindings !== undefined &&
			ts.isNamedImports(node.importClause.namedBindings)
		)
			for (const one of node.importClause.namedBindings.elements)
				taken.push([
					node.moduleSpecifier.text,
					(one.propertyName ?? one.name).text,
				]);
		if (
			ts.isVariableDeclaration(node) &&
			ts.isObjectBindingPattern(node.name)
		) {
			const module = moduleIn(node.initializer);
			if (module !== undefined)
				for (const one of node.name.elements)
					taken.push([module, (one.propertyName ?? one.name).getText()]);
		}
		if (ts.isPropertyAccessExpression(node)) {
			const module = moduleIn(node.expression);
			if (module !== undefined) taken.push([module, node.name.text]);
		}
		ts.forEachChild(node, visit);
	};
	visit(tree);
	return taken;
}

test("what a script takes of a built module is there under that name", () => {
	const scripts = globSync("test/**/*.mjs", { cwd: DESKTOP }).map(
		(script) => [script, takenBuilt(script)] as const,
	);
	expect(scripts.flatMap(([, taken]) => taken).length).toBeGreaterThan(100);
	const missing = scripts.flatMap(([script, taken]) =>
		taken.flatMap(([module, name]) => {
			const source = sourceOf(module);
			return source !== undefined && exportsOf(source).has(name)
				? []
				: [`${script}: ${name} of ${module}`];
		}),
	);
	expect(missing).toEqual([]);
});
