import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import {
	APP_NAME,
	envVariable,
	LEGACY_NAME,
	pathFolders,
	safeFolder,
} from "@hatchlight/core";

type Env = Record<string, string | undefined>;

/** A program found on this computer, and what it is a link to, if one. */
export interface FoundProgram {
	path: string;
	real: string;
}

/**
 * A program by its file name, in the folders of PATH and then in `extra`.
 * Folders relative to where this runs are skipped: anyone may write there.
 */
export async function findProgram(
	name: string,
	options: { env: Env; platform: NodeJS.Platform; extra?: string[] },
): Promise<FoundProgram | null> {
	const { env } = options;
	const windows = options.platform === "win32";
	const path = windows ? win32 : posix;
	const folders = [
		...pathFolders(env, options.platform),
		...(options.extra ?? []).filter((folder) => path.isAbsolute(folder)),
	];
	for (const folder of folders) {
		const file = `${folder}${/[\\/]$/.test(folder) ? "" : path.sep}${name}`;
		try {
			if (!(await stat(file)).isFile()) continue;
			if (!windows) await access(file, constants.X_OK);
			return { path: file, real: await realpath(file) };
		} catch {
			// Not here: the next folder.
		}
	}
	return null;
}

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;

/**
 * What another program gets of this one's environment: neither keys nor
 * Hatchlight's own variables, which it has no use for and might print.
 */
export function programEnv(env: Env): Env {
	const own = [envVariable(APP_NAME, ""), envVariable(LEGACY_NAME, "")];
	return Object.fromEntries(
		Object.entries(env).filter(
			([name]) =>
				!SECRET_NAME.test(name) && !own.some((start) => name.startsWith(start)),
		),
	);
}

export interface ProgramResult {
	/** Null when it was stopped, or never started. */
	code: number | null;
	timedOut: boolean;
	/** The start of what it wrote, errors first. */
	output: string;
}

const MAX_OUTPUT = 64 * 1024;

/**
 * Runs a program with its arguments as they are, through no shell, for as
 * long as `timeoutMs`; then it is stopped with everything it started.
 */
export function runProgram(
	argv: string[],
	options: { env: Env; timeoutMs?: number },
): Promise<ProgramResult> {
	const [program = "", ...args] = argv;
	const windows = process.platform === "win32";
	return new Promise((done) => {
		const child = spawn(program, args, {
			cwd: safeFolder(),
			env: options.env,
			stdio: ["ignore", "pipe", "pipe"],
			shell: false,
			windowsHide: true,
			// Its own group, so what it started can be stopped with it.
			detached: !windows,
		});
		const texts = { out: "", err: "" };
		const keep = (name: "out" | "err") => (chunk: Buffer) => {
			const room = MAX_OUTPUT - texts[name].length;
			if (room > 0) texts[name] += chunk.toString("utf8").slice(0, room);
		};
		child.stdout.on("data", keep("out"));
		child.stderr.on("data", keep("err"));
		let grace: ReturnType<typeof setTimeout> | undefined;
		let finished = false;
		const finish = (code: number | null, timedOut: boolean) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			clearTimeout(grace);
			child.stdout.destroy();
			child.stderr.destroy();
			done({ code, timedOut, output: `${texts.err}\n${texts.out}` });
		};
		const timer = setTimeout(() => {
			try {
				if (!windows && child.pid) process.kill(-child.pid, "SIGKILL");
				else child.kill("SIGKILL");
			} catch {
				// It ended in the meantime.
			}
			finish(null, true);
		}, options.timeoutMs ?? 20_000);
		child.on("error", () => finish(null, false));
		child.on("close", (code) => finish(code, false));
		// Something it left running may hold its output open.
		child.on("exit", (code) => {
			grace = setTimeout(() => finish(code, false), 500);
		});
	});
}

/** The control characters and terminal codes a program's output may have. */
const CONTROL =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed.
	/\u001b\[[0-9;?]*[A-Za-z]|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * What a program said when it failed, short enough to show, with anything
 * that looks like a secret left out: the values of `env`'s keys, what is
 * named as one, sign-ins in addresses, and long runs of letters and digits.
 */
export function explainFailure(text: string, env: Env): string {
	let clean = text.slice(0, 2 * MAX_OUTPUT).replace(CONTROL, "");
	for (const [name, value] of Object.entries(env)) {
		if (value && value.length >= 4 && SECRET_NAME.test(name)) {
			clean = clean.replaceAll(value, "***");
		}
	}
	clean = clean
		.replace(/\/\/[^\s/@]{1,500}@/g, "//***@")
		.replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 ***")
		.replace(
			/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)(["']?\s{0,9}[:=]\s{0,9})("[^"]*"|'[^']*'|\S+)/gi,
			"$1$2***",
		)
		.replace(
			/(--?[\w-]{0,40}(?:key|token|secret|password|auth)[\w-]{0,40}\s{1,9})("[^"]*"|'[^']*'|\S+)/gi,
			"$1***",
		)
		.replace(/([?&](?:sig|signature|code|auth)=)[^&\s]+/gi, "$1***")
		.replace(/[A-Za-z0-9_+=-]{24,}/g, "***")
		.replace(/\s+/g, " ")
		.trim();
	return clean.length > 300 ? `${clean.slice(0, 300)}…` : clean;
}
