import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { appEnv, defaultDataDir, readServerInfo } from "@hatchlight/core";
import {
	AccountsError,
	connect,
	dotenvMention,
	modeAt,
	originOf,
	plain,
	type RemoteGiven,
	reasonOf,
	redact,
	remoteFetch,
	remoteGiven,
	remoteOrigin,
	running,
	ServerError,
	tokenProblem,
} from "@hatchlight/mcp";
import { Api } from "./api";
import { SeveralLinesError } from "./command";
import {
	COMMANDS,
	type Command,
	type Context,
	EXIT,
	type Io,
	lines,
	parse,
	REMOTE_HELP,
	UsageError,
	type Values,
} from "./commands";
import { launcher, openInBrowser, serverArgs } from "./launcher";

/** How long after a hidden line more of it, pasted, is waited for. */
const PASTE_MS = 300;

/** A line typed at the terminal, shown as typed or not at all. */
function ask(
	prompt: string,
	shown: boolean,
	interrupted: () => void,
	/** Ends the question without an answer. */
	stop?: AbortSignal,
): Promise<string | null> {
	if (stop?.aborted) return Promise.resolve(null);
	return new Promise((done, refuse) => {
		if (!shown) process.stderr.write(prompt);
		const lines = createInterface({
			input: process.stdin,
			// What is typed goes nowhere when it must not be seen.
			output: shown
				? process.stderr
				: new Writable({ write: (_chunk, _encoding, next) => next() }),
			terminal: true,
		});
		let answer: string | null = null;
		lines.on("SIGINT", () => {
			interrupted();
			lines.close();
		});
		const close = () => {
			// First: without its terminal it fails, or never says that it closed.
			done(answer);
			lines.close();
		};
		stop?.addEventListener("abort", close);
		lines.on("close", () => {
			stop?.removeEventListener("abort", close);
			if (!shown) process.stderr.write("\n");
			done(answer);
		});
		lines.question(shown ? prompt : "", (line) => {
			if (shown) {
				answer = line;
				lines.close();
				return;
			}
			// Still hidden: what else comes was pasted with it, and is dropped.
			let more = false;
			const typed = (_: unknown, key?: { sequence?: string }) => {
				// The second half of a line's end.
				if (key?.sequence !== "\n") more = true;
			};
			process.stdin.on("keypress", typed);
			lines.once("close", () => process.stdin.off("keypress", typed));
			setTimeout(() => {
				if (more) refuse(new SeveralLinesError());
				else answer = line;
				lines.close();
			}, PASTE_MS);
		});
	});
}

/** Nothing typed for this long: what had been is read. */
const QUIET_MS = 50;
/** A key held down does not keep the question from coming. */
const DISCARD_MS = 1000;

/** Reads what was typed so far, and forgets it, but for Ctrl+C. */
async function discardTyped(interrupted: () => void): Promise<boolean> {
	const { stdin } = process;
	if (!stdin.isTTY) return true;
	let last = Date.now();
	const until = last + DISCARD_MS;
	const drop = (chunk: Buffer | string) => {
		if (Buffer.from(chunk).includes(3)) interrupted();
		last = Date.now();
	};
	// Raw, the terminal also gives a line not ended yet.
	stdin.setRawMode(true);
	stdin.on("data", drop);
	stdin.resume();
	while (Date.now() < Math.min(last + QUIET_MS, until)) await Bun.sleep(5);
	stdin.off("data", drop);
	const quiet = Date.now() - last >= QUIET_MS;
	stdin.pause();
	stdin.setRawMode(false);
	return quiet;
}

/** A closing terminal's signals come within this long of each other. */
const REPEAT_MS = 500;

/** Waits for Ctrl+C as the command asks to take it. */
class Interrupts {
	/** The first Ctrl+C, for "once". */
	readonly first = new AbortController();
	/** What waits on the next one, for "repeat". */
	private waiting: AbortController | null = null;
	/** How the running command takes Ctrl+C; unset until it runs. */
	mode: Command["interruptible"] | null = null;
	/** The running command stops things first, whatever ends it. */
	stopsOnSignals = false;
	/** The exit code of the signal that ended the command, if one did. */
	ended: number | null = null;
	/** Its terminal is gone: nothing can be written to it. */
	hungUp = false;

	/** What a question is ended by, besides being answered. */
	get question(): AbortSignal | undefined {
		return this.stopsOnSignals ? this.first.signal : undefined;
	}

	/** Whether a signal asked to end: Ctrl+C or another. */
	private signaled = false;
	private signaledAt = 0;

	/** Signals this soon after the first are the same event. */
	constructor(private repeatMs = REPEAT_MS) {}

	/**
	 * A signal to end: the first as a first Ctrl+C, a later one at once. A
	 * closing terminal sends several together, which are one.
	 */
	end(code: number): void {
		const again = this.signaled;
		this.mark();
		this.ended ??= code;
		if (again) {
			if (Date.now() - this.signaledAt < this.repeatMs) return;
			process.exit(this.ended);
		}
		this.first.abort();
	}

	/** Notes the first signal, and when it came. */
	private mark(): void {
		if (this.signaled) return;
		this.signaled = true;
		this.signaledAt = Date.now();
	}

	/** Its terminal is gone, which is told by no signal, or before it. */
	hangUp(): void {
		this.hungUp = true;
		this.ended ??= EXIT.hungUp;
		this.first.abort();
	}

	next(): AbortSignal {
		this.waiting = new AbortController();
		return this.waiting.signal;
	}

	/** Ctrl+C at a question: it ends the question, which tells the command. */
	atQuestion(): void {
		if (this.mode !== "once") return;
		this.mark();
		this.first.abort();
	}

	/** One Ctrl+C: stops what is waited on, or the program. */
	take(): void {
		if (this.mode === "once" && !this.first.signal.aborted) {
			this.mark();
			this.first.abort();
			return;
		}
		if (
			this.mode === "repeat" &&
			this.waiting &&
			!this.waiting.signal.aborted
		) {
			this.waiting.abort();
			return;
		}
		process.exit(this.ended ?? EXIT.interrupted);
	}
}

/** What is written: no token, nor what a terminal acts on, whoever wrote it. */
const clean = (text: string) => redact(plain(text));

/** Standard input, output and error, as a person or a script uses them. */
function terminal(interrupts: Interrupts): Io {
	const tty = process.stderr.isTTY === true;
	let shown = false;
	const clear = () => {
		if (shown) process.stderr.write("\r\x1b[2K");
		shown = false;
	};
	return {
		out: (line) => {
			if (interrupts.hungUp) return;
			clear();
			process.stdout.write(`${clean(line)}\n`);
		},
		err: (line) => {
			if (interrupts.hungUp) return;
			clear();
			process.stderr.write(`${clean(line)}\n`);
		},
		status: (line) => {
			if (!tty || interrupts.hungUp) return;
			if (line == null) return clear();
			const width = process.stderr.columns || 80;
			const text = clean(line);
			const fitted =
				text.length < width ? text : `${text.slice(0, width - 2)}…`;
			process.stderr.write(`\r\x1b[2K${fitted}`);
			shown = true;
		},
		cwd: process.cwd(),
		signal: interrupts.first.signal,
		nextInterrupt: () => interrupts.next(),
		open: openInBrowser,
		interactive: process.stdin.isTTY === true,
		discardTyped: async () => {
			if (interrupts.question?.aborted) return true;
			return discardTyped(() => interrupts.take());
		},
		readLine: (prompt) => {
			clear();
			return ask(
				clean(prompt),
				true,
				() => interrupts.atQuestion(),
				interrupts.question,
			);
		},
		readSecret: (prompt) => {
			clear();
			return ask(
				prompt,
				false,
				() => interrupts.atQuestion(),
				interrupts.question,
			);
		},
		readAll: () => Bun.stdin.text(),
	};
}

/** Times a command keeps, when not those it has. */
type CommandTimes = Pick<Context, "pollMs" | "stopMs"> & { repeatMs?: number };

/** The server a command uses, and how it is reached. */
interface Target {
	api: Api;
	url: string;
	/** Started for the command. */
	started: boolean;
	dataDir: string | null;
	accounts: boolean;
}

/**
 * "server" or "demo" when that is what runs on a data directory, or what
 * would be started on it; else null. Asked apart from connecting, which a
 * server with accounts refuses.
 */
async function serverMode(dataDir: string): Promise<string | null> {
	const info = await readServerInfo(dataDir);
	const mode = info
		? await modeAt(info.url, 3000).catch(() => null)
		: appEnv(process.env, "MODE");
	return mode && mode !== "personal" ? mode : null;
}

/**
 * The server a command uses; or its exit code, when it says by itself that it
 * does not apply. A token is sent only to the address given with it, once the
 * server there says it has accounts.
 */
async function targetOf(
	name: string,
	command: Command,
	values: Values,
	positionals: string[],
	io: Io,
): Promise<Target | number> {
	const { url, token } = givenTo(command, values, io);
	const dataDir =
		(values["data-dir"] as string | undefined) ?? defaultDataDir();
	/** What to unset to use this computer, when no option says otherwise. */
	const unset =
		url && values.url == null
			? " HATCHLIGHT_URL is set: unset it to use the Hatchlight on this computer."
			: "";
	// Refused before any server is asked anything.
	const refuse = () => {
		const { remote } = command;
		const why =
			typeof remote === "function" ? remote(positionals, values) : remote;
		if (typeof why !== "string") return;
		throw new Error(
			`\`hatchlight ${name}\` cannot do this on a server with accounts: ${why} Nothing was done.${unset}`,
		);
	};

	if (url) {
		if (values["data-dir"] != null) {
			throw new UsageError(
				`--data-dir is for the Hatchlight on this computer, and ${unset ? "HATCHLIGHT_URL" : "--url"} names one elsewhere: use one of them.`,
			);
		}
		if (command.onServer && !unset) {
			return command.onServer("server", values, io);
		}
		refuse();
		if (!token) {
			throw new UsageError(
				`--url needs a token too: set HATCHLIGHT_TOKEN.${unset}`,
			);
		}
		const origin = usage(() => remoteOrigin(url, values.insecure === true));
		const mode = await modeAt(origin, 5000).catch((error) => {
			throw new Error(
				`No Hatchlight server answers at ${origin}: ${(error as Error).message}`,
			);
		});
		if (mode == null) {
			throw new Error(
				`What answers at ${origin} is not a Hatchlight server, or redirects to one: give the server's final address.`,
			);
		}
		if (mode === "demo") throw new AccountsError(origin, mode);
		if (mode !== "server") {
			throw new Error(
				`The Hatchlight at ${origin} has no accounts, so the token was not sent: use it without --url and a token, on its own computer.`,
			);
		}
		return {
			api: new Api(origin, remoteFetch(origin, token)),
			url: origin,
			started: false,
			dataDir: null,
			accounts: true,
		};
	}
	if (token) {
		throw new UsageError(
			"A token needs the address of its server too, also on this computer: give --url or set HATCHLIGHT_URL; or go on without a token (--token, or HATCHLIGHT_TOKEN).",
		);
	}
	if (values.insecure) throw new UsageError("--insecure goes with --url.");

	if (command.onServer) {
		const mode = await serverMode(dataDir);
		if (mode) return command.onServer(mode, values, io);
	}
	const local = { dataDir, accounts: false };
	if (command.offline) {
		return { ...local, api: new Api(""), url: "", started: false };
	}
	const starts = appEnv(process.env, "MODE");
	if (starts && starts !== "personal" && !(await readServerInfo(dataDir))) {
		throw new Error(
			`HATCHLIGHT_MODE is ${starts}, and no Hatchlight is running here: start it with \`hatchlight\` first.`,
		);
	}
	try {
		if (command.local) {
			const here = await running(dataDir);
			if (!here) {
				throw new Error(
					"Hatchlight is not running. Start it with `hatchlight`.",
				);
			}
			return { ...local, api: new Api(here), url: here, started: false };
		}
		io.status("Connecting to Hatchlight…");
		const connection = await connect(
			dataDir,
			launcher(),
			serverArgs(values as { "data-dir"?: string; resources?: string }),
		);
		io.status(null);
		return { ...local, ...connection, api: new Api(connection.url) };
	} catch (error) {
		// What no token can do is said first: an address would not help it.
		if (error instanceof AccountsError && error.mode === "server") refuse();
		throw error;
	}
}

/** What comes of work whose failure is the command given wrong. */
function usage<T>(work: () => T): T {
	try {
		return work();
	} catch (error) {
		throw new UsageError((error as Error).message);
	}
}

/** The server and token a command is given. */
function givenTo(command: Command, values: Values, io: Io): RemoteGiven {
	// One that uses no server does not mind what the environment names.
	const env = command.offline ? {} : process.env;
	const options = values as RemoteGiven;
	const given = usage(() => remoteGiven(options, env));
	if (options.url || !given.url) {
		// The two in the environment belong together: one is not for another.
		if (
			given.token &&
			!options.token &&
			env.HATCHLIGHT_URL &&
			originOf(env.HATCHLIGHT_URL) !== originOf(`${options.url}`)
		) {
			throw new UsageError(
				"HATCHLIGHT_TOKEN goes with HATCHLIGHT_URL, which is another server: give this one's token too.",
			);
		}
		return given;
	}
	// With a token it was refused before. Without one nothing can be done there: an address this folder may
	// have set is no reason to stop working here.
	const found = dotenvMention(["HATCHLIGHT_URL"]);
	if (!found?.name) return given;
	io.err(
		`HATCHLIGHT_URL is not used: ${found.file} in this folder mentions it, and there is no token. Using the Hatchlight on this computer.`,
	);
	return {};
}

/** Runs a command such as `hatchlight generate`; returns the exit code. */
export async function runCommand(
	name: string,
	args: string[],
	times: CommandTimes = {},
): Promise<number> {
	const command = COMMANDS[name];
	if (!command) throw new Error(`No command ${name}`);
	const interrupts = new Interrupts(times.repeatMs);
	// Connecting, and commands that do not wait, end at once.
	process.on("SIGINT", () => interrupts.take());
	const io = terminal(interrupts);
	let accounts: string | null = null;
	try {
		const { values, positionals } = parse(command, args);
		if (values.help) {
			lines(
				io.out,
				typeof command.remote === "string"
					? command.usage
					: `${command.usage}\n\n${REMOTE_HELP}`,
			);
			return EXIT.ok;
		}
		const target = await targetOf(name, command, values, positionals, io);
		if (typeof target === "number") return target;
		if (target.accounts) {
			accounts = target.url;
			io.err(`Using ${target.url}`);
		}
		interrupts.mode = command.interruptible;
		if (command.stopsOnSignals) {
			interrupts.stopsOnSignals = true;
			process.on("SIGTERM", () => interrupts.end(EXIT.terminated));
			process.on("SIGHUP", () => {
				interrupts.hungUp = true;
				interrupts.end(EXIT.hungUp);
			});
			// The terminal can be gone before its signal comes.
			for (const stream of [process.stdin, process.stdout, process.stderr]) {
				stream.on("error", () => interrupts.hangUp());
			}
		}
		const code = await command.run(values, positionals, {
			api: target.api,
			io,
			url: target.url,
			dataDir: target.dataDir,
			startedServer: target.started,
			accounts: target.accounts,
			again: values.url ? ` --url ${target.url}` : "",
			pollMs: times.pollMs,
			stopMs: times.stopMs,
		});
		return code === EXIT.ok ? code : (interrupts.ended ?? code);
	} catch (error) {
		io.status(null);
		if (interrupts.ended != null) return interrupts.ended;
		if (error instanceof UsageError) {
			io.err(error.message);
			io.err(`See: hatchlight ${name} --help`);
			return EXIT.usage;
		}
		if (error instanceof ServerError) {
			io.err((accounts && tokenProblem(error, accounts)) || error.message);
			return EXIT.failed;
		}
		io.err(reasonOf(error));
		return EXIT.failed;
	}
}
