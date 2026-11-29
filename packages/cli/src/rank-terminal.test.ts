import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { cleanups, terminal } from "./testing";

/**
 * `hatchlight rank` as a program of its own, at a terminal of its own: what
 * the terminal and signals do to it cannot be seen from inside.
 */

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** How soon the program gives up, shorter than people wait. */
interface Times {
	stopMs?: number;
	repeatMs?: number;
}

/** Runs the command as the program does, with other times. */
const withTimes = (times: Times) => [
	"-e",
	`const { runCommand } = await import(${JSON.stringify(join(import.meta.dir, "client.ts"))});
	process.exit(await runCommand("rank", process.argv.slice(1), ${JSON.stringify({ pollMs: 50, ...times })}));`,
	"--",
];

/** Without times, the program itself, with those it has. */
async function atTerminal(times?: Times) {
	const t = await terminal();
	const dataDir = await t.serve();
	const tmp = join(t.dir, "tmp");
	const home = join(t.dir, "home");
	await mkdir(tmp);
	await mkdir(home);
	let seen = "";
	const program = Bun.spawn(
		[
			process.execPath,
			...(times
				? withTimes(times)
				: [join(import.meta.dir, "index.ts"), "rank"]),
			"--rounds",
			"2",
			"--allow-paid",
			"--max-spend",
			"1",
			"--data-dir",
			dataDir,
		],
		{
			// Nothing to open pictures with, and nothing of the person's own.
			env: { PATH: "", HOME: home, TMPDIR: tmp, TERM: "xterm" },
			terminal: {
				cols: 200,
				data: (_terminal, data) => {
					seen += new TextDecoder().decode(data);
				},
			},
		},
	);
	cleanups.push(async () => {
		program.kill(9);
		await program.exited;
	});
	const tty = program.terminal as Bun.Terminal;
	const until = async (check: () => boolean) => {
		for (let i = 0; i < 1000; i++) {
			if (check()) return;
			await Bun.sleep(10);
		}
		throw new Error(`it never did; seen:\n${seen}`);
	};
	/** Waits for the program to say something `times` times. */
	const says = (text: string, times = 1) =>
		until(() => seen.split(text).length > times);
	const statuses = async () => {
		const sessions = await t.sessions();
		const details = await Promise.all(sessions.map((s) => t.api.session(s.id)));
		return details.flatMap((d) =>
			d.turns.flatMap((turn) => turn.jobs.map((j) => j.status)),
		);
	};
	return {
		t,
		program,
		tty,
		until,
		says,
		statuses,
		/** Folders of pictures not removed. */
		left: async () =>
			(await readdir(tmp)).filter((f) => f.startsWith("hatchlight-rank-")),
		votes: async () => (await t.api.ranking()).comparisons,
		/** Agrees to spend, and waits until pictures are being made. */
		async making() {
			t.provider.gate = new Promise(() => {});
			await says("[y/N]");
			tty.write("y\r");
			await until(() => t.provider.submitted.length === 2);
		},
	};
}

const asked = "Which is better?";

// Windows has neither these signals nor this kind of terminal.
describe.skipIf(process.platform === "win32")("at a terminal", () => {
	for (const typed of ["a\n", "a\na\n", "a", "b\nq\na", "\x04", "q\n\x04"]) {
		test(`${JSON.stringify(typed)} typed while pictures are made is dropped`, async () => {
			const p = await atTerminal();
			let open = () => {};
			await p.says("[y/N]");
			p.t.provider.gate = new Promise<void>((resolve) => {
				open = resolve;
			});
			p.tty.write("y\r");
			await p.until(() => p.t.provider.submitted.length === 2);
			await p.says("Making");
			p.tty.write(typed);
			await Bun.sleep(100);
			open();
			p.t.provider.gate = null;
			await p.says(asked);
			// Long enough for a vote to be sent, and the next round made.
			await Bun.sleep(700);
			expect(await p.votes()).toBe(0);
			expect(p.t.provider.submitted).toHaveLength(2);
			expect(p.program.exitCode).toBeNull();
			// And what is typed now is a vote.
			p.tty.write("a\r");
			await p.says(asked, 2);
			expect(await p.votes()).toBe(1);
			p.tty.write("\x04");
			expect(await p.program.exited).toBe(0);
			expect(await p.left()).toEqual([]);
		}, 20_000);
	}

	test("a yes typed before the question spends nothing", async () => {
		const p = await atTerminal({});
		p.tty.write("y\r");
		await p.says("[y/N]");
		await Bun.sleep(500);
		expect(p.t.provider.submitted).toEqual([]);
		p.tty.write("n\r");
		expect(await p.program.exited).toBe(0);
	}, 20_000);

	for (const [signal, code] of [
		["SIGINT", 130],
		["SIGTERM", 143],
		["SIGHUP", 129],
	] as const) {
		test(`${signal} while pictures are made stops them`, async () => {
			const p = await atTerminal({});
			await p.making();
			p.program.kill(signal);
			expect(await p.program.exited).toBe(code);
			expect(await p.statuses()).toEqual(["canceled", "canceled"]);
			expect(await p.left()).toEqual([]);
		}, 20_000);

		test(`${signal} at the vote ends, without one`, async () => {
			const p = await atTerminal({});
			await p.says("[y/N]");
			p.tty.write("y\r");
			await p.says(asked);
			p.program.kill(signal);
			expect(await p.program.exited).toBe(code);
			expect(await p.votes()).toBe(0);
			expect(await p.left()).toEqual([]);
		}, 20_000);
	}

	/** Pictures being made that nothing stops, and how to stop them after. */
	async function stuck(times: Times) {
		const p = await atTerminal(times);
		await p.making();
		const { engine } = p.t.runtime;
		const cancel = engine.cancel.bind(engine);
		engine.cancel = async () => {};
		const free = async () => {
			engine.cancel = cancel;
			for (const session of await p.t.sessions()) {
				for (const turn of (await p.t.api.session(session.id)).turns) {
					for (const job of turn.jobs) await p.t.api.cancelJob(job.id);
				}
			}
		};
		return { ...p, free };
	}

	for (const [signal, code] of [
		["SIGINT", 130],
		["SIGTERM", 143],
		["SIGHUP", 129],
	] as const) {
		test(`${signal} ends in time when nothing can be stopped`, async () => {
			const p = await stuck({ stopMs: 800 });
			const at = Date.now();
			p.program.kill(signal);
			expect(await p.program.exited).toBe(code);
			const took = Date.now() - at;
			expect(took).toBeGreaterThan(600);
			expect(took).toBeLessThan(5_000);
			expect(await p.left()).toEqual([]);
			// A terminal that hung up cannot be told.
			if (signal !== "SIGHUP") await p.says("Could not confirm");
			await p.free();
		}, 30_000);
	}

	for (const [first, second, code] of [
		["SIGHUP", "SIGHUP", 129],
		["SIGHUP", "SIGTERM", 129],
		["SIGTERM", "SIGTERM", 143],
	] as const) {
		test(`${first} and ${second} right after are one, and stop the jobs`, async () => {
			const p = await atTerminal({ repeatMs: 500 });
			await p.making();
			// Slow to answer: the second comes before either job is stopped.
			const { engine } = p.t.runtime;
			const cancel = engine.cancel.bind(engine);
			engine.cancel = async (id) => {
				await Bun.sleep(150);
				await cancel(id);
			};
			p.program.kill(first);
			await Bun.sleep(40);
			p.program.kill(second);
			expect(await p.program.exited).toBe(code);
			expect(await p.statuses()).toEqual(["canceled", "canceled"]);
			expect(await p.left()).toEqual([]);
		}, 20_000);
	}

	test("a second Ctrl+C is never taken for the first", async () => {
		const p = await stuck({ repeatMs: 60_000 });
		p.tty.write("\x03");
		await p.says("Stopping");
		p.tty.write("\x03");
		expect(await p.program.exited).toBe(130);
		expect(await p.left()).toEqual([]);
		await p.free();
	}, 20_000);

	for (const [first, second, code] of [
		["SIGTERM", "SIGTERM", 143],
		["SIGHUP", "SIGTERM", 129],
		["SIGINT", "SIGTERM", 143],
		["SIGTERM", "SIGINT", 143],
		["SIGINT", "SIGINT", 130],
	] as const) {
		test(`${first} then ${second} leaves at once`, async () => {
			const p = await stuck({ repeatMs: 100 });
			p.program.kill(first);
			await Bun.sleep(300);
			const at = Date.now();
			p.program.kill(second);
			expect(await p.program.exited).toBe(code);
			expect(Date.now() - at).toBeLessThan(2000);
			expect(await p.left()).toEqual([]);
			await p.free();
		}, 30_000);
	}

	for (const when of ["making", "vote"] as const) {
		test(`the terminal closing (${when}) stops everything`, async () => {
			const p = await atTerminal({});
			if (when === "making") await p.making();
			else {
				await p.says("[y/N]");
				p.tty.write("y\r");
				await p.says(asked);
			}
			p.tty.close();
			expect(await p.program.exited).toBe(129);
			if (when === "making") {
				expect(await p.statuses()).toEqual(["canceled", "canceled"]);
			}
			expect(await p.left()).toEqual([]);
		}, 20_000);
	}

	for (const when of ["making", "vote", "spending"] as const) {
		test(`Ctrl+C (${when}) ends with 130`, async () => {
			const p = await atTerminal({});
			if (when === "making") await p.making();
			else await p.says("[y/N]");
			if (when === "vote") {
				p.tty.write("y\r");
				await p.says(asked);
			}
			p.tty.write("\x03");
			expect(await p.program.exited).toBe(130);
			if (when === "making") {
				expect(await p.statuses()).toEqual(["canceled", "canceled"]);
			}
			expect(await p.left()).toEqual([]);
		}, 20_000);
	}

	test("a second Ctrl+C ends at once, and still removes the pictures", async () => {
		const p = await atTerminal({});
		p.t.provider.gate = null;
		await p.says("[y/N]");
		p.tty.write("y\r");
		await p.says(asked);
		// The next round hangs in being stopped.
		p.t.provider.gate = new Promise(() => {});
		const cancel = p.t.runtime.engine.cancel;
		p.t.runtime.engine.cancel = async () => {};
		p.tty.write("a\r");
		await p.until(() => p.t.provider.submitted.length === 4);
		expect(await p.left()).toHaveLength(1);
		p.tty.write("\x03");
		await p.says("Stopping");
		p.tty.write("\x03");
		expect(await p.program.exited).toBe(130);
		expect(await p.left()).toEqual([]);
		p.t.runtime.engine.cancel = cancel;
		for (const session of await p.t.sessions()) {
			for (const turn of (await p.t.api.session(session.id)).turns) {
				for (const job of turn.jobs) await p.t.api.cancelJob(job.id);
			}
		}
	}, 20_000);
});
