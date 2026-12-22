export interface Env {
  BRAIN: DurableObjectNamespace;
  /** The UI's static files (wrangler.toml [assets]); absent when there is no built frontend, e.g. in tests. */
  ASSETS?: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** JSON object of key version → base64 32-byte key. The highest version encrypts. */
  MASTER_KEYS: string;
  /** Base64 32-byte key for lookup hashes and derived event IDs. Set once, never rotated. */
  LOOKUP_KEY: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT?: string;
  PUBLIC_ORIGIN: string;
  /** Comma-separated Google account IDs ("sub") or verified emails allowed to sign in. */
  ALLOWED_ACCOUNTS: string;
  GOOGLE_MAPS_API_KEY?: string;
}
