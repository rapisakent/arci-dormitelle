const env = ((import.meta as { env?: Record<string, string | undefined> }).env ?? {});

const buildTimeAppName = (
  env.VITE_APP_NAME ||
  env.NEXT_PUBLIC_APP_NAME ||
  ''
).trim();

const buildTimeSiteUrl = (
  env.VITE_SITE_URL ||
  env.NEXT_PUBLIC_SITE_URL ||
  ''
)
  .trim()
  .replace(/\/+$/, '');

export interface PublicAppConfig {
  appName: string;
  siteUrl: string;
  preRegPrefix: string;
  googleOAuthEnabled: boolean;
  directGoogleEnabled?: boolean;
  supabaseConfigured: boolean;
  supabaseGoogleEnabled: boolean;
  supabaseReachable: boolean;
  adminPasscodeRequired: boolean;
}

let runtimeAppName = buildTimeAppName || 'Arci Dormitelle';
let runtimeSiteUrl = buildTimeSiteUrl;
let runtimePreRegPrefix =
  (env.VITE_PRE_REG_PREFIX || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'RES';
let cachedPublicConfig: PublicAppConfig | null = null;
let loadPromise: Promise<PublicAppConfig> | null = null;

export function getAppName(): string {
  return runtimeAppName || 'Arci Dormitelle';
}

export function getPreRegCodePrefix(): string {
  return runtimePreRegPrefix || 'RES';
}

export function getSiteUrl(): string {
  if (runtimeSiteUrl) return runtimeSiteUrl;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

export function getAuthRedirectUrl(path = '/auth/callback'): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin.replace(/\/+$/, '')}${cleanPath}`;
  }
  return `${getSiteUrl()}${cleanPath}`;
}

export function setRuntimeAppConfig(partial: {
  appName?: string | null;
  siteUrl?: string | null;
  preRegPrefix?: string | null;
}): void {
  if (typeof partial.appName === 'string' && partial.appName.trim()) {
    runtimeAppName = partial.appName.trim();
  }
  if (typeof partial.siteUrl === 'string' && partial.siteUrl.trim()) {
    runtimeSiteUrl = partial.siteUrl.trim().replace(/\/+$/, '');
  }
  if (typeof partial.preRegPrefix === 'string' && partial.preRegPrefix.trim()) {
    const clean = partial.preRegPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean) runtimePreRegPrefix = clean;
  }
}

export async function loadPublicAppConfig(forceRefresh = false): Promise<PublicAppConfig> {
  if (cachedPublicConfig && !forceRefresh) {
    return cachedPublicConfig;
  }
  if (!loadPromise || forceRefresh) {
    loadPromise = (async () => {
      try {
        const res = await fetch('/api/public/config', { credentials: 'include' });
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as Partial<PublicAppConfig>;
          setRuntimeAppConfig({
            appName: data.appName,
            siteUrl: data.siteUrl,
            preRegPrefix: data.preRegPrefix,
          });
          cachedPublicConfig = {
            appName: getAppName(),
            siteUrl: getSiteUrl(),
            preRegPrefix: getPreRegCodePrefix(),
            googleOAuthEnabled: Boolean(data.googleOAuthEnabled),
            directGoogleEnabled: Boolean(data.directGoogleEnabled),
            supabaseConfigured: Boolean(data.supabaseConfigured),
            supabaseGoogleEnabled: Boolean(data.supabaseGoogleEnabled),
            supabaseReachable: data.supabaseReachable !== false,
            adminPasscodeRequired: Boolean(data.adminPasscodeRequired),
          };
          return cachedPublicConfig;
        }
      } catch {
        // Ignore network failure and return build-time defaults
      }
      return {
        appName: getAppName(),
        siteUrl: getSiteUrl(),
        preRegPrefix: getPreRegCodePrefix(),
        googleOAuthEnabled: false,
        directGoogleEnabled: false,
        supabaseConfigured: false,
        supabaseGoogleEnabled: false,
        supabaseReachable: true,
        adminPasscodeRequired: false,
      };
    })();
  }
  return loadPromise;
}

export const DEFAULT_MAP_COORDS = {
  latitude: 14.5995,
  longitude: 120.9842,
};
