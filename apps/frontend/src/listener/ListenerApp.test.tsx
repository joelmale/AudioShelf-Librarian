/* @vitest-environment jsdom */
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ListenerApp from './ListenerApp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const shelf = {
  username: 'Sam', binding: 'first', syncedAt: 120000,
  slateId: '6848ac3e-94dd-4435-a2f3-a2db69c76a13',
  preferences: { genres: [], authors: [], avoid: [], hideFinished: true },
  sync: { matched: 7, unmatched: 4 },
  taste: { available: false, positives: 3, minimum: 5, finished: 1, liked: 2, fromListening: 1 },
  books: [{ id: 'one', title: 'Seaside', author: 'Leaf', genres: ['Mystery'], saved: false }],
  recommendations: [{ id: 'one', reason: 'From your library' }],
};

async function render() {
  const element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root.render(<StrictMode><ListenerApp /></StrictMode>));
  return element;
}

it('searches Scout explicitly, renders the ranking reason and binds a vote and undo to the result', async () => {
  const result = { slateId: 'external', results: [{ providerId: 37, title: 'Harbor', author: 'Bay',
    durationSeconds: 3600, genre: 'Mystery', narrators: ['Ada Voice', 'Jo Read'], series: 'Bay', seriesSequence: 2,
    verdict: null, reason: 'Favorite author' }] };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const element = await render();
  await act(async () => Array.from(element.querySelectorAll('button')).find(b => b.textContent === 'Scout')!.click());
  expect(mock).toHaveBeenCalledTimes(2);
  const form = element.querySelector('form')!;
  form.querySelector<HTMLInputElement>('[name=query]')!.value = '  mystery  ';
  form.querySelector<HTMLInputElement>('[name=hours]')!.value = '8';
  await act(async () => form.requestSubmit());
  expect(mock.mock.calls[2]![0]).toBe('/api/listener/scout');
  expect(JSON.parse(String(mock.mock.calls[2]![1]!.body))).toEqual({ query: 'mystery', maxHours: 8 });
  expect(element.textContent).toContain('Favorite author');
  expect(element.textContent).toContain('60 min');
  expect(element.textContent).toContain('Narrated by Ada Voice, Jo Read');
  expect(element.textContent).toContain('Bay · Book 2');
  const down = element.querySelector<HTMLButtonElement>('button[aria-label^="Hide from future"]')!;
  for (const [i, verdict] of (['rejected', null] as const).entries()) {
    await act(async () => down.click());
    const [url, init] = mock.mock.calls[i + 3]!;
    expect(url).toBe('/api/listener/scout/vote');
    expect(new Headers(init!.headers).get('x-listener-binding')).toBe('first');
    expect(JSON.parse(String(init!.body))).toEqual({ slateId: 'external', providerId: 37, verdict });
    expect(down.getAttribute('aria-pressed')).toBe(String(!!verdict));
  }
  await act(async () => form.requestSubmit());
  expect(element.textContent).not.toContain('Harbor');
  expect(element.textContent).not.toContain('Sam');
  expect(element.querySelector('input[name=password]')).toBeTruthy();
});

it('uses descriptions only on request, keeps context after a clarification and starts fresh explicitly', async () => {
  const scout = { slateId: 'external', results: [], missingRuntimes: false };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ...scout, interpretation: ['Coastal mystery', 'Exclude horror'] }))
    .mockResolvedValueOnce(Response.json({ clarification: 'Which author did you mean?' }, { status: 422 }))
    .mockResolvedValueOnce(Response.json({ ...scout, interpretation: ['Light mystery', 'Exclude horror'] }))
    .mockResolvedValueOnce(Response.json({ ...scout, interpretation: ['Historical fiction'] }))
    .mockResolvedValueOnce(Response.json(scout))
    .mockResolvedValueOnce(Response.json(scout));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === label)!.click());
  const ask = async (query: string, button: string, hours = '') => {
    element.querySelector<HTMLInputElement>('[name=query]')!.value = query;
    element.querySelector<HTMLInputElement>('[name=hours]')!.value = hours;
    await click(button);
  };
  const body = (call: number) => JSON.parse(String(mock.mock.calls[call]![1]!.body));
  await click('Scout');
  await click('Describe');
  expect(mock).toHaveBeenCalledTimes(2);
  expect(element.textContent).toContain('search terms derived from your description to Apple Books');
  expect(element.textContent).toContain('Your preferences, votes and listening history stay on this server');
  const initial = { query: 'A beachy detective novel, no horror', maxHours: 8 };
  await ask(initial.query, 'Search Scout', '8');
  expect(mock.mock.calls[2]![0]).toBe('/api/listener/scout');
  expect(new Headers(mock.mock.calls[2]![1]!.headers).get('x-listener-binding')).toBe('first');
  expect(body(2)).toEqual({ ...initial, mode: 'describe' });
  expect(element.querySelector('[aria-label="How Scout interpreted your request"]')!.textContent)
    .toContain('Exclude horror');
  expect(element.querySelector<HTMLInputElement>('[name=query]')!.value).toBe('');
  await ask('By that author', 'Refine results');
  expect(body(3)).toEqual({ query: 'By that author', mode: 'describe', previous: [initial] });
  expect(element.querySelector('[role=alert]')!.textContent).toBe('Which author did you mean?');
  expect(element.textContent).toContain('Coastal mystery');
  element.querySelector<HTMLInputElement>('[name=query]')!.value = 'Make it lighter';
  const form = element.querySelector('form')!;
  expect(form.querySelector('button[type=submit]')!.textContent).toBe('Refine results');
  await act(async () => form.requestSubmit());
  expect(body(4)).toEqual({ query: 'Make it lighter', mode: 'describe', previous: [initial] });
  expect(element.textContent).toContain('Light mystery');
  expect(element.querySelector('[role=alert]')).toBeNull();
  await ask('Historical fiction', 'Start new search');
  expect(body(5)).toEqual({ query: 'Historical fiction', mode: 'describe' });
  expect(element.textContent).not.toContain('Exclude horror');
  await click('Keywords');
  await ask('Le Guin', 'Search Scout');
  expect(body(6)).toEqual({ query: 'Le Guin' });
  await click('Describe');
  await ask('A space opera', 'Search Scout');
  expect(body(7)).toEqual({ query: 'A space opera', mode: 'describe' });
});

it('clears the current Scout search when opening My Scout votes', async () => {
  const scout = { slateId: 'external', results: [], missingRuntimes: false, interpretation: ['Exclude horror'] };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(scout))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ ...scout, interpretation: [] }));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === label)!.click());
  await click('Scout');
  await click('Describe');
  const query = element.querySelector<HTMLInputElement>('[name=query]')!;
  query.value = 'A mystery, no horror';
  await click('Search Scout');
  await click('My Scout votes');
  expect(element.textContent).not.toContain('Exclude horror');
  expect(element.textContent).not.toContain('Refine results');
  query.value = 'A fantasy novel';
  await act(async () => element.querySelector('form')!.requestSubmit());
  expect(JSON.parse(String(mock.mock.calls.at(-1)![1]!.body)))
    .toEqual({ query: 'A fantasy novel', mode: 'describe' });
});

it('clears a pending Scout refinement when the account changes', async () => {
  let finishRefinement!: (res: Response) => void;
  const refinement = new Promise<Response>(resolve => { finishRefinement = resolve; });
  const scout = { slateId: 'external', results: [], missingRuntimes: false };
  const next = { ...shelf, username: 'Lee', binding: 'second' };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ...scout, interpretation: ['Private first request'] }))
    .mockImplementationOnce(() => refinement)
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(next))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(scout));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === label)!.click());
  const ask = async (query: string, button: string) => {
    element.querySelector<HTMLInputElement>('[name=query]')!.value = query;
    await click(button);
  };
  await click('Scout');
  await click('Describe');
  await ask('Sam’s mystery', 'Search Scout');
  await ask('Make it lighter', 'Refine results');
  await click('Sign out');
  const login = element.querySelector('form')!;
  login.querySelector<HTMLInputElement>('[name=username]')!.value = 'Lee';
  login.querySelector<HTMLInputElement>('[name=password]')!.value = 'fixture';
  await act(async () => login.requestSubmit());
  await click('Scout');
  await click('Describe');
  await act(async () => finishRefinement(Response.json({ ...scout, interpretation: ['Private late response'] })));
  expect(element.textContent).toContain('Lee’s shelf');
  expect(element.textContent).not.toContain('Private');
  expect(element.textContent).not.toContain('Refine results');
  await ask('A detective novel', 'Search Scout');
  const [, init] = mock.mock.calls.at(-1)!;
  expect(new Headers(init!.headers).get('x-listener-binding')).toBe('second');
  expect(JSON.parse(String(init!.body))).toEqual({ query: 'A detective novel', mode: 'describe' });
});

it('caps Scout refinements and keeps the full chain of prior turns', async () => {
  const requests: unknown[] = [];
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementation(async (_, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ slateId: 'external', results: [], missingRuntimes: false });
    });
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === label)!.click());
  await click('Scout');
  await click('Describe');
  const turns = ['A mystery by the sea', 'Make it lighter', 'Under ten hours', 'No horror'];
  for (const [index, query] of turns.entries()) {
    element.querySelector<HTMLInputElement>('[name=query]')!.value = query;
    await click(index ? 'Refine results' : 'Search Scout');
  }
  expect(requests).toEqual(turns.map((query, index) => ({
    query, mode: 'describe', ...(index ? { previous: turns.slice(0, index).map(query => ({ query })) } : {}),
  })));
  expect(mock).toHaveBeenCalledTimes(6);
  expect(element.textContent).not.toContain('Refine results');
  expect(element.textContent).toContain('Start new search');
});

it('shows the source of an inherited vote and refreshes the shelf when it is removed in Scout', async () => {
  let resolveForget!: (res: Response) => void;
  const pending = new Promise<Response>(resolve => { resolveForget = resolve; });
  const inherited = { ...shelf, books: [{ ...shelf.books[0], verdict: 'accepted', fromScout: true }] };
  const refreshed = { ...shelf, slateId: 'refreshed' };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(inherited))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json([{ slateId: 'scout', providerId: 4, title: 'Seaside', author: 'Leaf', verdict: 'accepted' }]))
    .mockImplementationOnce(() => pending)
    .mockResolvedValueOnce(Response.json(refreshed));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  await click('Library');
  expect(element.textContent).toContain('Liked in Scout');
  const liked = () => element.querySelector('button[aria-label^="More like this"]')!.getAttribute('aria-pressed');
  expect(liked()).toBe('true');
  await click('Scout');
  await click('My Scout votes');
  await click('Remove like');
  await click('Library');
  expect(element.textContent).toContain('My Scout votes');
  expect(mock).toHaveBeenCalledTimes(4);
  await act(async () => resolveForget(Response.json([])));
  expect(mock.mock.calls[4]![0]).toBe('/api/listener/refresh');
  expect(new Headers(mock.mock.calls[4]![1]!.headers).get('x-listener-binding')).toBe('first');
  expect(element.textContent).toContain('no active Scout votes');
  await click('Library');
  expect(element.textContent).not.toContain('Liked in Scout');
  expect(liked()).toBe('false');
});

it('restores an earlier rejection from My Scout votes without submitting a new search', async () => {
  const ref = { slateId: 'old', providerId: 3 };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json([{ ...ref, title: 'Harbor', author: 'Bay', verdict: 'rejected' }]))
    .mockResolvedValueOnce(Response.json([]));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  await click('Scout');
  await click('My Scout votes');
  expect(element.textContent).toContain('Harbor');
  await click('Restore title');
  expect(element.textContent).toContain('no active Scout votes');
  expect(mock.mock.calls[2]![0]).toBe('/api/listener/scout/history');
  expect(mock.mock.calls[3]![0]).toBe('/api/listener/scout/forget');
  expect(JSON.parse(String(mock.mock.calls[3]![1]!.body))).toEqual(ref);
});

it('signs in, updates preferences and removes private state on logout', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ...shelf, preferences: { ...shelf.preferences, genres: ['Mystery'] } }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  const form = element.querySelector('form')!;
  form.querySelector('input[name=username]')!.setAttribute('value', 'Sam');
  form.querySelector('input[name=password]')!.setAttribute('value', 'fixture');
  await act(async () => form.requestSubmit());
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toEqual({ username: 'Sam', password: 'fixture' });
  expect(element.textContent).toContain('Sam’s shelf');
  expect(element.textContent).toContain('Seaside');
  const details = element.querySelector('details')!;
  expect(details.open).toBe(false);
  details.querySelector('summary')!.click();
  expect(details.open).toBe(true);
  expect(details.textContent).toContain('votes and preferences carry more weight');
  expect(Array.from(details.querySelectorAll('dd'), item => item.textContent)).toEqual(['2', '1', '7', '4']);
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  element.querySelector<HTMLInputElement>('input[name=genres]')!.value = 'Mystery';
  await act(async () => element.querySelector('form')!.requestSubmit());
  const init = fetchMock.mock.calls[4]![1]!;
  expect(new Headers(init.headers).get('x-listener-binding')).toBe('first');
  expect(JSON.parse(String(init.body)).preferences.genres).toEqual(['Mystery']);
  await act(async () => element.querySelector<HTMLButtonElement>('header button')!.click());
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).not.toContain('Sam');
  expect(element.querySelector('details')).toBeNull();
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/listener/shown')).toHaveLength(1);
  expect(element.querySelector<HTMLInputElement>('input[name=password]')!.value).toBe('');
});

it('offers logout after a valid sign-in followed by a failed library sync', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  element.querySelector<HTMLInputElement>('input[name=username]')!.value = 'Sam';
  element.querySelector<HTMLInputElement>('input[name=password]')!.value = 'fixture';
  await act(async () => element.querySelector('form')!.requestSubmit());
  expect(element.textContent).toContain('Retry');
  expect(element.querySelector('input[name=password]')).toBeNull();
  await act(async () => element.querySelector<HTMLButtonElement>('header button')!.click());
  expect(fetchMock.mock.calls[3]![0]).toBe('/api/listener/logout');
  expect(element.querySelector('input[name=password]')).toBeTruthy();
});

it('hides stale titles when ABS no longer allows a book', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[title="Save"]')!.click());
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).toContain('Sign out');
});

it('clears a stale tab on a rejected vote and never sends a listener ID', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[title="More like this"]')!.click());
  expect(JSON.parse(String(fetchMock.mock.calls[2]![1]!.body))).toEqual({
    type: 'vote', bookId: 'one', verdict: 'accepted', slateId: shelf.slateId,
  });
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).toContain('Please sign in again');
});

it('tracks visible picks once and attributes only For you votes to the displayed list', async () => {
  const next = { ...shelf, slateId: 'f9c15743-32c5-4797-9ed9-47f534650e2b',
    books: [{ ...shelf.books[0], saved: true }] };
  const requests: { path: string; binding: string | null; body: unknown }[] = [];
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    if (path === '/api/listener/open') return Response.json(shelf);
    requests.push({ path, binding: new Headers(init?.headers).get('x-listener-binding'),
      body: JSON.parse(String(init?.body)) });
    if (path === '/api/listener/shown') throw new Error('Offline');
    return Response.json(next);
  });
  const element = await render();
  const click = async (title: string) => act(async () => {
    const buttons = Array.from(element.querySelectorAll('button'));
    buttons.find(button => button.title === title || button.textContent === title)!.click();
  });
  expect(requests).toEqual([]);
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(requests).toEqual([{ path: '/api/listener/shown', binding: 'first', body: { slateId: shelf.slateId } }]);
  await click('Library');
  await click('Save');
  await click('More like this');
  await click('Saved');
  await click('Less like this');
  expect(requests.slice(1).map(request => request.body)).toEqual([
    { type: 'save', bookId: 'one', saved: true },
    { type: 'vote', bookId: 'one', verdict: 'accepted' },
    { type: 'vote', bookId: 'one', verdict: 'rejected' },
  ]);
  await click('For you');
  await click('More like this');
  expect(requests.slice(4)).toEqual([
    { path: '/api/listener/shown', binding: 'first', body: { slateId: next.slateId } },
    { path: '/api/listener/change', binding: 'first',
      body: { type: 'vote', bookId: 'one', verdict: 'accepted', slateId: next.slateId } },
  ]);
  expect(element.querySelector('[role=alert]')).toBeNull();
});

it('does not track an empty list', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ ...shelf, recommendations: [] }));
  const element = await render();
  expect(element.textContent).toContain('No matching picks');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([401, 403, 404])('hides the current shelf when the impression receives HTTP %i', async status => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status }));
  const element = await render();
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).not.toContain('Sam');
  expect(element.querySelector('details')).toBeNull();
  if (status === 401) {
    expect(element.querySelector('input[name=password]')).toBeTruthy();
  } else {
    expect(element.textContent).toContain('Retry');
    expect(element.textContent).toContain('Sign out');
  }
});

it('keeps the current shelf on transient reporting errors', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  const element = await render();
  expect(element.textContent).toContain('Seaside');
  expect(element.querySelector('[role=alert]')).toBeNull();
});

const historyReview = {
  previewId: 'review-1', matched: 3, finished: 2, newSessions: 4, unmatched: 1,
  added: 2, updated: 1, removed: 0, removedExamples: [],
  examples: [{ title: 'At Sea', progress: 0.23, finished: false }],
};

it('ignores a late denial for a list that was replaced by a history review', async () => {
  let deny!: (response: Response) => void;
  const report = new Promise<Response>(resolve => { deny = resolve; });
  const refreshed = { ...shelf, slateId: 'f9c15743-32c5-4797-9ed9-47f534650e2b',
    books: [{ ...shelf.books[0], title: 'Coastline' }] };
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockImplementationOnce(() => report)
    .mockResolvedValueOnce(Response.json(historyReview))
    .mockResolvedValueOnce(Response.json(refreshed))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  const buttons = Array.from(element.querySelectorAll('button'));
  await act(async () => buttons.find(b => b.textContent === 'Library')!.click());
  await act(async () => buttons.find(b => b.textContent === 'Sync')!.click());
  expect(element.textContent).toContain('At Sea');
  await act(async () => deny(new Response(null, { status: 403 })));
  expect(element.textContent).toContain('At Sea');
  await act(async () => element.querySelector<HTMLButtonElement>('.ls-history .ls-primary')!.click());
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/listener/open', '/api/listener/shown', '/api/listener/sync/preview', '/api/listener/sync', '/api/listener/shown',
  ]);
  expect(element.textContent).toContain('Coastline');
  expect(element.querySelector('[role=alert]')).toBeNull();
});

it('hands root operator login off without calling /api/listener/open', async () => {
  const onOperatorLogin = vi.fn();
  const fetchMock = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'X-Audioshelf-Operator': '1' } }));
  const element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root.render(<StrictMode><ListenerApp onOperatorLogin={onOperatorLogin} /></StrictMode>));
  const form = element.querySelector('form')!;
  form.querySelector<HTMLInputElement>('input[name=username]')!.value = 'admin-root';
  form.querySelector<HTMLInputElement>('input[name=password]')!.value = 'fixture';
  await act(async () => form.requestSubmit());
  expect(onOperatorLogin).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/listener/open',
    '/api/listener/login',
  ]);
});

it('captures all three preference fields as chips and offers genre normalization hints', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({
      ...shelf,
      preferences: { genres: ['Science Fiction'], authors: ['Leaf'], avoid: ['Scary'], hideFinished: true },
    }));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());

  const setInput = (name: string, value: string) => {
    const input = element.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  };

  await act(async () => {
    setInput('genres', 'Sci-Fi,');
    setInput('authors', 'Leaf,');
    const avoid = setInput('avoid', 'Scary');
    avoid.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });

  expect(element.textContent).toContain('“Sci-Fi” matches Science Fiction');
  expect(element.textContent).toContain('“Scary” matches Horror');
  await act(async () => {
    Array.from(element.querySelectorAll<HTMLButtonElement>('.ls-chip-hint button'))
      .find((b) => b.textContent === 'Use Science Fiction')!
      .click();
  });

  await act(async () => element.querySelector('form')!.requestSubmit());
  const saveCall = fetchMock.mock.calls.find(([url]) => url === '/api/listener/change')!;
  expect(JSON.parse(String(saveCall[1]!.body))).toEqual({
    type: 'preferences',
    preferences: {
      genres: ['Science Fiction'],
      authors: ['Leaf'],
      avoid: ['Scary'],
      narrators: [],
      avoidNarrators: [],
      language: null,
      abridged: null,
      hideFinished: true,
    },
  });
});

it('suggests narrators from visible credits and submits empty preferences to clear saved choices', async () => {
  const credited = {
    ...shelf,
    books: [{ ...shelf.books[0], narrators: ['Avery Read', ' Morgan Voice '] }],
    preferences: { ...shelf.preferences, narrators: ['Previous favorite'], avoidNarrators: ['Previous exclusion'] },
  };
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(credited))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(credited));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  const form = element.querySelector('form')!;
  const input = form.querySelector<HTMLInputElement>('input[name=narrators]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  expect(element.textContent).toContain('Books with unknown narrators remain eligible');
  await act(async () => {
    input.focus();
    setValue.call(input, 'Mor');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const option = Array.from(form.querySelectorAll<HTMLButtonElement>('[role=option] button'))
    .find(button => button.textContent === 'Morgan Voice');
  expect(option).toBeTruthy();
  await act(async () => option!.click());
  for (const name of ['Previous favorite', 'Previous exclusion', 'Morgan Voice']) {
    await act(async () => form.querySelector<HTMLButtonElement>(`[aria-label="Remove ${name}"]`)!.click());
  }
  await act(async () => form.requestSubmit());
  const save = fetchMock.mock.calls.find(([url]) => url === '/api/listener/change')!;
  expect(JSON.parse(String(save[1]!.body))).toEqual({
    type: 'preferences', preferences: { ...shelf.preferences, narrators: [], avoidNarrators: [], language: null, abridged: null },
  });
});

it('shows ordered series picks with credits and progress, and searches visible metadata in Library and Saved', async () => {
  const book = { ...shelf.books[0], id: 'volume-2', title: 'Fogbound', saved: true, progress: 0.27,
    narrators: ['Avery Read'], series: 'Harbor Stories', seriesSequence: 2 };
  const other = { ...shelf.books[0], id: 'other', title: 'Forest Road', series: 'Woodland', seriesSequence: 1 };
  const withSeries = { ...shelf, books: [other, book], nextInSeries: [book.id, 'no-longer-visible', other.id],
    recommendations: [{ id: book.id, reason: 'Favorite narrator' }] };
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(withSeries))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(withSeries));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === label)!.click());
  const firstCard = () => element.querySelector('article')!;
  expect(firstCard().textContent).toContain('Favorite narrator');
  expect(firstCard().textContent).toContain('27% played');
  await click('Next in series');
  expect(Array.from(element.querySelectorAll('article h2'), title => title.textContent)).toEqual(['Fogbound', 'Forest Road']);
  expect(firstCard().textContent).toContain('Next in your series');
  expect(firstCard().textContent).toContain('27% played');
  expect(firstCard().textContent).toContain('Narrated by Avery Read');
  expect(firstCard().textContent).toContain('Harbor Stories · Book 2');
  await act(async () => firstCard().querySelector<HTMLButtonElement>('button[title="More like this"]')!.click());
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/listener/shown')).toHaveLength(1);
  expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1]!.body)))
    .toEqual({ type: 'vote', bookId: book.id, verdict: 'accepted' });
  for (const [tab, term] of [['Library', 'Avery Read'], ['Saved', 'Harbor Stories']]) {
    await click(tab);
    const input = element.querySelector<HTMLInputElement>('[aria-label="Search books"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, term);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(Array.from(element.querySelectorAll('article h2'), title => title.textContent)).toEqual(['Fogbound']);
  }
});

it('shows a next-in-series empty state for an older shelf response', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  await act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === 'Next in series')!.click());
  expect(element.textContent).toContain('No next volumes found');
  expect(element.querySelector('article')).toBeNull();
});

it('saves narrator names with commas directly from uncommitted form fields', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(shelf));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  const form = element.querySelector('form')!;
  await act(async () => {
    for (const [name, value] of [['narrators', 'Bray, R.C.'], ['avoidNarrators', 'Reader, A.']]) {
      const input = form.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await act(async () => form.requestSubmit());
  const save = fetchMock.mock.calls.find(([url]) => url === '/api/listener/change')!;
  expect(JSON.parse(String(save[1]!.body)).preferences).toEqual({
    ...shelf.preferences, narrators: ['Bray, R.C.'], avoidNarrators: ['Reader, A.'], language: null, abridged: null,
  });
});

function chooseEdition(element: HTMLElement, name: 'language' | 'abridged', value: string) {
  const select = element.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

it('preserves a saved language outside the visible catalog and submits false or explicit clears', async () => {
  const withEdition = { ...shelf, preferences: { ...shelf.preferences, language: 'Spanish', abridged: true },
    books: [{ ...shelf.books[0], language: 'English' }] };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(withEdition))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementation(async () => Response.json(withEdition));
  const element = await render();
  const open = () => act(async () => element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  await open();
  expect(element.querySelector<HTMLSelectElement>('select[name=language]')!.value).toBe('Spanish');
  await act(async () => {
    chooseEdition(element, 'language', 'English');
    chooseEdition(element, 'abridged', 'false');
    element.querySelector('form')!.requestSubmit();
  });
  await open();
  await act(async () => {
    chooseEdition(element, 'language', '');
    chooseEdition(element, 'abridged', '');
    element.querySelector('form')!.requestSubmit();
  });
  expect(mock.mock.calls.filter(([url]) => url === '/api/listener/change')
    .map(([, init]) => JSON.parse(String(init!.body)).preferences)).toMatchObject([
    { language: 'English', abridged: false }, { language: null, abridged: null },
  ]);
});

it('filters Library and Saved temporarily and shows known edition metadata', async () => {
  const books = [
    { ...shelf.books[0], language: 'English', abridged: false, saved: true },
    { ...shelf.books[0], id: 'two', title: 'Bridge', language: 'French', abridged: true, saved: true },
    { ...shelf.books[0], id: 'three', title: 'Dunes', saved: true },
  ];
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ ...shelf, books }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  const click = (text: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === text)!.click());
  const titles = () => Array.from(element.querySelectorAll('article h2'), title => title.textContent);
  await click('Library');
  await act(async () => chooseEdition(element, 'abridged', 'false'));
  expect(titles()).toEqual(['Seaside']);
  expect(element.querySelector('article')!.textContent).toContain('English · Unabridged');
  await click('Saved');
  expect(titles()).toEqual(['Seaside', 'Bridge', 'Dunes']);
  await act(async () => chooseEdition(element, 'language', 'French'));
  expect(titles()).toEqual(['Bridge']);
  expect(mock).toHaveBeenCalledTimes(2);
});

it('sends edition constraints for both Scout modes and preserves them in refinement history', async () => {
  const result = { slateId: 'external', results: [{ providerId: 37, title: 'Harbor', author: 'Bay',
    language: 'French', abridged: false, verdict: null }] };
  const mock = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ ...shelf, scoutLanguages: ['French'] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementation(async () => Response.json(result));
  const element = await render();
  const click = (text: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === text)!.click());
  const ask = (query: string, language: string, abridged: string) => act(async () => {
    chooseEdition(element, 'language', language);
    chooseEdition(element, 'abridged', abridged);
    element.querySelector<HTMLInputElement>('[name=query]')!.value = query;
    element.querySelector('form')!.requestSubmit();
  });
  await click('Scout');
  await ask('Harbor', 'French', 'false');
  expect(element.querySelector('article')!.textContent).toContain('French · Unabridged');
  await ask('Mystery', '', '');
  await click('Describe');
  await ask('A coastal mystery', 'French', 'false');
  await ask('Make it lighter', '', '');
  expect(mock.mock.calls.filter(([url]) => url === '/api/listener/scout')
    .map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
    { query: 'Harbor', language: 'French', abridged: false },
    { query: 'Mystery' },
    { query: 'A coastal mystery', mode: 'describe', language: 'French', abridged: false },
    { query: 'Make it lighter', mode: 'describe', previous: [
      { query: 'A coastal mystery', language: 'French', abridged: false },
    ] },
  ]);
});

it('browses Top charts in Scout, filters owned books, switches sources, and hands off to Keyword search', async () => {
  const chartsPayload = {
    fetchedAt: Date.now(),
    sources: [
      {
        id: 'audible',
        label: 'Audible',
        status: 'ready',
        attributionUrl: 'https://www.audible.com/charts/best',
        publicationDate: null,
        books: [
          {
            rank: 1,
            title: 'Owned Chart Hit',
            author: 'Leaf',
            coverUrl: null,
            description: 'Already in your library.',
            storeUrl: 'https://www.audible.com/pd/B000000001',
            inLibrary: true,
            finished: false,
            note: 'You listened to this author',
          },
          {
            rank: 2,
            title: 'Harbor Light',
            author: 'Bay Author',
            coverUrl: null,
            description: 'A fresh mystery pick.',
            storeUrl: null,
            inLibrary: false,
            finished: false,
            note: 'Favorite author',
          },
        ],
      },
      {
        id: 'apple',
        label: 'Apple Books',
        status: 'stale',
        attributionUrl: 'https://books.apple.com/us/charts/audiobooks',
        publicationDate: '2026-12-01',
        books: [
          {
            rank: 1,
            title: 'Apple Pick',
            author: 'Orchard Writer',
            coverUrl: null,
            description: null,
            storeUrl: null,
            inLibrary: false,
            finished: false,
            note: null,
          },
        ],
      },
    ],
  };

  const mock = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(chartsPayload))
    .mockResolvedValueOnce(Response.json({
      slateId: 'chart-search',
      results: [{ providerId: 88, title: 'Harbor Light', author: 'Bay Author', genre: 'Mystery', durationSeconds: 3600, reason: 'Favorite author', verdict: null }],
      missingRuntimes: false,
    }));

  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find((b) => b.textContent === label)!.click());

  await click('Scout');
  await click('Top charts');

  expect(mock.mock.calls[2]![0]).toBe('/api/listener/scout/charts');
  expect(new Headers(mock.mock.calls[2]![1]!.headers).get('x-listener-binding')).toBe('first');
  expect(element.textContent).toContain('Owned Chart Hit');
  expect(element.textContent).toContain('In your library');
  expect(element.textContent).toContain('Harbor Light');
  expect(element.textContent).toContain('Favorite author');

  // Toggle hide owned books.
  const hideOwned = element.querySelector<HTMLInputElement>('.ls-chart-toggle input[type=checkbox]')!;
  await act(async () => hideOwned.click());
  expect(element.textContent).not.toContain('Owned Chart Hit');
  expect(element.textContent).toContain('Harbor Light');

  // Switch source tab to Apple Books (shows stale notice).
  await click('Apple Books (1)');
  expect(element.textContent).toContain('Showing cached chart while this source refreshes.');
  expect(element.textContent).toContain('Apple Pick');

  // Switch back to Audible and hand off "Harbor Light" to Keyword search.
  await click('Audible (2)');
  const searchBtn = Array.from(element.querySelectorAll('button')).find((b) => b.textContent === 'Search in Scout')!;
  await act(async () => searchBtn.click());
  expect(mock.mock.calls[3]![0]).toBe('/api/listener/scout');
  expect(JSON.parse(String(mock.mock.calls[3]![1]!.body))).toEqual({ query: 'Harbor Light Bay Author' });
  expect(element.textContent).toContain('60 min');
});

it('handles Top charts 503 failure and 401 denial safely', async () => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));

  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find((b) => b.textContent === label)!.click());

  await click('Scout');
  await click('Top charts');
  expect(element.querySelector('[role=alert]')?.textContent).toContain('Could not load top charts');

  await click('Refresh charts');
  expect(element.querySelector('input[name=password]')).toBeTruthy();
  expect(element.textContent).not.toContain('Sam');
});

it('handles Top charts 429, 403, unavailable notice, cover error hiding, and Scout restore cache invalidation', async () => {
  const chartsWithCover = {
    fetchedAt: Date.now(),
    sources: [
      {
        id: 'audible',
        label: 'Audible',
        status: 'unavailable',
        attributionUrl: 'https://www.audible.com/charts/best',
        publicationDate: null,
        books: [],
      },
      {
        id: 'apple',
        label: 'Apple Books',
        status: 'ready',
        attributionUrl: 'https://books.apple.com/us/charts/audiobooks',
        publicationDate: null,
        books: [
          {
            rank: 1,
            title: 'Cover Book',
            author: 'Leaf',
            coverUrl: 'https://cdn.example.com/broken.jpg',
            description: 'Book desc',
            storeUrl: 'https://books.apple.com/us/audiobook/id9',
            inLibrary: true,
            finished: true,
            note: null,
          },
        ],
      },
    ],
  };

  let chartsCalls = 0;
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path === '/api/listener/open') return Response.json(shelf);
    if (path === '/api/listener/shown') return new Response(null, { status: 204 });
    if (path === '/api/listener/refresh') return Response.json(shelf);
    if (path === '/api/listener/scout/history') {
      return Response.json([{ slateId: 's1', providerId: 9, title: 'Restored', author: 'Bay', verdict: 'rejected' }]);
    }
    if (path === '/api/listener/scout/forget') return Response.json([]);
    if (path === '/api/listener/scout/charts') {
      chartsCalls += 1;
      if (chartsCalls === 1) return new Response(null, { status: 429 });
      if (chartsCalls === 2 || chartsCalls === 3) return Response.json(chartsWithCover);
      return new Response(null, { status: 403 });
    }
    throw new Error(`Unexpected fetch: ${path}`);
  });

  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find((b) => b.textContent === label)!.click());

  await click('Scout');
  await click('Top charts');
  expect(element.querySelector('[role=alert]')?.textContent).toContain('Too many chart refreshes');

  await click('Refresh charts');
  expect(element.textContent).toContain('This chart is temporarily unavailable.');
  await click('Apple Books (1)');
  expect(element.textContent).toContain('Finished');
  expect(element.textContent).not.toContain('In your library');
  const img = element.querySelector<HTMLImageElement>('img.ls-chart-cover')!;
  expect(img.hidden).toBe(false);
  await act(async () => { img.dispatchEvent(new Event('error')); });
  expect(img.hidden).toBe(true);
  const storeLink = element.querySelector<HTMLAnchorElement>('a[href="https://books.apple.com/us/audiobook/id9"]')!;
  expect(storeLink.getAttribute('rel')).toBe('noreferrer');

  // Restoring a hidden Scout vote invalidates cached charts so switching back refetches.
  await click('Keywords');
  await click('My Scout votes');
  await click('Restore title');
  const chartCallsBefore = mock.mock.calls.filter(([url]) => url === '/api/listener/scout/charts').length;
  await click('Top charts');
  expect(mock.mock.calls.filter(([url]) => url === '/api/listener/scout/charts').length).toBe(chartCallsBefore + 1);

  await click('Refresh charts');
  expect(element.textContent).toContain('Your library access changed');
});

it('keeps first import optional, cancels without syncing and confirms only the refreshed review', async () => {
  const initial = { ...shelf, syncedAt: null, recommendations: [] };
  const stale = { ...historyReview, previewId: 'review-2', removed: 1, removedExamples: ['Lost at Sea'] };
  let attempts = 0;
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url === '/api/listener/open' || url === '/api/listener/refresh') return Response.json(initial);
    expect(new Headers(init?.headers).get('x-listener-binding')).toBe('first');
    if (url === '/api/listener/sync/preview') return Response.json(historyReview);
    expect(url).toBe('/api/listener/sync');
    return ++attempts === 1 ? Response.json(stale, { status: 409 }) : Response.json({ ...shelf, recommendations: [] });
  });
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  expect(element.textContent).toContain('History not imported');
  expect(mock).toHaveBeenCalledTimes(1);
  await click('Review history');
  expect(element.textContent).toContain('At Sea');
  expect(element.textContent).toContain('23%');
  expect(element.textContent).toContain('1 book is missing');
  await click('Cancel');
  expect(element.textContent).not.toContain('At Sea');
  expect(attempts).toBe(0);
  await click('Review history');
  await click('Import history');
  expect(element.querySelector('[role=alert]')?.textContent).toContain('Check the new preview');
  expect(element.textContent).toContain('Lost at Sea');
  expect(attempts).toBe(1);
  await click('Import history');
  expect(element.textContent).not.toContain('Lost at Sea');
  expect(mock.mock.calls.filter(([url]) => url === '/api/listener/sync')
    .map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ previewId: 'review-1' }, { previewId: 'review-2' }]);
});

it('warns before clearing progress and drops the private preview on access denial', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ ...shelf, recommendations: [] }))
    .mockResolvedValueOnce(Response.json({ ...historyReview, matched: 0, added: 0, updated: 0, finished: 0,
      removed: 1, removedExamples: ['Private title'], examples: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  await click('Sync');
  expect(element.textContent).toContain('All visible saved progress will be cleared');
  await click('Clear saved progress');
  expect(element.textContent).not.toContain('Private title');
  expect(element.textContent).toContain('Please sign in again');
});

it('allows confirming a sync with only missing books and no matched changes', async () => {
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ ...shelf, recommendations: [] }))
    .mockResolvedValueOnce(Response.json({ ...historyReview, matched: 0, added: 0, updated: 0, finished: 0,
      newSessions: 0, examples: [] }))
    .mockResolvedValueOnce(Response.json({ ...shelf, recommendations: [], sync: { matched: 0, unmatched: 1 } }));
  const element = await render();
  const click = (label: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  await click('Sync');
  expect(element.textContent).toContain('No matching history');
  await click('Confirm sync');
  expect(mock.mock.calls[2][0]).toBe('/api/listener/sync');
  expect(element.textContent).toContain('Missing books can contribute');
});

const manual = { ...shelf, recommendations: [], schedule: {
  state: 'off', available: true, hours: null, nextRunAt: null, lastAttemptAt: null,
} };

it('requires explicit enrollment and immediately clears the password, then supports revocation', async () => {
  const active = { ...manual, schedule: {
    state: 'enabled', hours: 6, available: true, nextRunAt: 9000000, lastAttemptAt: null,
  } };
  const fetchMock = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(manual))
    .mockResolvedValueOnce(new Response(null, { status: 422 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(active))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  const toggle = () => act(async () => element.querySelector<HTMLButtonElement>('.ls-schedule > button')!.click());
  expect(element.textContent).toContain('Scheduled sync · Off');
  await toggle();
  expect(element.textContent).toContain('even after signing out');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const form = element.querySelector<HTMLFormElement>('.ls-schedule form')!;
  const field = form.querySelector<HTMLInputElement>('input[type=password]')!;
  field.value = 'incorrect';
  await act(async () => form.requestSubmit());
  expect(field.value).toBe('');
  expect(element.textContent).toContain('Check your Audiobookshelf password');
  field.value = 'fixture';
  form.querySelector('select')!.value = '6';
  await act(async () => form.requestSubmit());
  expect(element.textContent).toContain('Every 6 hours');
  expect(element.textContent).toContain('Next sync');
  expect(element.textContent).not.toContain('fixture');
  await toggle();
  await act(async () => element.querySelector<HTMLButtonElement>('.ls-schedule .ls-panel button')!.click());
  expect(element.textContent).toContain('Scheduled sync · Off');
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/listener/schedule');
  const changes = fetchMock.mock.calls.filter(([url]) => url === '/api/listener/schedule');
  expect(changes.every(([, init]) => new Headers(init?.headers).get('x-listener-binding') === 'first')).toBe(true);
  expect(changes.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { enabled: true, hours: 24, password: 'incorrect' },
    { enabled: true, hours: 6, password: 'fixture' },
    { enabled: false },
  ]);
});

it.each([
  ['retry', 'Sync failed'],
  ['reconnect', 'Background access ended'],
  ['review', 'Progress would be removed'],
])('surfaces scheduled import state %s even with the controls collapsed', async (state, text) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    ...manual, schedule: { ...manual.schedule, state, hours: 24 },
  }));
  const element = await render();
  expect(element.querySelector('.ls-schedule [role=status]')?.textContent).toContain(text);
  expect(element.querySelector('.ls-schedule form')).toBeNull();
});

it.each([
  [false, 123, 'administrator'],
  [true, null, 'confirm your first import'],
])('does not solicit credentials until setup and initial import are complete', async (available, syncedAt, text) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    ...manual, syncedAt, schedule: { ...manual.schedule, available },
  }));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('.ls-schedule > button')!.click());
  expect(element.textContent).toContain(text as string);
  expect(element.querySelector('input[type=password]')).toBeNull();
});

it('binds private Desk to the listener, sends only new text, reopens history and confirms deletion', async () => {
  const summary = { id: 'private', title: 'Mystery under 10 hours', version: 1 };
  const thread = { id: summary.id, turns: [{ question: summary.title, answer: 'One match',
    picks: [{ id: 'one', title: 'Seaside', author: 'Leaf', reason: 'Matches mystery', durationSeconds: 3600 }] }] };
  const history = { threads: [summary], thread };
  const empty = { threads: [], thread: null };
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(Response.json({ ...history, threads: [summary, { ...summary, id: 'b', title: 'Later revoked' }] }))
    .mockResolvedValueOnce(Response.json({ ...history, error: 'Try another author' }, { status: 422 }))
    .mockResolvedValueOnce(Response.json(history))
    .mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const element = await render();
  const click = (text: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === text)!.click());
  const sent = () => {
    const [url, init] = mock.mock.calls.at(-1)!;
    expect(url).toBe('/api/listener/desk');
    expect(new Headers(init!.headers).get('x-listener-binding')).toBe(shelf.binding);
    return JSON.parse(String(init!.body));
  };
  await click('Desk');
  expect(sent()).toEqual({ action: 'list' });
  await click(summary.title);
  await click('Send');
  expect(sent()).toEqual({ action: 'send', message: summary.title });
  expect(element.textContent).toContain('Seaside');
  expect(element.textContent).toContain('60 min');
  expect(element.textContent).toContain('Later revoked');
  const input = element.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'by A or B');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Send');
  expect(sent()).toEqual({ action: 'send', message: 'by A or B', thread: { id: 'private', version: 1 } });
  expect(element.textContent).toContain('Try another author');
  expect(element.textContent).not.toContain('Later revoked');
  expect(input.value).toBe('by A or B');
  await click('New conversation');
  expect(element.textContent).not.toContain('Seaside');
  await click(summary.title);
  expect(sent()).toEqual({ action: 'open', id: 'private' });
  await act(async () => element.querySelector<HTMLButtonElement>('[aria-label^="Delete conversation"]')!.click());
  expect(sent().action).toBe('open');
  await click('Delete');
  expect(sent()).toEqual({ action: 'delete', id: 'private', version: 1 });
  expect(element.textContent).not.toContain('Seaside');
  await click(summary.title);
  await click('Send');
  expect(element.textContent).not.toContain('Sam');
  expect(element.textContent).not.toContain('Private Desk');
});

it('ignores late private Desk responses after signing out', async () => {
  let complete!: (res: Response) => void;
  const pending = new Promise<Response>(resolve => { complete = resolve; });
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const element = await render();
  const click = (text: string) => act(async () =>
    Array.from(element.querySelectorAll('button')).find(button => button.textContent === text)!.click());
  await click('Desk');
  await click('Sign out');
  await act(async () => complete(Response.json({ threads: [{ id: 'private', title: 'old title', version: 1 }], thread: null })));
  expect(element.textContent).not.toContain('old title');
  expect(element.querySelector('input[name=password]')).toBeTruthy();
});
