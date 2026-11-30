import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A compiled program reads `bunfig.toml` and `.env` from the folder it is
 * started from, unless it was built not to. The first has a `preload` that
 * runs code; the second can set what makes it, or what it starts, run code.
 */
const BUNFIG = "--no-compile-autoload-bunfig";
const DOTENV = "--no-compile-autoload-dotenv";
const root = join(import.meta.dir, "..");

/**
 * The commands in a file that compile a program. A command is one line, or
 * several joined by a trailing backslash, up to `&&` or `;`.
 */
function compileCommands(text: string): string[] {
	return text
		.replace(/\\\r?\n/g, " ")
		.split(/\r?\n|&&|;/)
		.filter((command) => /--compile(?![\w-])/.test(command));
}

function ignoresFolder(command: string): boolean {
	// What stands between quotes is one argument: Bun takes two flags in it
	// for one it does not know, and says nothing. What is filled in later
	// (`${...}`) is not read here, so it is no flag either.
	const words = (
		command.replace(/\$\{[^}]*\}/g, "?").match(/"[^"]*"|'[^']*'|[^\s"',`]+/g) ??
		[]
	).map((word) => word.replace(/^["']|["']$/g, ""));
	return (
		[BUNFIG, DOTENV].every((flag) => words.includes(flag)) &&
		!words.some((word) => word.startsWith("--compile-autoload-"))
	);
}

describe("every build that compiles a program ignores the folder it starts in", () => {
	test("tells a command that has both flags from one that does not", () => {
		const bad = [
			"RUN x \\\n\t&& bun build --compile a.ts \\\n\t\t--outfile a",
			`bun build --compile a.ts\necho ${BUNFIG} ${DOTENV}`,
			`bun build --compile a.ts && echo ${BUNFIG} ${DOTENV}`,
			`bun build --compile ${BUNFIG} a.ts`,
			`bun build --compile ${DOTENV} a.ts`,
			`bun build --compile "${BUNFIG} ${DOTENV}" a.ts`,
			`bun build --compile '${BUNFIG} ${DOTENV}' a.ts`,
			`Bun.spawn(["bun", "build", "--compile", "${BUNFIG} ${DOTENV}"])`,
			`$\`bun build --compile \${"${BUNFIG} ${DOTENV}"} a.ts\``,
			`$\`bun build --compile \${\`${BUNFIG} ${DOTENV}\`} a.ts\``,
			`bun build --compile ${BUNFIG} ${DOTENV} --compile-autoload-bunfig a.ts`,
			`bun build --compile ${BUNFIG} ${DOTENV} --compile-autoload-dotenv a.ts`,
		];
		for (const text of bad) {
			expect(compileCommands(text).map(ignoresFolder)).toEqual([false]);
		}
		const good = `bun build --compile \\\n\t${BUNFIG} \\\n\t${DOTENV} a.ts`;
		expect(compileCommands(good).map(ignoresFolder)).toEqual([true]);
		const list = `["bun", "build", "--compile", "${BUNFIG}", "${DOTENV}"]`;
		expect(compileCommands(list).map(ignoresFolder)).toEqual([true]);
	});

	// Which files are ours is git's to say: a copy without it has no answer.
	const inGit = existsSync(join(root, ".git")) && Bun.which("git") !== null;
	const name = `in the repository's files${inGit ? "" : " (needs git and the .git folder)"}`;
	test.skipIf(!inGit)(name, async () => {
		// The files git has or would take, so a new build counts before its
		// commit, and dependencies never do.
		const listed = Bun.spawnSync(
			["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
			{ cwd: root },
		);
		expect(listed.exitCode).toBe(0);
		const files = listed.stdout
			.toString()
			.split("\0")
			.filter(
				(file) =>
					/(\.(ts|js|mjs|cjs|json|toml|ya?ml|sh|ps1|rs)|Dockerfile[^/]*)$/.test(
						file,
					) && !file.endsWith(".test.ts"),
			);
		const compiling: string[] = [];
		const missing: string[] = [];
		for (const name of files) {
			const file = Bun.file(join(root, name));
			if (!(await file.exists())) continue;
			const text = await file.text();
			const commands = compileCommands(text);
			if (commands.length) compiling.push(name);
			missing.push(
				...commands
					.filter((command) => !ignoresFolder(command))
					.map((command) => `${name}: ${command.trim()}`),
			);
			// Bun.build spells it as an option.
			const api = /\bBun\.build\(|\{[^}]*\bbuild\b[^}]*\} from "bun"/;
			if (api.test(text) && /\bcompile\b/.test(text)) {
				const off = ["autoloadBunfig", "autoloadDotenv"].every((option) =>
					new RegExp(`\\b${option}:\\s*false\\b`).test(text),
				);
				if (!off) {
					missing.push(`${name}: Bun.build`);
				}
			}
		}
		expect(missing).toEqual([]);
		// The builds there are: if one is gone or written otherwise, look here.
		expect(compiling).toEqual(
			expect.arrayContaining([
				"Dockerfile",
				"apps/desktop/scripts/sidecar.ts",
				"scripts/preview-windows.ts",
			]),
		);
	});
});

describe("a compiled program in a folder with a bunfig.toml and a .env", () => {
	let dir: string;
	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "hatchlight-bunfig-"));
		await Bun.write(
			join(dir, "program.ts"),
			'console.log("program", process.env.FROM_A, process.env.FROM_B);',
		);
		await Bun.write(
			join(dir, "folder", "bunfig.toml"),
			'preload = ["./preload.ts"]',
		);
		await Bun.write(
			join(dir, "folder", "preload.ts"),
			'console.log("preload");',
		);
		await Bun.write(join(dir, "folder", ".env"), "FROM_A=env");
		await Bun.write(join(dir, "folder", ".env.local"), "FROM_B=local");
	});
	afterAll(() => rm(dir, { recursive: true, force: true }));

	/** Compiles for this machine with this Bun, so nothing is downloaded. */
	function run(name: string, flags: string[]): string {
		const program = join(
			dir,
			process.platform === "win32" ? `${name}.exe` : name,
		);
		// Tests set NODE_ENV to "test", and Bun then skips .env.local.
		const env = { ...process.env };
		for (const name of ["BUN_OPTIONS", "NODE_ENV", "FROM_A", "FROM_B"]) {
			delete env[name];
		}
		const built = Bun.spawnSync(
			[process.execPath, "build", "--compile", ...flags]
				.concat(join(dir, "program.ts"))
				.concat("--outfile", program),
			{ cwd: dir, env },
		);
		expect(built.stderr.toString()).not.toContain("error");
		expect(built.exitCode).toBe(0);
		return Bun.spawnSync([program], { cwd: join(dir, "folder"), env })
			.stdout.toString()
			.trim();
	}

	test("reads each without its flag, and neither with both", () => {
		// Without them first: otherwise the last check could pass for nothing.
		expect(run("without", [])).toBe("preload\nprogram env local");
		expect(run("no-env", [DOTENV])).toBe(
			"preload\nprogram undefined undefined",
		);
		expect(run("no-bunfig", [BUNFIG])).toBe("program env local");
		expect(run("with", [BUNFIG, DOTENV])).toBe("program undefined undefined");
	}, 60_000);
});

// BUN_BE_BUN makes the program plain Bun, which the flags do not reach.
test("a health check that runs the program as Bun starts in /", async () => {
	const ports = { Dockerfile: 4096, "deploy/huggingface/Dockerfile": 7860 };
	for (const [name, port] of Object.entries(ports)) {
		const text = await Bun.file(join(root, name)).text();
		const checks = [...text.matchAll(/\bCMD (\[.*BUN_BE_BUN.*\])$/gm)];
		expect(checks).toHaveLength(1);
		expect(JSON.parse(checks[0]?.[1] ?? "[]")).toEqual([
			"env",
			"-C",
			"/",
			"BUN_BE_BUN=1",
			"/opt/hatchlight/bin/hatchlight",
			"-e",
			`fetch('http://127.0.0.1:${port}/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`,
		]);
	}
});
