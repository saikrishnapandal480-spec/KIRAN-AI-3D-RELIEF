/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface KiranDesktopBridge {
  readonly apiBaseUrl: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly isDesktop: boolean;
  getStatus: () => Promise<{
    phase: string;
    message: string;
    error?: string | null;
    backendReused?: boolean;
    apiBaseUrl?: string;
    uiOrigin?: string;
  }>;
  onStatus: (callback: (payload: any) => void) => () => void;
  openExternal: (url: string) => Promise<boolean>;
  retryStartup: () => Promise<boolean>;
  closeApp: () => Promise<boolean>;
}

interface Window {
  readonly kiranDesktop?: KiranDesktopBridge;
}
