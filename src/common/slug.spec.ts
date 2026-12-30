import { slugify } from './slug.js';

describe('slugify', () => {
  it.each([
    ['Sushi Bars', 'sushi-bars'],
    ['Coffee & Tea', 'coffee-tea'],
    ['  American (New)  ', 'american-new'],
    ['!!!', ''],
  ])('%j -> %j', (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});
