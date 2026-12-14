import i18n from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import type { SupportedLocale } from '@huaixu/shared';
import { getLocale, localeKey, rememberLocale, restoreLocale } from './locale';
import { resources } from './messages';

const initial = restoreLocale();
document.documentElement.lang = initial;
i18n.on('languageChanged', language => { document.documentElement.lang = language; });
void i18n.use(initReactI18next).init({
  resources, lng: initial, fallbackLng: 'en', load: 'currentOnly',
  interpolation: { escapeValue: false }, initAsync: false,
});

// A restored history entry can predate the choice made in another tab or route.
function syncLanguage() {
  const next = restoreLocale();
  if (next !== i18n.language) void i18n.changeLanguage(next);
}
window.addEventListener('pageshow', event => { if (event.persisted) syncLanguage(); });
window.addEventListener('storage', event => { if (event.key === localeKey) syncLanguage(); });

export function useLocale() {
  const { t } = useTranslation();
  return {
    t, locale: getLocale(),
    setLocale(next: SupportedLocale) {
      rememberLocale(next);
      void i18n.changeLanguage(next);
    },
  };
}
