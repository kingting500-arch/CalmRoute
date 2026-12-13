import type { SupportedLocale } from '@huaixu/shared';

export const locales = ['zh-CN', 'zh-TW', 'en'] as const satisfies readonly SupportedLocale[];

export function detectLocale(languages = globalThis.navigator?.languages, fallback = globalThis.navigator?.language): SupportedLocale {
  const tag = (languages?.[0] || fallback || '').toLowerCase().replaceAll('_', '-');
  if (/^zh-(tw|hk|hant)(-|$)/.test(tag)) return 'zh-TW';
  if (/^zh($|-(cn|hans)(-|$))/.test(tag)) return 'zh-CN';
  return 'en';
}

const key = 'calmroute.locale';
function initialLocale(): SupportedLocale {
  try {
    const stored = localStorage.getItem(key);
    if (stored === 'zh-CN' || stored === 'zh-TW' || stored === 'en') return stored;
  } catch { /* Session-only mode in a storage-restricted browser. */ }
  return detectLocale();
}

let locale = initialLocale();
export const getLocale = () => locale;
export function rememberLocale(next: SupportedLocale) {
  locale = next;
  try { localStorage.setItem(key, next); } catch { /* Keep in memory. */ }
}
