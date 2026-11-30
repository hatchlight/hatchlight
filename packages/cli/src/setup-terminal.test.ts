import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeServerInfo } from "@hatchlight/core";
import { createApp, serverConfig } from "@hatchlight/server";
import { fakeAgents, GPU } from "./setup-testing";
import { cleanups, type TerminalOptions, terminal } from "./testing";

/**
 * `hatchlight setup` as a program of its own, at a terminal of its own. The
 * server it uses is this test's, whose agents are fakes; its own home and
 * data are temporary.
 */

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Runs the program itself, with nothing of the person's own. */
function start(
	dir: string,
	dataDir: string,
	args: string[],
	env: Record<string, string> = {},
	tty = true,
) {
	let seen = "";
	const program = Bun.spawn(
		[
			process.execPath,
			join(import.meta.dir, "index.ts"),
			"setup",
			...args,
			"--data-dir",
			dataDir,
		],
		{
			env: { PATH: "", HOME: join(dir, "home"), TERM: "xterm", ...env },
			...(tty
				? {
						terminal: {
							cols: 250,
							data: (_: unknown, data: Uint8Array) => {
								seen += new TextDecoder().decode(data);
							},
						},
					}
				: {
						stdin: "ignore" as const,
						stdout: "pipe" as const,
						stderr: "pipe" as const,
					}),
		},
	);
	cleanups.push(async () => {
		program.kill(9);
		await program.exited;
	});
	const says = async (text: string) => {
		for (let i = 0; i < 1000; i++) {
			if (seen.includes(text)) return;
			await Bun.sleep(10);
		}
		throw new Error(`it never said ${text}; seen:\n${seen}`);
	};
	return {
		program,
		says,
		seen: () => seen,
		type: (text: string) => program.terminal?.write(text),
	};
}

async function atTerminal(args: string[] = [], options: TerminalOptions = {}) {
	const fake = await fakeAgents();
	const t = await terminal({
		gpu: GPU,
		agents: fake.agents,
		folderPlaces: (dir) => [join(dir, "ComfyUI")],
		...options,
	});
	t.provider.requiresKey = true;
	await mkdir(join(t.dir, "home"));
	await mkdir(join(t.dir, "ComfyUI", "models", "loras"), { recursive: true });
	await mkdir(join(t.dir, "ComfyUI", "custom_nodes"));
	await writeFile(join(t.dir, "ComfyUI", "main.py"), "");
	const state = async () => ({
		folders: (await t.api.modelFolders()).length,
		models: (await t.api.localModels()).models.filter(
			(m) => m.state !== "available" || m.receivedBytes > 0,
		).length,
		keys: (await t.api.providers()).filter((p) => p.requiresKey && p.hasKey)
			.length,
		agents: await fake.files(),
		runs: fake.runs.length,
		sessions: (await t.sessions()).length,
	});
	const before = await state();
	const dataDir = await t.serve();
	return { t, fake, state, before, ...start(t.dir, dataDir, args) };
}

/** Each question, in order, by something it alone says. */
const QUESTIONS = [
	"Use the models of ComfyUI",
	"Another folder",
	"Download Tiny?",
	"Add keys",
	"Connect Claude Desktop?",
	"Connect Claude Code?",
	"Connect Cursor?",
	"Connect Codex?",
];

// Windows has not this kind of terminal.
describe.skipIf(process.platform === "win32")("at a terminal", () => {
	test("Enter at every question changes nothing", async () => {
		const p = await atTerminal();
		for (const question of QUESTIONS) {
			await p.says(question);
			await Bun.sleep(20);
			p.type("\r");
		}
		expect(await p.program.exited).toBe(0);
		expect(await p.state()).toEqual(p.before);
		expect(p.seen()).toContain("Go on with: hatchlight setup --only");
	}, 20_000);

	for (const typed of ["y\r", "y\ry\ry\ry\r", "y", "\x04", "q\r"]) {
		test(`${JSON.stringify(typed)} typed before a question answers none`, async () => {
			const p = await atTerminal();
			p.type(typed);
			await p.says(QUESTIONS[0] as string);
			await Bun.sleep(400);
			expect(await p.state()).toEqual(p.before);
			expect(p.program.exitCode).toBeNull();
			expect(p.seen()).not.toContain("Another folder");
			p.type("\x04");
			expect(await p.program.exited).toBe(0);
			expect(await p.state()).toEqual(p.before);
		}, 20_000);
	}

	test("answers pasted together with one answer only that question", async () => {
		const p = await atTerminal(["--only", "agents"]);
		await p.says("Connect Claude Desktop?");
		p.type("n\ry\ry\ry\r");
		await p.says("Connect Claude Code?");
		await Bun.sleep(400);
		expect(await p.state()).toEqual(p.before);
		expect(p.seen()).not.toContain("Connect Cursor?");
		p.type("\x03");
		expect(await p.program.exited).toBe(130);
	}, 20_000);

	test("typed while a download goes on is dropped", async () => {
		let go = () => {};
		const gate = new Promise<void>((resolve) => {
			go = resolve;
		});
		const p = await atTerminal(["--only", "models,keys"], {
			folderPlaces: () => [],
			fetch: async () => {
				await gate;
				return null;
			},
		});
		await p.says("Another folder");
		p.type("\r");
		await p.says("Download Tiny?");
		await Bun.sleep(100);
		p.type("y\r");
		await p.says("Ctrl+C stops waiting");
		p.type("y\rstray\r");
		await Bun.sleep(200);
		go();
		await p.says("Add keys");
		await Bun.sleep(400);
		expect((await p.state()).keys).toBe(0);
		expect(p.seen()).not.toContain("not shown");
		p.type("\x04");
		expect(await p.program.exited).toBe(0);
		expect((await p.state()).models).toBe(1);
	}, 30_000);

	test("a key is not shown as it is typed, nor after", async () => {
		const p = await atTerminal(["--only", "keys", "--json"]);
		await p.says("Add keys");
		p.type("y\r");
		await p.says("not shown");
		await Bun.sleep(150);
		p.type("sk-secret-77\r");
		expect(await p.program.exited).toBe(0);
		expect((await p.state()).keys).toBe(1);
		expect(p.seen()).not.toContain("sk-secret");
	}, 20_000);

	for (const [name, chunks] of [
		["at once", ["sk-first-1\rsecond-2\ry\r"]],
		["in pieces", ["sk-first-1\r", "second-2\r", "y\r"]],
		["after a while", ["sk-first-1\r", "", "second-2\ry\r"]],
		["cut in a line", ["sk-fir", "st-1\rsec", "ond-2"]],
		["with line feeds", ["sk-first-1\nsecond-2\ny\n"]],
	] as const) {
		test(`lines pasted at a key (${name}) are no key, no answer and not shown`, async () => {
			const p = await atTerminal(["--only", "keys,agents"]);
			await p.says("Add keys");
			await Bun.sleep(100);
			p.type("y\r");
			await p.says("not shown");
			await Bun.sleep(150);
			for (const chunk of chunks) {
				if (chunk) p.type(chunk);
				await Bun.sleep(chunk ? 25 : 150);
			}
			if (name === "cut in a line") p.type("\r");
			await p.says("Connect Claude Desktop?");
			await Bun.sleep(300);
			expect(await p.state()).toEqual(p.before);
			expect(p.seen()).not.toMatch(/first|second/);
			expect(p.seen()).not.toContain("Connect Claude Code?");
			p.type("\x04");
			expect(await p.program.exited).toBe(0);
		}, 20_000);
	}

	for (const [name, typed] of [
		["alone", ["sk-77\r"]],
		["with both line ends", ["sk-77\r\n"]],
		["after Ctrl+U", ["junk\x15sk-77\r"]],
		["after an emoji was deleted", ["sk-\u{1f600}\x7f77\r"]],
		["with arrows", ["sk7\x1b[D-\x1b[C7\r"]],
		["with Home and End", ["-7\x1b[Hsk\x1b[F7\r"]],
		["with End, as some terminals send it", ["sk-7\x1bOF7\r"]],
		["with Up and F1", ["sk-\x1b[A7\x1bOP7\r"]],
		["after Escape", ["sk-", "\x1b", "77\r"]],
	] as const) {
		test(`one line is a key: ${name}`, async () => {
			const p = await atTerminal(["--only", "keys"]);
			const set: string[] = [];
			const { service } = p.t.runtime;
			const setKey = service.setProviderKey.bind(service);
			service.setProviderKey = async (who, id, key) => {
				set.push(key);
				await setKey(who, id, key);
			};
			await p.says("Add keys");
			await Bun.sleep(100);
			p.type("y\r");
			await p.says("not shown");
			await Bun.sleep(150);
			for (const part of typed) {
				p.type(part);
				if (typed.length > 1) await Bun.sleep(700);
			}
			expect(await p.program.exited).toBe(0);
			expect(set).toEqual(["sk-77"]);
			expect(p.seen()).not.toContain("77");
		}, 20_000);
	}

	test("a key held down is no answer: it ends with the summary", async () => {
		const p = await atTerminal();
		await p.says("This computer");
		const timer = setInterval(() => p.type("y\r"), 10);
		const code = await p.program.exited;
		clearInterval(timer);
		expect(code).toBe(0);
		expect(await p.state()).toEqual(p.before);
		await p.says("Go on with");
	}, 20_000);

	for (const [name, how, code] of [
		["Ctrl+C", "\x03", 130],
		["Ctrl+D", "\x04", 0],
		["SIGTERM", "SIGTERM", 143],
	] as const) {
		for (const [at, question] of [...QUESTIONS, "not shown"].entries()) {
			test(`${name} at "${question}" ends with the summary`, async () => {
				const secret = question === "not shown";
				const p = await atTerminal(secret ? ["--only", "keys"] : []);
				const modes = p.program.terminal?.localFlags;
				for (const before of secret ? ["Add keys"] : QUESTIONS.slice(0, at)) {
					await p.says(before);
					await Bun.sleep(100);
					p.type(secret ? "y\r" : "\r");
				}
				await p.says(question);
				await Bun.sleep(100);
				if (how === "SIGTERM") p.program.kill(how);
				else p.type(how);
				expect(await p.program.exited).toBe(code);
				expect(await p.state()).toEqual(p.before);
				await p.says("Go on with");
				expect(p.program.terminal?.localFlags).toBe(modes);
			}, 20_000);
		}
	}

	test("Ctrl+C during a download leaves with 130 and the summary", async () => {
		const p = await atTerminal(["--only", "models"], {
			folderPlaces: () => [],
			fetch: (_, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(new Error("aborted")),
					);
				}),
		});
		await p.says("Another folder");
		p.type("\r");
		await p.says("Download Tiny?");
		await Bun.sleep(100);
		p.type("y\r");
		await p.says("Ctrl+C stops waiting");
		await Bun.sleep(100);
		p.type("\x03");
		expect(await p.program.exited).toBe(130);
		await p.says("hatchlight install --cancel tiny");
		await p.t.api.cancelInstall("tiny");
	}, 20_000);
});

/** A server with accounts, or a demo, over the same data. */
for (const mode of ["server", "demo"]) {
	test(`a ${mode} is told by its own answer, before connecting`, async () => {
		const t = await terminal();
		const { transport, demo } = serverConfig(
			{ mode },
			{ HATCHLIGHT_PUBLIC_URL: "https://pictures.example" },
		);
		const app = createApp({
			...t.runtime,
			server: transport ?? undefined,
			demo: demo
				? {
						config: demo,
						visitors: t.runtime.visitors,
						modelId: "local/tiny",
						freeBytes: async () => 1e12,
						log: () => {},
					}
				: undefined,
		});
		const asked: string[] = [];
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: (request) => {
				asked.push(`${request.method} ${new URL(request.url).pathname}`);
				return app.fetch(request, { peer: "127.0.0.1" });
			},
		});
		cleanups.push(() => server.stop(true));
		await writeServerInfo(join(t.dir, "data"), {
			pid: process.pid,
			url: `http://127.0.0.1:${server.port}`,
		});
		const p = start(
			t.dir,
			join(t.dir, "data"),
			["--yes", "--install", "tiny", "--connect", "cursor", "--json"],
			{},
			false,
		);
		const out = new Response(p.program.stdout as ReadableStream).json();
		expect(await p.program.exited).toBe(1);
		expect(await out).toMatchObject({ mode, results: [] });
		expect(asked).toEqual(["GET /api/server"]);
	}, 20_000);

	test(`one that would be started as a ${mode} is not`, async () => {
		const t = await terminal();
		const dir = join(t.dir, "empty");
		const p = start(t.dir, dir, ["--yes"], { HATCHLIGHT_MODE: mode }, false);
		const err = new Response(p.program.stderr as ReadableStream).text();
		expect(await p.program.exited).toBe(1);
		expect(await err).toContain("nothing was changed");
		expect(await Bun.file(join(dir, "hatchlight.db")).exists()).toBe(false);
	}, 20_000);
}
