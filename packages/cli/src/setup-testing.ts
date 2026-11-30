import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Gpu } from "@hatchlight/core";
import { Agents, type AgentTarget, type Launch } from "@hatchlight/server";
import { cleanups } from "./testing";

export const GPU: Gpu = {
	vendor: "nvidia",
	name: "Test GPU",
	memoryBytes: 12e9,
};

/** Every agent, with settings in a temporary folder and programs never run. */
export async function fakeAgents() {
	const home = await mkdtemp(join(tmpdir(), "hatchlight-agents-"));
	cleanups.push(() => rm(home, { recursive: true }));
	const launch: Launch = { command: "/opt/hatchlight", args: ["mcp"] };
	const paths = {
		desktop: join(home, "Claude", "claude_desktop_config.json"),
		claude: join(home, ".claude.json"),
		cursor: join(home, "cursor", "mcp.json"),
		codex: join(home, "codex", "config.toml"),
	};
	for (const name of ["Claude", "cursor", "codex"])
		await mkdir(join(home, name));
	await writeFile(paths.claude, "{}");
	const target = (
		id: AgentTarget["id"],
		config: string | null,
		program: string | null,
	): AgentTarget => ({
		id,
		launch,
		config,
		program,
		installed: true,
		shell: "posix",
	});
	const runs: string[][] = [];
	const fake = {
		home,
		paths,
		runs,
		/** The programs answer with an error. */
		failing: false,
		agents: new Agents(
			async () => ({
				code: launch,
				desktop: launch,
				claudeDesktopConfig: paths.desktop,
				shell: "posix",
				targets: async () => [
					target("claude-code", paths.claude, "/fake/claude"),
					target("cursor", paths.cursor, null),
					target("vscode", null, null),
					target("codex", paths.codex, "/fake/codex"),
				],
			}),
			// What the programs would do, without any program.
			async (argv) => {
				runs.push(argv);
				if (fake.failing) return { code: 1, timedOut: false, output: "no" };
				const [command, ...args] = argv.slice(argv.indexOf("--") + 1);
				await (argv[0] === "/fake/claude"
					? writeFile(
							paths.claude,
							JSON.stringify({ mcpServers: { hatchlight: { command, args } } }),
						)
					: writeFile(paths.codex, toml({ command, args })));
				return { code: 0, timedOut: false, output: "" };
			},
		),
		/** What each agent's settings are now; null when there are none. */
		files: async () =>
			Object.fromEntries(
				await Promise.all(
					Object.entries(paths).map(async ([name, path]) => [
						name,
						await readFile(path, "utf8").catch(() => null),
					]),
				),
			) as Record<keyof typeof paths, string | null>,
		/** Puts the same entry in every agent's settings. */
		put: async (entry: unknown) => {
			const text = JSON.stringify({ mcpServers: { hatchlight: entry } });
			for (const path of [paths.desktop, paths.claude, paths.cursor]) {
				await writeFile(path, text);
			}
			await writeFile(paths.codex, toml(entry));
		},
		putText: async (text: string) => {
			for (const path of Object.values(paths)) await writeFile(path, text);
		},
	};
	return fake;
}

const toml = (entry: unknown) =>
	entry && typeof entry === "object"
		? `[mcp_servers.hatchlight]\n${Object.entries(entry)
				.map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
				.join("\n")}\n`
		: `[mcp_servers]\nhatchlight = ${JSON.stringify(entry)}\n`;
