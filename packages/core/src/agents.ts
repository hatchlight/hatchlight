/**
 * What a person gives an agent themselves, to run or paste: shown by the app
 * and by `hatchlight setup`.
 */

/** What an agent may spend. */
export interface AgentPolicy {
	allowPaid: boolean;
	spendLimitUsd: number | null;
}

/** What is known of an agent, to say how it is set up by hand. */
export interface AgentEntry {
	id: "claude-code" | "cursor" | "vscode" | "codex";
	launch: { command: string; args: string[]; env?: Record<string, string> };
	/** Its command, without a policy's options or VS Code's JSON. */
	command: string[] | null;
	shell: "posix" | "powershell";
}

/**
 * An argument as a shell reads it: quoted when it has to be. PowerShell
 * takes typographic quotes for quotes, and reads commas, a first @, `--%`
 * and a bare `--` its own way.
 */
export function shellWord(word: string, shell: "posix" | "powershell"): string {
	if (shell === "powershell") {
		return /^[\w+=:./-]+$/.test(word) && word !== "--"
			? word
			: `'${word.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
	}
	return /^[\w@%+:,./-][\w@%+=:,./-]*$/.test(word)
		? word
		: `'${word.replaceAll("'", "'\\''")}'`;
}

/** A command to copy, quoted for its shell. */
export const commandLine = (words: string[], shell: "posix" | "powershell") =>
	words.map((word) => shellWord(word, shell)).join(" ");

/** The options `hatchlight mcp` takes for a policy. */
export const policyArgs = (policy: AgentPolicy) =>
	policy.allowPaid
		? [
				"--allow-paid",
				...(policy.spendLimitUsd != null
					? ["--spend-limit", String(policy.spendLimitUsd)]
					: []),
			]
		: [];

/** Text as TOML writes it: as JSON does, with one more character escaped. */
const tomlText = (text: string) =>
	JSON.stringify(text).replaceAll("\u007f", "\\u007f");

/** What a person gives an agent themselves: a command, or its settings. */
export function byHand(agent: AgentEntry, policy: AgentPolicy): string {
	const entry = {
		command: agent.launch.command,
		args: [...agent.launch.args, ...policyArgs(policy)],
		...(agent.launch.env && { env: agent.launch.env }),
	};
	if (agent.command) {
		const last =
			agent.id === "vscode"
				? [JSON.stringify({ name: "hatchlight", ...entry })]
				: policyArgs(policy);
		return commandLine([...agent.command, ...last], agent.shell);
	}
	if (agent.id === "codex") {
		const env = Object.entries(entry.env ?? {});
		return [
			"[mcp_servers.hatchlight]",
			`command = ${tomlText(entry.command)}`,
			`args = [${entry.args.map(tomlText).join(", ")}]`,
			...(env.length > 0 ? ["", "[mcp_servers.hatchlight.env]"] : []),
			...env.map(([key, value]) => `${tomlText(key)} = ${tomlText(value)}`),
		].join("\n");
	}
	const servers = { hatchlight: { type: "stdio", ...entry } };
	return JSON.stringify(
		agent.id === "cursor" ? { mcpServers: servers } : { servers },
		null,
		2,
	);
}
