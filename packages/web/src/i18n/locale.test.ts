import { expect, it, vi } from 'vitest';
import { detectLocale, getLocale, rememberLocale } from './locale';
import { resources } from './messages';

it.each([
  ['zh-HK', 'zh-TW'], ['zh-Hant-HK', 'zh-TW'], ['zh-TW', 'zh-TW'],
  ['zh-Hans-CN', 'zh-CN'], ['zh', 'zh-CN'], ['zh_CN', 'zh-CN'], ['fr', 'en'],
])('maps the preferred language %s', (language, expected) => {
  expect(detectLocale([language, 'en'], 'zh-TW')).toBe(expected);
  expect(detectLocale([], language)).toBe(expected);
});

it('persists explicit choices across reloads', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  rememberLocale('zh-TW');
  expect(getLocale()).toBe('zh-TW');
  vi.resetModules();
  expect((await import('./locale')).getLocale()).toBe('zh-TW');
  vi.unstubAllGlobals();
});

it('provides every message and preserves placeholders in all languages', () => {
  const params = (s: string) => s.match(/{{\w+}}/g)?.sort() ?? [];
  for (const [key, text] of Object.entries(resources.en.translation)) {
    for (const { translation } of Object.values(resources)) {
      expect(translation[key].trim()).not.toBe('');
      expect(params(translation[key])).toEqual(params(text));
    }
  }
});
