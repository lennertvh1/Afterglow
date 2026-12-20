// The link to the app for Windows and macOS, when these screens are shown in it.
import { useEffect, useState } from 'preact/hooks';
import { own } from './api.js';
export const desk = window.AfterglowDesktop || null;
export const isOffline = () => !!own.state?.offline;
// Is there a connection, and are we on the server's pages or on what is kept here?
export function useReach() {
  const [s, set] = useState(null);
  useEffect(() => { if (!desk) return; let on = true; const read = () => desk.state().then(x => on && set(x)).catch(() => {}); read(); const off = desk.on(e => e.type === 'reach' && read()); return () => { on = false; off(); }; }, []);
  return s;
}
