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
    durationSeconds: 3600, genre: 'Mystery', verdict: null, reason: 'Favorite author' }] };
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

it('ignores a late denial after Library receives a new list that has not yet been shown', async () => {
  let deny!: (response: Response) => void;
  const report = new Promise<Response>(resolve => { deny = resolve; });
  const refreshed = { ...shelf, slateId: 'f9c15743-32c5-4797-9ed9-47f534650e2b',
    books: [{ ...shelf.books[0], title: 'Coastline' }] };
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockImplementationOnce(() => report)
    .mockResolvedValueOnce(Response.json(refreshed));
  const element = await render();
  const buttons = Array.from(element.querySelectorAll('button'));
  await act(async () => buttons.find(b => b.textContent === 'Library')!.click());
  await act(async () => buttons.find(b => b.textContent === 'Sync')!.click());
  expect(element.textContent).toContain('Coastline');
  await act(async () => deny(new Response(null, { status: 403 })));
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/listener/open', '/api/listener/shown', '/api/listener/sync',
  ]);
  expect(element.textContent).toContain('Coastline');
  expect(element.querySelector('[role=alert]')).toBeNull();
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
      hideFinished: true,
    },
  });
});
