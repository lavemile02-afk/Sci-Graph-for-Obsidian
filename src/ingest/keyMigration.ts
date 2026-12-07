import type { AssertionValue } from '../core/model';
import { isEmptyValue, keywordNames, readFrontmatter } from './frontmatter';
import type { Frontmatter } from './frontmatter';
import { WRITTEN_KEYS } from './integration';

/**
 * Moving a note from its old keys to CSL keys: what would change, per note, for a
 * preview. Keys are added; an old key goes only when the user says so, and `statut`
 * and `Zotero` only by their own confirmation. No Obsidian here.
 */

/** Keys read through an alias, whose values the CSL keys take over. Exact names: `Pages` and `pages` are two keys. */
const OLD_KEYS = ['Type', 'Titre', 'Auteurs', 'Annee', 'Journal', 'Titre_ouvrage', 'Directeurs', 'Editeur', 'Institution', 'Lieu', 'Edition', 'Volume', 'Numero', 'Pages', 'Langue', 'Keywords', 'keyword'];
/** Never read: removed only with their own confirmation in the preview. */
const CONFIRMED_KEYS = ['statut', 'Statut', 'Zotero'];

export interface MigrationPlan {
	add: { key: string; value: AssertionValue }[];
	oldKeys: string[];
	confirmedKeys: string[];
	/** `Keywords` as text, as `keywords` links. */
	keywords: string[] | null;
	/** Values that could not be converted, by key: left alone, for the user. */
	flags: string[];
}

export interface MigrationChoices {
	removeOldKeys: boolean;
	removeConfirmedKeys: boolean;
}

const FORBIDDEN = /[\\/:*?"<>|#^[\]]/g;

/** A keyword as a quoted link: a name a note cannot have keeps its name as the link's text (specification 8.5). */
export function keywordLink(name: string): string {
	const target = name.replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').trim();
	return target === name ? `[[${name}]]` : `[[${target}|${name}]]`;
}

export function planMigration(frontmatter: Frontmatter): MigrationPlan {
	const read = readFrontmatter(frontmatter);
	const add: MigrationPlan['add'] = [];
	for (const key of WRITTEN_KEYS) {
		const value = read.values[key];
		if (value !== undefined && isEmptyValue(frontmatter[key])) add.push({ key, value });
	}
	const present = (key: string) => key in frontmatter;
	const oldText = isEmptyValue(frontmatter.keywords) ? (frontmatter.Keywords ?? frontmatter.keyword) : undefined;
	const names = isEmptyValue(oldText) ? [] : keywordNames(oldText);
	return { add, oldKeys: OLD_KEYS.filter(present), confirmedKeys: CONFIRMED_KEYS.filter(present), keywords: names.length > 0 ? names.map(keywordLink) : null, flags: read.flags };
}

export const planIsEmpty = (plan: MigrationPlan, choices: MigrationChoices): boolean =>
	plan.add.length === 0 && !plan.keywords && !(choices.removeOldKeys && plan.oldKeys.length > 0) && !(choices.removeConfirmedKeys && plan.confirmedKeys.length > 0);

/** Applies a plan to a frontmatter. A value that could not be converted keeps its old key, whatever is asked. */
export function applyMigration(frontmatter: Frontmatter, plan: MigrationPlan, choices: MigrationChoices): void {
	for (const { key, value } of plan.add) frontmatter[key] = value;
	if (plan.keywords) frontmatter.keywords = plan.keywords;
	if (choices.removeOldKeys) {
		const unsure = new Set(plan.flags.flatMap((flag) => OLD_OF_FLAG[flag] ?? []));
		for (const key of plan.oldKeys) if (!unsure.has(key)) delete frontmatter[key];
	}
	if (choices.removeConfirmedKeys) for (const key of plan.confirmedKeys) delete frontmatter[key];
}

const OLD_OF_FLAG: Record<string, string[]> = {
	type: ['Type'],
	author: ['Auteurs'],
	editor: ['Directeurs'],
	issued: ['Annee'],
	'container-title': ['Journal', 'Titre_ouvrage'],
	publisher: ['Editeur', 'Institution'],
};
