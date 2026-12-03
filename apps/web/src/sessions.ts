import type { Session } from "@hatchlight/core/types";

/** What the sidebar's session list shows for a sessions query result. */
export type SessionsListState = "loading" | "error" | "empty" | "list";

/**
 * Which state the sidebar's session list is in. While the request is in
 * flight there is nothing to show yet; a failed request shows the error
 * only when there is no list to fall back to, so a list that loaded before
 * keeps showing while a later refresh fails.
 */
export function sessionsListState(query: {
	isPending: boolean;
	isError: boolean;
	data?: Session[];
}): SessionsListState {
	if (query.isPending) return "loading";
	if (query.isError && !query.data?.length) return "error";
	if (!query.data || query.data.length === 0) return "empty";
	return "list";
}

/**
 * The title the session header shows. A session opened from a link keeps
 * the generic label until its title arrives, so it is never briefly called
 * a new session; the new-session title appears only when no session is open.
 */
export function sessionHeaderTitle(
	sessionId: string | undefined,
	data: Session[] | undefined,
	t: (key: "nav.newSession" | "nav.session") => string,
): string {
	if (!sessionId) return t("nav.newSession");
	return data?.find((s) => s.id === sessionId)?.title ?? t("nav.session");
}
