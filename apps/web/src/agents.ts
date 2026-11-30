import { commandLine, shellWord } from "@hatchlight/core/agents";
import type { AgentPolicy } from "./api";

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
