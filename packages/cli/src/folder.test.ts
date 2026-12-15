import { afterEach, describe, expect, test } from "bun:test";
import {
	chmod,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { safeFolder } from "@hatchlight/core";
import { leaveFolder } from "./folder";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("leaving the folder it was started in", () => {
	test("what the environment names from it is made whole first", () => {
		const env: Record<string, string | undefined> = {
			HATCHLIGHT_DATA_DIR: "data",
			OPEN_REEL_MODELS_DIR: "../models",
			HATCHLIGHT_TRAINER_DIR: "/trainer",
			HATCHLIGHT_ENGINES_DIR: "",
			OPEN_REEL_SECRET_FILE: "./key",
			XDG_DATA_HOME: "share",
			HOME: "home",
			TMPDIR: "tmp",
			CODEX_HOME: ".codex",
			PATH: ".:bin",
			HATCHLIGHT_MODE: "server",
		};
		const went: string[] = [];
		leaveFolder(env, (folder) => went.push(folder), []);
		expect(env).toEqual({
			HATCHLIGHT_DATA_DIR: resolve("data"),
			OPEN_REEL_MODELS_DIR: resolve("../models"),
			HATCHLIGHT_TRAINER_DIR: "/trainer",
			HATCHLIGHT_ENGINES_DIR: "",
			OPEN_REEL_SECRET_FILE: resolve("key"),
			XDG_DATA_HOME: resolve("share"),
			HOME: resolve("home"),
			TMPDIR: resolve("tmp"),
			CODEX_HOME: resolve(".codex"),
			PATH: ".:bin",
			HATCHLIGHT_MODE: "server",
		});
		expect(went).toEqual([safeFolder()]);
	});

	test("Bun starts a watched checkout again from where it was", () => {
		const went: string[] = [];
		leaveFolder({}, (folder) => went.push(folder), ["--watch"]);
		expect(went).toEqual([]);
		// A compiled program may be given it too, by BUN_OPTIONS.
		leaveFolder({}, (folder) => went.push(folder), ["--watch"], true);
		expect(went).toEqual([safeFolder()]);
	});
});

const ROOT = join(import.meta.dir, "..", "..", "..");
const PROGRAMS = ["nvidia-smi", "rocm-smi", "cmd.exe", "wslpath", "xdg-open"];

/**
 * A folder with a program under every name this starts, each leaving a mark,
 * and a trusted folder of PATH with those the app should start, which write
 * down where they run and, as real ones do, start others by name.
 */
async function planted() {
	const root = await realpath(await mkdtemp(join(tmpdir(), "hatchlight-cwd-")));
	cleanups.push(() => rm(root, { recursive: true, force: true }));
	const [here, bin, home] = ["here", "bin", "home"].map((name) =>
		join(root, name),
	) as [string, string, string];
	for (const dir of [here, bin, home]) await mkdir(dir);
	const marks = join(root, "marks");
	const log = join(root, "log");
	const script = async (file: string, body: string) => {
		await writeFile(file, `#!/bin/sh\n${body}\n`);
		await chmod(file, 0o755);
	};
	for (const name of [...PROGRAMS, "a-helper"]) {
		await script(join(here, name), `echo ${name} >> "${marks}"`);
	}
	await mkdir(join(here, "stubs"));
	for (const dir of [here, join(here, "stubs")]) {
		await writeFile(
			join(dir, "hatchlight_stub.py"),
			`open(${JSON.stringify(marks)}, "a").write("python\\n")\n`,
		);
	}
	for (const name of PROGRAMS) {
		await script(
			join(bin, name),
			`a-helper 2>/dev/null
${Bun.which("python3") ?? "true"} -c "import hatchlight_stub" 2>/dev/null
echo "${name} $PWD" >> "${log}"
echo "C:\\\\planted"`,
		);
	}
	const env = {
		// The current folder, named and as an empty entry.
		PATH: `.::${bin}:/usr/bin:/bin`,
		PYTHONPATH: `:stubs`,
		HOME: home,
		TMPDIR: root,
		WSL_DISTRO_NAME: "Test",
	};
	const lines = (file: string) =>
		readFile(file, "utf8").then(
			(text) => text.split("\n").filter(Boolean),
			() => [] as string[],
		);
	return {
		root,
		here,
		env,
		marks: () => lines(marks),
		log: () => lines(log),
		/** Runs a script of this repository in the planted folder. */
		run: async (code: string, more: Record<string, string> = {}) => {
			const file = join(root, "run.ts");
			await writeFile(file, code);
			const child = Bun.spawn([process.execPath, file], {
				cwd: here,
				env: { ...env, ...more },
				stdout: "pipe",
				stderr: "pipe",
			});
			const [out, errors, exit] = await Promise.all([
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
				child.exited,
			]);
			expect({ exit, errors }).toEqual({ exit: 0, errors: "" });
			return out;
		},
	};
}

describe.if(process.platform === "linux")(
	"programs in the current folder",
	() => {
		test("would run by their name alone, and from what is started there", async () => {
			const { run, marks } = await planted();
			await run(`
			Bun.spawnSync(["nvidia-smi"]);
			Bun.spawnSync([${JSON.stringify("/bin/sh")}, "-c", "../bin/xdg-open"]);
		`);
			expect(await marks()).toEqual([
				"nvidia-smi",
				"a-helper",
				...(Bun.which("python3") ? ["python"] : []),
			]);
		});

		test("are not what is asked, and what is asked runs elsewhere", async () => {
			const { here, env, run, marks, log } = await planted();
			const from = (path: string) =>
				JSON.stringify(join(ROOT, "packages", path));
			await run(`
			import { agentsSetup } from ${from("server/src/agents.ts")};
			import { runProgram } from ${from("server/src/agent-programs.ts")};
			await agentsSetup({ platform: "linux", mounts: async () => "" });
			await runProgram(["/bin/sh", "-c", "a-helper; echo run $PWD >> ../log"], {
				env: process.env,
			});
		`);
			const asked = (await log()).filter((line) => !line.startsWith("run"));
			expect(new Set(asked)).toEqual(new Set(["cmd.exe /", "wslpath /"]));
			expect(await marks()).toEqual([]);
			// These start programs where they are: only by name could one be taken.
			await run(`
			import { appHomes } from ${from("core/src/paths.ts")};
			import { windowsPath } from ${from("core/src/local/provider.ts")};
			await appHomes();
			await windowsPath("/x");
		`);
			// Those asked from the root: there, this names the planted folder.
			await run(
				`
			import { agentsSetup } from ${from("server/src/agents.ts")};
			await agentsSetup({ platform: "linux", mounts: async () => "" });
		`,
				{ PATH: `${here.slice(1)}:${env.PATH}` },
			);
			const named = (await marks()).filter((name) => PROGRAMS.includes(name));
			expect(named).toEqual([]);
		});

		test("are out of reach of the app, whose paths stay where they were", async () => {
			const { root, here, env, marks, log } = await planted();
			const resources = join(here, "res");
			await mkdir(join(resources, "web"), { recursive: true });
			await writeFile(join(resources, "web", "index.html"), "<p>app</p>");
			await cp(
				join(ROOT, "packages/core/drizzle"),
				join(resources, "drizzle"),
				{
					recursive: true,
				},
			);
			await writeFile(join(here, "key"), new Uint8Array(32).fill(7), {
				mode: 0o600,
			});
			const child = Bun.spawn(
				[
					process.execPath,
					join(ROOT, "packages/cli/src/index.ts"),
					...["serve", "--port", "0", "--data-dir", "data"],
					...["--resources", "res", "--parent-pid", String(process.pid)],
				],
				{
					cwd: here,
					env: {
						...env,
						HATCHLIGHT_MODELS_DIR: "models",
						OPEN_REEL_SECRET_FILE: "key",
						CODEX_HOME: "codex",
					},
					stdin: "pipe",
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			cleanups.push(async () => {
				child.kill("SIGKILL");
				await child.exited;
			});
			const errors = new Response(child.stderr).text();
			let out = "";
			const reading = (async () => {
				for await (const text of child.stdout.pipeThrough(
					new TextDecoderStream(),
				)) {
					out += text;
				}
			})();
			const until = async (done: () => unknown) => {
				for (let i = 0; i < 400 && !(await done()); i++) {
					if (child.exitCode != null) throw new Error(await errors);
					await Bun.sleep(50);
				}
			};
			await until(() => /Local models: .*\n/.test(out));
			const url = /running at (http\S+)/.exec(out)?.[1];
			expect(await (await fetch(`${url}/`)).text()).toContain("<p>app</p>");
			const models = (await (
				await fetch(`${url}/api/local-models`)
			).json()) as {
				disk: { path: string };
			};
			expect(models.disk.path).toBe(join(here, "models"));
			const agents = await (await fetch(`${url}/api/agents`)).text();
			for (const path of ["data", "res", "models"]) {
				expect(agents).toContain(JSON.stringify(join(here, path)).slice(1, -1));
			}
			expect(out).toContain(`Data directory: ${join(here, "data")}\n`);
			await until(async () => {
				const started = (await log()).join("\n");
				return /xdg-open/.test(started) && /nvidia-smi/.test(started);
			});
			const started = new Set(await log());
			for (const name of ["xdg-open", "nvidia-smi", "cmd.exe", "wslpath"]) {
				expect(started).toContain(`${name} /`);
			}
			for (const line of started) expect(line).toEndWith(" /");
			expect(await marks()).toEqual([]);
			// Closing its input stops it, as the desktop app does.
			child.stdin.end();
			expect(await child.exited).toBe(0);
			await reading;
			expect(await Bun.file(join(here, "data", "secret.key")).exists()).toBe(
				false,
			);
			expect(await Bun.file(join(root, "data")).exists()).toBe(false);
		}, 60_000);
	},
);

test.if(process.platform === "linux")(
	"a data directory the environment names stays where it was",
	async () => {
		const { here, env } = await planted();
		const child = Bun.spawn(
			[
				process.execPath,
				join(ROOT, "packages/cli/src/index.ts"),
				...["serve", "--dev", "--port", "0"],
			],
			{
				cwd: here,
				env: {
					...env,
					HATCHLIGHT_DATA_DIR: "data",
					HATCHLIGHT_MODELS_DIR: "models",
				},
				stdout: "pipe",
				stderr: "ignore",
			},
		);
		cleanups.push(async () => {
			child.kill("SIGKILL");
			await child.exited;
		});
		let out = "";
		for await (const text of child.stdout.pipeThrough(
			new TextDecoderStream(),
		)) {
			out += text;
			if (/Local models: .*\n/.test(out)) break;
		}
		expect(out).toContain(`Data directory: ${join(here, "data")}\n`);
		expect(
			await Bun.file(join(here, "data", "hatchlight.server.json")).exists(),
		).toBe(true);
	},
	60_000,
);
