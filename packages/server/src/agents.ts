import { createHmac, randomBytes } from "node:crypto";
import {
	constants,
	copyFile,
	lstat,
	mkdir,
	readdir,
	readFile,
	readlink,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import {
	delimiter,
	dirname,
	isAbsolute,
	posix,
	resolve,
	sep,
	win32,
} from "node:path";
import {
	APP_NAME,
	appEnv,
	envVariable,
	LEGACY_NAME,
	programPath,
	safeFolder,
	ValidationError,
} from "@hatchlight/core";
import {
	explainFailure,
	type FoundProgram,
	findProgram,
	type ProgramResult,
	programEnv,
	runProgram,
} from "./agent-programs";

/** How a program starts `hatchlight mcp`. */
export interface Launch {
	command: string;
	args: string[];
	env?: Record<string, string>;
}

/** What the app knows about connecting agents to this installation. */
export interface AgentsSetup {
	/** As Claude Desktop starts it, e.g. through wsl.exe under WSL. */
	desktop: Launch;
	/** As an agent on this same system, such as Claude Code, starts it. */
	code: Launch;
	/**
	 * As Claude Code inside WSL starts this Windows program, when it runs
	 * on Windows from a drive WSL can reach.
	 */
	codeInWsl?: Launch;
	/** Where Claude Desktop keeps its settings, or null if unknown here. */
	claudeDesktopConfig: string | null;
	/** The shell the Claude Code command is written for. */
	shell: "posix" | "powershell";
	/**
	 * The agents connected one by one, besides Claude Desktop, as they
	 * are now: one may be installed while this runs.
	 */
	targets?: () => Promise<AgentTarget[]>;
}

/** The agents' names; they are also what may be asked for. */
const AGENT_NAMES = {
	"claude-code": "Claude Code",
	cursor: "Cursor",
	vscode: "VS Code",
	codex: "Codex",
} as const;

export type AgentId = keyof typeof AGENT_NAMES;

export const isAgentId = (id: string): id is AgentId =>
	Object.hasOwn(AGENT_NAMES, id);

/** An agent on this computer, and how it starts Hatchlight. */
export interface AgentTarget {
	id: AgentId;
	launch: Launch;
	/**
	 * Where it keeps its servers. Cursor's is written here; the others' is
	 * only read, to know if it is connected. Null when it is not known.
	 */
	config: string | null;
	/** Claude Code's or Codex's program, when it can be run safely from here. */
	program: string | null;
	/** What its program is told of where its settings are. */
	env?: Record<string, string>;
	/** It seems installed, even if its program cannot be run from here. */
	installed: boolean;
	/** The shell its command is written for. */
	shell: "posix" | "powershell";
}

export interface AgentStatus {
	id: AgentId;
	name: string;
	available: boolean;
	/** Null when it cannot be known without asking the agent. */
	connected: boolean | null;
	/** A server by this name is in the settings every project gets. */
	present: boolean;
	/** The entry starts this installation as it is now. */
	current: boolean;
	/** A server by this name is there, and it is not this app's. */
	foreign: boolean;
	/** Says which entry that is, to replace that one only. */
	foreignId: string | null;
	/** Null when not connected, or when its options do not say it plainly. */
	policy: AgentPolicy | null;
	/** What is wrong, in English, with what to say it from. */
	problem: string | null;
	problemCode: "unreadable" | "otherScope" | "disabled" | null;
	problemPath: string | null;
	canConnect: boolean;
	canDisconnect: boolean;
	/** Where its settings are, to be changed by hand. */
	config: string | null;
	launch: Launch;
	/**
	 * Its command, without the policy's options; for VS Code, without the
	 * JSON it ends with. Null when there is none, or none known to arrive
	 * whole through the shell.
	 */
	command: string[] | null;
	/** The command that takes it out, when there is one. */
	removeCommand: string[] | null;
	shell: "posix" | "powershell";
}

/** What an agent may spend, as the person chose it. */
export interface AgentPolicy {
	allowPaid: boolean;
	spendLimitUsd: number | null;
}

export interface AgentsStatus {
	/** `claude mcp add …`, without the policy's options. */
	claudeCode: string[];
	/** The same from Linux in WSL, for a Windows installation; else null. */
	claudeCodeWsl: string[] | null;
	/** The shell those words are for, to quote them. */
	shell: "posix" | "powershell";
	claudeDesktop: {
		/** Claude Desktop seems installed: its settings folder is there. */
		available: boolean;
		connected: boolean;
		/** The entry starts this installation as it is now. */
		current: boolean;
		/** A server by this name is there, and it is not this app's. */
		foreign: boolean;
		/** Says which entry that is, to replace that one only. */
		foreignId: string | null;
		/**
		 * Its entry from before the rename uses a server elsewhere: connecting
		 * is refused while it is there.
		 */
		oldElsewhere: boolean;
		policy: AgentPolicy | null;
		/** Why its settings could not be read, when they could not. */
		problem: string | null;
	};
	/** The other agents, by their own settings. */
	agents: AgentStatus[];
	/** Connecting may be asked to add only: told by a server that knows how. */
	onlyNew?: boolean;
}

/** What a server answers: agents are set up on the person's own computer. */
export const NO_AGENTS: AgentsStatus = {
	claudeCode: [],
	claudeCodeWsl: null,
	shell: "posix",
	claudeDesktop: {
		available: false,
		connected: false,
		current: false,
		foreign: false,
		foreignId: null,
		oldElsewhere: false,
		policy: null,
		problem: null,
	},
	agents: [],
};

/**
 * A Windows path as WSL reaches it, C:\x → /mnt/c/x, under WSL's usual
 * mount root; null for one it cannot reach, such as a network share.
 */
export function wslPath(windows: string): string | null {
	const match = windows.match(/^([A-Za-z]):[\\/](.*)$/);
	if (!match) return null;
	const [, drive, rest] = match as unknown as [string, string, string];
	return `/mnt/${drive.toLowerCase()}/${rest.replaceAll("\\", "/")}`;
}

/** The name Hatchlight goes by in agents' settings. */
const NAME = "hatchlight";

/** Text, or what is written plainly as text. */
const isPlain = (value: unknown) => value === null || typeof value !== "object";

/**
 * Whether an entry under the old name starts this app as an MCP server:
 * with the same program as now, or with one named after the app then.
 * Anything else under that name is someone else's, and stays.
 */
function isOurLegacyEntry(entry: unknown, desktop: Launch): boolean {
	if (!entry || typeof entry !== "object") return false;
	const { command, args } = entry as { command?: unknown; args?: unknown };
	if (typeof command !== "string" || !Array.isArray(args)) return false;
	if (!args.every(isPlain)) return false;
	const words = args.map(String);
	if (!words.includes("mcp")) return false;
	return (
		command === desktop.command ||
		[command, ...words].some((word) =>
			word.split(/[\\/]/).some((part) => part.startsWith(LEGACY_NAME)),
		)
	);
}

/** The entry under the old name, when it is this app's. */
function legacyEntry(config: Config, desktop: Launch): unknown {
	const entry = config.mcpServers?.[LEGACY_NAME];
	return isOurLegacyEntry(entry, desktop) ? entry : undefined;
}

/** Removes this app's entry under the old name; whether there was one. */
function removeLegacyEntry(config: Config, desktop: Launch): boolean {
	if (!config.mcpServers || !legacyEntry(config, desktop)) return false;
	const { [LEGACY_NAME]: _, ...rest } = config.mcpServers;
	config.mcpServers = rest;
	return true;
}

/** The options `hatchlight mcp` takes for a policy. */
export function policyArgs(policy: AgentPolicy): string[] {
	if (!policy.allowPaid) return [];
	return [
		"--allow-paid",
		...(policy.spendLimitUsd != null
			? ["--spend-limit", String(policy.spendLimitUsd)]
			: []),
	];
}

/** The options of `hatchlight mcp` that take a value. */
const VALUED = new Set(["--data-dir", "--resources", "--spend-limit"]);

/**
 * The options an entry gives `mcp` that are neither its policy nor set by
 * `desktop` itself, such as a --data-dir the person added.
 */
function addedArgs(args: string[], desktop: Launch): string[] {
	const at = args.indexOf("mcp");
	if (at < 0) return [];
	const set = new Set(["--allow-paid", "--spend-limit", ...desktop.args]);
	const added: string[] = [];
	for (let i = at + 1; i < args.length; i++) {
		const arg = args[i] as string;
		const option = VALUED.has(arg) ? args.slice(i, i + 2) : [arg];
		if (!set.has(arg)) added.push(...option);
		i += option.length - 1;
	}
	return added;
}

/** The policy an entry's options say, back. */
function policyOf(args: string[]): AgentPolicy {
	const at = args.indexOf("--spend-limit");
	const given = at >= 0 ? (args[at + 1] ?? "") : "";
	const limit = /^\d+(\.\d+)?$/.test(given) ? Number(given) : null;
	return { allowPaid: args.includes("--allow-paid"), spendLimitUsd: limit };
}

/** The options of `hatchlight mcp` on this computer, by whether they take a value. */
const TAKES_VALUE = new Set(["--data-dir", "--resources", "--spend-limit"]);
const FLAGS = new Set(["--allow-paid"]);

interface Option {
	name: string;
	/** Undefined when it has none. */
	value: string | undefined;
	words: string[];
}

/** Options as `hatchlight mcp` reads them: `--name value` or `--name=value`. */
function optionsIn(args: string[]): Option[] {
	const options: Option[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		const equals = arg.startsWith("--") ? arg.indexOf("=") : -1;
		if (equals > 0) {
			const name = arg.slice(0, equals);
			options.push({ name, value: arg.slice(equals + 1), words: [arg] });
		} else if (TAKES_VALUE.has(arg)) {
			const value = args[i + 1];
			options.push({ name: arg, value, words: args.slice(i, i + 2) });
			i++;
		} else {
			options.push({ name: arg, value: undefined, words: [arg] });
		}
	}
	return options;
}

/** Whether every word is an option `hatchlight mcp` takes, and whole. */
const areOptions = (args: string[]) =>
	optionsIn(args).every(({ name, value, words }) =>
		value === undefined
			? FLAGS.has(name)
			: TAKES_VALUE.has(name) && !(words.length === 2 && value.startsWith("-")),
	);

/** The options that come after `mcp`, or none. */
const afterMcp = (args: string[]) => {
	const at = args.indexOf("mcp");
	return at < 0 ? [] : optionsIn(args.slice(at + 1));
};

/**
 * The options an entry gives `mcp` that are neither its policy nor set by
 * `launch` itself, such as a --data-dir the person added.
 */
function keptArgs(args: string[], launch: Launch): string[] {
	const set = new Set([
		"--allow-paid",
		"--spend-limit",
		...afterMcp(launch.args).map(({ name }) => name),
	]);
	return afterMcp(args)
		.filter(({ name }) => !set.has(name))
		.flatMap(({ words }) => words);
}

/**
 * An entry's environment with the variables named after the old name
 * renamed, WSLENV's list of them included.
 */
function renamedEnv(env: unknown): Record<string, string> {
	if (!env || typeof env !== "object" || Array.isArray(env)) return {};
	const before = envVariable(LEGACY_NAME, "");
	const now = envVariable(APP_NAME, "");
	const text = (value: unknown) =>
		isPlain(value) ? String(value) : JSON.stringify(value);
	const rename = (name: string) =>
		name.startsWith(before) ? now + name.slice(before.length) : name;
	return Object.fromEntries(
		Object.entries(env).map(([key, value]) => [
			rename(key),
			key === "WSLENV"
				? text(value).split(":").map(rename).join(":")
				: text(value),
		]),
	);
}

/**
 * The policy an entry's options say, back; the last of each counts. Null
 * when they do not say it plainly: never taken for none, nor for no limit.
 */
function policyIn(args: string[]): AgentPolicy | null {
	const options = optionsIn(args.slice(args.indexOf("mcp") + 1));
	const paid = options.filter(({ name }) => name === "--allow-paid");
	const limits = options.filter(({ name }) => name === "--spend-limit");
	if (paid.some(({ value }) => value !== undefined)) return null;
	const given = limits.at(-1);
	if (!given) return { allowPaid: paid.length > 0, spendLimitUsd: null };
	const limit = Number(given.value);
	if (
		paid.length === 0 ||
		!/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(given.value ?? "") ||
		!Number.isFinite(limit)
	) {
		return null;
	}
	return { allowPaid: true, spendLimitUsd: limit };
}

/** The words that start an agent's server: its program and its arguments. */
function wordsOf(entry: unknown): string[] | null {
	if (!entry || typeof entry !== "object") return null;
	const { command, args } = entry as { command?: unknown; args?: unknown };
	if (typeof command !== "string" || !Array.isArray(args)) return null;
	return args.every((arg) => typeof arg === "string")
		? [command, ...args]
		: null;
}

/** The names the program, package and folder of the app have had. */
const NAMES = [APP_NAME, LEGACY_NAME];

/** A program's words without the `wsl.exe` form this app puts around them. */
function insideWsl(words: string[]): string[] {
	if (words[0] !== "wsl.exe") return words;
	if (words[1] !== "-d" || words[2]?.startsWith("-") || words[3] !== "-e") {
		return [];
	}
	let at = 4;
	if (words[at] === "env") {
		at++;
		const kept = NAMES.flatMap((name) => [
			envVariable(name, "DATA_DIR"),
			envVariable(name, "MODELS_DIR"),
		]);
		while (kept.some((name) => words[at]?.startsWith(`${name}=`))) at++;
	}
	return words.slice(at);
}

const isNetwork = (path: string) => /^[\\/]{2}/.test(path);

/** A whole path, and not one of another computer's. */
const isWhole = (path: string) =>
	!isNetwork(path) && (posix.isAbsolute(path) || win32.isAbsolute(path));

/** What starts Hatchlight, up to `mcp`, in the forms this app has written. */
function isStart(words: string[], launch: Launch): boolean {
	const now = insideWsl([launch.command, ...launch.args]);
	const until = now.slice(0, now.indexOf("mcp"));
	if (
		until.length > 0 &&
		until.length === words.length &&
		until.every((word, i) => words[i] === word)
	) {
		return true;
	}
	const [program = "", script = ""] = words;
	const parts = program.split(/[\\/]/);
	const file = (parts.at(-1) ?? "").replace(/\.exe$/i, "");
	if (words.length === 1) {
		return (
			isWhole(program) &&
			NAMES.some((name) => file === name || file === `${name}-server`)
		);
	}
	if (words.length !== 2) return false;
	if (program === "bunx") return script === APP_NAME;
	// A checkout's own script, in a folder named after the app.
	const folders = script.split(/[\\/]/);
	const folder = folders.at(-5) ?? "";
	return (
		file === "bun" &&
		!isNetwork(program) &&
		isWhole(script) &&
		folders.slice(-4).join("/") === "packages/cli/src/index.ts" &&
		NAMES.some((name) => folder === name || folder.startsWith(`${name}-`))
	);
}

const OWN_VARIABLE = new RegExp(
	`^(${NAMES.map((name) => envVariable(name, "")).join("|")})`,
	"i",
);
/** The variables that make `mcp` use a server elsewhere, and its token. */
const REMOTE_VARIABLE = new RegExp(`${OWN_VARIABLE.source}(URL|TOKEN)$`, "i");

/**
 * Whether an entry's environment may send it to a server elsewhere. Codex
 * also passes on, by name, variables of its own environment.
 */
function isRemote(entry: Record<string, unknown>): boolean {
	const { env = {}, env_vars: passed = [], envFile } = entry;
	// What a file sets is not known here.
	if (envFile !== undefined) return true;
	if (!isTable(env) || !Array.isArray(passed)) return true;
	return [
		...Object.keys(env),
		...passed.map((item) => String(isTable(item) ? (item.name ?? "") : item)),
	].some((name) => REMOTE_VARIABLE.test(name));
}

/**
 * Whether an entry is this app's own: a program here, started in exactly one
 * of the forms the app or its help has given, with only the options `mcp` takes
 * here. Anything else, such as one on another computer or that uses a server
 * elsewhere, is someone else's.
 */
function isOurs(entry: unknown, launch: Launch): boolean {
	const given = wordsOf(entry) ?? [];
	const words = insideWsl(given);
	const { type = "stdio", url } = (entry ?? {}) as Record<string, unknown>;
	const at = words.indexOf("mcp");
	return (
		type === "stdio" &&
		url === undefined &&
		isTable(entry) &&
		!isRemote(entry) &&
		at > 0 &&
		// Also by its bare name, as the help of `hatchlight mcp` says to.
		((at === 1 && given[0] === APP_NAME) ||
			isStart(words.slice(0, at), launch)) &&
		areOptions(words.slice(at + 1))
	);
}

/** The names its program has had: as installed, as built, and as a preview. */
const OWN_FILE = new RegExp(
	`^(${NAMES.join("|")})(-server(-(x86_64|aarch64)-[a-z0-9_-]+)?|-preview)?$`,
	"i",
);

/**
 * What starts Hatchlight, up to `mcp`, as any version wrote it for Claude
 * Desktop: the path of the program that was running, wherever it was, even
 * on a network disk, with the path of its script when that was Bun.
 */
function isDesktopStart(words: string[], options: string[]): boolean {
	const isPath = (path = "") => isWhole(path) || isNetwork(path);
	const [program = "", script = ""] = words;
	// Linux says so of a running program whose file an upgrade replaced.
	const file = (program.split(/[\\/]/).at(-1) ?? "")
		.replace(/ \(deleted\)$/, "")
		.replace(/\.exe$/i, "");
	if (words.length === 1) {
		// One given another name is known by where its resources are, with
		// nothing but options of Hatchlight's: other programs have resources too.
		const told = options[0] === "--data-dir" ? options.slice(2) : options;
		return (
			isPath(program) &&
			(OWN_FILE.test(file) ||
				(told[0] === "--resources" && isPath(told[1]) && areOptions(options)))
		);
	}
	return (
		words.length === 2 &&
		/^bun(-debug|-profile)?$/i.test(file) &&
		isPath(script) &&
		// A checkout's script, in a folder of any name, or the npm package's.
		/[\\/](packages[\\/]cli[\\/]src[\\/]index\.ts|bin[\\/]hatchlight\.js)$/.test(
			script,
		)
	);
}

/** Whether an entry of Claude Desktop's may use a server elsewhere. */
function usesElsewhere(entry: Record<string, unknown>) {
	const { command, args, env } = entry;
	const words = [command, ...(Array.isArray(args) ? args : [])].filter(
		(word) => typeof word === "string",
	);
	const set = isTable(env) ? env : {};
	// WSLENV passes on to Linux, by name, variables of Windows' own.
	const passed = typeof set.WSLENV === "string" ? set.WSLENV.split(/[:/]/) : [];
	return (
		[entry.url, entry.serverUrl, entry.headers].some((v) => v !== undefined) ||
		words.some((word) => /^--(url|token)(=|$)/.test(word)) ||
		// As `env` is given them: NAME=value.
		words.some((word) => {
			const [name = "", ...value] = word.split("=");
			return value.length > 0 && REMOTE_VARIABLE.test(name);
		}) ||
		[...Object.keys(set), ...passed].some((name) => REMOTE_VARIABLE.test(name))
	);
}

/**
 * Whether Claude Desktop's entry is this app's own. Only what starts it
 * counts, not what else it has: connecting again after the rename has kept
 * options and variables of the person's own, whatever they are. Still, one that
 * uses a server elsewhere is the person's: it may have a token that is
 * nowhere else.
 */
function isOursInDesktop(entry: unknown, desktop: Launch): boolean {
	if (!isTable(entry)) return false;
	const { command, args, env, type = "stdio" } = entry;
	if (typeof command !== "string" || !Array.isArray(args)) return false;
	if (!args.every(isPlain) || type !== "stdio") return false;
	if (!isTable(env ?? {}) || usesElsewhere(entry)) return false;
	const given = [command, ...args.map(String)];
	const now = [desktop.command, ...desktop.args];
	const words = insideWsl(given);
	const at = words.indexOf("mcp");
	const start = words.slice(0, at);
	return (
		now.every((word, i) => given[i] === word) ||
		isOurs(entry, desktop) ||
		(at > 0 &&
			(isStart(start, desktop) || isDesktopStart(start, words.slice(at + 1))))
	);
}

/** Whether Claude Desktop has an entry by the app's name that is not its own. */
const hasForeign = ({ mcpServers }: Config, desktop: Launch): boolean =>
	Object.hasOwn(mcpServers ?? {}, NAME) &&
	!isOursInDesktop(mcpServers?.[NAME], desktop);

/** Whether this app's entry under the old name uses a server elsewhere. */
function isOldElsewhere(config: Config, desktop: Launch): boolean {
	const entry = legacyEntry(config, desktop);
	return isTable(entry) && usesElsewhere(entry);
}

/**
 * Whether an entry of this app starts this installation as it is now: with
 * nothing beside it that may point it at other data or models.
 */
function isCurrent(entry: unknown, launch: Launch): boolean {
	const words = wordsOf(entry) ?? [];
	const now = [launch.command, ...launch.args];
	const { env } = (entry ?? {}) as Record<string, unknown>;
	const set: Record<string, unknown> = isTable(env) ? env : {};
	const given = launch.env ?? {};
	return (
		now.every((word, i) => words[i] === word) &&
		optionsIn(words.slice(now.length)).every(({ name }) =>
			["--allow-paid", "--spend-limit"].includes(name),
		) &&
		Object.entries(given).every(([key, value]) => set[key] === value) &&
		Object.keys(set).every(
			(key) => !OWN_VARIABLE.test(key) || Object.hasOwn(given, key),
		)
	);
}

/** An agent's command that adds Hatchlight, without the policy's options. */
function addCommand(id: "claude-code" | "codex", launch: Launch): string[] {
	const env = id === "codex" ? "--env" : "-e";
	return [
		id === "codex" ? "codex" : "claude",
		"mcp",
		"add",
		NAME,
		...(id === "codex" ? [] : ["--scope", "user"]),
		...Object.entries(launch.env ?? {}).flatMap(([key, value]) => [
			env,
			`${key}=${value}`,
		]),
		"--",
		launch.command,
		...launch.args,
	];
}

const exists = (path: string) =>
	stat(path).then(
		() => true,
		() => false,
	);

type Config = { mcpServers?: Record<string, unknown> } & Record<
	string,
	unknown
>;

const unreadable = (path: string) =>
	new ValidationError(
		"Claude Desktop's settings file cannot be read, so it is left as it is",
		"claudeConfigUnreadable",
		{ path },
	);

/**
 * Claude Desktop's settings, kept as they are, and their text. Missing, they are empty;
 * anything else unreadable is refused, never written over.
 */
async function readConfig(
	path: string,
): Promise<{ config: Config; text: string }> {
	let raw: string;
	try {
		raw = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { config: {}, text: "" };
		}
		throw unreadable(path);
	}
	const text = raw.replace(/^﻿/, "");
	if (!text.trim()) return { config: {}, text };
	let config: unknown;
	try {
		config = JSON.parse(text);
	} catch {
		throw unreadable(path);
	}
	const servers = (config as Config | null)?.mcpServers;
	if (
		!config ||
		typeof config !== "object" ||
		Array.isArray(config) ||
		(servers != null && (typeof servers !== "object" || Array.isArray(servers)))
	) {
		throw unreadable(path);
	}
	return { config: config as Config, text };
}

const agentUnreadable = (path: string, id: AgentId) =>
	new ValidationError(
		`${AGENT_NAMES[id]}'s settings file cannot be read, so it is left as it is`,
		"agentConfigUnreadable",
		{ agent: AGENT_NAMES[id], path },
	);

/** Larger than any settings file; more is not read into memory. */
const MAX_CONFIG_BYTES = 16 * 1024 * 1024;

const isTable = (value: unknown): value is Record<string, unknown> =>
	value != null && typeof value === "object" && !Array.isArray(value);

/**
 * The text of settings. Missing, they are empty; anything else that cannot
 * be read, such as a link to nothing, is refused, never written over.
 */
async function readSettings(path: string, owner: AgentId): Promise<string> {
	try {
		const file = await stat(path);
		if (!file.isFile() || file.size > MAX_CONFIG_BYTES) {
			throw agentUnreadable(path, owner);
		}
		return (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
	} catch (error) {
		const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
		const link = await lstat(path).catch(() => null);
		if (missing && !link) return "";
		throw agentUnreadable(path, owner);
	}
}

/** Settings written as JSON, kept as they are, and their text. */
async function readAgentConfig(
	path: string,
	owner: AgentId,
): Promise<{ config: Config; text: string }> {
	const text = await readSettings(path, owner);
	if (!text.trim()) return { config: {}, text };
	let config: unknown;
	try {
		config = JSON.parse(text);
	} catch {
		throw agentUnreadable(path, owner);
	}
	if (
		!isTable(config) ||
		(config.mcpServers != null && !isTable(config.mcpServers))
	) {
		throw agentUnreadable(path, owner);
	}
	return { config: config as Config, text };
}

/** What an agent's settings say of the servers it has. */
interface Servers {
	/** Those every project gets. */
	servers: Record<string, unknown>;
	/** A project where another server by this name comes first. */
	otherScope: string | null;
}

/** The servers in an agent's settings, whatever they are written in. */
async function readServers(path: string, owner: AgentId): Promise<Servers> {
	if (owner === "codex") {
		const text = await readSettings(path, owner);
		let servers: unknown;
		try {
			servers = (Bun.TOML.parse(text) as Config).mcp_servers ?? {};
		} catch {
			throw agentUnreadable(path, owner);
		}
		if (!isTable(servers)) throw agentUnreadable(path, owner);
		return { servers, otherScope: null };
	}
	const { config } = await readAgentConfig(path, owner);
	const servers = config.mcpServers ?? {};
	if (owner !== "claude-code") return { servers, otherScope: null };
	// Claude Code also keeps here what it has for one project alone, and
	// which servers of a project's .mcp.json were accepted. That file itself
	// could be anywhere, and is not known.
	const projects = config.projects ?? {};
	if (!isTable(projects)) throw agentUnreadable(path, owner);
	let otherScope: string | null = null;
	for (const [folder, project] of Object.entries(projects)) {
		if (!isTable(project)) throw agentUnreadable(path, owner);
		const local = project.mcpServers ?? {};
		const accepted = project.enabledMcpjsonServers ?? [];
		if (!isTable(local) || !Array.isArray(accepted)) {
			throw agentUnreadable(path, owner);
		}
		if (Object.hasOwn(local, NAME) || accepted.includes(NAME)) {
			otherScope ??= folder;
		}
	}
	return { servers, otherScope };
}

/**
 * Copies a file where there is none yet, through a link to nothing if that is
 * what is there.
 */
async function keepCopy(from: string, to: string, hops = 40): Promise<void> {
	try {
		await copyFile(from, to, constants.COPYFILE_EXCL);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		const missing = await stat(to).then(
			() => false,
			(e) => {
				if (e.code !== "ENOENT") throw e;
				return true;
			},
		);
		if (!missing) return;
		if (hops === 0) throw error;
		const link = await readlink(to);
		// Put together as text: the system takes a ".." off only after following
		// the links before it.
		const next = isAbsolute(link) ? link : `${dirname(to)}${sep}${link}`;
		await keepCopy(from, next, hops - 1);
	}
}

/**
 * Writes the settings whole or not at all, through a link if it is one,
 * keeping the file's permissions: it often holds other servers' keys. The
 * first time, what was there is kept beside it. Refused when the file is no
 * longer the `text` that was read. That leaves a moment between the last look and
 * the writing, as nothing can lock the file: it narrows it, and does not close it.
 *
 * The copy is made in that moment too, which makes it longer the first time:
 * made sooner, a refused write would leave one of settings it did not change.
 * One that is there, whoever made it, is never written over nor removed. So
 * one stays when the renaming fails after it, or if it was cut short.
 */
async function writeConfig(
	path: string,
	config: Config,
	text: string,
	agent: string,
): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const target = await realpath(path).catch(() => path);
	const before = await stat(target).catch(() => null);
	const backup = `${target}.before-hatchlight`;
	const tmp = `${target}.${crypto.randomUUID()}.tmp`;
	try {
		await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, {
			mode: before ? before.mode & 0o777 : 0o600,
		});
		const now = await readFile(path, "utf8").catch((error) => {
			if (error.code === "ENOENT") return null;
			throw error;
		});
		if ((now ?? "").replace(/^\uFEFF/, "") !== text) {
			throw settingsChanged(agent);
		}
		if (now !== null) {
			await keepCopy(target, backup);
		}
		await rename(tmp, target);
	} catch (error) {
		await rm(tmp, { force: true });
		throw error;
	}
}

/** Whether an agent seems to have been used: its settings' folder is there. */
async function hasSettings({ id, config }: AgentTarget): Promise<boolean> {
	if (!config) return false;
	// Claude Code's is in the person's own folder, which is always there.
	return exists(id === "claude-code" ? config : dirname(config));
}

const notOurs = (agent: string) =>
	new ValidationError(
		`${agent} has a server named ${NAME} that is not this app's, so it is left as it is`,
		"agentEntryExists",
		{ agent },
	);

const manual = (id: AgentId) =>
	new ValidationError(
		`This has to be done in ${AGENT_NAMES[id]} itself`,
		"agentManual",
		{ agent: AGENT_NAMES[id] },
	);

/** Already there: a program is never asked to change what a person has. */
const changeByHand = (id: AgentId) =>
	new ValidationError(
		`${AGENT_NAMES[id]} already has a server named ${NAME}; take it out there before adding this one`,
		"agentChangeByHand",
		{ agent: AGENT_NAMES[id] },
	);

/** Asked to add only, where something by this name is there, whatever it is. */
const alreadyThere = (agent: string) =>
	new ValidationError(
		`${agent} already has a server named ${NAME}, or one under its old name, so nothing was changed`,
		"agentAlreadyThere",
		{ agent },
	);

const entryChanged = (agent: string) =>
	new ValidationError(
		`The server named ${NAME} in ${agent} is not the one that was to be replaced, so nothing was changed`,
		"agentEntryChanged",
		{ agent },
	);

const settingsChanged = (agent: string) =>
	new ValidationError(
		`${agent}'s settings changed meanwhile, so they were left as they are`,
		"agentSettingsChanged",
		{ agent },
	);

const oldElsewhere = (agent: string) =>
	new ValidationError(
		`${agent} has a server under this app's old name that uses a Hatchlight elsewhere, and its token may be nowhere else, so nothing can be connected while it is there`,
		"agentOldElsewhere",
		{ agent },
	);

const notConfirmed = (id: AgentId) =>
	new ValidationError(
		`${AGENT_NAMES[id]} reported no error, but its settings do not show the change`,
		"agentNotConfirmed",
		{ agent: AGENT_NAMES[id] },
	);

const removeCommand = (program: string) => [
	program,
	"mcp",
	"remove",
	NAME,
	"--scope",
	"user",
];

/** The command a person can run instead, when there is a safe one. */
function copyCommand({ id, launch, shell }: AgentTarget): string[] | null {
	if (id === "cursor") return null;
	if (id === "claude-code") return addCommand(id, launch);
	// On Windows both are .cmd files, which read what they are given again.
	if (shell === "powershell") return null;
	if (id === "codex") return addCommand(id, launch);
	// Reached from WSL, its command goes through Windows' shell.
	return launch.command === "wsl.exe" ? null : ["code", "--add-mcp"];
}

/** What is said of an agent before its settings are read. */
function blankStatus(target: AgentTarget, available: boolean): AgentStatus {
	const { id, launch, config, program, shell } = target;
	return {
		id,
		name: AGENT_NAMES[id],
		available,
		connected: null,
		present: false,
		current: false,
		foreign: false,
		foreignId: null,
		policy: null,
		problem: null,
		problemCode: null,
		problemPath: null,
		canConnect:
			available &&
			id !== "vscode" &&
			(id === "cursor" ? config : program) != null,
		canDisconnect: false,
		config,
		launch,
		command: copyCommand(target),
		removeCommand: id === "claude-code" ? removeCommand("claude") : null,
		shell,
	};
}

/** What is said of an agent that failed in a way not foreseen. */
const failedStatus = (target: AgentTarget): AgentStatus => ({
	...blankStatus(target, true),
	canConnect: false,
	problem: "Its settings could not be read",
	problemCode: "unreadable",
});

/**
 * Connects agents to Hatchlight, in their own settings. Changes asked for
 * here are made one at a time, each on what was read in its own turn. An
 * agent, or the person, may still change the same settings between that
 * reading and the writing: nothing both of them take can lock the file.
 */
export class Agents {
	private setup: Promise<AgentsSetup> | null = null;
	private secret = randomBytes(32);
	/** Changes to Claude Desktop's settings, one at a time. */
	private queue: Promise<unknown> = Promise.resolve();
	/** Changes to the other agents', one at a time. */
	private others: Promise<unknown> = Promise.resolve();

	/** The setup is worked out when first needed: it may ask Windows. */
	constructor(
		private load: () => Promise<AgentsSetup>,
		private run: (
			argv: string[],
			env?: Record<string, string>,
		) => Promise<ProgramResult> = ([program = "", ...args], settings) => {
			const env = programEnv(process.env);
			// A program that is a script finds what runs it beside it: an app
			// not started from a terminal may have a shorter PATH.
			const name = env.PATH === undefined ? "Path" : "PATH";
			return runProgram([program, ...args], {
				env: {
					...env,
					...settings,
					[name]: `${env[name] ?? ""}${delimiter}${dirname(program)}`,
				},
			});
		},
		private read = readServers,
	) {}

	/** Keyed, as an entry may hold a token that could be guessed from it. */
	private idOf(entry: unknown): string {
		return createHmac("sha256", this.secret)
			.update(JSON.stringify(entry))
			.digest("hex");
	}

	private get(): Promise<AgentsSetup> {
		// One that failed is worked out again the next time.
		this.setup ??= this.load().catch((error) => {
			this.setup = null;
			throw error;
		});
		return this.setup;
	}

	async status(): Promise<AgentsStatus> {
		const {
			code,
			codeInWsl,
			desktop,
			shell,
			claudeDesktopConfig: path,
			targets,
		} = await this.get();
		const claudeCode = addCommand("claude-code", code);
		const claudeCodeWsl = codeInWsl
			? addCommand("claude-code", codeInWsl)
			: null;
		const agents = await Promise.all(
			((await targets?.()) ?? []).map((target) =>
				// One that fails does not hide the others, nor Claude Desktop.
				this.agentStatus(target).catch(() => failedStatus(target)),
			),
		);
		const none = NO_AGENTS.claudeDesktop;
		if (!path || !(await exists(dirname(path)))) {
			return { claudeCode, claudeCodeWsl, shell, claudeDesktop: none, agents };
		}
		let config: Config;
		try {
			({ config } = await readConfig(path));
		} catch (error) {
			return {
				agents,
				claudeCode,
				claudeCodeWsl,
				shell,
				claudeDesktop: {
					...none,
					available: true,
					problem: (error as Error).message,
				},
			};
		}
		const named = config.mcpServers?.[NAME];
		const foreign = hasForeign(config, desktop);
		// Connected before the rename: it still works, and connecting again
		// moves it to the new name.
		const entry = (
			foreign ? undefined : (named ?? legacyEntry(config, desktop))
		) as { command?: unknown; args?: unknown } | undefined;
		const args = Array.isArray(entry?.args) ? entry.args.map(String) : [];
		return {
			agents,
			claudeCode,
			claudeCodeWsl,
			shell,
			claudeDesktop: {
				available: true,
				connected: entry != null,
				current:
					named != null &&
					entry?.command === desktop.command &&
					desktop.args.every((arg, i) => args[i] === arg),
				foreign,
				foreignId: foreign ? this.idOf(named) : null,
				oldElsewhere: isOldElsewhere(config, desktop),
				policy: entry ? policyOf(args) : null,
				problem: null,
			},
		};
	}

	/**
	 * Adds Hatchlight to Claude Desktop, or updates what it may spend; with
	 * `onlyNew`, only adds it, where nothing has its name, old or new. An
	 * entry that is not this app's is replaced, and nothing of it kept, only
	 * when `replace` is its `foreignId`.
	 */
	connectClaudeDesktop(
		policy: AgentPolicy,
		onlyNew = false,
		replace?: string,
	): Promise<void> {
		return this.change(async (config, { desktop }) => {
			const named = config.mcpServers ?? {};
			if (
				onlyNew &&
				[NAME, LEGACY_NAME].some((name) => Object.hasOwn(named, name))
			) {
				throw alreadyThere("Claude Desktop");
			}
			// Even one agreed to be replaced: this one was not.
			if (isOldElsewhere(config, desktop)) throw oldElsewhere("Claude Desktop");
			const foreign = hasForeign(config, desktop);
			// The person agreed to replace what they were shown, only that.
			if (
				replace !== undefined &&
				!(foreign && this.idOf(named[NAME]) === replace)
			) {
				throw entryChanged("Claude Desktop");
			}
			if (foreign && replace === undefined) throw notOurs("Claude Desktop");
			// Replacing the entry from before the rename keeps what the person
			// added to it.
			const before = config.mcpServers?.[NAME]
				? undefined
				: (legacyEntry(config, desktop) as
						| { args: unknown[]; env?: unknown }
						| undefined);
			removeLegacyEntry(config, desktop);
			const env = {
				...renamedEnv(before?.env),
				...(desktop.env ?? {}),
			};
			config.mcpServers = {
				...(config.mcpServers ?? {}),
				[NAME]: {
					command: desktop.command,
					args: [
						...desktop.args,
						...addedArgs(before?.args.map(String) ?? [], desktop),
						...policyArgs(policy),
					],
					...(Object.keys(env).length > 0 && { env }),
				},
			};
			return true;
		});
	}

	/**
	 * Takes this app's entries out of Claude Desktop, under both names. One
	 * that is not this app's stays, also when there is an old one of ours to take
	 * out beside it.
	 */
	disconnectClaudeDesktop(): Promise<void> {
		return this.change(async (config, { desktop }) => {
			const foreign = hasForeign(config, desktop);
			const removed = removeLegacyEntry(config, desktop);
			if (foreign && !removed) throw notOurs("Claude Desktop");
			if (foreign) return true;
			if (!config.mcpServers?.[NAME]) return removed;
			const { [NAME]: _, ...rest } = config.mcpServers;
			config.mcpServers = rest;
			return true;
		});
	}

	/** Reads, changes and writes the settings, after any change before. */
	private change(
		edit: (config: Config, setup: AgentsSetup) => Promise<boolean>,
	): Promise<void> {
		const run = async () => {
			const setup = await this.get();
			const path = setup.claudeDesktopConfig;
			if (!path || !(await exists(dirname(path)))) {
				throw new ValidationError(
					"Claude Desktop is not installed on this computer",
					"claudeNotFound",
				);
			}
			const { config, text } = await readConfig(path);
			if (await edit(config, setup)) {
				await writeConfig(path, config, text, "Claude Desktop");
			}
		};
		const next = this.queue.then(run, run);
		this.queue = next.catch(() => {});
		return next;
	}

	/** What is known of an agent, without running it. */
	private async agentStatus(target: AgentTarget): Promise<AgentStatus> {
		const { id, launch, config, program } = target;
		const available =
			target.installed || (config != null && (await hasSettings(target)));
		const status = blankStatus(target, available);
		if (!config) return status;
		let found: Servers;
		try {
			found = await this.read(config, id);
		} catch (error) {
			if (!(error instanceof ValidationError)) throw error;
			return {
				...status,
				canConnect: false,
				problem: error.message,
				problemCode: "unreadable",
				problemPath: config,
			};
		}
		const { servers, otherScope } = found;
		const present = Object.hasOwn(servers, NAME);
		const entry = present ? servers[NAME] : undefined;
		const ours = present && isOurs(entry, launch);
		const disabled =
			id === "codex" && isTable(entry) && entry.enabled === false;
		const connected = ours && !disabled;
		return {
			...status,
			connected,
			present,
			current: connected && isCurrent(entry, launch),
			foreign: present && !ours,
			foreignId: present && !ours ? this.idOf(entry) : null,
			policy: connected ? policyIn((wordsOf(entry) ?? []).slice(1)) : null,
			...(otherScope !== null && {
				problem: `Another server named ${NAME} comes first in ${otherScope}`,
				problemCode: "otherScope" as const,
				problemPath: otherScope,
			}),
			...(disabled && {
				problem: `${NAME} is turned off in ${AGENT_NAMES[id]}'s settings`,
				problemCode: "disabled" as const,
				problemPath: config,
			}),
			canConnect:
				status.canConnect && (id === "cursor" || (!present && !otherScope)),
			canDisconnect:
				ours && (id === "cursor" || (id === "claude-code" && program != null)),
		};
	}

	/**
	 * Adds Hatchlight to an agent. Cursor's entry is also updated here, and
	 * one that is not this app's replaced when `replace` is its `foreignId`. Claude Code and Codex
	 * are only asked to add it where nothing by this name is seen. VS Code is
	 * the person's to set up: what it has cannot be seen. With `onlyNew`, it
	 * is only added where nothing has its name, and never replaces anything.
	 */
	connect(
		id: AgentId,
		policy: AgentPolicy,
		replace?: string,
		onlyNew = false,
	): Promise<void> {
		return this.enqueue(async () => {
			const target = await this.target(id);
			const { launch, config, program } = target;
			if (id === "cursor") {
				if (!config) throw manual(id);
				const { config: settings, text } = await readAgentConfig(config, id);
				const servers = settings.mcpServers ?? {};
				const entry = Object.hasOwn(servers, NAME) ? servers[NAME] : undefined;
				const ours = isOurs(entry, launch);
				const named = Object.hasOwn(servers, NAME);
				if (onlyNew && named) throw alreadyThere(AGENT_NAMES[id]);
				const foreign = named && !ours;
				// The person agreed to replace what they were shown, only that.
				if (
					replace !== undefined &&
					!(foreign && this.idOf(entry) === replace)
				) {
					throw entryChanged(AGENT_NAMES[id]);
				}
				if (foreign && replace === undefined) throw notOurs(AGENT_NAMES[id]);
				// What the person added to this app's own entry stays.
				const before = ours && isTable(entry) ? entry : {};
				const env = {
					...(isTable(before.env) ? before.env : {}),
					...launch.env,
				};
				const added = keptArgs((wordsOf(before) ?? []).slice(1), launch);
				settings.mcpServers = {
					...servers,
					[NAME]: {
						...before,
						type: "stdio",
						command: launch.command,
						args: [...launch.args, ...added, ...policyArgs(policy)],
						...(Object.keys(env).length > 0 && { env }),
					},
				};
				await writeConfig(config, settings, text, AGENT_NAMES[id]);
				return;
			}
			if (id === "vscode" || !program || !config) throw manual(id);
			const { servers, otherScope } = await readServers(config, id);
			if (onlyNew && Object.hasOwn(servers, NAME)) {
				throw alreadyThere(AGENT_NAMES[id]);
			}
			if (Object.hasOwn(servers, NAME) || otherScope !== null) {
				throw changeByHand(id);
			}
			const add = addCommand(id, {
				...launch,
				args: [...launch.args, ...policyArgs(policy)],
			});
			add[0] = program;
			await this.ask(target, add);
			const after = await readServers(config, id);
			const entry = Object.hasOwn(after.servers, NAME)
				? after.servers[NAME]
				: undefined;
			const now = policyIn((wordsOf(entry) ?? []).slice(1));
			if (
				!isOurs(entry, launch) ||
				!isCurrent(entry, launch) ||
				now?.allowPaid !== policy.allowPaid ||
				now.spendLimitUsd !== policy.spendLimitUsd
			) {
				throw notConfirmed(id);
			}
		});
	}

	/** Takes Hatchlight out of an agent that has a safe way to do it. */
	disconnect(id: AgentId): Promise<void> {
		return this.enqueue(async () => {
			const target = await this.target(id);
			const { launch, config, program } = target;
			if (!config || (id !== "cursor" && !(id === "claude-code" && program))) {
				throw manual(id);
			}
			if (id === "claude-code" && program) {
				const { servers } = await readServers(config, id);
				if (!Object.hasOwn(servers, NAME)) return;
				if (!isOurs(servers[NAME], launch)) throw notOurs(AGENT_NAMES[id]);
				await this.ask(target, removeCommand(program));
				const after = await readServers(config, id);
				if (Object.hasOwn(after.servers, NAME)) throw notConfirmed(id);
				return;
			}
			const { config: settings, text } = await readAgentConfig(config, id);
			const { [NAME]: entry, ...rest } = settings.mcpServers ?? {};
			if (!Object.hasOwn(settings.mcpServers ?? {}, NAME)) return;
			if (!isOurs(entry, launch)) throw notOurs(AGENT_NAMES[id]);
			const after = { ...settings, mcpServers: rest };
			await writeConfig(config, after, text, AGENT_NAMES[id]);
		});
	}

	/** An agent of this computer, or an error when it is not here. */
	private async target(id: AgentId): Promise<AgentTarget> {
		const { targets } = await this.get();
		const target = (await targets?.())?.find((target) => target.id === id);
		if (!target || !(target.installed || (await hasSettings(target)))) {
			throw new ValidationError(
				`${AGENT_NAMES[id]} is not installed on this computer`,
				"agentNotFound",
				{ agent: AGENT_NAMES[id] },
			);
		}
		return target;
	}

	/** Runs an agent's program, which has to succeed. */
	private async ask({ id, env }: AgentTarget, argv: string[]): Promise<void> {
		const agent = AGENT_NAMES[id];
		const { code, timedOut, output } = await this.run(argv, env);
		if (timedOut) {
			throw new ValidationError(
				`${agent} took too long to answer, so it was stopped`,
				"agentTimedOut",
				{ agent },
			);
		}
		if (code !== 0) {
			const detail = explainFailure(output, process.env) || "no explanation";
			throw new ValidationError(
				`${agent} answered with an error: ${detail}`,
				"agentFailed",
				{ agent, detail },
			);
		}
	}

	/** Runs a change after any change before, Claude Desktop's apart. */
	private enqueue(run: () => Promise<void>): Promise<void> {
		const next = this.others.then(run, run);
		this.others = next.catch(() => {});
		return next;
	}
}

/** A program's output, or null if it fails or takes more than a moment. */
async function output([name = "", ...args]: string[]): Promise<string | null> {
	try {
		const program = programPath(name);
		if (!program) return null;
		const child = Bun.spawn([program, ...args], {
			cwd: safeFolder(),
			stdout: "pipe",
			stderr: "ignore",
		});
		const timer = setTimeout(() => child.kill(), 5000);
		const [text, code] = await Promise.all([
			new Response(child.stdout).text(),
			child.exited,
		]);
		clearTimeout(timer);
		return code === 0 ? text.replaceAll("\r", "").trim() : null;
	} catch {
		return null;
	}
}

const CONFIG_FILE = "claude_desktop_config.json";

/**
 * Claude from the Microsoft Store may keep its settings inside its
 * package; that folder is the one it uses when it is there.
 */
export async function storeFolder(
	localAppData: string,
	join: (...parts: string[]) => string,
): Promise<string | null> {
	const packages = join(localAppData, "Packages");
	const names = await readdir(packages).catch(() => [] as string[]);
	for (const name of names.filter((n) => n.startsWith("Claude_"))) {
		const folder = join(packages, name, "LocalCache", "Roaming", "Claude");
		if (await exists(folder)) return folder;
	}
	return null;
}

/**
 * How agents start `hatchlight mcp` for this installation: this same program
 * (a compiled one by itself, Bun with this script otherwise), on the same
 * data and with the same resources, and where Claude Desktop keeps its
 * settings on this system.
 */
export async function agentsSetup(options: {
	/** Given when the server was told its data directory. */
	dataDir?: string;
	resources?: string;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	home?: string;
	/** The program that runs Hatchlight; this one by default. */
	program?: string;
	/**
	 * Set when this is the npm package. bunx runs it from a temporary folder
	 * that can be cleared, so agents start it with bunx too, by this name.
	 */
	npmPackage?: string;
	/** Asks Windows something, under WSL; runs the program by default. */
	run?: (argv: string[]) => Promise<string | null>;
	/** The mounted disks, under WSL; /proc/mounts by default. */
	mounts?: () => Promise<string | null>;
	/** Finds a program; looks in PATH by default. */
	find?: (name: string) => Promise<FoundProgram | null>;
}): Promise<AgentsSetup> {
	const ask = options.run ?? output;
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const home = options.home ?? env.HOME ?? env.USERPROFILE ?? "";
	const compiled = /\$bunfs|~BUN/.test(Bun.main);
	// Agents start it from anywhere: every path is made whole.
	const dataDir = options.dataDir
		? ["--data-dir", resolve(options.dataDir)]
		: [];
	const code: Launch = options.npmPackage
		? { command: "bunx", args: [options.npmPackage, "mcp", ...dataDir] }
		: {
				command: options.program ?? process.execPath,
				args: [
					...(compiled ? [] : [Bun.main]),
					"mcp",
					...dataDir,
					...(options.resources
						? ["--resources", resolve(options.resources)]
						: []),
				],
			};
	// The places it was told to keep things go with it, under the new
	// names even when they were set under the old ones.
	const kept = Object.fromEntries(
		["DATA_DIR", "MODELS_DIR"].flatMap((suffix) => {
			const value = appEnv(env, suffix);
			return value ? [[envVariable(APP_NAME, suffix), resolve(value)]] : [];
		}),
	);
	if (Object.keys(kept).length > 0) code.env = kept;

	const find =
		options.find ??
		((name: string) =>
			findProgram(name, {
				env,
				platform,
				extra: programFolders(platform, home),
			}));
	/**
	 * The agents of this system. `windows` is the Windows side's user folder
	 * under WSL (null when Windows does not say), and how it starts this.
	 */
	const agentTargets = async (windows?: {
		home: string | null;
		launch: Launch;
	}): Promise<AgentTarget[]> => {
		const onWindows = platform === "win32";
		const own = onWindows ? (options.home ?? env.USERPROFILE ?? home) : home;
		const inFolder = (folder: string, ...parts: string[]) =>
			[folder, ...parts].join(onWindows ? "\\" : "/");
		const shell = onWindows ? "powershell" : "posix";
		const command = async (
			id: "claude-code" | "codex",
			name: string,
			config: string,
			folder: string[],
			settings?: Record<string, string>,
		): Promise<AgentTarget> => {
			const found = await find(onWindows ? `${name}.exe` : name);
			// A .cmd file only runs through a shell, which would read the
			// arguments its own way: it is never run from here.
			const script = onWindows && !found ? await find(`${name}.cmd`) : null;
			// Under WSL, Windows' own program would be given Linux paths, through
			// a shell, and WSL may not say it is WSL. On any Linux, only one known to be on a Linux disk is run.
			const sides = new Set(
				platform === "linux" && found
					? [side(found.path, mounts), side(found.real, mounts)]
					: ["linux"],
			);
			const across = sides.has("windows") ? windows : undefined;
			if (across) {
				return {
					id,
					launch: across.launch,
					config: across.home ? inFolder(across.home, ...folder) : null,
					program: null,
					installed: true,
					shell: "powershell",
				};
			}
			return {
				id,
				launch: code,
				config,
				program:
					sides.size === 1 && sides.has("linux") ? (found?.path ?? null) : null,
				...(settings && { env: settings }),
				installed: (found ?? script) != null,
				shell,
			};
		};
		const mounts =
			platform === "linux"
				? await (options.mounts?.() ??
						readFile("/proc/mounts", "utf8").catch(() => null))
				: null;
		// Made whole once: the program is run from another folder, and has to
		// find the same one.
		const claudeDir = env.CLAUDE_CONFIG_DIR && resolve(env.CLAUDE_CONFIG_DIR);
		const codexHome = env.CODEX_HOME && resolve(env.CODEX_HOME);
		const editor = await find(onWindows ? "code.cmd" : "code");
		const editorHome = windows ? windows.home : own;
		const editorLaunch = windows?.launch ?? code;
		return [
			await command(
				"claude-code",
				"claude",
				inFolder(claudeDir || own, ".claude.json"),
				[".claude.json"],
				claudeDir ? { CLAUDE_CONFIG_DIR: claudeDir } : undefined,
			),
			{
				id: "cursor",
				launch: editorLaunch,
				config: editorHome ? inFolder(editorHome, ".cursor", "mcp.json") : null,
				program: null,
				installed: false,
				shell,
			},
			{
				id: "vscode",
				launch: editorLaunch,
				config: null,
				program: null,
				installed: editor != null,
				shell,
			},
			await command(
				"codex",
				"codex",
				inFolder(codexHome || inFolder(own, ".codex"), "config.toml"),
				[".codex", "config.toml"],
				codexHome ? { CODEX_HOME: codexHome } : undefined,
			),
		];
	};

	if (platform === "win32") {
		const join = (...parts: string[]) =>
			parts.map(withoutTrailingBackslashes).join("\\");
		const appData = env.APPDATA ?? join(home, "AppData", "Roaming");
		const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
		const folder = (await storeFolder(local, join)) ?? join(appData, "Claude");
		const program = wslPath(code.command);
		return {
			code,
			...(program && {
				codeInWsl: {
					command: program,
					args: code.args,
					// Passed on to the Windows program as they are: Windows paths.
					...(code.env && {
						env: {
							...code.env,
							WSLENV: Object.keys(code.env).join(":"),
						},
					}),
				},
			}),
			desktop: code,
			targets: () => agentTargets(),
			shell: "powershell",
			claudeDesktopConfig: join(folder, CONFIG_FILE),
		};
	}
	if (platform === "darwin") {
		return {
			code,
			desktop: code,
			targets: () => agentTargets(),
			shell: "posix",
			claudeDesktopConfig: `${home}/Library/Application Support/Claude/${CONFIG_FILE}`,
		};
	}
	const distro = env.WSL_DISTRO_NAME;
	if (distro) {
		// Claude Desktop runs on the Windows side and reaches this one
		// through wsl.exe; -e runs the program itself, without a shell that
		// would split or expand its arguments. Windows' environment is not
		// passed along, so env sets what is kept.
		const unix = async (variable: string) => {
			const windows = await ask(["cmd.exe", "/c", "echo", `%${variable}%`]);
			return windows && !windows.includes("%")
				? await ask(["wslpath", "-u", windows])
				: null;
		};
		const [appData, local, profile] = await Promise.all([
			unix("APPDATA"),
			unix("LOCALAPPDATA"),
			unix("USERPROFILE"),
		]);
		const join = (...parts: string[]) => parts.join("/");
		const folder =
			(local && (await storeFolder(local, join))) ??
			(appData ? join(appData, "Claude") : null);
		const pairs = Object.entries(kept).map(([key, value]) => `${key}=${value}`);
		const desktop: Launch = {
			command: "wsl.exe",
			args: [
				"-d",
				distro,
				"-e",
				...(pairs.length > 0 ? ["env", ...pairs] : []),
				code.command,
				...code.args,
			],
		};
		return {
			code,
			desktop,
			targets: () => agentTargets({ home: profile, launch: desktop }),
			shell: "posix",
			claudeDesktopConfig: folder ? join(folder, CONFIG_FILE) : null,
		};
	}
	const config = env.XDG_CONFIG_HOME ?? `${home}/.config`;
	return {
		code,
		desktop: code,
		targets: () => agentTargets(),
		shell: "posix",
		claudeDesktopConfig: `${config}/Claude/${CONFIG_FILE}`,
	};
}

/** The path without the backslashes it ends with. A loop, where a regular
 * expression would take quadratic time on a long run of backslashes. */
function withoutTrailingBackslashes(path: string): string {
	let end = path.length;
	while (end > 0 && path[end - 1] === "\\") end--;
	return path.slice(0, end);
}

/**
 * Where agents' programs are kept besides PATH, which is short when the app
 * was not started from a terminal.
 */
function programFolders(platform: NodeJS.Platform, home: string): string[] {
	if (platform === "win32") return [];
	return [
		`${home}/.local/bin`,
		...(platform === "darwin"
			? [
					"/opt/homebrew/bin",
					"/usr/local/bin",
					"/Applications/Visual Studio Code.app/Contents/Resources/app/bin",
				]
			: []),
	];
}

/**
 * The side of WSL a path is on, by the disk it is mounted from; null when
 * that is not known for sure.
 */
function side(path: string, mounts: string | null): "linux" | "windows" | null {
	let at = "";
	let type = "";
	for (const line of (mounts ?? "").split("\n")) {
		const [, point = "", kind = ""] = line.split(" ");
		const folder = point.replace(/\\([0-7]{3})/g, (_, code: string) =>
			String.fromCharCode(Number.parseInt(code, 8)),
		);
		const inside =
			folder === "/" || path === folder || path.startsWith(`${folder}/`);
		// The last one mounted on the same folder is the one that is there.
		if (folder && inside && folder.length >= at.length) {
			at = folder;
			type = kind;
		}
	}
	if (/^(9p|drvfs|virtiofs)$/.test(type)) return "windows";
	return /^(ext[234]|btrfs|xfs|zfs|f2fs|overlay|tmpfs|squashfs|lxfs|wslfs)$/.test(
		type,
	)
		? "linux"
		: null;
}
