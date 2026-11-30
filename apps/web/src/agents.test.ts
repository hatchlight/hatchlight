import { expect, test } from "bun:test";
import { byHand, shellWord } from "@hatchlight/core/agents";
import { policyChoice, snippets } from "./agents";
import type { AgentStatus } from "./api";

const FREE = { allowPaid: false, spendLimitUsd: null };
const UNTOUCHED = { allowPaid: null, limit: null, unlimited: null };

test("paid models are off unless the agent's own settings allow them", () => {
	expect(policyChoice(null, UNTOUCHED).policy).toEqual(FREE);
	expect(policyChoice(FREE, UNTOUCHED).policy).toEqual(FREE);
	const limited = { allowPaid: true, spendLimitUsd: 2 };
	expect(policyChoice(limited, UNTOUCHED).policy).toEqual(limited);
	const unlimited = { allowPaid: true, spendLimitUsd: null };
	expect(policyChoice(unlimited, UNTOUCHED).policy).toEqual(unlimited);
	// Turned on here, with no word on how much: a limit, never none.
	expect(policyChoice(null, { ...UNTOUCHED, allowPaid: true }).policy).toEqual({
		allowPaid: true,
		spendLimitUsd: 5,
	});
	expect(policyChoice(FREE, { ...UNTOUCHED, allowPaid: true }).policy).toEqual({
		allowPaid: true,
		spendLimitUsd: 5,
	});
	for (const limit of ["", " ", "x", "-1", "Infinity"]) {
		expect(policyChoice(limited, { ...UNTOUCHED, limit }).policy).toBeNull();
	}
	expect(
		policyChoice(limited, { ...UNTOUCHED, allowPaid: false }).policy,
	).toEqual(FREE);
});

test("PowerShell reads each word as it is", () => {
	for (const quote of ["'", "\u2018", "\u2019", "\u201a", "\u201b"]) {
		expect(shellWord(`C:\\a${quote};calc`, "powershell")).toBe(
			`'C:\\a${quote}${quote};calc'`,
		);
	}
	// A list, a splatted variable, the token that stops parsing, and the one
	// PowerShell takes for itself when it starts a script.
	for (const word of ["a,b", "@args", "--%", "--", "%x%", "", "a b", "$x"]) {
		expect(shellWord(word, "powershell")).toBe(`'${word}'`);
	}
	expect(shellWord("--scope", "powershell")).toBe("--scope");
	expect(shellWord("a'b$(x)", "posix")).toBe("'a'\\''b$(x)'");
	expect(shellWord("=ls", "posix")).toBe("'=ls'");
});

const agent = (change: Partial<AgentStatus>): AgentStatus => ({
	id: "codex",
	name: "Codex",
	available: true,
	connected: false,
	present: false,
	current: false,
	foreign: false,
	foreignId: null,
	policy: null,
	problem: null,
	problemCode: null,
	problemPath: null,
	canConnect: false,
	canDisconnect: false,
	config: null,
	launch: {
		command: 'C:\\it\u2019s "here"\\hatchlight.exe',
		args: ["mcp", "--data-dir", "D:\\a,b\u007f"],
		env: { HATCHLIGHT_MODELS_DIR: "D:\\m" },
	},
	command: null,
	removeCommand: null,
	shell: "powershell",
	...change,
});

test("Codex's settings to paste say the same as its command", () => {
	const given = agent({});
	const read = Bun.TOML.parse(
		byHand(given, { allowPaid: true, spendLimitUsd: 5 }),
	);
	expect(read).toEqual({
		mcp_servers: {
			hatchlight: {
				command: given.launch.command,
				args: [...given.launch.args, "--allow-paid", "--spend-limit", "5"],
				env: given.launch.env ?? {},
			},
		},
	});
});

test("an agent's own command has its policy at the end", () => {
	expect(
		byHand(agent({ shell: "posix", command: ["codex", "mcp", "add"] }), {
			allowPaid: true,
			spendLimitUsd: null,
		}),
	).toBe("codex mcp add --allow-paid");
});

test("a server's address is quoted where a shell reads it", () => {
	const lines = snippets("http://[::1]:4096", "tok", true);
	for (const line of [lines.claudeCode, lines.claudeCodeHidden]) {
		expect(line).toContain("'http://[::1]:4096/mcp'");
	}
	expect(lines.stdio).toBe(
		"HATCHLIGHT_TOKEN=tok hatchlight mcp --allow-paid --url 'http://[::1]:4096'",
	);
	expect(
		JSON.parse(lines.claudeDesktop).mcpServers.hatchlight.args.at(-1),
	).toBe("http://[::1]:4096");
});
