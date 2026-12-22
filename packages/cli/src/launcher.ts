import { resolve } from "node:path";
import { type FindProgram, programPath, safeFolder } from "@hatchlight/core";

/** Whether this is a compiled program: its script is not a file. */
export const isCompiled = (script = Bun.main) => /\$bunfs|~BUN/.test(script);

/**
 * How this same program starts a Hatchlight server: a compiled one by
 * itself, Bun with this script otherwise.
 */
export function launcher(): string[] {
	return isCompiled() ? [process.execPath] : [process.execPath, Bun.main];
}

/**
 * Opens an address in the browser, or a file, if this system has a way to:
 * from a safe folder, as what opens it finds others by name.
 */
export function openInBrowser(
	target: string,
	platform: NodeJS.Platform = process.platform,
	find: FindProgram = (name) => programPath(name, { platform }),
	spawn: (
		argv: string[],
		options: {
			cwd: string;
			env: NodeJS.ProcessEnv;
			stdio: ["ignore", "ignore", "ignore"];
		},
	) => unknown = Bun.spawn,
): void {
	const opener =
		platform === "darwin"
			? "open"
			: platform === "win32"
				? "explorer"
				: "xdg-open";
	try {
		const program = find(opener);
		if (!program) return;
		const address = /^[a-z][a-z\d+.-]+:\/\//i.test(target);
		spawn([program, address ? target : resolve(target)], {
			cwd: safeFolder(platform),
			env: process.env,
			stdio: ["ignore", "ignore", "ignore"],
		});
	} catch {
		// No browser launcher available; the address was printed.
	}
}

/** The options a server started for this process is given. */
export function serverArgs(values: {
	"data-dir"?: string;
	resources?: string;
}): string[] {
	return [
		...(values["data-dir"] ? ["--data-dir", values["data-dir"]] : []),
		...(values.resources ? ["--resources", values.resources] : []),
	];
}
