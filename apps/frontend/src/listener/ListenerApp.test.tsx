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
