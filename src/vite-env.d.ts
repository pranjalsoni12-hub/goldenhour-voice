/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEFAULT_LAT?: string;
  readonly VITE_DEFAULT_LNG?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
