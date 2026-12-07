/**
 * What every catalogue's requests share: one at a time, below its rate, stopping when it
 * refuses, and counting what each request costs. No Obsidian here: the plugin hands over `requestUrl`.
 */

export interface HttpAnswer {
	status: number;
	text: string;
	json: unknown;
	headers?: Record<string, string>;
}

/** One HTTP request, as Obsidian's `requestUrl` does it. */
export type Fetcher = (request: { url: string; headers?: Record<string, string>; throw: false; method?: 'POST'; body?: string; contentType?: string }) => Promise<HttpAnswer>;

/** A catalogue refuses requests for now: its daily budget is used up, or it is overloaded. */
export class CatalogueLimitError extends Error {
	constructor(readonly catalogue: string, readonly until: number, hint = '') {
		super(`${catalogue} refuses requests until ${new Date(until).toLocaleTimeString()}.${hint ? ` ${hint}` : ''}`);
		this.name = 'CatalogueLimitError';
	}
}

/** The network cannot be reached: nothing else is asked, and what was received stays. */
export class CatalogueOfflineError extends Error {
	constructor(readonly catalogue: string) {
		super(`${catalogue} could not be reached.`);
		this.name = 'CatalogueOfflineError';
	}
}

/** A catalogue answered with an error, after being asked again if it was its own (5xx): what came before stays. */
export class CatalogueAnswerError extends Error {
	constructor(readonly catalogue: string, readonly status: number, body = '') {
		const said = body.replace(/\s+/g, ' ').trim().slice(0, 160);
		super(`${catalogue} answered with an error (${status})${said ? `: "${said}"` : ''}.`);
		this.name = 'CatalogueAnswerError';
	}
}

/** A server's own error is often brief: asked again after these delays, then given up. */
const SERVER_RETRY_MS = [2000, 8000];

export const readHeader = (answer: HttpAnswer, name: string): string | undefined => {
	const headers = answer.headers ?? {};
	return headers[name] ?? headers[Object.keys(headers).find((k) => k.toLowerCase() === name) ?? ''];
};

/** How long `Retry-After` says to wait, in ms: seconds, or a date. */
export function retryAfterMs(value: string | undefined, now: number): number | null {
	if (!value) return null;
	const seconds = Number(value);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const date = Date.parse(value);
	return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** The first moment of the next UTC day: when daily budgets come back. */
export function nextUtcDay(now: number): number {
	const midnight = new Date(now);
	midnight.setUTCHours(24, 0, 0, 0);
	return midnight.getTime();
}

const DEFAULT_WAIT_MS = 60_000;

export interface ThrottleOptions {
	name: string;
	minIntervalMs: number;
	/** What to say when requests are refused. */
	hint?: string;
	/** Until when, for a refusal that gives no `Retry-After`. */
	refusedUntil?: (answer: HttpAnswer, now: number) => number | null;
	/** Told of each answer, for what it says of the budget or the rate. */
	onAnswer?: (answer: HttpAnswer) => void;
}

/** Requests one after the other, spaced, and none while the catalogue refuses them. */
export class ThrottledRequests {
	private last = 0;
	private queue: Promise<unknown> = Promise.resolve();
	private limitedUntil = 0;
	/** Called once each time the catalogue starts refusing requests. */
	onLimit: ((error: CatalogueLimitError) => void) | null = null;

	constructor(
		private readonly fetcher: Fetcher,
		private readonly options: ThrottleOptions,
		private readonly now: () => number = () => Date.now(),
		private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
		public minIntervalMs = options.minIntervalMs,
	) {}

	get isLimited(): boolean {
		return this.now() < this.limitedUntil;
	}

	get until(): number {
		return this.limitedUntil;
	}

	/** Stops asking until then, before being refused. */
	limitUntil(until: number): void {
		this.limitedUntil = Math.max(this.limitedUntil, until);
	}

	error(): CatalogueLimitError {
		return new CatalogueLimitError(this.options.name, this.limitedUntil, this.options.hint);
	}

	/** Resolves with the answer, for any status but a refusal; null when the status is 404. */
	get(url: string, headers?: Record<string, string>): Promise<HttpAnswer | null> {
		const run = async (): Promise<HttpAnswer | null> => {
			if (this.isLimited) throw this.error();
			let answer: HttpAnswer;
			for (let attempt = 0; ; attempt++) {
				const wait = this.last + this.minIntervalMs - this.now();
				if (wait > 0) await this.sleep(wait);
				this.last = this.now();
				try {
					answer = await this.fetcher({ url, headers, throw: false });
				} catch {
					throw new CatalogueOfflineError(this.options.name);
				}
				this.options.onAnswer?.(answer);
				const retry = SERVER_RETRY_MS[attempt];
				if (answer.status < 500 || retry === undefined) break;
				await this.sleep(retry);
			}
			if (answer.status === 404) return null;
			if (answer.status === 429) {
				const now = this.now();
				const after = retryAfterMs(readHeader(answer, 'retry-after'), now);
				this.limitedUntil = after !== null ? now + after : (this.options.refusedUntil?.(answer, now) ?? now + DEFAULT_WAIT_MS);
				const error = this.error();
				this.onLimit?.(error);
				throw error;
			}
			return answer;
		};
		const result = this.queue.then(run, run);
		this.queue = result.catch(() => undefined);
		return result;
	}
}

/** What was spent today on a catalogue's daily budget, as its answers say. */
export interface BudgetDay {
	/** "2026-11-12", in UTC: budgets are renewed at midnight UTC. */
	day: string;
	spentUsd: number;
	requests: number;
	/** What the catalogue says is left, when it says so. */
	remainingUsd: number | null;
	limitUsd: number | null;
	/** The catalogue refused for the rest of the day, or too little was left for another request. */
	usedUp?: boolean;
}

export const emptyDay = (day: string): BudgetDay => ({ day, spentUsd: 0, requests: 0, remainingUsd: null, limitUsd: null });

export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);
