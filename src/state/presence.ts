import { useSyncExternalStore } from 'react';
import type { Presence } from '../utils/presence';

/**
 * Bieżący puls z kanału na żywo (ramka `p:presence`): jeden na kartę, wspólny dla nagłówka i okna Pulsu. Zerwane
 * połączenie czyści wartość — strona nie pokazuje liczby, której nie może potwierdzić.
 */
let current: Presence | null = null;
const listeners = new Set<() => void>();

export function setPresence(p: Presence | null): void {
  if (p === current) return;
  current = p;
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function usePresence(): Presence | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}
