/* @vitest-environment jsdom */
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useOperatorSession } from './auth/OperatorSessionContext.js';
import { AppGate } from './AppGate.js';

vi.mock('./App.js', () => ({
  App: function MockOperatorApp() {
    const { canSignOut, signingOut, signOut } = useOperatorSession();
    return (
      <div data-testid="operator-app">
        <span>Operator view</span>
        {canSignOut && (
          <button type="button" disabled={signingOut} onClick={() => void signOut()}>
            Sign out
          </button>
        )}
      </div>
    );
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient();
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  queryClient.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function renderGate() {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppGate />
      </QueryClientProvider>,
    );
  });
  return container;
}

it('routes root login straight to operator view without calling /open, clears cache on Sign out', async () => {
  const calls: string[] = [];
  queryClient.setQueryData(['books'], [{ id: 'stale' }]);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    calls.push(path);
    if (path === '/api/listener/mode') {
      const modeCalls = calls.filter((c) => c === '/api/listener/mode').length;
      return Response.json(
        modeCalls === 1
          ? { enabled: true, operator: false, authSource: 'none' }
          : { enabled: true, operator: true, authSource: 'abs-root' },
      );
    }
    if (path === '/api/listener/open') {
      return new Response(null, { status: 401 });
    }
    if (path === '/api/listener/login') {
      return new Response(null, { status: 204, headers: { 'X-Audioshelf-Operator': '1' } });
    }
    if (path === '/api/listener/logout') {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${path}`);
  });

  const container = await renderGate();
  let form: HTMLFormElement | null = null;
  for (let i = 0; i < 40 && !form; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    form = container.querySelector('form');
  }
  expect(form).toBeTruthy();
  form!.querySelector<HTMLInputElement>('input[name=username]')!.value = 'admin-root';
  form!.querySelector<HTMLInputElement>('input[name=password]')!.value = 'secret';

  const openCountBeforeLogin = calls.filter((c) => c === '/api/listener/open').length;
  await act(async () => {
    form!.requestSubmit();
  });

  expect(calls.filter((c) => c === '/api/listener/open').length).toBe(openCountBeforeLogin);
  expect(container.querySelector('[data-testid="operator-app"]')).toBeTruthy();
  expect(container.textContent).not.toMatch(/listening shelf|switch to listener/i);

  const signOutButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Sign out')!;
  expect(signOutButton).toBeTruthy();
  await act(async () => {
    signOutButton.click();
  });

  expect(calls).toContain('/api/listener/logout');
  expect(queryClient.getQueryData(['books'])).toBeUndefined();
  expect(container.querySelector('[data-testid="operator-app"]')).toBeNull();
  expect(container.querySelector('input[name=password]')).toBeTruthy();
});

it('hides Sign out for non-root authSource values', async () => {
  for (const authSource of ['oidc', 'none'] as const) {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ enabled: authSource === 'oidc', operator: true, authSource }),
    );
    const container = await renderGate();
    expect(container.querySelector('[data-testid="operator-app"]')).toBeTruthy();
    expect(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Sign out')).toBeUndefined();
    act(() => root.unmount());
    document.body.replaceChildren();
  }
});

it('keeps operator view mounted and shows an alert if Sign out fails (network or HTTP 500)', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url) === '/api/listener/mode') {
      return Response.json({ enabled: true, operator: true, authSource: 'abs-root' });
    }
    return new Response(null, { status: 500 });
  });

  const container = await renderGate();
  const signOutButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Sign out')!;
  await act(async () => {
    signOutButton.click();
  });

  expect(container.querySelector('[data-testid="operator-app"]')).toBeTruthy();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not sign out');
});

it('re-checks mode on BroadcastChannel clear when signed in as abs-root', async () => {
  const modeResponses = [
    { enabled: true, operator: true, authSource: 'abs-root' },
    { enabled: true, operator: false, authSource: 'none' },
  ];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url) === '/api/listener/mode') {
      return Response.json(modeResponses.shift() ?? { enabled: true, operator: false, authSource: 'none' });
    }
    return new Response(null, { status: 401 });
  });

  const container = await renderGate();
  expect(container.querySelector('[data-testid="operator-app"]')).toBeTruthy();

  const peer = new BroadcastChannel('audioshelf-listener');
  await act(async () => {
    peer.postMessage('clear');
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  peer.close();

  expect(container.querySelector('[data-testid="operator-app"]')).toBeNull();
});

it('shows an error state when /api/listener/mode fails', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 500 }));
  const container = await renderGate();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not load AudioShelf');
});
