import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitsTimeline, timelineShape } from '../src/workers/timeline';

const years = [1990, 1990, 2005, 2015, 2015, 2020];

/** Each work at the middle of its column and of the height. */
function centred(list: readonly number[]): { x: number; y: number; year: number }[] {
	const shape = timelineShape(list);
	return list.map((year) => {
		const c = shape.columns.find((col) => col.key === (year < 2010 ? (year < 1990 ? year : 1990 + Math.floor((year - 1990) / 2) * 2) : year));
		return { x: ((c?.left ?? 0) + (c?.right ?? 0)) / 2, y: 0, year };
	});
}

test('works inside their columns fit the timeline', () => {
	assert.equal(fitsTimeline(centred(years)), true);
});

test('places kept from a wider timeline do not fit a narrower one', () => {
	const kept = centred(years).map((w) => ({ ...w, x: w.x * 1.5 }));
	assert.equal(fitsTimeline(kept), false);
});

test('a work above the height does not fit', () => {
	const works = centred(years);
	works[0] = { ...works[0]!, y: timelineShape(years).height };
	assert.equal(fitsTimeline(works), false);
});

test('a work without a place does not fit', () => {
	assert.equal(fitsTimeline([{ year: 2000 }]), false);
});
