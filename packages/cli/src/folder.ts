import { resolve } from "node:path";
import {
	APP_NAME,
	envVariable,
	LEGACY_NAME,
	safeFolder,
} from "@hatchlight/core";
import { isCompiled } from "./launcher";

/** Variables that name a folder or a file, read now or later. */
const PATH_VARIABLES = [
	...[APP_NAME, LEGACY_NAME].flatMap((name) =>
		["DATA_DIR", "MODELS_DIR", "TRAINER_DIR", "ENGINES_DIR", "SECRET_FILE"].map(
			(suffix) => envVariable(name, suffix),
		),
	),
	"HOME",
	"USERPROFILE",
	"APPDATA",
	"LOCALAPPDATA",
	"XDG_DATA_HOME",
	"XDG_CONFIG_HOME",
	"XDG_CACHE_HOME",
	"XDG_STATE_HOME",
	"XDG_RUNTIME_DIR",
	"TMPDIR",
	"TEMP",
	"TMP",
	"CLAUDE_CONFIG_DIR",
	"CODEX_HOME",
	"NODE_EXTRA_CA_CERTS",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
];

/**
 * Leaves the folder the server was started in, so nothing it starts finds
 * programs, libraries or modules there. What the environment names from that
 * folder is made whole first, for this process and the programs it gives
 * this environment; the others get the one this process was started with.
 * A source checkout run with `--watch` stays: Bun starts it again from the
 * current folder.
 */
export function leaveFolder(
	env: Record<string, string | undefined> = process.env,
	chdir: (folder: string) => void = process.chdir,
	bunArgs: string[] = process.execArgv,
	compiled = isCompiled(),
): void {
	for (const name of PATH_VARIABLES) {
		if (env[name]) env[name] = resolve(env[name]);
	}
	if (compiled || !bunArgs.includes("--watch")) chdir(safeFolder());
}
