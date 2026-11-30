import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { appEnv, defaultDataDir, readServerInfo } from "@hatchlight/core";
import {
	type Connection,
	connect,
	running,
	ServerError,
} from "@hatchlight/mcp";
import { Api } from "./api";
import { SeveralLinesError } from "./command";
import {
	COMMANDS,
	type Command,
	type Context,
	EXIT,
	type Io,
	parse,
	UsageError,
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
			process.stdout.write(`${line}\n`);
		},
		err: (line) => {
			if (interrupts.hungUp) return;
			clear();
			process.stderr.write(`${line}\n`);
		},
		status: (line) => {
			if (!tty || interrupts.hungUp) return;
			if (line == null) return clear();
			const width = process.stderr.columns || 80;
			const fitted =
				line.length < width ? line : `${line.slice(0, width - 2)}…`;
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
				prompt,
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

/**
 * "server" or "demo" when that is what runs on a data directory, or what
 * would be started on it; else null. Asked apart from connecting, which a
 * server with accounts refuses.
 */
async function serverMode(dataDir: string): Promise<string | null> {
	const info = await readServerInfo(dataDir);
	const mode = info
		? await new Api(info.url, (url, init) =>
				fetch(url, { ...init, signal: AbortSignal.timeout(3000) }),
			)
				.serverMode()
				.catch(() => null)
		: appEnv(process.env, "MODE");
	return mode && mode !== "personal" ? mode : null;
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
	try {
		const { values, positionals } = parse(command, args);
		if (values.help) {
			io.out(command.usage);
			return EXIT.ok;
		}
		const dataDir =
			(values["data-dir"] as string | undefined) ?? defaultDataDir();
		if (command.onServer) {
			const mode = await serverMode(dataDir);
			if (mode) return command.onServer(mode, values, io);
		}
		let connection: Connection;
		if (command.offline) {
			connection = { url: "", started: false };
		} else if (command.local) {
			const url = await running(dataDir);
			if (!url) {
				io.err("Hatchlight is not running. Start it with `hatchlight`.");
				return EXIT.failed;
			}
			connection = { url, started: false };
		} else {
			io.status("Connecting to Hatchlight…");
			connection = await connect(
				dataDir,
				launcher(),
				serverArgs(values as { "data-dir"?: string; resources?: string }),
			);
			io.status(null);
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
			api: new Api(connection.url),
			io,
			url: connection.url,
			dataDir,
			startedServer: connection.started,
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
			io.err(error.message);
			return EXIT.failed;
		}
		io.err(`${(error as Error).message ?? error}`);
		return EXIT.failed;
	}
}
