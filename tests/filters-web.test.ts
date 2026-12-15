import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeFilters, DEFAULT_FILTERS, type Filters } from '../web/src/search.ts';

test('the filter count excludes the search, category and sort', () => {
  assert.deepEqual(activeFilters({ ...DEFAULT_FILTERS, q: 'Heat', cat: 'movies', sort: 'rating' }), []);
});

test('each visible filter removes just its own selection', () => {
  const filters: Filters = {
    ...DEFAULT_FILTERS, q: 'space', cat: 'movies', sort: 'year', status: 'unwatched', decade: '1990',
    quality: ['4K', 'HDR'], genres: ['Drama', 'Adventure'], people: ['Alex', 'Sam'],
  };
  const tags = activeFilters(filters);
  assert.deepEqual(tags.map((tag) => tag.label), ['Not watched', '90s', 'Alex', 'Sam', '4K', 'HDR', 'Drama', 'Adventure']);
  for (const tag of tags) {
    const next = { ...filters, ...tag.remove };
    assert.deepEqual(activeFilters(next).map((t) => t.key), tags.filter((t) => t !== tag).map((t) => t.key));
    assert.equal(next.q, filters.q);
    assert.equal(next.cat, filters.cat);
    assert.equal(next.sort, filters.sort);
  }
});

test('a person and a genre with the same name remain distinct', () => {
  const tags = activeFilters({ ...DEFAULT_FILTERS, people: ['Action'], genres: ['Action'] });
  assert.notEqual(tags[0]!.key, tags[1]!.key);
  assert.deepEqual(tags.map((tag) => tag.remove), [{ people: [] }, { genres: [] }]);
});
