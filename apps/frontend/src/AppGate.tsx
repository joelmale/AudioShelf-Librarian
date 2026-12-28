import React, { useEffect, useState } from 'react';
import { App } from './App.js';

const ListenerApp = React.lazy(() => import('./listener/ListenerApp.js'));

// Decide the surface before mounting providers that fetch global activity,
// open the operator socket, or restore old conversations.
export function AppGate() {
  const [mode, setMode] = useState<'loading' | 'listener' | 'operator' | 'error'>('loading');
  useEffect(() => {
    let active = true;
    fetch('/api/listener/mode', { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error();
      const config = await response.json();
      if (typeof config.enabled !== 'boolean') throw new Error();
      if (active) setMode(!config.enabled || config.operator === true ? 'operator' : 'listener');
    }).catch(() => { if (active) setMode('error'); });
    return () => { active = false; };
  }, []);
  if (mode === 'error') return <p role="alert">Could not load AudioShelf. <button onClick={() => location.reload()}>Retry</button></p>;
  if (mode === 'operator') return <App />;
  if (mode === 'listener') {
    if (!window.isSecureContext) return <p role="alert">Open AudioShelf over HTTPS to sign in.</p>;
    return <React.Suspense fallback={<p>Loading your shelf…</p>}><ListenerApp /></React.Suspense>;
  }
  return <p>Opening AudioShelf…</p>;
}
