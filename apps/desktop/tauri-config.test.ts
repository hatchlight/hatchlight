import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("the desktop window's app pages get a Content Security Policy", () => {
	const config = JSON.parse(
		readFileSync(
			new URL("./src-tauri/tauri.conf.json", import.meta.url),
			"utf8",
		),
	);
	const csp = config.app.security.csp;
	expect(csp).toBeString();
	expect(csp).toContain("default-src 'self'");
	expect(csp).toContain("script-src 'self'");
	expect(csp).toContain("object-src 'none'");
});
