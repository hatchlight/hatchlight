import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ChatModel,
	FakeProvider,
	type Gpu,
	type Judge,
	type LocalEngineSpec,
	type LocalModelSpec,
	type Session,
	writeServerInfo,
} from "@hatchlight/core";
import { zip } from "@hatchlight/core/testing";
import { type Agents, createApp, createRuntime } from "@hatchlight/server";
import { Api } from "./api";
import { SeveralLinesError } from "./command";
import { COMMANDS, parse } from "./commands";

/** What a test sets up, and takes down after it. */
export const cleanups: (() => Promise<void>)[] = [];

export const WEIGHTS = new TextEncoder().encode("the weights of a small model");
const ENGINE = zip([{ name: "run", data: new TextEncoder().encode("run") }]);
const hash = (data: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(data).digest("hex");

const ENGINES: LocalEngineSpec[] = [
	{
		id: "run",
		name: "Runner",
		homepage: "https://engine.example",
		license: "MIT",
		builds: [
			{
				id: "run-cuda",
				engine: "run",
				version: "1",
				backend: "cuda",
				os: "linux",
				arch: "x64",
				executable: "run",
				files: [
					{
						name: "run.zip",
						url: "https://models.example/run.zip",
						size: ENGINE.byteLength,
						sha256: hash(ENGINE),
					},
				],
			},
			{
				id: "run-cpu",
				engine: "run",
				version: "1",
				backend: "cpu",
				os: "linux",
				arch: "x64",
				executable: "run",
				files: [
					{
						name: "run.zip",
						url: "https://models.example/run.zip",
						size: ENGINE.byteLength,
						sha256: hash(ENGINE),
					},
				],
			},
		],
	},
];

/** A small model in the catalog, whose files come from `download`. */
export const TINY: LocalModelSpec = {
	id: "tiny",
	name: "Tiny",
	author: "Example",
	media: "image",
	tasks: ["text-to-image"],
	summary: "A model for tests.",
	license: "MIT",
	licenseUrl: "https://license.example",
	commercial: { kind: "none" },
	homepage: "https://models.example",
	variants: [
		{
			id: "full",
			label: "Full",
			engine: "run",
			memoryBytes: 1,
			files: [
				{
					name: "tiny.safetensors",
					url: "https://models.example/tiny.safetensors",
					size: WEIGHTS.byteLength,
					sha256: hash(WEIGHTS),
					role: "model",
				},
			],
		},
	],
	demos: [],
	defaults: { size: 512, aspectRatios: ["1:1"], steps: 1, cfgScale: 1 },
};

export interface TerminalOptions {
	/** The server was started for the command. */
	startedServer?: boolean;
	/** The server has accounts. */
	accounts?: boolean;
	/** What the assistant says, in place of a language model. */
	assistantModel?: ChatModel;
	/** What compares characters, in place of a model that sees. */
	judge?: Judge;
	/** A person typing these lines, in order; unset, a script runs it. */
	typed?: string[];
	/** Called as each question is asked, before it is answered. */
	onPrompt?: (prompt: string) => void | Promise<void>;
	/** Called as each thing that is not shown is asked for. */
	onSecret?: (prompt: string) => void;
	/** Whether input never goes quiet before this question. */
	held?: (asked: number) => boolean;
	/** How long a look at what goes on may take. */
	lookMs?: number;
	/** How long stopping what is being made may take. */
	stopMs?: number;
	/** Chance, where the command uses it. */
	random?: () => number;
	/** What is piped into the command. */
	piped?: string;
	/** The paid models' names, in place of alpha and beta. */
	fakes?: string[];
	/** The catalog, in place of the one tiny model. */
	localModels?: LocalModelSpec[];
	/** What connects agents, all fakes; unset, nothing does. */
	agents?: Agents;
	/** Where other apps' folders are looked for; unset, nowhere. */
	folderPlaces?: (dir: string) => string[];
	/** The graphics card, in place of none. */
	gpu?: Gpu;
	/** Answers for addresses the fake downloads do not know, such as Hugging Face's. */
	fetch?: (url: string, init?: RequestInit) => Promise<Response | null>;
}

/** A person at a terminal, using a real Hatchlight whose models are fakes. */
export async function terminal(options: TerminalOptions = {}) {
	const dir = await mkdtemp(join(tmpdir(), "hatchlight-cli-"));
	const provider = new FakeProvider("fake", options.fakes);
	const runtime = await createRuntime({
		dataDir: join(dir, "data"),
		providers: [provider],
		localModels: options.localModels ?? [TINY],
		engines: ENGINES,
		hardware: async () => ({
			os: "linux",
			arch: "x64",
			wsl: false,
			memoryBytes: 8e9,
			gpus: options.gpu ? [options.gpu] : [],
		}),
		// Never this computer's own.
		modelFolderPlaces: async () => options.folderPlaces?.(dir) ?? [],
		// The test engine is not a real program.
		checkEngine: async () => null,
		fetch: async (url: string, init?: RequestInit) =>
			(await options.fetch?.(url, init)) ??
			new Response(url.endsWith(".zip") ? ENGINE : WEIGHTS),
		...(options.assistantModel && { assistantModel: options.assistantModel }),
		...(options.judge && { judge: options.judge }),
	});
	await runtime.start();
	const app = createApp({ ...runtime, agents: options.agents });
	const url = "http://127.0.0.1:4096";
	const api = new Api(url, (target, init) =>
		Promise.resolve(app.fetch(new Request(target, init))),
	);
	let stop = new AbortController();
	let next = new AbortController();
	const out: string[] = [];
	const err: string[] = [];
	const opened: string[] = [];
	const prompts: string[] = [];
	const statuses: string[] = [];
	const typed = [...(options.typed ?? [])];
	/** Lines typed before they were asked for. */
	const ahead: string[] = [];
	cleanups.push(async () => {
		provider.gate = null;
		await runtime.engine.idle();
		await runtime.models.idle();
		runtime.close();
		await rm(dir, { recursive: true });
	});
	const answer = async (prompt: string) => {
		prompts.push(prompt);
		await options.onPrompt?.(prompt);
		return ahead.shift() ?? typed.shift() ?? null;
	};
	const run = async (name: string, args: string[] = []) => {
		out.length = 0;
		err.length = 0;
		const command = COMMANDS[name];
		if (!command) throw new Error(`no ${name}`);
		const { values, positionals } = parse(command, args);
		return command.run(values, positionals, {
			api,
			url,
			dataDir: join(dir, "data"),
			startedServer: options.startedServer ?? false,
			accounts: options.accounts,
			pollMs: 5,
			...(options.stopMs && { stopMs: options.stopMs }),
			...(options.lookMs && { lookMs: options.lookMs }),
			...(options.random && { random: options.random }),
			io: {
				out: (line) => out.push(line),
				err: (line) => err.push(line),
				status: (line) => {
					if (line != null) statuses.push(line);
				},
				cwd: dir,
				signal: stop.signal,
				nextInterrupt: () => {
					next = new AbortController();
					return next.signal;
				},
				open: (target) => opened.push(target),
				interactive: options.typed != null,
				discardTyped: async () => {
					ahead.length = 0;
					return !options.held?.(prompts.length);
				},
				readLine: answer,
				readSecret: (prompt) => {
					options.onSecret?.(prompt);
					return answer(prompt).then((line) => {
						if (line?.trim().includes("\n")) throw new SeveralLinesError();
						return line;
					});
				},
				readAll: async () => options.piped ?? "",
			},
		});
	};
	const json = () => JSON.parse(out.join("\n"));
	return {
		run,
		json,
		api,
		runtime,
		out,
		err,
		opened,
		prompts,
		/** What is still to be typed. */
		typed,
		statuses,
		dir,
		provider,
		/** The person's sessions, as the app lists them. */
		sessions: async () =>
			(await (
				await app.fetch(new Request(`${url}/api/sessions`))
			).json()) as Session[],
		/** A line typed before anything asks for one. */
		typeAhead: (line: string) => ahead.push(line),
		/** Serves over HTTP, where a program of its own finds it. */
		serve: async () => {
			const server = Bun.serve({
				port: 0,
				hostname: "127.0.0.1",
				idleTimeout: 0,
				fetch: (request) => app.fetch(request),
			});
			cleanups.push(() => server.stop(true));
			await writeServerInfo(join(dir, "data"), {
				pid: process.pid,
				url: `http://127.0.0.1:${server.port}`,
			});
			return join(dir, "data");
		},
		/** Ctrl+C, for commands that stop waiting once. */
		interrupt: () => stop.abort(),
		/** Ctrl+C, for what a conversation waits on now. */
		interruptNext: () => next.abort(),
		resetInterrupt: () => {
			stop = new AbortController();
		},
	};
}

export const idsIn = (lines: string[], prefix: string) =>
	lines.join("\n").match(new RegExp(`${prefix}_[A-Za-z0-9_-]+`, "g")) ?? [];
