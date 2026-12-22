import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { commandRunner } from "./local/hardware";
import { spawnProcess } from "./local/provider";
import { stopTree } from "./local/trainer";
import { runOnce } from "./local/translator";
import {
	pathFolders,
	programFolder,
	programPath,
	safeFolder,
	systemRoot,
} from "./programs";

/** Every file there is, as Windows names them. */
const windows = (files: string[], env: Record<string, string> = {}) => ({
	platform: "win32" as const,
	env,
	runnable: (file: string) => files.includes(file),
});

describe("programs on Windows", () => {
	test("its own programs come by their whole path, whatever PATH says", () => {
		const files = [
			"C:\\Windows\\explorer.exe",
			"C:\\Windows\\System32\\taskkill.exe",
			"C:\\tools\\taskkill.exe",
		];
		const options = windows(files, { PATH: "C:\\tools" });
		expect(programPath("explorer", options)).toBe("C:\\Windows\\explorer.exe");
		expect(programPath("taskkill", options)).toBe(
			"C:\\Windows\\System32\\taskkill.exe",
		);
	});

	test("nvidia-smi is found wherever drivers put it, and on PATH", () => {
		const system = "C:\\Windows\\System32\\nvidia-smi.exe";
		const older =
			"C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe";
		const own = "D:\\nvidia\\nvidia-smi.exe";
		const env = { Path: "D:\\nvidia" };
		const find = (...files: string[]) =>
			programPath("nvidia-smi", windows(files, env));
		expect(find(system, older, own)).toBe(system);
		expect(find(older, own)).toBe(older);
		expect(find(own)).toBe(own);
		expect(find()).toBeNull();
		const moved = "E:\\Apps\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe";
		expect(
			programPath("nvidia-smi", windows([moved], { ProgramFiles: "E:\\Apps" })),
		).toBe(moved);
	});

	test("nothing is looked for in the current folder or on its drive", () => {
		const looked: string[] = [];
		const found = programPath("nvidia-smi", {
			platform: "win32",
			env: {
				PATH: ".;;bin;C:bin;\\bin;/bin;..\\x;C:\\bin;\\\\nas\\bin",
				ProgramFiles: "Program Files",
				SystemRoot: ".",
			},
			runnable: (file) => {
				looked.push(file);
				return false;
			},
		});
		expect(found).toBeNull();
		expect(looked).toEqual([
			"C:\\Windows\\System32\\nvidia-smi.exe",
			"C:\\Windows\\nvidia-smi.exe",
			"C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe",
			"C:\\bin\\nvidia-smi.exe",
			"\\\\nas\\bin\\nvidia-smi.exe",
		]);
	});

	test("Windows' folder is a whole path on this computer", () => {
		expect(systemRoot({ SystemRoot: "D:\\WINNT" })).toBe("D:\\WINNT");
		expect(systemRoot({ SYSTEMROOT: "d:/Windows" })).toBe("d:\\Windows");
		for (const SystemRoot of [
			undefined,
			"",
			".",
			"Windows",
			"C:Windows",
			"\\Windows",
			"\\\\nas\\Windows",
			"\\\\?\\C:\\Windows",
			"//nas/Windows",
		]) {
			expect(systemRoot({ SystemRoot })).toBe("C:\\Windows");
		}
	});

	test("the safe folder is Windows' own there, and the root elsewhere", () => {
		const env = { SystemRoot: "D:\\WINNT" };
		expect(safeFolder("win32", env)).toBe("D:\\WINNT");
		expect(safeFolder("linux", env)).toBe("/");
		expect(safeFolder("darwin", env)).toBe("/");
	});

	test("what is started is what was found, or nothing", async () => {
		const started: string[][] = [];
		const spawn = (argv: string[]) => {
			started.push(argv);
			throw new Error("not really started");
		};
		const options = windows(["C:\\Windows\\System32\\nvidia-smi.exe"]);
		const run = commandRunner((name) => programPath(name, options), spawn);
		expect(await run(["nvidia-smi", "-L"])).toBeNull();
		expect(await run(["rocm-smi"])).toBeNull();
		expect(started).toEqual([["C:\\Windows\\System32\\nvidia-smi.exe", "-L"]]);
	});

	test("what training started is stopped with it, with no taskkill too", () => {
		const started: string[][] = [];
		let killed = 0;
		const child = { pid: 42, kill: () => void killed++ };
		const spawn = (argv: string[]) => started.push(argv);
		stopTree(child, () => "C:\\Windows\\System32\\taskkill.exe", spawn);
		expect(started).toEqual([
			["C:\\Windows\\System32\\taskkill.exe", "/T", "/F", "/PID", "42"],
		]);
		expect(killed).toBe(0);
		stopTree(child, () => null, spawn);
		expect(started).toHaveLength(1);
		expect(killed).toBe(1);
	});
});

describe("programs elsewhere", () => {
	test("only PATH's whole folders are looked in, in order", () => {
		const env = { PATH: ".::bin:/a:../x:/b:" };
		expect(pathFolders(env, "linux")).toEqual(["/a", "/b"]);
		const runnable = (file: string) => file === "/b/wslpath";
		expect(programPath("wslpath", { platform: "linux", env, runnable })).toBe(
			"/b/wslpath",
		);
	});

	test("without a PATH, the system's folders are looked in", () => {
		const runnable = (file: string) =>
			["/usr/bin/tar", "/usr/sbin/sysctl"].includes(file);
		for (const env of [{}, { PATH: "" }]) {
			const find = (name: string) =>
				programPath(name, { platform: "linux", env, runnable });
			expect(find("tar")).toBe("/usr/bin/tar");
			expect(find("sysctl")).toBe("/usr/sbin/sysctl");
		}
	});

	test("a folder, or a file that cannot be run, is no program", async () => {
		const dir = await mkdtemp(join(tmpdir(), "hatchlight-programs-"));
		try {
			const [a, b, c] = ["a", "b", "c"].map((name) => join(dir, name));
			await mkdir(join(a as string, "tool"), { recursive: true });
			for (const folder of [b, c] as string[]) {
				await mkdir(folder);
				await writeFile(join(folder, "tool"), "#!/bin/sh\n");
			}
			const tool = join(c as string, "tool");
			await chmod(tool, 0o755);
			const env = { PATH: `${a}:${b}:${c}` };
			expect(programPath("tool", { platform: "linux", env })).toBe(tool);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

test("engines run in their own folder", async () => {
	expect(programFolder("sd-cli")).toBe(process.cwd());
	expect(programFolder("./engines/sd-cli")).toBe(
		join(process.cwd(), "engines"),
	);
	expect(programFolder("/e/sd-cli")).toBe("/e");
	const script = "console.log(process.cwd())";
	const own = dirname(process.execPath);
	const seen: string[] = [];
	const child = spawnProcess([process.execPath, "-e", script]);
	for await (const line of child.output) seen.push(line);
	const { signal } = new AbortController();
	const once = await runOnce([process.execPath, "-e", script], signal);
	expect(seen[0]).toBe(own);
	expect(once.stdout.trim()).toBe(own);
});

/**
 * Everything that starts a program, and how it gets the program's whole
 * path. Started by its name alone, a program may be taken from the current
 * folder: use `programPath` for a new one, and list it here.
 */
const STARTS: Record<string, string> = {
	"core/src/local/hardware.ts": "programPath",
	"core/src/local/trainer.ts": "programPath",
	"core/src/local/provider.ts": "programPath",
	"core/src/local/store.ts": "an engine in the models folder",
	"core/src/local/translator.ts": "an engine in the models folder",
	"core/src/paths.ts": "programPath",
	"cli/src/launcher.ts": "programPath",
	"mcp/src/connect.ts": "this program itself",
	"server/src/agent-programs.ts": "a program findProgram found",
	"server/src/agents.ts": "programPath",
};

/** What holds a whole path where a program is started. */
const WHOLE = ["program", "wslpath", "executable", "...launcher"];

test("no program is started by its name alone", async () => {
	const packages = join(import.meta.dir, "..", "..");
	const found: string[] = [];
	for await (const file of new Bun.Glob("*/src/**/*.ts").scan(packages)) {
		if (/\.test\.ts$|testing/.test(file)) continue;
		const text = await Bun.file(join(packages, file)).text();
		if (!/\bBun\.(spawn|which|\$)|child_process|from "bun"/.test(text)) {
			continue;
		}
		const name = relative(packages, join(packages, file)).replaceAll("\\", "/");
		found.push(name);
		// A name written where a program is started.
		expect({
			name,
			bare: text.match(/\bspawn(Sync)?\(\s*(\[\s*)?["'`][^"'`]*["'`]/g),
		}).toEqual({ name, bare: null });
		// A folder written there is on no particular drive of Windows.
		expect(text).not.toMatch(/\bcwd: ["'`]/);
		for (const [, first] of text.matchAll(/Bun\.spawn\(\s*\[\s*([\w.]+)/g)) {
			expect(WHOLE).toContain(first as string);
		}
		if (STARTS[name] !== "programPath") continue;
		expect(text).toMatch(/\bprogramPath\b/);
		// What stands in for it in tests is it, unless told otherwise.
		for (const [, given] of text.matchAll(/FindProgram = (.*)/g)) {
			expect(given).toMatch(/\bprogramPath\b/);
		}
	}
	expect(found.sort()).toEqual(Object.keys(STARTS).sort());
});
