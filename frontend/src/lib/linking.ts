/**
 * Leaving for Google to link or reconnect an account (Settings › Google accounts, or a Needs-you
 * Reconnect on the Overview). The backend's `/settings?auth_error=` doesn't say which account it
 * was about, so the role is remembered for the tab before leaving (accounts.tsx reads it back).
 */
import { api, navigateAway } from '../api/client';
import type * as T from '../api/types';

export const LINKING_KEY = 'calendula.linking';

export function rememberLinking(role: unknown): void {
  if (role !== 'main' && role !== 'sender') return;
  try { sessionStorage.setItem(LINKING_KEY, role); } catch { /* private mode: the error shows without its row */ }
}

/** Asks the backend for Google's page (POST /connections/:role/reconnect) and goes there. */
export async function startLinking(role: T.ConnectionRole, replace = false): Promise<void> {
  const { url } = await api.reconnect(role, replace);
  rememberLinking(role);
  navigateAway(url);
}
