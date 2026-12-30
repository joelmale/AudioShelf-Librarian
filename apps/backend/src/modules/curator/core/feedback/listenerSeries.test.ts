import { describe, expect, it } from 'vitest';
import { listenerSeries } from './listenerSeries.js';

const book = (id: string, sequence: number | null, title = id, author = 'Reef', series = 'Coast') =>
  ({ id, author, title, series, seriesSequence: sequence });
const first = book('one', 1);
const second = book('two', 2);
const third = book('three', 3);
function plan(books: ReturnType<typeof book>[], finished = ['one'], rejected: string[] = [], hide = true) {
  return listenerSeries(books, new Set(finished), new Set(rejected), hide);
}

describe('listener series progression', () => {
  it('requires a visible finished anchor and does not recommend a later starting point', () => {
    const cold = plan([first, second, third], []);
    expect([...cold.next]).toEqual([]);
    expect([...cold.withheld]).toEqual(['two', 'three']);
    expect([...plan([second, third]).next]).toEqual([]);
    expect([...plan([first, third]).withheld]).toEqual(['one', 'three']);
    expect([...plan([third, second, first], ['one', 'two']).next]).toEqual(['three']);
    expect([...plan([first, second, third], ['one'], [], false).withheld]).toEqual(['three']);
  });

  it('ignores unrelated authors, ambiguous positions and side stories as evidence', () => {
    const other = book('elsewhere', 2, 'Other', 'Different');
    const novella = book('interlude', 1.5);
    expect([...plan([first, other, novella, second]).next]).toEqual(['two']);
    expect([...plan([first, second, book('alt', 2)]).next]).toEqual([]);
    const ambiguous = plan([first, book('alt', 1), second]);
    expect([...ambiguous.next]).toEqual([]);
    expect(ambiguous.withheld.has('two')).toBe(true);
    expect(plan([first, second], ['one'], ['one']).withheld.has('two')).toBe(true);
    expect(plan([first, second, book('alt', 2)]).withheld.has('two')).toBe(true);
    expect([...plan([novella, second], ['interlude']).next]).toEqual([]);
    expect([...plan([first, book('same', 2, 'two', '', 'Coast'), book('unknown', null)]).next]).toEqual([]);
    expect([...plan([first, second], ['one'], ['one']).next]).toEqual([]);
    expect([...plan([first, second, third], ['one'], ['two']).next]).toEqual([]);
  });

  it('keeps non-Latin works distinct and recognizes equivalent edition credits', () => {
    const volumes = [first, book('x', 2, '海', ' REEF ', 'coast'), book('y', 2, '海 (Unabridged)')];
    const result = plan(volumes);
    expect([...result.next]).toEqual(['x', 'y']);
    expect([...plan(volumes, ['one'], ['x']).next]).toEqual(['y']);
    expect(result.editions.get('x')).toBe(result.editions.get('y'));
    expect(plan([...volumes, book('z', 2, '空')]).next.size).toBe(0);
    expect([...plan(volumes, ['x']).withheld]).toEqual(['x', 'y']);
  });
});
