import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { App } from './App.js';
import { OperatorSessionContext } from './auth/OperatorSessionContext.js';

const ListenerApp = React.lazy(() => import('./listener/ListenerApp.js'));

type AuthSource = 'none' | 'oidc' | 'abs-root';

// Decide the surface before mounting providers that fetch global activity,
// open the operator socket, or restore old conversations.
export function AppGate() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'loading' | 'listener' | 'operator' | 'error'>('loading');
  const [authSource, setAuthSource] = useState<AuthSource>('none');
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const channelRef = useRef<BroadcastChannel | null>(null);
  const activeRef = useRef(true);
  const generationRef = useRef(0);

  const refreshMode = useCallback(async () => {
    const seq = ++generationRef.current;
    try {
      const response = await fetch('/api/listener/mode', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const config = await response.json();
      if (typeof config.enabled !== 'boolean') throw new Error();
      if (!activeRef.current || seq !== generationRef.current) return;
      const isOperator = !config.enabled || config.operator === true;
      const source: AuthSource = config.authSource === 'abs-root' || config.authSource === 'oidc'
        ? config.authSource
        : 'none';
      setAuthSource(isOperator ? source : 'none');
      setSignOutError('');
      setMode(isOperator ? 'operator' : 'listener');
    } catch {
      if (activeRef.current && seq === generationRef.current) setMode('error');
    }
  }, []);

  useEffect(() => {
    activeRef.current = true;
    void refreshMode();
    return () => { activeRef.current = false; };
  }, [refreshMode]);

  useEffect(() => {
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('audioshelf-listener') : null;
    channelRef.current = channel;
    if (channel) {
      channel.onmessage = () => {
        if (authSource === 'abs-root' || mode === 'listener') void refreshMode();
      };
    }
    return () => {
      channel?.close();
      channelRef.current = null;
    };
  }, [authSource, mode, refreshMode]);

  const signOut = useCallback(async () => {
    const seq = ++generationRef.current;
    setSigningOut(true);
    setSignOutError('');
    try {
      const res = await fetch('/api/listener/logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Audioshelf-Listener': '1' },
        body: '{}',
      });
      if (res.ok || res.status === 401) {
        queryClient.clear();
        channelRef.current?.postMessage('clear');
        if (activeRef.current && seq === generationRef.current) {
          setAuthSource('none');
          setMode('listener');
        }
      } else if (activeRef.current && seq === generationRef.current) {
        setSignOutError('Could not sign out. Please try again.');
      }
    } catch {
      if (activeRef.current && seq === generationRef.current) {
        setSignOutError('Could not reach AudioShelf to sign out. Please try again.');
      }
    } finally {
      if (activeRef.current) setSigningOut(false);
    }
  }, [queryClient]);

  const operatorSession = useMemo(
    () => ({ canSignOut: authSource === 'abs-root', signingOut, signOut }),
    [authSource, signingOut, signOut],
  );

  if (mode === 'error') return <p role="alert">Could not load AudioShelf. <button onClick={() => location.reload()}>Retry</button></p>;
  if (mode === 'operator') {
    return (
      <OperatorSessionContext.Provider value={operatorSession}>
        {signOutError && (
          <div role="alert" style={{ padding: '8px 16px', background: '#fbeaea', color: '#913737', textAlign: 'center', fontSize: 13 }}>
            {signOutError}
          </div>
        )}
        <App />
      </OperatorSessionContext.Provider>
    );
  }
  if (mode === 'listener') {
    if (!window.isSecureContext) return <p role="alert">Open AudioShelf over HTTPS to sign in.</p>;
    return (
      <React.Suspense fallback={<p>Loading your shelf…</p>}>
        <ListenerApp onOperatorLogin={() => void refreshMode()} />
      </React.Suspense>
    );
  }
  return <p>Opening AudioShelf…</p>;
}
