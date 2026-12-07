import { CatalogueStatus, continueText, statusLine } from '../sources/catalogueStatus';

/** What a view needs to say where the catalogues stand: it reads, it decides nothing. */
export interface CatalogueBannerHost {
	catalogueStatus(): CatalogueStatus;
	/** Takes up the action the budget stopped; only on the user's click. */
	continueCatalogues(): void;
}

/**
 * The discreet line of a view while today's budget holds works back (owner, 2026-11-10):
 * the same words in the graph, the suggestions and a ghost waiting for its information.
 * After the renewal it offers to go on; nothing goes on without that click.
 */
export function renderCatalogueBanner(el: HTMLElement, host: CatalogueBannerHost, lead = ''): void {
	el.empty();
	const status = host.catalogueStatus();
	const line = statusLine(status);
	el.toggleClass('is-hidden', line === null);
	if (line === null) return;
	el.createSpan({ text: lead ? `${lead} ${line}` : line });
	if (!status.renewed || status.usedUp) return;
	const button = el.createEl('button', { text: continueText(status), cls: 'sci-graph-banner-button' });
	button.addEventListener('click', () => {
		button.disabled = true;
		host.continueCatalogues();
	});
}
