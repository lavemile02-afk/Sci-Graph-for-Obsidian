import { CatalogueAnswerError, CatalogueOfflineError, Fetcher, HttpAnswer } from './catalogueHttp';

/**
 * Semantic Scholar's Academic Graph (https://api.semanticscholar.org), asked for abstracts by DOI,
 * in batches, without an API key: its public rate is shared by every anonymous user, so it is asked
 * slowly, and a refusal is waited out for longer and longer before the run gives up. No Obsidian here.
 */

const BATCH_URL = 'https://api.semanticscholar.org/graph/v1/paper/batch?fields=externalIds,abstract';
/** The API's own limit of ids per request. */
export const S2_BATCH = 500;
/** At least this long between two requests. */
export const S2_MIN_INTERVAL_MS = 2000;
/** The first wait after a refusal; each next one is twice as long, up to the cap. */
export const S2_FIRST_WAIT_MS = 30_000;
export const S2_MAX_WAIT_MS = 300_000;
/** A batch asked this many times without an answer stops the run, which a later run goes on from. */
export const S2_TRIES = 6;

/** One paper of an answer: what is read of it. `null` stands in the list for an id it does not know. */
export interface RawPaper {
	paperId?: string;
	externalIds?: { DOI?: string };
	abstract?: string | null;
}

/** A wait that ends early when `stopped` says so (looked at twice a second). */
export function stoppableSleep(ms: number, stopped: () => boolean = () => false): Promise<void> {
	const end = Date.now() + ms;
	return new Promise((resolve) => {
		const look = (): void => {
			const left = end - Date.now();
			if (left <= 0 || stopped()) resolve();
			else window.setTimeout(look, Math.min(500, left));
		};
		look();
	});
}

/** Whether a status is a refusal to wait out (rate limit) or its own trouble (5xx). */
const transient = (status: number): boolean => status === 429 || status >= 500;

export class SemanticScholarClient {
	/** Requests sent in this session of the plugin, refused ones included: what the cost window shows. */
	requests = 0;
	private last = -Infinity;

	constructor(
		private readonly fetcher: Fetcher,
		private readonly now: () => number = () => Date.now(),
		private readonly sleep: (ms: number, stopped?: () => boolean) => Promise<void> = stoppableSleep,
	) {}

	/**
	 * The papers of these DOIs (at most `S2_BATCH`), as a list aligned with them: `null` for a DOI it does not know.
	 * Thrown as a `CatalogueAnswerError` when it still refuses after the last wait (or a wait is `stopped`), or as a
	 * `CatalogueOfflineError`.
	 */
	async papers(dois: string[], onWait?: (ms: number) => void, stopped: () => boolean = () => false): Promise<(RawPaper | null)[]> {
		if (dois.length === 0) return [];
		if (dois.length > S2_BATCH) throw new Error(`Semantic Scholar answers at most ${S2_BATCH} DOIs at once.`);
		const body = JSON.stringify({ ids: dois.map((doi) => `DOI:${doi}`) });
		let wait = S2_FIRST_WAIT_MS;
		for (let attempt = 1; ; attempt++) {
			const spacing = this.last + S2_MIN_INTERVAL_MS - this.now();
			if (spacing > 0) await this.sleep(spacing);
			this.last = this.now();
			this.requests++;
			let answer: HttpAnswer;
			try {
				answer = await this.fetcher({ url: BATCH_URL, method: 'POST', body, contentType: 'application/json', throw: false });
			} catch {
				throw new CatalogueOfflineError('Semantic Scholar');
			}
			if (answer.status === 200) return (answer.json as (RawPaper | null)[] | null) ?? [];
			if (!transient(answer.status) || attempt >= S2_TRIES) throw new CatalogueAnswerError('Semantic Scholar', answer.status, answer.text);
			onWait?.(wait);
			await this.sleep(wait, stopped);
			if (stopped()) throw new CatalogueAnswerError('Semantic Scholar', answer.status, answer.text);
			wait =Math.min(wait * 2, S2_MAX_WAIT_MS);
		}
	}
}
