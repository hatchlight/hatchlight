import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "./i18n";
import { ViewBoundary, ViewLoading } from "./ViewBoundary";

describe("ViewBoundary", () => {
	test("a view that throws or fails to load switches the boundary to its failure state", () => {
		const state = ViewBoundary.getDerivedStateFromError(new Error("chunk"));
		expect(state).toEqual({ failed: true });
	});

	test("once failed, the boundary renders its message and a retry control instead of the view", () => {
		const boundary = new ViewBoundary({
			children: createElement("p", null, "the view"),
		});
		boundary.state = { failed: true };
		const markup = renderToStaticMarkup(
			createElement(I18nProvider, null, boundary.render()),
		);
		expect(markup).toContain('role="alert"');
		expect(markup).toContain("This view could not be shown.");
		expect(markup).toContain("Try again");
		expect(markup).not.toContain("the view");
	});

	test("the App mounts the boundary around the lazy views, with the loading state as their fallback", () => {
		const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
		const open = app.indexOf("<ViewBoundary>");
		const suspense = app.indexOf("<Suspense fallback={<ViewLoading />}>");
		const close = app.indexOf("</ViewBoundary>");
		expect(open).toBeGreaterThan(-1);
		expect(suspense).toBeGreaterThan(open);
		expect(close).toBeGreaterThan(app.indexOf("</Suspense>", suspense));
	});
});

describe("ViewLoading", () => {
	test("shows a labelled status region while a view loads", () => {
		const markup = renderToStaticMarkup(
			createElement(I18nProvider, null, createElement(ViewLoading)),
		);
		expect(markup).toContain('role="status"');
		expect(markup).toContain("Loading…");
	});
});
