/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Injected at build time by Amplify Gen 3 (see vite.config.ts). */
  readonly AMPLIFY_BACKEND_URL?: string
  readonly AMPLIFY_BACKEND_PUBLISHABLE_KEY?: string
  /** Optional manual overrides for local development against a deployed preview backend. */
  readonly VITE_AMPLIFY_DATA_URL?: string
  readonly VITE_AMPLIFY_PUBLISHABLE_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
