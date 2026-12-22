import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "./i18n";

/** Shown while a view's code is still loading the first time it is opened. */
export function ViewLoading() {
	const { t } = useI18n();
	return (
		<div
			role="status"
			aria-live="polite"
			className="flex min-h-0 flex-1 flex-col gap-3 p-6"
		>
			<p className="text-sm text-dim">{t("ui.loading")}</p>
			<Skeleton className="h-8 w-1/3" />
			<Skeleton className="h-40 w-full" />
			<Skeleton className="h-4 w-2/3" />
		</div>
	);
}

function ViewFailure() {
	const { t } = useI18n();
	return (
		<div
			role="alert"
			className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
		>
			<p className="text-sm text-soft">{t("ui.viewFailed")}</p>
			{/* A view that failed to load cannot be retried in place: the page is
			    loaded again, which fetches the view again. */}
			<Button variant="outline" onClick={() => window.location.reload()}>
				{t("ui.viewRetry")}
			</Button>
		</div>
	);
}

type Props = { children: ReactNode };
type State = { failed: boolean };

/**
 * Catches a view that throws while rendering, or whose code fails to load,
 * so the rest of the app (the sidebar, the header) keeps working.
 */
export class ViewBoundary extends Component<Props, State> {
	override state: State = { failed: false };

	static getDerivedStateFromError(_error: unknown): State {
		return { failed: true };
	}

	override componentDidCatch(error: unknown) {
		console.error("A view failed to render or load:", error);
	}

	override render() {
		return this.state.failed ? <ViewFailure /> : this.props.children;
	}
}
