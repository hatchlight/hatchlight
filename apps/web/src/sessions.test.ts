import { describe, expect, test } from "bun:test";
import type { Session } from "@hatchlight/core/types";
import { sessionHeaderTitle, sessionsListState } from "./sessions";

const sessions: Session[] = [
	{ id: "a", userId: "u", title: "First", createdAt: 1, updatedAt: 1 },
	{ id: "b", userId: "u", title: "Second", createdAt: 2, updatedAt: 2 },
];

const t = (key: "nav.newSession" | "nav.session") =>
	key === "nav.newSession" ? "New session" : "Session";

describe("sessionsListState", () => {
	test("loading while the request is in flight", () => {
		const state = sessionsListState({ isPending: true, isError: false });
		expect(state).toBe("loading");
	});

	test("error when the request fails with nothing to show", () => {
		const state = sessionsListState({ isPending: false, isError: true });
		expect(state).toBe("error");
	});

	test("error when the request fails and the list is empty", () => {
		const state = sessionsListState({
			isPending: false,
			isError: true,
			data: [],
		});
		expect(state).toBe("error");
	});

	test("empty when the request succeeds with no sessions", () => {
		const state = sessionsListState({
			isPending: false,
			isError: false,
			data: [],
		});
		expect(state).toBe("empty");
	});

	test("list when sessions arrive", () => {
		const state = sessionsListState({
			isPending: false,
			isError: false,
			data: sessions,
		});
		expect(state).toBe("list");
	});

	test("a loaded list stays while a later refresh fails", () => {
		const state = sessionsListState({
			isPending: false,
			isError: true,
			data: sessions,
		});
		expect(state).toBe("list");
	});
});

describe("sessionHeaderTitle", () => {
	test("a new session when no session is open", () => {
		const title = sessionHeaderTitle(undefined, sessions, t);
		expect(title).toBe("New session");
	});

	test("the session's title once it has loaded", () => {
		const title = sessionHeaderTitle("b", sessions, t);
		expect(title).toBe("Second");
	});

	test("the generic label while the title is still loading", () => {
		const title = sessionHeaderTitle("b", undefined, t);
		expect(title).toBe("Session");
	});

	test("the generic label when the open session is not in the list", () => {
		const title = sessionHeaderTitle("missing", sessions, t);
		expect(title).toBe("Session");
	});
});
