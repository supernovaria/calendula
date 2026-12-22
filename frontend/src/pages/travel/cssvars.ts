/**
 * Dynamic colours without inline styles: the CSP forbids style="…" in markup, so custom
 * properties are set from script (CSSOM), which the CSP allows. CSS reads them with var().
 */
import { useLayoutEffect, useRef } from 'preact/hooks';

export function useCssVars<E extends HTMLElement>(vars: Record<string, string>) {
  const ref = useRef<E>(null);
  const key = JSON.stringify(vars);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
  }, [key]);
  return ref;
}
