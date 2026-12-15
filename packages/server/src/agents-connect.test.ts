import { afterEach, expect, test } from "bun:test";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DEMO_ACCESS, ROUTE_ACCESS } from "./access";
import {
	explainFailure,
	findProgram,
	programEnv,
	runProgram,
} from "./agent-programs";
import {
	type AgentId,
	Agents,
	type AgentTarget,
	agentsSetup,
	type Launch,
} from "./agents";
import { createApp } from "./app";
import type { Runtime } from "./runtime";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});

async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "hatchlight-connect-"));
	dirs.push(dir);
	return dir;
}

const MOUNTS = "/dev/sdc / ext4 rw 0 0\nC:\\134 /mnt/c 9p rw 0 0\n";
const SCRIPT = "/h/hatchlight/packages/cli/src/index.ts";
const FREE = { allowPaid: false, spendLimitUsd: null };
const LAUNCH: Launch = {
	command: "/opt/hatch light/hatchlight",
	args: ["mcp", "--data-dir", "/data;$(touch x)"],
	env: { HATCHLIGHT_MODELS_DIR: "/models" },
};
const limit = (spendLimitUsd: number) => ({ allowPaid: true, spendLimitUsd });
const OURS = { command: LAUNCH.command, args: LAUNCH.args, env: LAUNCH.env };
const FOREIGN = { command: "npx", args: ["-y", "another", "mcp"] };

const code = (promise: Promise<unknown>) =>
	promise.then(
		() => null,
		(error) => (error as { code?: string }).code ?? String(error),
	);

async function script(path: string, body: string) {
	await writeFile(path, `#!/bin/sh\n${body}\n`);
	await chmod(path, 0o755);
	return path;
}

/** The replace that goes with what is shown of an agent. */
const shown = async (status: () => Promise<{ foreignId: string | null }>) =>
	(await status()).foreignId ?? undefined;

/** A program that writes each call's arguments down, then runs `body`. */
async function fake(body = "") {
	const home = await temp();
	const log = join(home, "calls");
	const program = await script(
		join(home, "program"),
		`{ printf 'call\\0'; for a in "$@"; do printf '%s\\0' "$a"; done; printf '\\n'; } >> "${log}"\n${body}`,
	);
	const calls = async () => {
		const text = await readFile(log, "utf8").catch(() => "");
		return text
			.split("\n")
			.filter(Boolean)
			.map((line) => line.split("\0").slice(1, -1));
	};
	return { home, program, calls };
}

function agentsFor(
	target: Partial<AgentTarget> & { id: AgentId },
	options: { timeoutMs?: number } = {},
) {
	const full: AgentTarget = {
		launch: LAUNCH,
		config: null,
		program: null,
		installed: true,
		shell: "posix",
		...target,
	};
	const agents = new Agents(
		async () => ({
			code: LAUNCH,
			desktop: LAUNCH,
			claudeDesktopConfig: null,
			shell: "posix",
			targets: async () => [full],
		}),
		(argv, env) =>
			runProgram(argv, {
				env: { PATH: process.env.PATH, ...env },
				timeoutMs: options.timeoutMs ?? 10_000,
			}),
	);
	const status = async () => {
		const [found] = (await agents.status()).agents;
		if (!found) throw new Error("no agent");
		return found;
	};
	return { agents, status };
}

async function cursor(content?: string) {
	const home = await temp();
	const folder = join(home, ".cursor");
	await mkdir(folder);
	const config = join(folder, "mcp.json");
	if (content !== undefined) await writeFile(config, content);
	const read = () => readFile(config, "utf8");
	return { ...agentsFor({ id: "cursor", config }), config, folder, read };
}

const putEntry = (config: string, entry: unknown) =>
	writeFile(config, JSON.stringify({ mcpServers: { hatchlight: entry } }));

/** What a fake Claude Code does: adds or removes the entry in its file. */
async function writes(program: string, config: string, entry: unknown) {
	const added = `${config}.added`;
	await putEntry(added, entry);
	await script(
		program,
		`printf 'call\\0' >> "${program}.calls"; for a in "$@"; do printf '%s\\0' "$a"; done >> "${program}.calls"; printf '\\n' >> "${program}.calls"
case "$2" in add) cp "${added}" "${config}";; remove) echo '{}' > "${config}";; esac`,
	);
	return async () =>
		(await readFile(`${program}.calls`, "utf8").catch(() => ""))
			.split("\n")
			.filter(Boolean)
			.map((line) => line.split("\0").slice(1, -1));
}

async function claudeCode(entry?: unknown, body = "") {
	const program = await fake(body);
	const config = join(program.home, ".claude.json");
	if (entry !== undefined) {
		await putEntry(config, entry);
	}
	return {
		...program,
		config,
		...agentsFor({ id: "claude-code", config, program: program.program }),
	};
}

const ADD = [
	"mcp",
	"add",
	"hatchlight",
	"--scope",
	"user",
	"-e",
	"HATCHLIGHT_MODELS_DIR=/models",
	"--",
	LAUNCH.command,
	...LAUNCH.args,
];
const REMOVE = ["mcp", "remove", "hatchlight", "--scope", "user"];

test("Cursor gets Hatchlight next to what it has, and gives it back", async () => {
	const other = { command: "other", env: { API_KEY: "kept" } };
	const { agents, status, config, read } = await cursor(
		`\uFEFF${JSON.stringify({ extra: 1, mcpServers: { other } })}`,
	);
	expect(await status()).toMatchObject({
		available: true,
		connected: false,
		foreign: false,
		canConnect: true,
		canDisconnect: false,
	});
	await agents.connect("cursor", { allowPaid: true, spendLimitUsd: 2.5 });
	const written = {
		extra: 1,
		mcpServers: {
			other,
			hatchlight: {
				type: "stdio",
				command: LAUNCH.command,
				args: [...LAUNCH.args, "--allow-paid", "--spend-limit", "2.5"],
				env: LAUNCH.env,
			},
		},
	};
	// The whole file, and nothing after it.
	expect(await read()).toBe(`${JSON.stringify(written, null, 2)}\n`);
	expect(await status()).toMatchObject({
		connected: true,
		current: true,
		canDisconnect: true,
		policy: { allowPaid: true, spendLimitUsd: 2.5 },
	});
	expect(await readFile(`${config}.before-hatchlight`, "utf8")).toContain(
		'"extra":1',
	);
	// Its own entry needs no permission to be replaced.
	await agents.connect("cursor", FREE);
	expect(JSON.parse(await read()).mcpServers.hatchlight.args).toEqual(
		LAUNCH.args,
	);
	await agents.disconnect("cursor");
	expect(JSON.parse(await read())).toEqual({ extra: 1, mcpServers: { other } });
	await agents.disconnect("cursor");
});

test("a new Cursor file is private; one already there keeps its permissions", async () => {
	const fresh = await cursor();
	await fresh.agents.connect("cursor", FREE);
	expect((await stat(fresh.config)).mode & 0o777).toBe(0o600);
	const old = await cursor("{}");
	await chmod(old.config, 0o640);
	await old.agents.connect("cursor", FREE);
	expect((await stat(old.config)).mode & 0o777).toBe(0o640);
	expect((await stat(`${old.config}.before-hatchlight`)).mode & 0o777).toBe(
		0o640,
	);
});

test("a linked Cursor file stays a link; a broken link is left alone", async () => {
	const { agents, config, read } = await cursor();
	const real = join(await temp(), "real.json");
	await writeFile(real, "{}");
	await symlink(real, config);
	await agents.connect("cursor", FREE);
	expect((await lstat(config)).isSymbolicLink()).toBe(true);
	expect(await readFile(real, "utf8")).toBe(await read());
	await rm(real);
	expect(await code(agents.connect("cursor", FREE))).toBe(
		"agentConfigUnreadable",
	);
	expect((await lstat(config)).isSymbolicLink()).toBe(true);
});

test("a Cursor file that cannot be read is never written over", async () => {
	for (const content of [
		"{ // note\n}",
		"[]",
		"null",
		'"text"',
		'{"mcpServers":[]}',
		'{"mcpServers":"x"}',
		'{"mcpServers":{"hatch',
	]) {
		const { agents, status, read } = await cursor(content);
		expect(await status()).toMatchObject({
			connected: null,
			canConnect: false,
			canDisconnect: false,
			problem: expect.any(String),
		});
		for (const replace of [undefined, "made-up"]) {
			expect(await code(agents.connect("cursor", FREE, replace))).toBe(
				"agentConfigUnreadable",
			);
		}
		expect(await code(agents.disconnect("cursor"))).toBe(
			"agentConfigUnreadable",
		);
		expect(await read()).toBe(content);
	}
	const pipe = await cursor();
	expect(Bun.spawnSync(["mkfifo", pipe.config]).exitCode).toBe(0);
	// Reading it would wait forever.
	expect(await code(pipe.agents.connect("cursor", FREE))).toBe(
		"agentConfigUnreadable",
	);
	const huge = await cursor(`{"a":"${"x".repeat(17 * 1024 * 1024)}"}`);
	expect(await code(huge.agents.connect("cursor", FREE))).toBe(
		"agentConfigUnreadable",
	);
});

test("an entry that is not this app's is replaced only when told to, and never removed", async () => {
	for (const entry of [
		FOREIGN,
		null,
		{ url: "https://example.test/mcp" },
		{ command: "bun", args: ["/home/hatchlight/other.ts", "mcp"] },
		{ command: "ssh", args: ["nas", "hatchlight", "mcp"] },
		{ command: "docker", args: ["run", "-i", "hatchlight", "mcp"] },
		{ command: "foo", args: ["--profile", "hatchlight", "mcp"] },
		{ command: "sh", args: ["-c", "/opt/hatchlight", "mcp"] },
		{ command: "/x/hatchlight", args: ["run", "mcp"] },
		{ command: "hatchlight", args: ["--allow-paid", "mcp"] },
		{ command: "hatchlight", args: ["mcp", "--other"] },
		{ command: "hatchlight", args: ["x", "mcp"] },
		{ command: "./hatchlight", args: ["mcp"] },
		{ command: "Hatchlight", args: ["mcp"] },
		{ command: "hatchlight-server", args: ["mcp"] },
		{ command: "bun", args: ["hatchlight", "mcp"] },
		{ command: "wsl.exe", args: ["-d", "U", "-e", "hatchlight", "mcp"] },
		{ command: "bun", args: ["/src/packages/cli/src/index.ts", "mcp"] },
		{ command: "bun", args: ["-e", "/x/hatchlight", "mcp"] },
		{ command: "bunx", args: ["-y", "hatchlight", "mcp"] },
		{
			command: "wsl.exe",
			args: ["-d", "U", "-e", "ssh", "/hatchlight", "mcp"],
		},
		{ command: "wsl.exe", args: ["-u", "U", "-e", "/hatchlight", "mcp"] },
		{
			command: "wsl.exe",
			args: ["-d", "U", "-e", "env", "LD_PRELOAD=/x", "/hatchlight", "mcp"],
		},
		{ ...OURS, args: [...LAUNCH.args, "--other"] },
		{ ...OURS, args: [...LAUNCH.args, "extra"] },
		{ ...OURS, args: [...LAUNCH.args, "--data-dir"] },
		{ ...OURS, args: ["mcp", "--data-dir", "--allow-paid"] },
		{ command: LAUNCH.command, args: ["x", "mcp"] },
		{ command: "bunx", args: ["another", "mcp"] },
		{ command: "node", args: [SCRIPT, "mcp"] },
		{ command: "bun", args: [SCRIPT.slice(1), "mcp"] },
		{ command: "bun", args: [SCRIPT, "x", "mcp"] },
		{ command: "bun", args: ["/h/hatchlight/a/cli/src/index.ts", "mcp"] },
		{ command: "wsl.exe", args: ["-d", "-u", "-e", "/hatchlight", "mcp"] },
		{ command: "wsl.exe", args: ["-d", "U", "--", "/hatchlight", "mcp"] },
		{ ...OURS, args: [...LAUNCH.args, "--url", "https://a.test"] },
		{ ...OURS, args: [...LAUNCH.args, "--url=https://a.test"] },
		{ ...OURS, args: [...LAUNCH.args, "--token", "t"] },
		{ ...OURS, args: [...LAUNCH.args, "--token=t"] },
		{ ...OURS, args: [...LAUNCH.args, "--insecure"] },
		{ ...OURS, env: { HATCHLIGHT_URL: "https://a.test" } },
		{ ...OURS, env: { Hatchlight_Token: "t" } },
		{ ...OURS, env: { OPEN_REEL_URL: "" } },
		{ ...OURS, env: { open_reel_token: "t" } },
		{ ...OURS, env: ["HATCHLIGHT_URL=x"] },
		{ ...OURS, env_vars: ["PATH", "hatchlight_token"] },
		{ command: "\\\\server\\share\\hatchlight.exe", args: ["mcp"] },
		{ command: "//server/share/hatchlight", args: ["mcp"] },
		{ command: "\\\\server\\share\\bun.exe", args: [SCRIPT, "mcp"] },
		{ command: "bun", args: [`//server${SCRIPT}`, "mcp"] },
		{ ...OURS, url: "https://example.test/mcp" },
		{ ...OURS, envFile: "/e" },
		{ ...OURS, envFile: "" },
		{ ...OURS, type: "http" },
		{ command: "npx", args: ["hatchlight-evil", "mcp"] },
		{ command: "npx", args: ["@someone/hatchlight", "mcp"] },
		{ command: LAUNCH.command, args: ["serve"] },
	]) {
		const text = JSON.stringify({ mcpServers: { hatchlight: entry } });
		const { agents, status, read } = await cursor(text);
		expect(await status()).toMatchObject({
			connected: false,
			foreign: true,
			policy: null,
			canDisconnect: false,
		});
		expect(await code(agents.connect("cursor", FREE))).toBe("agentEntryExists");
		expect(await code(agents.disconnect("cursor"))).toBe("agentEntryExists");
		expect(await read()).toBe(text);
		await agents.connect("cursor", FREE, await shown(status));
		expect((await status()).connected).toBe(true);
	}
});

test("this app's entry from another place is known, but not current", async () => {
	for (const entry of [
		{ command: "C:\\Apps\\hatchlight-server.exe", args: ["mcp"] },
		{ command: "bunx", args: ["hatchlight", "mcp", "--allow-paid"] },
		{ command: "hatchlight", args: ["mcp"] },
		{
			command: "hatchlight",
			args: ["mcp", "--allow-paid", "--data-dir", "/d"],
		},
		{ command: "/usr/local/bin/hatchlight", args: ["mcp"] },
		{ command: "C:\\bin\\hatchlight.exe", args: ["mcp", "--spend-limit=1"] },
		{ command: "wsl.exe", args: ["-d", "U", "-e", "/x/hatchlight", "mcp"] },
		{
			command: "/usr/bin/bun",
			args: ["/src/hatchlight-dev/packages/cli/src/index.ts", "mcp"],
		},
		{
			command: "wsl.exe",
			args: [
				...["-d", "U", "-e", "env", "HATCHLIGHT_DATA_DIR=/d"],
				...["/x/hatchlight", "mcp", "--spend-limit=5", "--allow-paid"],
			],
		},
		// Another data directory than this one's.
		{ ...OURS, args: [...LAUNCH.args, "--data-dir", "/other"] },
		{ ...OURS, env: { HATCHLIGHT_MODELS_DIR: "/elsewhere" } },
	]) {
		const { status } = await cursor(
			JSON.stringify({ mcpServers: { hatchlight: entry } }),
		);
		expect(await status()).toMatchObject({ connected: true, current: false });
	}
});

test("changes asked for together are made one at a time", async () => {
	const { agents, config, read, folder } = await cursor(
		JSON.stringify({ mcpServers: { other: { command: "o" } } }),
	);
	const limits = Array.from({ length: 12 }, (_, i) => i);
	await Promise.all(
		limits.map((spendLimitUsd) =>
			agents.connect("cursor", { allowPaid: true, spendLimitUsd }),
		),
	);
	const { mcpServers } = JSON.parse(await read());
	expect(mcpServers.other).toEqual({ command: "o" });
	expect(mcpServers.hatchlight.args.at(-1)).toBe("11");
	const left = await Array.fromAsync(new Bun.Glob("*").scan(folder));
	expect(left.sort()).toEqual(["mcp.json", "mcp.json.before-hatchlight"]);
	// One that fails does not stop the next.
	await writeFile(config, "broken");
	const failed = agents.connect("cursor", FREE);
	const after = agents.disconnect("cursor");
	expect(await code(failed)).toBe("agentConfigUnreadable");
	expect(await code(after)).toBe("agentConfigUnreadable");
});

test("Cursor not installed is not set up", async () => {
	const home = await temp();
	const config = join(home, ".cursor", "mcp.json");
	const { agents, status } = agentsFor({
		id: "cursor",
		config,
		installed: false,
	});
	expect(await status()).toMatchObject({ available: false, canConnect: false });
	expect(await code(agents.connect("cursor", FREE))).toBe("agentNotFound");
	expect(await stat(join(home, ".cursor")).catch(() => null)).toBeNull();
});

test("Claude Code is asked with each argument whole, then read again", async () => {
	const { agents, status, program, config } = await claudeCode();
	const calls = await writes(program, config, {
		...OURS,
		args: [...LAUNCH.args, "--allow-paid", "--spend-limit", "5"],
	});
	expect(await status()).toMatchObject({
		connected: false,
		present: false,
		canConnect: true,
	});
	await agents.connect("claude-code", { allowPaid: true, spendLimitUsd: 5 });
	expect(await calls()).toEqual([
		[...ADD, "--allow-paid", "--spend-limit", "5"],
	]);
	expect(await status()).toMatchObject({ connected: true, present: true });
	// It said yes, and did not do it.
	const idle = await claudeCode();
	expect(await code(idle.agents.connect("claude-code", FREE))).toBe(
		"agentNotConfirmed",
	);
	// Something else was put there.
	const other = await claudeCode();
	await writes(other.program, other.config, FOREIGN);
	expect(await code(other.agents.connect("claude-code", FREE))).toBe(
		"agentNotConfirmed",
	);
});

test("an entry Claude Code has is changed by the person, whoever made it", async () => {
	for (const entry of [OURS, FOREIGN]) {
		const { agents, status, config, calls } = await claudeCode(entry);
		const before = await readFile(config, "utf8");
		expect(await status()).toMatchObject({
			present: true,
			canConnect: false,
			removeCommand: ["claude", ...REMOVE],
		});
		for (const replace of [undefined, "made-up"]) {
			expect(await code(agents.connect("claude-code", FREE, replace))).toBe(
				"agentChangeByHand",
			);
		}
		expect(await calls()).toEqual([]);
		expect(await readFile(config, "utf8")).toBe(before);
	}
});

test("Claude Code is disconnected only from this app's own entry", async () => {
	const { agents, status, program, config } = await claudeCode(OURS);
	const calls = await writes(program, config, OURS);
	expect((await status()).canDisconnect).toBe(true);
	await agents.disconnect("claude-code");
	expect(await calls()).toEqual([REMOVE]);
	expect((await status()).present).toBe(false);
	// Nothing there: nothing to run.
	await agents.disconnect("claude-code");
	expect(await calls()).toEqual([REMOVE]);

	const idle = await claudeCode(OURS);
	expect(await code(idle.agents.disconnect("claude-code"))).toBe(
		"agentNotConfirmed",
	);
	for (const entry of [
		FOREIGN,
		{ command: "ssh", args: ["nas", "hatchlight", "mcp"] },
	]) {
		const foreign = await claudeCode(entry);
		expect((await foreign.status()).canDisconnect).toBe(false);
		expect(await code(foreign.agents.disconnect("claude-code"))).toBe(
			"agentEntryExists",
		);
		expect(await foreign.calls()).toEqual([]);
	}
});

test("an entry of one project that comes first is told, and nothing is run", async () => {
	for (const project of [
		{ mcpServers: { hatchlight: FOREIGN } },
		{ mcpServers: { hatchlight: OURS } },
		{ enabledMcpjsonServers: ["hatchlight"] },
	]) {
		const { agents, status, config, calls } = await claudeCode();
		await writeFile(
			config,
			JSON.stringify({ projects: { "/a": {}, "/work": project } }),
		);
		const found = await status();
		expect(found).toMatchObject({
			connected: false,
			present: false,
			canConnect: false,
			problemCode: "otherScope",
			problemPath: "/work",
		});
		expect(found.problem).toContain("/work");
		expect(await code(agents.connect("claude-code", FREE, "made-up"))).toBe(
			"agentChangeByHand",
		);
		expect(await calls()).toEqual([]);
	}
	const both = await claudeCode();
	await writeFile(
		both.config,
		JSON.stringify({
			mcpServers: { hatchlight: OURS },
			projects: { "/work": { mcpServers: { hatchlight: FOREIGN } } },
		}),
	);
	// What every project gets is still this app's to take out.
	expect(await both.status()).toMatchObject({
		connected: true,
		problemCode: "otherScope",
		canDisconnect: true,
	});
	for (const projects of [[], "x", { "/a": 3 }, { "/a": { mcpServers: [] } }]) {
		const odd = await claudeCode();
		await writeFile(odd.config, JSON.stringify({ projects }));
		expect(await odd.status()).toMatchObject({
			connected: null,
			problemCode: "unreadable",
		});
	}
});

test("no program runs on settings that cannot be read", async () => {
	const { agents, status, config, calls } = await claudeCode();
	await writeFile(config, "{ nope");
	expect(await status()).toMatchObject({ connected: null, canConnect: false });
	expect(await code(agents.connect("claude-code", FREE, "made-up"))).toBe(
		"agentConfigUnreadable",
	);
	expect(await code(agents.disconnect("claude-code"))).toBe(
		"agentConfigUnreadable",
	);
	expect(await calls()).toEqual([]);
});

test("a program that fails says so", async () => {
	for (const [entry, act] of [
		[undefined, "connect"],
		[OURS, "disconnect"],
	] as const) {
		const { agents } = await claudeCode(entry, "echo no >&2; exit 1");
		expect(
			await code(
				act === "connect"
					? agents.connect("claude-code", FREE)
					: agents.disconnect("claude-code"),
			),
		).toBe("agentFailed");
	}
});

test("agents are run with the settings folder that was read", async () => {
	const home = await temp();
	const seen = join(home, "seen");
	for (const [id, variable] of [
		["claude-code", "CLAUDE_CONFIG_DIR"],
		["codex", "CODEX_HOME"],
	] as const) {
		const program = await script(
			join(home, "program"),
			`printf '%s' "$${variable}" > "${seen}"`,
		);
		const setup = await agentsSetup({
			platform: "linux",
			mounts: async () => MOUNTS,
			env: { PATH: "", [variable]: relative(process.cwd(), home) },
			home,
			find: async () => ({ path: program, real: program }),
		});
		const target = (await setup.targets?.())?.find((t) => t.id === id);
		expect(target?.env).toEqual({ [variable]: home });
		if (!target) throw new Error("no target");
		const { agents } = agentsFor(target);
		expect(await code(agents.connect(id, FREE))).toBe("agentNotConfirmed");
		expect(await readFile(seen, "utf8")).toBe(home);
		await rm(seen);
		// And so it is by what runs them when nothing else is given.
		const usual = new Agents(async () => setup);
		expect(await code(usual.connect(id, FREE))).toBe("agentNotConfirmed");
		expect(await readFile(seen, "utf8")).toBe(home);
	}
});

test("Codex's settings are read, and only Codex writes them", async () => {
	const { home, program, calls } = await fake();
	const config = join(home, "config.toml");
	const { agents, status } = agentsFor({ id: "codex", config, program });
	expect(await status()).toMatchObject({
		connected: false,
		canDisconnect: false,
	});
	const toml = (command: string, args: string[]) =>
		`model = "x"\n[mcp_servers.hatchlight]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n[mcp_servers.hatchlight.env]\nHATCHLIGHT_MODELS_DIR = "/models"\n`;
	await writeFile(config, toml("npx", ["another"]));
	expect(await status()).toMatchObject({ connected: false, foreign: true });
	expect(await code(agents.connect("codex", FREE))).toBe("agentChangeByHand");
	const ours = toml(LAUNCH.command, [
		...LAUNCH.args,
		"--allow-paid",
		"--spend-limit",
		"3",
	]);
	await writeFile(config, ours);
	expect(await status()).toMatchObject({
		connected: true,
		current: true,
		policy: { allowPaid: true, spendLimitUsd: 3 },
		canDisconnect: false,
	});
	for (const replace of [undefined, "made-up"]) {
		expect(await code(agents.connect("codex", FREE, replace))).toBe(
			"agentChangeByHand",
		);
	}
	expect(await calls()).toEqual([]);
	expect(await code(agents.disconnect("codex"))).toBe("agentManual");
	expect(await readFile(config, "utf8")).toBe(ours);
	await writeFile(config, ours.replace("args =", "enabled = false\nargs ="));
	expect(await status()).toMatchObject({
		connected: false,
		present: true,
		foreign: false,
		problemCode: "disabled",
	});
	await rm(config);
	expect(await code(agents.connect("codex", FREE))).toBe("agentNotConfirmed");
	expect(await calls()).toEqual([
		[
			"mcp",
			"add",
			"hatchlight",
			"--env",
			"HATCHLIGHT_MODELS_DIR=/models",
			"--",
			LAUNCH.command,
			...LAUNCH.args,
		],
	]);
	for (const odd of ["= nope", "mcp_servers = 3"]) {
		await writeFile(config, odd);
		expect(await status()).toMatchObject({ connected: null });
		expect(await code(agents.connect("codex", FREE, "made-up"))).toBe(
			"agentConfigUnreadable",
		);
	}
	expect(await calls()).toHaveLength(1);
});

test("VS Code's state is not known, and its program is never run", async () => {
	for (const shell of ["posix", "powershell"] as const) {
		const { home, program, calls } = await fake();
		const { agents, status } = agentsFor({ id: "vscode", program, shell });
		// Not even where its settings could be read.
		const config = join(home, "mcp.json");
		const known = agentsFor({ id: "vscode", program, shell, config });
		expect(await code(known.agents.connect("vscode", FREE))).toBe(
			"agentManual",
		);
		expect(await status()).toMatchObject({
			available: true,
			connected: null,
			problem: null,
			canConnect: false,
			canDisconnect: false,
			command: shell === "posix" ? ["code", "--add-mcp"] : null,
		});
		for (const replace of [undefined, "made-up"]) {
			expect(await code(agents.connect("vscode", FREE, replace))).toBe(
				"agentManual",
			);
		}
		expect(await code(agents.disconnect("vscode"))).toBe("agentManual");
		expect(await calls()).toEqual([]);
	}
});

test("without a program that can be run, nothing is run", async () => {
	for (const id of ["claude-code", "codex", "vscode"] as const) {
		const { agents, status } = agentsFor({ id });
		expect(await status()).toMatchObject({
			available: true,
			canConnect: false,
			canDisconnect: false,
		});
		expect(await code(agents.connect(id, FREE, "made-up"))).toBe("agentManual");
		const none = agentsFor({ id, installed: false });
		expect(await code(none.agents.connect(id, FREE, "made-up"))).toBe(
			"agentNotFound",
		);
	}
});

test("a program that takes too long is stopped, with what it started", async () => {
	const home = await temp();
	const pid = join(home, "pid");
	const program = await script(
		join(home, "slow"),
		`sleep 60 &\necho $! > "${pid}"\nwait`,
	);
	const { agents } = agentsFor(
		{ id: "codex", program, config: join(home, "config.toml") },
		{ timeoutMs: 700 },
	);
	expect(await code(agents.connect("codex", FREE))).toBe("agentTimedOut");
	const child = (await readFile(pid, "utf8")).trim();
	const deadline = Date.now() + 5000;
	const alive = async () => {
		const state = await readFile(`/proc/${child}/stat`, "utf8").catch(() => "");
		return state !== "" && !/\) Z /.test(state);
	};
	while (process.platform === "linux" && (await alive())) {
		if (Date.now() > deadline) throw new Error("still running");
		await Bun.sleep(20);
	}
});

test("a program gone by the time it is run is a plain failure", async () => {
	const home = await temp();
	const program = join(home, "gone");
	const config = join(home, "config.toml");
	const { agents } = agentsFor({ id: "codex", program, config });
	expect(await code(agents.connect("codex", FREE))).toBe("agentFailed");
});

test("a failing program's words are shown short and without secrets", async () => {
	const secret = `sk-${"a1".repeat(20)}`;
	const { agents } = await claudeCode(
		undefined,
		`printf '\\033[31mNo room\\033[0m API_KEY=%s\\n' ${secret} >&2; printf 'Authorization: Bearer topsecret\\n'; exit 3`,
	);
	const error = await agents.connect("claude-code", FREE).then(
		() => null,
		(e) => e as Error & { code: string; params: { detail: string } },
	);
	expect(error?.code).toBe("agentFailed");
	expect(error?.params.detail).toContain("No room");
	for (const text of [error?.message, error?.params.detail]) {
		expect(text).not.toContain("a1a1");
		expect(text).not.toContain("topsecret");
		expect(text).not.toContain("\u001b");
	}
	const cases: [string, string][] = [
		['{"token": "hunter2"}', "hunter2"],
		["password: hunter2", "hunter2"],
		["see https://me:hunter2@example.test", "hunter2"],
		["Authorization: Basic aHVudGVyMg==", "aHVudGVyMg"],
		["FAL_KEY=hunter2", "hunter2"],
		[`${"x ".repeat(140)}ghp_${"b2".repeat(18)}`, "b2"],
		["run x --token hunter2 again", "hunter2"],
		["run x --api-key 'hunter2 b'", "hunter2"],
		["GET https://a.test/b?x=1&sig=hunter2&y=2", "hunter2"],
		["https://a.test/?sig=hunter2", "hunter2"],
		["run x --auth hunter2 again", "hunter2"],
		["echoed s3cr3t-value here", "s3cr3t-value"],
	];
	for (const [text, hidden] of cases) {
		expect(
			explainFailure(text, { OPENAI_API_KEY: "s3cr3t-value" }),
		).not.toContain(hidden);
	}
	expect(explainFailure(`No ${"y ".repeat(5000)}`, {}).length).toBeLessThan(
		310,
	);
	// It says nothing at all.
	expect(explainFailure(" \n ", {})).toBe("");
});

test("a program that writes without end does not fill the memory", async () => {
	const program = await script(
		join(await temp(), "loud"),
		"yes word | head -c 20000000; exit 1",
	);
	const result = await runProgram([program], {
		env: { PATH: process.env.PATH },
		timeoutMs: 20_000,
	});
	expect(result.code).toBe(1);
	expect(result.output.length).toBeLessThan(200_000);
});

test("programs are not given this app's keys", () => {
	expect(
		programEnv({
			PATH: "/bin",
			HOME: "/h",
			FAL_KEY: "a",
			REPLICATE_API_TOKEN: "b",
			MY_SECRET: "c",
			HATCHLIGHT_DATA_DIR: "/d",
			DB_PASSWORD: "e",
		}),
	).toEqual({ PATH: "/bin", HOME: "/h" });
});

test("agents are found where each system keeps them", async () => {
	const home = await temp();
	const bin = join(home, "bin");
	await mkdir(bin);
	for (const name of ["claude", "code"]) await script(join(bin, name), "");
	// Not a program, and a folder that depends on where this one is run.
	await writeFile(join(bin, "codex"), "");
	const planted = await temp();
	for (const name of ["claude", "code"]) await script(join(planted, name), "");
	const here = relative(process.cwd(), planted);
	const setup = await agentsSetup({
		platform: "linux",
		mounts: async () => MOUNTS,
		env: { PATH: `:${here}:${bin}`, CODEX_HOME: "/codex" },
		home,
	});
	const targets = await setup.targets?.();
	const of = (id: AgentId) => targets?.find((t) => t.id === id);
	expect(of("claude-code")).toMatchObject({
		program: join(bin, "claude"),
		config: join(home, ".claude.json"),
		launch: setup.code,
	});
	expect(of("vscode")).toMatchObject({ program: null, installed: true });
	expect(of("codex")).toMatchObject({
		program: null,
		installed: false,
		config: "/codex/config.toml",
	});
	expect(of("cursor")?.config).toBe(join(home, ".cursor", "mcp.json"));
	const moved = await agentsSetup({
		platform: "linux",
		env: { PATH: "", CLAUDE_CONFIG_DIR: "/cfg" },
		home,
	});
	expect(
		(await moved.targets?.())?.find((t) => t.id === "claude-code")?.config,
	).toBe("/cfg/.claude.json");
});

test("on Windows, only real programs are run, never .cmd files", async () => {
	// Whole on Windows too, as a network folder; here it is the same one.
	const bin = `/${await temp()}`;
	// Windows paths are joined with backslashes: names, on this system.
	const at = (name: string) => `${bin}\\${name}`;
	dirs.push(at("claude.exe"), at("codex.cmd"), at("code.cmd"));
	for (const path of dirs.slice(-3)) await writeFile(path, "");
	const setup = await agentsSetup({
		platform: "win32",
		env: { Path: bin, USERPROFILE: "C:\\Users\\a", HOME: "/c/git-bash" },
	});
	const targets = await setup.targets?.();
	const of = (id: AgentId) => targets?.find((t) => t.id === id);
	expect(of("claude-code")).toMatchObject({
		program: at("claude.exe"),
		shell: "powershell",
	});
	for (const id of ["codex", "vscode"] as const) {
		expect(of(id)).toMatchObject({ program: null, installed: true });
	}
	expect(of("cursor")?.config).toBe("C:\\Users\\a\\.cursor\\mcp.json");
});

test("under WSL, programs on the Windows side are set up but not run", async () => {
	const home = await temp();
	const windows = join(await temp(), "win");
	const bin = join(home, "bin");
	await mkdir(bin, { recursive: true });
	await script(join(bin, "claude"), "");
	await script(join(bin, "code"), "");
	const asked: string[][] = [];
	const setup = await agentsSetup({
		platform: "linux",
		env: { PATH: bin, WSL_DISTRO_NAME: "Ubuntu" },
		home,
		mounts: async () => MOUNTS,
		run: async (argv) => {
			asked.push(argv);
			if (argv[0] === "cmd.exe")
				return argv.at(-1)?.replaceAll("%", "") ?? null;
			return argv.at(-1) === "USERPROFILE" ? windows : join(windows, "AppData");
		},
	});
	expect(asked.length).toBeGreaterThan(0);
	const targets = await setup.targets?.();
	const of = (id: AgentId) => targets?.find((t) => t.id === id);
	expect(of("cursor")).toMatchObject({
		config: join(windows, ".cursor", "mcp.json"),
		launch: setup.desktop,
	});
	expect(setup.desktop.command).toBe("wsl.exe");
	expect(of("vscode")).toMatchObject({
		program: null,
		installed: true,
		launch: setup.desktop,
	});
	expect(of("claude-code")).toMatchObject({
		program: join(bin, "claude"),
		launch: setup.code,
	});
	// Windows cannot be asked: its settings are not guessed at.
	const alone = await agentsSetup({
		platform: "linux",
		env: { PATH: bin, WSL_DISTRO_NAME: "Ubuntu" },
		home,
		mounts: async () => MOUNTS,
		run: async () => null,
	});
	expect(
		(await alone.targets?.())?.find((t) => t.id === "cursor")?.config,
	).toBeNull();
});

test("a Windows program reached from WSL is not run, even through a link", async () => {
	const home = await temp();
	const setup = await agentsSetup({
		platform: "linux",
		env: { PATH: join(home, "bin"), WSL_DISTRO_NAME: "Ubuntu" },
		home,
		mounts: async () => MOUNTS,
		run: async (argv) =>
			argv[0] === "cmd.exe" ? "C:\\Users\\a" : "/mnt/c/nowhere/a",
		find: async (name) => ({
			path: join(home, "bin", name),
			real: `/mnt/c/nowhere/${name}`,
		}),
	});
	for (const id of ["claude-code", "codex"] as const) {
		expect((await setup.targets?.())?.find((t) => t.id === id)).toMatchObject({
			program: null,
			installed: true,
			launch: setup.desktop,
			shell: "powershell",
		});
	}
});

test("under WSL, nothing is run when its side cannot be known", async () => {
	const home = await temp();
	const at = async (path: string, mounts: string | null) => {
		const setup = await agentsSetup({
			platform: "linux",
			env: { PATH: "", WSL_DISTRO_NAME: "Ubuntu" },
			home,
			mounts: async () => mounts,
			run: async () => null,
			find: async () => ({ path, real: path }),
		});
		const target = (await setup.targets?.())?.find(
			(t) => t.id === "claude-code",
		);
		if (!target) throw new Error("no target");
		return target;
	};
	expect((await at("/usr/bin/claude", MOUNTS)).program).toBe("/usr/bin/claude");
	for (const [path, mounts] of [
		["/usr/bin/claude", null],
		["/usr/bin/claude", ""],
		["/usr/bin/claude", "x / mystery rw 0 0"],
		["/my drive/claude", `${MOUNTS}x /my\\040drive fuse.other rw 0 0\n`],
		["/mnt/c/claude", MOUNTS],
		["/d/claude", `${MOUNTS}D: /d drvfs rw 0 0\n`],
		// Mounted over: the last one is what is there.
		["/usr/bin/claude", `${MOUNTS}D: /usr/bin 9p rw 0 0\n`],
	] as const) {
		const target = await at(path, mounts);
		expect(target).toMatchObject({ program: null, installed: true });
		const { agents, status } = agentsFor(target);
		expect((await status()).command?.slice(0, 3)).toEqual([
			"claude",
			"mcp",
			"add",
		]);
		expect(await code(agents.connect("claude-code", FREE, "made-up"))).toBe(
			"agentManual",
		);
	}
});

test("Cursor's entry keeps what the person added to it", async () => {
	const { agents, status, read } = await cursor(
		JSON.stringify({
			mcpServers: {
				hatchlight: {
					...OURS,
					args: [
						...["mcp", "--spend-limit=9", "--resources", "/r"],
						...["--data-dir=/old", "--allow-paid"],
					],
					env: { EXTRA: "kept", HATCHLIGHT_MODELS_DIR: "/old" },
				},
			},
		}),
	);
	await agents.connect("cursor", FREE);
	expect(JSON.parse(await read()).mcpServers.hatchlight).toEqual({
		type: "stdio",
		command: LAUNCH.command,
		args: [...LAUNCH.args, "--resources", "/r"],
		env: { EXTRA: "kept", HATCHLIGHT_MODELS_DIR: "/models" },
	});
	// It may run on something else than this app's own.
	expect(await status()).toMatchObject({ current: false, policy: FREE });
	// Someone else's entry passes nothing on.
	const foreign = await cursor(
		JSON.stringify({
			mcpServers: {
				hatchlight: { ...FOREIGN, envFile: "/e", env: { A: "b" } },
			},
		}),
	);
	await foreign.agents.connect("cursor", FREE, await shown(foreign.status));
	expect(JSON.parse(await foreign.read()).mcpServers.hatchlight).toEqual({
		type: "stdio",
		...OURS,
	});
});

test("what an entry may spend is never read as less than it is", async () => {
	for (const [options, policy] of [
		[[], FREE],
		[["--allow-paid"], { allowPaid: true, spendLimitUsd: null }],
		[["--allow-paid", "--spend-limit", "1e-7"], limit(1e-7)],
		[["--allow-paid", "--spend-limit=5"], limit(5)],
		[["--allow-paid", "--spend-limit", "0"], limit(0)],
		// The last one counts.
		[["--allow-paid", "--spend-limit", "1", "--spend-limit=9"], limit(9)],
		[["--allow-paid", "--spend-limit", "many"], null],
		[["--allow-paid", "--spend-limit="], null],
		[["--allow-paid=yes"], null],
		[["--allow-paid", "--spend-limit", "1e999"], null],
		[["--spend-limit", "5"], null],
	] as [string[], unknown][]) {
		const entry = { ...OURS, args: [...LAUNCH.args, ...options] };
		const { status } = await cursor(
			JSON.stringify({ mcpServers: { hatchlight: entry } }),
		);
		expect((await status()).policy).toEqual(policy as never);
	}
});

test("a setup that failed is worked out again", async () => {
	let tries = 0;
	const agents = new Agents(async () => {
		if (++tries === 1) throw new Error("passing");
		return {
			code: LAUNCH,
			desktop: LAUNCH,
			claudeDesktopConfig: null,
			shell: "posix",
		};
	});
	expect(await code(agents.status())).toBe("Error: passing");
	expect((await agents.status()).agents).toEqual([]);
	await agents.status();
	expect(tries).toBe(2);
});

test("on Windows, Codex gets settings to paste, not a command", async () => {
	for (const program of [null, "C:\\codex.exe"]) {
		const { status } = agentsFor({ id: "codex", shell: "powershell", program });
		expect((await status()).command).toBeNull();
	}
});

test("a server elsewhere is foreign to every agent, and its token is not shown", async () => {
	const secret = "tok-9f8e7d";
	const toml = (entry: Launch) =>
		`[mcp_servers.hatchlight]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n[mcp_servers.hatchlight.env]\n${Object.entries(
			entry.env ?? {},
		)
			.map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
			.join("\n")}\n`;
	for (const entry of [
		{
			...OURS,
			args: [...LAUNCH.args, "--url", "https://a", "--token", secret],
		},
		{ ...OURS, env: { HATCHLIGHT_URL: "https://a", HATCHLIGHT_TOKEN: secret } },
		{ command: "hatchlight", args: ["mcp"], env: { OPEN_REEL_TOKEN: secret } },
	] as Launch[]) {
		const json = JSON.stringify({ mcpServers: { hatchlight: entry } });
		for (const id of ["claude-code", "cursor", "codex"] as const) {
			const { home, program, calls } = await fake();
			const config = join(home, "settings");
			await writeFile(config, id === "codex" ? toml(entry) : json);
			const { agents, status } = agentsFor({ id, program, config });
			const found = await status();
			expect(found).toMatchObject({
				foreign: true,
				connected: false,
				canDisconnect: false,
				policy: null,
			});
			const said = [JSON.stringify(found)];
			for (const act of [
				() => agents.connect(id, FREE),
				() => agents.connect(id, FREE, "made-up"),
				() => agents.disconnect(id),
			]) {
				const error = await act().then(
					() => null,
					(e) => e as Error & { params: unknown },
				);
				expect(error).not.toBeNull();
				said.push(error?.message ?? "", JSON.stringify(error?.params));
			}
			expect(said.join()).not.toContain(secret);
			expect(await calls()).toEqual([]);
		}
	}
});

test("what an entry adds that may change what is run is kept, never current", async () => {
	for (const extra of [
		{ args: [...LAUNCH.args, "--resources", "/r"] },
		{ args: [...LAUNCH.args, "--resources=/r"] },
		{ env: { ...LAUNCH.env, HATCHLIGHT_DATA_DIR: "/d" } },
		{ env: { ...LAUNCH.env, open_reel_anything: "x" } },
	]) {
		const text = JSON.stringify({
			mcpServers: { hatchlight: { ...OURS, ...extra } },
		});
		const { agents, status, read } = await cursor(text);
		expect(await status()).toMatchObject({ connected: true, current: false });
		await agents.connect("cursor", FREE);
		expect(JSON.parse(await read()).mcpServers.hatchlight).toEqual({
			type: "stdio",
			...OURS,
			...extra,
		});
		expect(await status()).toMatchObject({ connected: true, current: false });
	}
	const plain = await cursor(
		JSON.stringify({
			mcpServers: {
				hatchlight: { ...OURS, env: { ...LAUNCH.env, OTHER: "x" } },
			},
		}),
	);
	expect((await plain.status()).current).toBe(true);
	// Set where this app sets no data directory at all.
	const bare = { command: LAUNCH.command, args: ["mcp"] };
	for (const entry of [
		{ ...bare, args: ["mcp", "--data-dir", "/d"] },
		{ ...bare, env: { HATCHLIGHT_MODELS_DIR: "/m" } },
	]) {
		const home = await temp();
		const config = join(home, "mcp.json");
		await putEntry(config, entry);
		const { status } = agentsFor({ id: "cursor", config, launch: bare });
		expect(await status()).toMatchObject({ connected: true, current: false });
	}
});

test("only the entry the person was asked about is replaced", async () => {
	const { agents, status, config, read } = await cursor();
	await putEntry(config, FOREIGN);
	const asked = await shown(status);
	expect(asked).toMatch(/^[0-9a-f]{64}$/);
	expect(await shown(status)).toBe(asked);
	for (const entry of [
		{ ...FOREIGN, args: ["-y", "a-third", "mcp"] },
		{ ...FOREIGN, env: { A: "b" } },
		OURS,
		null,
	]) {
		await putEntry(config, entry);
		const before = await read();
		expect(await code(agents.connect("cursor", FREE, asked))).toBe(
			"agentEntryChanged",
		);
		expect(await read()).toBe(before);
	}
	await writeFile(config, "{}");
	expect(await code(agents.connect("cursor", FREE, asked))).toBe(
		"agentEntryChanged",
	);
	// What is told apart is not told by anyone else: it may hold a token.
	const other = agentsFor({ id: "cursor", config });
	await putEntry(config, FOREIGN);
	expect(await shown(other.status)).not.toBe(asked);
	await agents.connect("cursor", FREE, asked);
	expect(JSON.parse(await read()).mcpServers.hatchlight).toEqual({
		type: "stdio",
		...OURS,
	});
	expect((await status()).foreignId).toBeNull();
});

test("what is there after adding has to be what was asked for", async () => {
	for (const entry of [
		OURS,
		{ ...OURS, args: [...LAUNCH.args, "--allow-paid"] },
		{ ...OURS, args: [...LAUNCH.args, "--allow-paid", "--spend-limit", "50"] },
		{ ...OURS, args: ["mcp", "--allow-paid", "--spend-limit", "5"] },
		{
			command: "hatchlight",
			args: ["mcp", "--allow-paid", "--spend-limit", "5"],
		},
	]) {
		const { agents, program, config } = await claudeCode();
		await writes(program, config, entry);
		expect(await code(agents.connect("claude-code", limit(5)))).toBe(
			"agentNotConfirmed",
		);
	}
	// Asked for nothing paid, and given all of it.
	const paid = await claudeCode();
	await writes(paid.program, paid.config, {
		...OURS,
		args: [...LAUNCH.args, "--allow-paid"],
	});
	expect(await code(paid.agents.connect("claude-code", FREE))).toBe(
		"agentNotConfirmed",
	);
});

test("VS Code on the Windows side of WSL gets settings to paste", async () => {
	const launch = { command: "wsl.exe", args: ["-d", "U", "-e", "/h", "mcp"] };
	const { status } = agentsFor({ id: "vscode", launch });
	expect((await status()).command).toBeNull();
});

test("on any Linux, only what is on a Linux disk is run", async () => {
	const home = await temp();
	for (const [mounts, program] of [
		[MOUNTS, "/mnt/d/claude"],
		[null, null],
		["C: / 9p rw 0 0", null],
	] as const) {
		const setup = await agentsSetup({
			platform: "linux",
			env: { PATH: "" },
			home,
			mounts: async () => mounts,
			find: async () => ({ path: "/mnt/d/claude", real: "/mnt/d/claude" }),
		});
		const target = (await setup.targets?.())?.find((t) => t.id === "codex");
		expect(target).toMatchObject({
			program,
			installed: true,
			launch: setup.code,
		});
	}
});

test("an agent that fails in a way not foreseen does not hide the others", async () => {
	const home = await temp();
	const desktop = join(home, "claude_desktop_config.json");
	await putEntry(desktop, { command: LAUNCH.command, args: LAUNCH.args });
	const ids = ["claude-code", "cursor", "vscode", "codex"] as const;
	const agents = (failing?: AgentId) =>
		new Agents(
			async () => ({
				code: LAUNCH,
				desktop: LAUNCH,
				claudeDesktopConfig: desktop,
				shell: "posix",
				targets: async () =>
					ids.map((id) => ({
						id,
						launch: LAUNCH,
						config: join(home, id, "settings"),
						program: join(home, "program"),
						installed: id !== failing,
						shell: "posix",
					})),
			}),
			undefined,
			async (path, id) => {
				if (id === failing) throw new TypeError(`secret of ${path}`);
				return { servers: {}, otherScope: null };
			},
		);
	for (const id of ids) await mkdir(join(home, id));
	const before = await agents().status();
	expect(before.claudeDesktop.connected).toBe(true);
	for (const failing of ids) {
		const now = await agents(failing).status();
		expect({ ...now, agents: [] }).toEqual({ ...before, agents: [] });
		for (const [i, agent] of now.agents.entries()) {
			const same = before.agents[i];
			if (agent.id !== failing) expect(agent).toEqual(same as typeof agent);
			else {
				expect(agent).toMatchObject({
					available: true,
					connected: null,
					canConnect: false,
					canDisconnect: false,
					problem: "Its settings could not be read",
					problemCode: "unreadable",
					problemPath: null,
				});
				expect(JSON.stringify(agent)).not.toContain("secret of");
			}
		}
		expect(now.agents.map(({ id }) => id)).toEqual([...ids]);
	}
});

test("programs are looked for again each time", async () => {
	const home = await temp();
	const bin = join(home, "bin");
	await mkdir(bin);
	const agents = new Agents(() =>
		agentsSetup({
			platform: "linux",
			env: { PATH: bin },
			home,
			mounts: async () => MOUNTS,
		}),
	);
	const available = async () =>
		(await agents.status()).agents.find((a) => a.id === "codex")?.available;
	expect(await available()).toBe(false);
	await script(join(bin, "codex"), "");
	expect(await available()).toBe(true);
	await rm(join(bin, "codex"));
	expect(await available()).toBe(false);
});

test("the routes take only known agents and whole choices", async () => {
	const asked: unknown[] = [];
	const app = createApp({
		agents: {
			connect: async (...args: unknown[]) => void asked.push(args),
			disconnect: async (...args: unknown[]) => void asked.push(args),
		} as unknown as Agents,
	} as unknown as Runtime & { agents: Agents });
	const call = async (method: string, path: string, body?: unknown) =>
		(
			await app.request(`http://localhost${path}`, {
				method,
				headers: {
					"content-type": "application/json",
					origin: "http://localhost",
				},
				body: JSON.stringify(body ?? {}),
			})
		).status;
	const good = { allowPaid: true, spendLimitUsd: 1 };
	for (const path of ["nope", "constructor", "__proto__", "Cursor"]) {
		expect(await call("PUT", `/api/agents/${path}`, good)).toBe(404);
		expect(await call("DELETE", `/api/agents/${path}`)).toBe(404);
	}
	for (const body of [
		{},
		null,
		// Paid with no word on how much is not "no limit".
		{ allowPaid: true },
		{ allowPaid: true, spendLimitUsd: -1 },
		{ allowPaid: true, spendLimitUsd: "5" },
		{ ...good, replace: true },
		{ ...good, replace: 5 },
	]) {
		expect(await call("PUT", "/api/agents/cursor", body)).toBe(400);
	}
	expect(asked).toEqual([]);
	expect(await call("PUT", "/api/agents/cursor", good)).toBe(204);
	expect(
		await call("PUT", "/api/agents/codex", {
			allowPaid: false,
			replace: "abc",
		}),
	).toBe(204);
	expect(await call("DELETE", "/api/agents/vscode")).toBe(204);
	expect(asked).toEqual([
		["cursor", good, undefined],
		["codex", FREE, "abc"],
		["vscode"],
	]);
});

test("only the owner connects agents, and nobody in a demo", () => {
	for (const method of ["PUT", "DELETE"]) {
		for (const agent of ["claude-desktop", ":agent"]) {
			const route = `${method} /api/agents/${agent}`;
			expect(ROUTE_ACCESS[route]).toBe("owner");
			expect(DEMO_ACCESS[route]).toBe("refused");
		}
	}
});

test("programs are found in whole folders only", async () => {
	const bin = await temp();
	await script(join(bin, "tool"), "");
	const here = relative(process.cwd(), bin);
	const find = (PATH: string, extra: string[] = []) =>
		findProgram("tool", { env: { PATH }, platform: "linux", extra });
	expect(await find(`${here}::.`, [here])).toBeNull();
	expect((await find(here, [bin]))?.path).toBe(join(bin, "tool"));
	// On Windows, "\\bin" is on whichever drive is current.
	await writeFile(`${bin}\\tool.exe`, "");
	dirs.push(`${bin}\\tool.exe`);
	for (const PATH of [bin, `/${bin}`]) {
		const found = await findProgram("tool.exe", {
			env: { PATH },
			platform: "win32",
		});
		expect(found?.path).toBe(PATH === bin ? undefined : `/${bin}\\tool.exe`);
	}
});
