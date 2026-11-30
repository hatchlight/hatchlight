import type { AgentPolicy, AgentStatus } from "./api";

/** What a person changed in an agent's limits; null where they did not. */
export interface PolicyChange {
	allowPaid: boolean | null;
	limit: string | null;
	unlimited: boolean | null;
}

/**
 * An agent's limits as its fields show them: what the person changed, else
 * what that same agent may do now, else nothing paid.
 */
export function policyChoice(saved: AgentPolicy | null, change: PolicyChange) {
	const paid = change.allowPaid ?? saved?.allowPaid ?? false;
	// No limit only when chosen as such, never from an empty field.
	const noLimit =
		change.unlimited ??
		(saved?.allowPaid === true && saved.spendLimitUsd == null);
	const limitText = change.limit ?? String(saved?.spendLimitUsd ?? 5);
	const limitUsd = Number(limitText);
	const valid =
		!paid ||
		noLimit ||
		(limitText.trim() !== "" && Number.isFinite(limitUsd) && limitUsd >= 0);
	const policy: AgentPolicy | null = valid
		? { allowPaid: paid, spendLimitUsd: paid && !noLimit ? limitUsd : null }
		: null;
	return { paid, noLimit, limitText, limitUsd, policy };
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
export function byHand(agent: AgentStatus, policy: AgentPolicy): string {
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

/** What an agent's configuration takes, for this server and a new token. */
export function snippets(origin: string, token: string, paid: boolean) {
	// The token goes in the environment, where a process list does not show it.
	const local = ["mcp", ...(paid ? ["--allow-paid"] : []), "--url", origin];
	const url = shellWord(`${origin}/mcp`, "posix");
	return {
		// For every project, not only the one it is run in. Started with a
		// space, most shells keep it out of their history.
		claudeCode: ` claude mcp add --transport http --scope user hatchlight ${url} --header "Authorization: Bearer ${token}"`,
		// The token read without showing, and kept out of the command.
		claudeCodeHidden: `read -s HATCHLIGHT_TOKEN\nclaude mcp add --transport http --scope user hatchlight ${url} --header "Authorization: Bearer $HATCHLIGHT_TOKEN"`,
		// Claude Desktop's file takes commands only: the command line connects.
		claudeDesktop: JSON.stringify(
			{
				mcpServers: {
					hatchlight: {
						command: "hatchlight",
						args: local,
						env: { HATCHLIGHT_TOKEN: token },
					},
				},
			},
			null,
			2,
		),
		stdio: `HATCHLIGHT_TOKEN=${token} hatchlight ${commandLine(local, "posix")}`,
	};
}
