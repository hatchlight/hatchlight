import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { safeFolder } from "@hatchlight/core";
import { isCompiled, openInBrowser } from "./launcher";

test("addresses and files are opened by the program found, in a safe folder", () => {
	const started: unknown[] = [];
	const spawn = (argv: string[], options: object) =>
		started.push({ argv, ...options });
	const find = (name: string) => `/found/${name}`;
	const common = { env: process.env, stdio: ["ignore", "ignore", "ignore"] };
	const openers = { win32: "explorer", darwin: "open", linux: "xdg-open" };
	for (const platform of ["win32", "darwin", "linux"] as const) {
		for (const [given, opened] of [
			["http://localhost:1", "http://localhost:1"],
			["tmp/a picture.png", resolve("tmp/a picture.png")],
			["/tmp/b.png", resolve("/tmp/b.png")],
		] as const) {
			openInBrowser(given, platform, find, spawn);
			expect(started.pop()).toEqual({
				argv: [`/found/${openers[platform]}`, opened],
				cwd: safeFolder(platform),
				...common,
			});
		}
	}
	openInBrowser("http://localhost:1", "win32", () => null, spawn);
	expect(started).toEqual([]);
});

test("a compiled program is told by its script", () => {
	expect(isCompiled("/$bunfs/root/hatchlight")).toBe(true);
	expect(isCompiled("B:/~BUN/root/hatchlight.exe")).toBe(true);
	expect(isCompiled("/src/packages/cli/src/index.ts")).toBe(false);
	expect(isCompiled()).toBe(false);
});
