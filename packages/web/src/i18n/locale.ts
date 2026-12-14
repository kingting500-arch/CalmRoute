import type { SupportedLocale } from '@huaixu/shared';

export const locales = ['zh-CN', 'zh-TW', 'en'] as const satisfies readonly SupportedLocale[];

export function detectLocale(languages = globalThis.navigator?.languages, fallback = globalThis.navigator?.language): SupportedLocale {
  const tag = (languages?.[0] || fallback || '').toLowerCase().replaceAll('_', '-');
  if (/^zh-(tw|hk|hant)(-|$)/.test(tag)) return 'zh-TW';
  if (/^zh($|-(cn|hans)(-|$))/.test(tag)) return 'zh-CN';
  return 'en';
}

export const localeKey = 'calmroute.locale';
function storedLocale(): SupportedLocale | undefined {
  try {
    const stored = localStorage.getItem(localeKey);
    if (stored === 'zh-CN' || stored === 'zh-TW' || stored === 'en') return stored;
  } catch { /* Session-only mode in a storage-restricted browser. */ }
}

let locale: SupportedLocale | undefined;
export const getLocale = () => locale ?? restoreLocale();
export function restoreLocale() {
  locale = storedLocale() ?? locale ?? detectLocale();
  return locale;
}
export function rememberLocale(next: SupportedLocale) {
  locale = next;
  try { localStorage.setItem(localeKey, next); } catch { /* Keep in memory. */ }
}
