import i18n from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import type { SupportedLocale } from '@huaixu/shared';
import { getLocale, rememberLocale } from './locale';
import { resources } from './messages';

i18n.on('languageChanged', language => { document.documentElement.lang = language; });
void i18n.use(initReactI18next).init({
  resources, lng: getLocale(), fallbackLng: 'en', load: 'currentOnly',
  interpolation: { escapeValue: false }, initAsync: false,
});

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
