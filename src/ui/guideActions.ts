import { megabytesOf } from '../analysis/embedModel';
import type SciGraphPlugin from '../plugin';
import type { GuideHost } from '../views/graph/startGuide';

/** What the graph's guide to a first map asks of the plugin. */
export function guideHost(plugin: SciGraphPlugin): GuideHost {
	const { activity, vectors } = plugin;
	return {
		model: async () => {
			const model = vectors.chosenModel();
			const present = await vectors.files(model).present();
			return { name: model.name, megabytes: megabytesOf(model), present, downloading: activity.get(`model:${model.id}`) };
		},
		building: () => activity.get('vectors') ?? activity.get('map'),
		wholeVault: () => plugin.settings.literatureQuery.trim() === '',
		chooseNotes:() => plugin.openSettings(),
		showModelSettings: () => plugin.openModelSettings(),
		buildMap: () => void plugin.map.recompute(),
		listen: (listener) => activity.listen(listener),
	};
}
