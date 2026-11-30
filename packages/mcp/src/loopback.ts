/** Hosts on this computer, which plain http does not expose. */
export const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/** Requests to this computer do not go through a proxy, which would read them. */
export function withoutProxy(origin: string): void {
	const { hostname } = new URL(origin);
	if (!LOOPBACK.test(hostname)) return;
	// `fetch` has no option for it, and reads the lowercase one first.
	const skipped = process.env.no_proxy || process.env.NO_PROXY || "";
	if (skipped === "*" || skipped.split(",").includes(hostname)) return;
	process.env.no_proxy = skipped ? `${skipped},${hostname}` : hostname;
}

/**
 * For requests a token goes with: the server proves who it is, whatever
 * NODE_TLS_REJECT_UNAUTHORIZED says, which a file of the folder may set.
 */
export const VERIFIED = { rejectUnauthorized: true };
