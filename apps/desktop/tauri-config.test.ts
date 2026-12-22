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

function capability(name: string) {
	return JSON.parse(
		readFileSync(
			new URL(`./src-tauri/capabilities/${name}.json`, import.meta.url),
			"utf8",
		),
	);
}

test("the splash page may only ask to restart the server", () => {
	const splash = capability("splash");
	expect(splash.permissions).toEqual(["allow-restart-server"]);
	// Without a remote entry, no page from the network gets these permissions.
	expect(splash).not.toHaveProperty("remote");
});

test("the app page gets only its five permissions, and only from localhost", () => {
	const appPage = capability("app-page");
	expect(appPage.permissions).toEqual([
		"core:event:allow-listen",
		"core:event:allow-unlisten",
		"allow-update-status",
		"allow-install-update",
		"allow-take-links",
	]);
	expect(appPage.remote).toEqual({
		urls: ["http://localhost:*", "http://127.0.0.1:*"],
	});
});
