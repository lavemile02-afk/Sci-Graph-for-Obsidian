import { AbstractInputSuggest, App, debounce, FuzzySuggestModal, Menu, Setting } from 'obsidian';
import type { ColorGroup } from './colorGroups';
import { QueryData, querySuggestions } from './groupQueries';
import { cssToHex } from './theme';

/** What the groups of the settings panel need of the view. */
export interface GroupHost {
	readonly app: App;
	groups(): ColorGroup[];
	setGroups(groups: ColorGroup[]): void;
	/** The tags, properties and folders of the literature notes, to offer. */
	queryData(): QueryData;
}

const GROUP_PALETTE = ['#d9a441', '#6fa8dc', '#8fbc6a', '#d4736a', '#b48ecf', '#5fb3a8'];

/** A list to pick one value from, searched by typing. */
class PickModal extends FuzzySuggestModal<string> {
	constructor(app: App, private readonly items: string[], placeholder: string, private readonly onPick: (item: string) => void) {
		super(app);
		this.setPlaceholder(placeholder);
	}

	getItems(): string[] {
		return this.items;
	}

	getItemText(item: string): string {
		return item;
	}

	onChooseItem(item: string): void {
		this.onPick(item);
	}
}

/** Shown first in the list of a property's values: any value (the query "[Type]"). */
const ANY_VALUE = '(any value)';

/**
 * The menu of the "New group" button (owner, 2026-11-09): the kind of query,
 * then its value picked from the literature notes, so that no query has to be typed. `add` receives
 * the query; one left to be typed (a note name, a text) comes with suggestions.
 */
export function showNewGroupMenu(app: App, event: MouseEvent, data: () => QueryData, add: (query: string) => void): void {
	const menu = new Menu();
	menu.addItem((item) => item.setTitle('Tag…').setIcon('tag').onClick(() => new PickModal(app, data().tags, 'Tag', (tag) => add(`tag:#${tag}`)).open()));
	menu.addItem((item) =>
		item
			.setTitle('Property…')
			.setIcon('list')
			.onClick(() => {
				const properties = data().properties;
				new PickModal(app, [...properties.keys()], 'Property', (key) => {
					const values = properties.get(key) ?? [];
					new PickModal(app, [ANY_VALUE, ...values], `Value of ${key}`, (value) => add(value === ANY_VALUE ? `[${key}]` : `[${key}:${value}]`)).open();
				}).open();
			}),
	);
	menu.addItem((item) => item.setTitle('Folder…').setIcon('folder').onClick(() => new PickModal(app, data().folders, 'Folder', (folder) => add(`path:${folder}`)).open()));
	const collections = data().collections ?? [];
	if (collections.length > 0) menu.addItem((item) => item.setTitle('Collection…').setIcon('library').onClick(() => new PickModal(app, collections, 'Collection', (name) => add(`collection:${name}`)).open()));
	menu.addItem((item) => item.setTitle('Note name').setIcon('file-text').onClick(() => add('file:')));
	menu.addItem((item) => item.setTitle('Text in the name or title').setIcon('type').onClick(() => add('')));
	menu.showAtMouseEvent(event);
}

/** Suggestions in a group's query field while it is typed: tags after "tag:", properties after "[", their values after "[Type:", folders after "path:". */
class QuerySuggest extends AbstractInputSuggest<string> {
	constructor(app: App, private readonly inputEl: HTMLInputElement, private readonly data: () => QueryData) {
		super(app, inputEl);
	}

	protected getSuggestions(query: string): string[] {
		return querySuggestions(query, this.data());
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value);
	}

	selectSuggestion(value: string): void {
		this.setValue(value);
		// Tell the field it changed (the group is saved), and go on suggesting while the query is not complete ("[Type:" leads to its values).
		this.inputEl.dispatchEvent(new Event('input'));
		if (/[:[#]$/.test(value)) this.open();
		else this.close();
	}
}

/** The groups of the settings panel: a query and a color each, and "New group". */
export function buildGroups(body: HTMLElement, host: GroupHost): void {
	new Setting(body).setName('Groups').setDesc('Color the notes that match a query: tag:#name, path:text, file:text, [property:value], or text; collection:name colors the works of an imported bibliography file.').setHeading();
	const list = body.createDiv({ cls: 'sci-graph-groups' });
	const groups = host.groups();
	const save = () => host.setGroups(groups);
	const saveSoon = debounce(save, 500, true);
	// Read when a menu or a field asks, not at each drawing of the panel.
	let data: QueryData | null = null;
	const queryData = () => (data ??= host.queryData());
	const render = () => {
		list.empty();
		groups.forEach((group, i) => {
			new Setting(list)
				.setClass('sci-graph-group')
				.addText((text) => {
					text.setPlaceholder('Query, such as tag:#name').setValue(group.query).onChange((value) => {
						group.query = value;
						saveSoon();
					});
					new QuerySuggest(host.app, text.inputEl, queryData);
				})
				.addColorPicker((picker) => picker.setValue(cssToHex(group.color)).onChange((value) => {
					group.color = value;
					save();
				}))
				.addExtraButton((b) => b.setIcon('x').setTooltip('Remove this group').onClick(() => {
					groups.splice(i, 1);
					save();
					render();
				}));
		});
		new Setting(list).addButton((b) => b.setButtonText('New group').onClick((event: MouseEvent) => {
			data = null;
			showNewGroupMenu(host.app, event, queryData, (query) => {
				groups.push({ query, color: GROUP_PALETTE[groups.length % GROUP_PALETTE.length] ?? '#d9a441' });
				render();
				if (query !== '' && !query.endsWith(':')) {
					save();
					return;
				}
				// The new group's query field, ready to type in.
				const input = list.querySelectorAll<HTMLInputElement>('input[type="text"]').item(groups.length - 1);
				input?.focus();
				input?.setSelectionRange(query.length, query.length);
			});
		}));
	};
	render();
}
