import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { defaultGraphState, graphStateFrom } from '../src/views/graph/graphHost';
import { defaultSettings, settingsFrom } from '../src/ui/settingsRegistry';

test('a graph state saved by a version with the Meaning style loads without error, on the Map', () => {
	const saved = { style: 'meaning', skeleton: true, pointScales: { meaning: 1.2, meaning2: 0.5, chronological: 2, default: 0.8 }, labels: 30, visiblePercent: 40 };
	const state = graphStateFrom(saved);
	assert.equal(state.style, 'map');
	assert.deepEqual(state.pointScales, { chronological: 2 });
	assert.equal('skeleton' in state, false);
	assert.equal(state.labels, 30);
	assert.equal(state.visiblePercent, 40);
});

test('a style still there is kept; nothing saved gives the default state', () => {
	assert.equal(graphStateFrom({ style: 'chronological' }).style, 'chronological');
	assert.deepEqual(graphStateFrom(null), defaultGraphState());
	assert.deepEqual(graphStateFrom({ filters: { minCitations: 4 } as never }).filters.minCitations, 4);
});

test('settings saved with the removed features load without error and fall back to the defaults', () => {
	const data = {
		topicDistance: 0.9,
		polarization: 0.2,
		regionWorks: 80,
		citationPull: 0.5,
		meaningBrightness: 0.3,
		meaningIntensity: 2,
		colorBy: 'meaning',
		idleAnimation: 'sphere',
		someFutureSetting: true,
		labelLanguage: 'fr',
		idleDelay: 45,
	};
	const settings = settingsFrom(data);
	const found = settings as unknown as Record<string, unknown>;
	for (const gone of ['topicDistance', 'polarization', 'regionWorks', 'citationPull', 'meaningBrightness', 'meaningIntensity', 'colorBy', 'idleAnimation', 'someFutureSetting']) assert.equal(gone in found, false, gone);
	assert.equal(settings.labelLanguage, 'fr');
	assert.equal(settings.idleDelay, 45);
	assert.equal(settings.idleEnabled, defaultSettings().idleEnabled);
	assert.deepEqual(settingsFrom(null), defaultSettings());
});

test('the Default graph, a style no more, opens on the Map; the Chronological one is kept', () => {
	assert.equal(graphStateFrom({ style: 'default' }).style, 'map');
	assert.equal(graphStateFrom({ style: 'chronological' }).style, 'chronological');
});

test('the Default graph\'s centre force and settings saved by a former version are left out', () => {
	const state = graphStateFrom({ forces: { repel: 120, linkDistance: 80, center: 0.1 }, colorBy: { default: 'year', chronological: 'year' } } as never);
	assert.deepEqual(state.forces, { repel: 120, linkDistance: 80 });
	assert.deepEqual(state.colorBy, { chronological: 'year' });
	assert.deepEqual(graphStateFrom({ forces: { repel: 120 } } as never).forces, { repel: 120, linkDistance: defaultGraphState().forces.linkDistance });
});
