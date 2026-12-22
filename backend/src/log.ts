/**
 * Structured logs a later agent can debug from, with no personal data.
 *
 * Values are limited to numbers, booleans and short code-like strings (ids, hashes,
 * reason codes). Anything else, such as a title, an address or an email, is replaced
 * by "[redacted]" before it reaches Cloudflare's logs. Google error bodies are never
 * passed in: callers log the HTTP status and Google's reason code only.
 */
export type LogValue = string | number | boolean | null | undefined;

const SAFE_STRING = /^[A-Za-z0-9_.:/-]{0,80}$/;

export function sanitize(fields: Record<string, LogValue>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (typeof v === 'string' && !SAFE_STRING.test(v)) out[k] = '[redacted]';
    else out[k] = v;
  }
  return out;
}

export const log = {
  info(event: string, fields: Record<string, LogValue> = {}): void {
    console.log(JSON.stringify({ level: 'info', event, ...sanitize(fields) }));
  },
  warn(event: string, fields: Record<string, LogValue> = {}): void {
    console.warn(JSON.stringify({ level: 'warn', event, ...sanitize(fields) }));
  },
  error(event: string, fields: Record<string, LogValue> = {}): void {
    console.error(JSON.stringify({ level: 'error', event, ...sanitize(fields) }));
  },
};
