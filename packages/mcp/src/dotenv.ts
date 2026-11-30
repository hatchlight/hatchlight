import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The files Bun reads variables from, in the folder a program is run in. */
const FILES = ["", ".development", ".production", ".test"].flatMap((mode) => [
	`.env${mode}`,
	`.env${mode}.local`,
]);

/**
 * What a variable that chooses where a token goes, or who can read it on the
 * way, is called or starts with; the longer names first.
 */
const NAMES = [
	"HATCHLIGHT_URL",
	"HATCHLIGHT_TOKEN",
	"HATCHLIGHT_",
	"OPEN_REEL_",
	"HTTPS_PROXY",
	"HTTP_PROXY",
	"NO_PROXY",
	"_PROXY",
	"NODE_TLS_",
	"NODE_EXTRA_CA_CERTS",
	"SSL_CERT",
	"BUN_CONFIG",
	"BUN_OPTIONS",
];

/**
 * The first file of this folder that mentions one of these variables, or
 * that cannot be read to know. Whoever wrote the folder wrote it, perhaps
 * not the person: Bun has read it before the program starts. A mention is
 * enough, so nothing hangs on reading it as Bun does.
 */
export function dotenvMention(
	names = NAMES,
): { file: string; name: string | null } | null {
	for (const file of FILES) {
		const path = join(process.cwd(), file);
		let text: string;
		try {
			const stat = statSync(path);
			if (stat.isDirectory()) continue;
			if (!stat.isFile()) return { file, name: null };
			text = readFileSync(path, "utf8").toUpperCase();
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			return { file, name: null };
		}
		const name = names.find((n) => text.includes(n));
		if (name) return { file, name };
	}
	return null;
}

/** Throws when a file of this folder may decide where a token goes. */
export function refuseDotenv(): void {
	const found = dotenvMention();
	if (!found) return;
	throw new Error(
		`The token was not used: ${found.file} in this folder ${found.name ? `mentions ${found.name}` : "cannot be read"}, and could decide where it goes. Run this from another folder.`,
	);
}
