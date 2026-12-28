/* @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import ListenerApp from './ListenerApp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const shelf = {
  username: 'Sam', binding: 'first', syncedAt: 120000,
  preferences: { genres: [], authors: [], avoid: [], hideFinished: true },
  taste: { available: false, positives: 0, minimum: 5, finished: 0 },
  books: [{ id: 'one', title: 'Seaside', author: 'Leaf', genres: ['Mystery'], saved: false }],
  recommendations: [{ id: 'one', reason: 'From your library' }],
};

async function render() {
  const element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root.render(<ListenerApp />));
  return element;
}

it('signs in, updates preferences and removes private state on logout', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(shelf))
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
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  element.querySelector<HTMLInputElement>('input[name=genres]')!.value = 'Mystery';
  await act(async () => element.querySelector('form')!.requestSubmit());
  const init = fetchMock.mock.calls[3]![1]!;
  expect(new Headers(init.headers).get('x-listener-binding')).toBe('first');
  expect(JSON.parse(String(init.body)).preferences.genres).toEqual(['Mystery']);
  await act(async () => element.querySelector<HTMLButtonElement>('header button')!.click());
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).not.toContain('Sam');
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
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[title="Save"]')!.click());
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).toContain('Sign out');
});

it('clears a stale tab on a rejected vote and never sends a listener ID', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(shelf))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const element = await render();
  await act(async () => element.querySelector<HTMLButtonElement>('button[title="More like this"]')!.click());
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toEqual({ type: 'vote', bookId: 'one', verdict: 'accepted' });
  expect(element.textContent).not.toContain('Seaside');
  expect(element.textContent).toContain('Please sign in again');
});
