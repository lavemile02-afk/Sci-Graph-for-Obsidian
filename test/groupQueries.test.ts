import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryData, querySuggestions } from '../src/views/graph/groupQueries';

const data: QueryData = {
	tags: ['course', 'literature', 'methods', 'wetlands/restoration'],
	properties: new Map([
		['Year', ['1996', '2016']],
		['Type', ['Article', 'Livre', 'Thèse']],
	]),
	folders: ['Literature', 'Literature/Thèses'],
};

test('suggests tags after "tag:"', () => {
	assert.deepEqual(querySuggestions('tag:', data), ['tag:#course', 'tag:#literature', 'tag:#methods', 'tag:#wetlands/restoration']);
	assert.deepEqual(querySuggestions('tag:#me', data), ['tag:#methods']);
	// A part typed anywhere in the tag, after those that start with it.
	assert.deepEqual(querySuggestions('tag:rest', data), ['tag:#wetlands/restoration']);
});

test('suggests properties after "[", then their values', () => {
	assert.deepEqual(querySuggestions('[ty', data), ['[Type:', '[Type]']);
	assert.deepEqual(querySuggestions('[Type:', data), ['[Type:Article]', '[Type:Livre]', '[Type:Thèse]']);
	// Case and accents do not matter.
	assert.deepEqual(querySuggestions('[type:these', data), ['[Type:Thèse]']);
	assert.deepEqual(querySuggestions('[Unknown:', data), []);
});

test('suggests folders after "path:", and the kinds of queries otherwise', () => {
	assert.deepEqual(querySuggestions('path:th', data), ['path:Literature/Thèses']);
	assert.deepEqual(querySuggestions('', data), ['tag:#', '[', 'path:', 'file:']);
	assert.deepEqual(querySuggestions('pa', data), ['path:']);
	assert.deepEqual(querySuggestions('Bourgeois', data), []);
});

test('suggests the collections of imported bibliography files after "collection:", and the kind only when there are some', () => {
	const withCollections: QueryData = { ...data, collections: ['My library', 'ResearchRabbit export'] };
	assert.deepEqual(querySuggestions('collection:', withCollections), ['collection:My library', 'collection:ResearchRabbit export']);
	assert.deepEqual(querySuggestions('collection:rabbit', withCollections), ['collection:ResearchRabbit export']);
	assert.ok(querySuggestions('c', withCollections).includes('collection:'));
	assert.ok(!querySuggestions('c', data).includes('collection:'));
});