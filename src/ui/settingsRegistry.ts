/**
 * The settings, declared once: id, type, default, group, description. The
 * settings tab is generated from this list. Ids are never renamed. No Obsidian here.
 */

import { MAP_POINTS } from '../views/graph/mapDetail';

export interface SciGraphSettings {
	literatureQuery: string;
	labelLanguage: string;
	referenceStyle: string;
	readCitationLinks: boolean;
	contactEmail: string;
	/** The name of the secret holding the API key, in Obsidian's storage of secrets: the key itself is not in this file. */
	openalexSecret: string;
	trustBibliography: boolean;
	trustOpenalex: boolean;
	trustCrossref: boolean;
	trustSemanticScholar: boolean;
	trustLocalEstimate: boolean;
	trustAgent: boolean;
	trustImport: boolean;
	/** Where a double click on a work of the graph opens it: `tab` (a new tab) or `graph` (the graph's own tab). */
	doubleClickOpens: string;
	/** The works without a note the Map draws before zooming in: a count, or `all` (`MAP_POINTS`). */
	mapPoints: string;
	/** Whether `.sci-graph/index/` is kept up to date, for an agent outside Obsidian. */
	writeIndex: boolean;
	/** Whether the graph is drawn with multisampling (smoother edges, heavier for the graphics chip). */
	smoothEdges: boolean;
	/** The idle animation: on, and after how many seconds without a click. */
	idleEnabled: boolean;
	idleDelay: number;
	/** The model "Recompute the map" uses (`EmbedModel.id`): drawn by the settings tab beside its download, not from the list below. */
	mapModel: string;
}

export interface SettingEntry {
	id: keyof SciGraphSettings;
	/** `folder`: a text field that suggests the vault's folders and takes any text (a query). */
	type: 'text' | 'folder' | 'dropdown' | 'toggle' | 'number' | 'slider';
	default: string | boolean | number;
	group: string | null;
	name: string;
	description: string;
	options?: Record<string, string>;
	placeholder?: string;
	min?: number;
	max?: number;
	step?: number;
}

export const SETTINGS: SettingEntry[] = [
	{
		id: 'literatureQuery',
		type: 'folder',
		default: '',
		group: null,
		name: 'Literature notes',
		description: 'A folder, or a query: tag:name, path:text, file:text, [property:value], or plain text. Only these notes are works: the others have no work sheet and leave the graph, and what you decided about them is kept. Leave empty to use the whole vault.',
		placeholder: 'Documents',
	},
	{
		id: 'labelLanguage',
		type: 'dropdown',
		default: 'en',
		group: null,
		name: 'Language of labels',
		description: 'Labels of works, for example "Smith & Jones, 2020" or "Smith et Jones, 2020".',
		options: { en: 'English', fr: 'French' },
	},
	{
		id: 'referenceStyle',
		type: 'text',
		default: '',
		group: null,
		name: 'Reference style',
		description: 'The path of a .csl file in the vault, for full references. Leave empty for APA 7.',
		placeholder: 'Styles/chicago-author-date.csl',
	},
	{
		id: 'readCitationLinks',
		type: 'toggle',
		default: true,
		group: null,
		name: 'Read citation links',
		description: 'Links made by the Better Citations plugin count as mentions of the work they lead to.',
	},
	{
		id: 'contactEmail',
		type: 'text',
		default: '',
		group: 'Catalogues',
		name: 'Contact e-mail',
		description: 'Optional. Sent with requests to OpenAlex and Crossref, so that they can reach you if your requests cause a problem.',
		placeholder: 'you@example.org',
	},
	{
		id: 'doubleClickOpens',
		type: 'dropdown',
		default: 'tab',
		group: 'Graph',
		name: 'Double-click opens',
		description: 'Where a double click on a work of the graph opens its note or its ghost view. In a new tab, the graph stays where it is.',
		options: { tab: 'In a new tab', graph: "In the graph's tab" },
	},
	{
		id: 'mapPoints',
		type: 'dropdown',
		default: '12000',
		group: 'Graph',
		name: 'Points before zooming',
		description: 'How many works without a note the Map draws before zooming in. Applies in full from 50,000 works; smaller maps draw more. Fewer is lighter for a slower computer. Also in the graph, under Display.',
		options: MAP_POINTS,
	},
	{
		id: 'smoothEdges',
		type: 'toggle',
		default: false,
		group: 'Graph',
		name: 'Smooth edges',
		description: 'Draws the graph with multisampling: long curves lose their stair-steps, at a heavy price on a computer with an integrated graphics chip (on a ThinkPad T480 the Map went from 11 to 55 frames a second when zooming without it). Applies when the graph is reopened.',
	},
	...idleSettings(),
	...trustSettings(),
	{
		id: 'writeIndex',
		type: 'toggle',
		default: false,
		group: 'Files for agents',
		name: 'Write the index folder',
		description: 'Keep .sci-graph/index/ up to date: the sections, passages and references of your notes, for an agent outside Obsidian that extracts with a language model. It takes much room (about 130 MB for 350 notes). Off, nothing is written there; what is already there stays and is not updated.',
	},
];

function idleSettings(): SettingEntry[] {
	const group = 'Idle animation';
	return [
		{ id: 'idleEnabled', type: 'toggle', default: true, group, name: 'Idle animation', description: 'After a while without any click in Obsidian, short pulses of colour run along the links of the graph. A click on the graph stops it (clicks in its panels do not). You can zoom and hover works while it plays. Never when your system asks for reduced motion.' },
		{ id: 'idleDelay', type: 'number', default: 300, group, name: 'Idle delay', description: 'Seconds without any click before the animation starts (3 at least; 300 is five minutes).', min: 3 },
	];
}

function trustSettings(): SettingEntry[] {
	const sources: [keyof SciGraphSettings, string][] = [['trustBibliography', 'Reference lists'], ['trustOpenalex', 'OpenAlex'], ['trustCrossref', 'Crossref'], ['trustSemanticScholar', 'Semantic Scholar'], ['trustLocalEstimate', 'Local estimates'], ['trustAgent', 'Agents'], ['trustImport', 'Bibliography files']];
	return sources.map(([id, name]) => ({ id, type: 'toggle', default: false, group: 'Trust', name, description: 'What this source adds counts as established at once, instead of waiting as suggested for your review.' }));
}

/** The setting that says whether a source is trusted; `user` and `note` always are. */
export const TRUST_SETTING: Record<string, keyof SciGraphSettings> = {
	bibliography: 'trustBibliography',
	openalex: 'trustOpenalex',
	crossref: 'trustCrossref',
	semanticscholar: 'trustSemanticScholar',
	'local-estimate': 'trustLocalEstimate',
	agent: 'trustAgent',
	import: 'trustImport',
};

export function defaultSettings(): SciGraphSettings {
	return { openalexSecret: '', mapModel: 'potion', ...Object.fromEntries(SETTINGS.map((s) => [s.id, s.default])) } as unknown as SciGraphSettings;
}

/**
 * The settings as they were saved: the defaults, with the value saved for each setting that still exists. What was
 * saved for a setting that is gone (the Meaning's sliders, the choice of idle animation, "Color by") is not read, so it
 * falls back to nothing; it also leaves the file at the next save.
 */
export function settingsFrom(data: Record<string, unknown> | null | undefined): SciGraphSettings {
	const settings = defaultSettings() as unknown as Record<string, unknown>;
	for (const key of Object.keys(settings)) if (data && key in data) settings[key] = data[key];
	// The former default delay becomes five minutes (owner, 2026-11-30). A setting since removed marks such a save, so a delay of 120 chosen afterwards stays.
	if (data && 'idleSpeed' in data && Number(data.idleDelay) === 120) settings.idleDelay = 300;
	return settings as unknown as SciGraphSettings;
}

/** Whether a setting names a folder rather than a query: a query has a prefix or brackets. */
export function isQuery(text: string): boolean {
	return /^(?:tag|path|file):/i.test(text.trim()) || /^\[.*\]$/.test(text.trim());
}
