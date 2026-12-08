import { App, ButtonComponent, DropdownComponent, Plugin, PluginSettingTab, ProgressBarComponent, SecretComponent, Setting, SettingDefinition, SettingDefinitionItem } from 'obsidian';
import { EMBED_MODEL, EmbedModel, hostsOf, megabytesOf, modelOfId, MULTILINGUAL_MODEL } from '../analysis/embedModel';
import type { Activity } from '../core/activity';
import { SciGraphSettings, SettingEntry, SETTINGS } from './settingsRegistry';

type Owner = Plugin & {
	settings: SciGraphSettings;
	saveSettings: () => Promise<void>;
	onSettingsChanged: () => void;
	vectors: { files: (model: EmbedModel) => { present: () => Promise<boolean>; dir: string }; downloadModel: (model: EmbedModel) => Promise<boolean>; mapModel: () => Promise<EmbedModel | null> };
	map: { recompute: () => Promise<unknown> };
	activity: Activity;
};

const definition = (s: SettingEntry): SettingDefinition => ({
	name: s.name,
	desc: s.description,
	control:
		s.type === 'dropdown'
			? { type: 'dropdown', key: s.id, options: s.options ?? {} }
			: s.type === 'toggle'
				? { type: 'toggle', key: s.id }
				: s.type === 'number'
					? { type: 'number', key: s.id, ...(s.min !== undefined ? { min: s.min } : {}) }
					: s.type === 'slider'
						? { type: 'slider', key: s.id, min: s.min ?? 0, max: s.max ?? 100, step: s.step ?? 1 }
						: { type: s.type, key: s.id, placeholder: s.placeholder ?? '' },
});

/** Generated from the registry. */
export class SciGraphSettingTab extends PluginSettingTab {
	/** Set by the guide to a first map: the next display goes to the row of the model it needs. */
	revealModel = false;

	constructor(app: App, private readonly owner: Owner) {
		super(app, owner);
	}

	getControlValue(key: string): unknown {
		return this.owner.settings[key as keyof SciGraphSettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		Object.assign(this.owner.settings, { [key]: value });
		await this.owner.saveSettings();
		this.owner.onSettingsChanged();
	}

	/** Not a setting of the file: the key stays out of the vault, in Obsidian's storage of secrets. */
	private apiKey(): SettingDefinition {
		return {
			name: 'API key of OpenAlex',
			desc: 'Optional. A free key has its own daily budget, instead of the one shared by your network.',
			render: (setting: Setting) => {
				new SecretComponent(this.app, setting.controlEl).setValue(this.owner.settings.openalexSecret).onChange((name) => {
					void this.setControlValue('openalexSecret', name);
				});
			},
		};
	}

	/** The bar of a model's download under way, in its row; returns what stops following it. */
	private downloadBar(setting: Setting, model: EmbedModel): () => void {
		const bar = new ProgressBarComponent(setting.controlEl);
		const el = setting.controlEl.lastElementChild as HTMLElement;
		const show = (): void => {
			const progress = this.owner.activity.get(`model:${model.id}`);
			el.toggleClass('sci-graph-hidden', !progress);
			bar.setValue(100 * (progress?.share ?? 0));
		};
		show();
		return this.owner.activity.listen(show);
	}

	/** Brings the row into view and marks it, when the guide asked for this model. */
	private reveal(setting: Setting, model: EmbedModel): void {
		if (!this.revealModel || this.owner.settings.mapModel !== model.id) return;
		this.revealModel = false;
		// After the window has laid the rows out.
		window.setTimeout(() => {
			setting.settingEl.scrollIntoView({ block: 'center' });
			setting.settingEl.addClass('sci-graph-setting-revealed');
		}, 50);
	}

	/** The embedding model is fetched only when the user asks: this row says whether it is there and offers the download. */
	private modelRow(): SettingDefinition {
		const { vectors } = this.owner;
		const files = vectors.files(EMBED_MODEL);
		return {
			name: 'Embedding model',
			desc: 'The model that turns the text of your works into vectors. It is downloaded once, after you agree.',
			render: (setting: Setting) => {
				let button: ButtonComponent | null = null;
				const refresh = async (): Promise<void> => {
					const present = await files.present();
					setting.setDesc(`${EMBED_MODEL.name} (about ${megabytesOf(EMBED_MODEL)} MB, license ${EMBED_MODEL.license}, from ${hostsOf(EMBED_MODEL).join(', ')}): ${present ? 'present' : 'absent'}. Stored in ${files.dir}.`);
					button?.setButtonText(present ? 'Download again' : 'Download the model');
				};
				const stop = this.downloadBar(setting, EMBED_MODEL);
				setting.addButton((b) => {
					button = b;
					b.onClick(() => void vectors.downloadModel(EMBED_MODEL).then(refresh));
				});
				void refresh();
				this.reveal(setting, EMBED_MODEL);
				return stop;
			},
		};
	}

	/**
	 * The model "Recompute the map" uses, and the multilingual model's download beside it: that choice opens only once
	 * the model is there. Updates of a map always use the model it was made with.
	 */
	private mapModelRow(): SettingDefinition {
		const { vectors } = this.owner;
		const model = MULTILINGUAL_MODEL;
		const files = vectors.files(model);
		return {
			name: 'Model for the map',
			desc: '',
			render: (setting: Setting) => {
				let button: ButtonComponent | null = null;
				let dropdown: DropdownComponent | null = null;
				const refresh = async (): Promise<void> => {
					const present = await files.present();
					setting.setDesc(
						`The model "Recompute the map" reads your works with; updates of a map keep the model it was made with. The multilingual model (${model.name}, about ${megabytesOf(model)} MB, license ${model.license}, from ${hostsOf(model).join(' and ')}) is ${present ? 'present' : 'absent'}: it places works in different languages by their meaning, and is slower. Stored in ${files.dir}.`,
					);
					button?.setButtonText(present ? 'Download the multilingual model again' : 'Download the multilingual model');
					const option = dropdown?.selectEl.querySelector<HTMLOptionElement>(`option[value="${model.id}"]`);
					if (option) option.disabled = !present;
					if (!present && this.owner.settings.mapModel === model.id) await this.setControlValue('mapModel', EMBED_MODEL.id);
					dropdown?.setValue(this.owner.settings.mapModel);
				};
				setting.addDropdown((d) => {
					dropdown = d;
					d.addOptions({ [EMBED_MODEL.id]: `${EMBED_MODEL.name} (default)`, [model.id]: 'Multilingual' });
					d.setValue(this.owner.settings.mapModel);
					d.onChange((value) => void this.setControlValue('mapModel', value));
				});
				const stop = this.downloadBar(setting, model);
				setting.addButton((b) => {
					button = b;
					b.onClick(() => void vectors.downloadModel(model).then(refresh));
				});
				void refresh();
				this.reveal(setting, model);
				return stop;
			},
		};
	}

	/** Shown only when the map was made with another model than the one chosen above: a choice alone changes nothing. */
	private otherModelRow(): SettingDefinition {
		const { vectors, map, activity } = this.owner;
		return {
			name: 'The map uses another model',
			desc: '',
			render: (setting: Setting) => {
				let button: ButtonComponent | null = null;
				/** Only the latest reading of the map's file is shown. */
				let run = 0;
				setting.settingEl.addClass('sci-graph-hidden');
				setting.addButton((b) => {
					button = b.setCta();
					b.onClick(() => void map.recompute());
				});
				const refresh = async (): Promise<void> => {
					const mine = ++run;
					const used = await vectors.mapModel();
					if (mine !== run) return;
					const chosen = modelOfId(this.owner.settings.mapModel);
					setting.settingEl.toggleClass('sci-graph-hidden', used?.id === chosen.id);
					setting.setDesc(`The map was made with ${used?.name ?? 'a model this version does not know'}. Recompute it to read your works with ${chosen.name}; until then the map, its updates and the search keep the former model. The recomputation can be undone.`);
					const computing = activity.get('vectors') !== null || activity.get('map') !== null;
					button?.setDisabled(computing).setButtonText(computing ? 'Computing…' : 'Recompute the map');
				};
				void refresh();
				return activity.listen(() => void refresh());
			},
		};
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const out: SettingDefinitionItem[] = SETTINGS.filter((s) => s.group === null).map(definition);
		for (const heading of new Set(SETTINGS.flatMap((s) => s.group ?? []))) {
			const items: SettingDefinition[] = SETTINGS.filter((s) => s.group === heading).map(definition);
			if (heading === 'Catalogues') items.push(this.apiKey());
			out.push({ type: 'group', heading, items });
		}
		out.push({ type: 'group', heading: 'Vectors', items: [this.modelRow(), this.mapModelRow(), this.otherModelRow()] });
		return out;
	}
}
