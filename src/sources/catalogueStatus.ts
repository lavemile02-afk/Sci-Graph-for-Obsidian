import { BudgetDay, nextUtcDay, utcDay } from './catalogueHttp';

/**
 * Where the catalogues stand, for every view that says so: the one place that decides
 * whether today's free OpenAlex budget is used up, when it comes back, and how many works
 * still wait to be asked. Views only read it. Read from the state the catalogue service
 * keeps on disk (`catalogues/state.json`), so a restart tells the same. No Obsidian here.
 */

/** The actions a used-up budget can leave half done, and the banner can take up again. */
export type WaitingAction = 'references' | 'citing' | 'abstracts';

export interface CatalogueStatus {
	/** Today's free OpenAlex budget is used up: nothing more is asked until it renews. */
	usedUp: boolean;
	/** When it renews (midnight UTC), when it is used up; ms since 1970. */
	renewsAt: number | null;
	/** The budget was used up on an earlier day, works still wait, and nothing was asked since: offer to go on. */
	renewed: boolean;
	/** Works still to ask OpenAlex for the action left half done. */
	waiting: number;
	/** That action, if one was left half done by the budget. */
	action: WaitingAction | null;
	/** About how much of today's free budget going on would take, in percent; null if unknown. */
	continueShare: number | null;
}

/** OpenAlex's free daily budget without a key, when its answers do not say it (PROTOCOL.md, 4.5). */
export const FREE_DAILY_USD = 0.1;

export interface StatusInputs {
	/** What was spent on the day the state was last written, with `usedUp`. */
	day: BudgetDay | undefined;
	/** The action the budget stopped, as the state says. */
	action: WaitingAction | null | undefined;
	/** Works still to ask for that action, and what asking them would cost. */
	waiting: number;
	costUsd: number;
	now: number;
}

export function catalogueStatus({ day, action, waiting, costUsd, now }: StatusInputs): CatalogueStatus {
	const today = utcDay(now);
	const usedUpToday = day?.day === today && day.usedUp === true;
	const half = action && waiting > 0 ? action : null;
	const usedUpEarlier = day !== undefined && day.day < today && day.usedUp === true;
	return {
		usedUp: usedUpToday,
		renewsAt: usedUpToday ? nextUtcDay(now) : null,
		renewed: usedUpEarlier && half !== null,
		waiting: half ? waiting : 0,
		action: half,
		continueShare: half ? shareOfBudget(costUsd, day?.limitUsd) : null,
	};
}

/** Part of a day's free budget, in percent, from a cost the catalogue counts in US dollars. */
export function shareOfBudget(costUsd: number, limitUsd: number | null | undefined): number {
	const limit = limitUsd && limitUsd > 0 ? limitUsd : FREE_DAILY_USD;
	return (100 * costUsd) / limit;
}

/** "about 30 %", "less than 1 %": what the plugin says instead of an amount of money. */
export function shareText(percent: number): string {
	if (percent <= 0) return 'nothing';
	if (percent < 1) return 'less than 1 %';
	return `about ${Math.min(100, Math.round(percent))} %`;
}

/** The hour of a moment on this computer's clock, its changes of hour included ("19:00"). */
export function localHour(at: number, timeZone?: string, locale = 'en-GB'): string {
	// The interface is in English: "19:00", whatever the language of the system ("19 h 00").
	return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(new Date(at));
}

/** The line every view shows while the budget holds works back; null when it does not. */
export function statusLine(status: CatalogueStatus, timeZone?: string): string | null {
	// A budget used up with nothing waiting holds nothing back.
	if (status.waiting === 0) return null;
	const works = `${status.waiting} ${status.waiting === 1 ? 'work' : 'works'} still to ask OpenAlex.`;
	if (status.usedUp && status.renewsAt !== null) return `Graph incomplete: ${works} Today's free budget is used up; it renews at ${localHour(status.renewsAt, timeZone)}.`;
	if (status.renewed) return `Graph incomplete: ${works} Today's free budget has renewed.`;
	return null;
}

/** The button that goes on, once the budget renewed. */
export const continueText = (status: CatalogueStatus): string => `Continue (${shareText(status.continueShare ?? 0)} of today's budget)`;
