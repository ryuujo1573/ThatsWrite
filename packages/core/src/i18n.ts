/** The library never reads browser settings or rewrites a host document. The
 * workbench selects the UI locale and supplies the matching message catalog. */
export const LOCALES = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文（台灣）",
  en: "English",
  ja: "日本語",
  es: "Español",
  fr: "Français",
  it: "Italiano",
  ar: "العربية",
  ko: "한국어",
  km: "ខ្មែរ",
  "zh-x-dave": "歪比巴卜",
} as const;

export type Locale = keyof typeof LOCALES;
export type Messages = Readonly<Record<string, string>>;
export type MessageParams = Readonly<Record<string, string | number>>;

let locale: Locale = "zh-CN";
let messages: Messages = {};
let request = 0;
let plural = new Intl.PluralRules(locale);
const listeners = new Set<() => void>();

export function getLocale() {
  return locale;
}

export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setLocale(next: Locale, catalog: Messages = {}) {
  if (!Object.hasOwn(LOCALES, next)) throw new RangeError("Unsupported locale");
  request++;
  if (locale === next && messages === catalog) return;
  locale = next;
  messages = catalog;
  plural = new Intl.PluralRules(locale);
  for (const notify of listeners) notify();
}

/** An explicit host dictionary can supersede a pending dynamic import, too. */
export function prepareLocale(next: Locale) {
  const id = ++request;
  return (catalog: Messages) => {
    if (id !== request) return false;
    setLocale(next, catalog);
    return true;
  };
}

/** Translate UI strings only. Interpolated text (including filenames and
 * Markdown) is never reinterpreted as a key, markup or a replacement pattern.
 * Optional '#one', '#few' etc. keys use the locale's cardinal plural rules. */
export function t(source: string, params?: MessageParams): string {
  const n = params?.n;
  const variant = typeof n === "number" ? source + "#" + plural.select(n) : source;
  const phrase = Object.hasOwn(messages, variant)
    ? messages[variant]!
    : Object.hasOwn(messages, source)
      ? messages[source]!
      : source;
  return params
    ? phrase.replace(/\{(\w+)\}/g, (token, key: string) =>
        Object.hasOwn(params, key) ? String(params[key]) : token,
      )
    : phrase;
}
