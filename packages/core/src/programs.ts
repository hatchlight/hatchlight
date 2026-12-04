import { accessSync, constants, statSync } from "node:fs";
import { dirname, posix, resolve, win32 } from "node:path";

type Env = Record<string, string | undefined>;

/** A folder on a drive of this Windows computer, or null for anything else. */
function localFolder(path: string | undefined): string | null {
	return path && /^[A-Za-z]:[\\/]/.test(path) ? win32.normalize(path) : null;
}

/** Windows' own folder, where its programs are. */
export function systemRoot(env: Env = process.env): string {
	return localFolder(env.SystemRoot ?? env.SYSTEMROOT) ?? "C:\\Windows";
}

/**
 * A folder only an administrator puts files in. On Windows "/" would be on
 * whichever drive is current.
 */
export function safeFolder(
	platform: NodeJS.Platform = process.platform,
	env: Env = process.env,
): string {
	return platform === "win32" ? systemRoot(env) : "/";
}

/**
 * The folders of PATH that are the same wherever this runs. The others, and
 * on Windows those of whichever drive is current, are left out.
 */
export function pathFolders(
	env: Env,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const windows = platform === "win32";
	return (env.PATH ?? env.Path ?? "")
		.split(windows ? ";" : ":")
		.filter((folder) =>
			windows
				? /^([A-Za-z]:[\\/]|[\\/]{2})/.test(folder)
				: posix.isAbsolute(folder),
		);
}

function runnable(file: string, platform: NodeJS.Platform): boolean {
	try {
		if (!statSync(file).isFile()) return false;
		if (platform !== "win32") accessSync(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export interface ProgramOptions {
	platform?: NodeJS.Platform;
	env?: Env;
	/** Whether a file is there and can be started. */
	runnable?: (file: string) => boolean;
}

/** Finds a program by its name; null when it is not installed. */
export type FindProgram = (name: string) => string | null;

/**
 * A program by its whole path, so nothing in the current folder is taken for
 * it: one of Windows, or one in the folders of PATH. Null when there is none.
 */
export function programPath(
	name: string,
	options: ProgramOptions = {},
): string | null {
	const { platform = process.platform, env = process.env } = options;
	const ready = options.runnable ?? ((file) => runnable(file, platform));
	const windows = platform === "win32";
	const folders = pathFolders(env, platform);
	// Without a PATH, systems look in these.
	if (!windows && !env.PATH) {
		folders.push("/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin");
	}
	if (windows) {
		const root = systemRoot(env);
		folders.unshift(
			win32.join(root, "System32"),
			root,
			// Where NVIDIA's older drivers put nvidia-smi.
			win32.join(
				localFolder(env.ProgramFiles) ?? "C:\\Program Files",
				"NVIDIA Corporation",
				"NVSMI",
			),
		);
	}
	const path = windows ? win32 : posix;
	for (const folder of folders) {
		const file = path.join(folder, windows ? `${name}.exe` : name);
		if (ready(file)) return file;
	}
	return null;
}

/**
 * The folder an engine runs in: its own, as engines also load parts of
 * themselves from the current folder.
 */
export function programFolder(program: string): string {
	return dirname(resolve(program));
}
