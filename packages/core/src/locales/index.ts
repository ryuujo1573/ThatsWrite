import { type Locale, type Messages, prepareLocale } from "../i18n.js";

// Static import specifiers keep the published ES modules usable without a
// Vite runtime and let applications bundle just the locales they support.
const dictionaries = {
  "zh-CN": async () => ({ default: {} }),
  en: () => import("./en.js"),
  ja: () => import("./ja.js"),
  es: () => import("./es.js"),
  fr: () => import("./fr.js"),
  it: () => import("./it.js"),
  ar: () => import("./ar.js"),
  ko: () => import("./ko.js"),
  km: () => import("./km.js"),
  "zh-TW": () => import("./zh-TW.js"),
  "zh-x-dave": () => import("./zh-x-dave.js"),
} satisfies Record<Locale, () => Promise<{ default: Messages }>>;

export async function getMessages(locale: Locale): Promise<Messages> {
  if (!Object.hasOwn(dictionaries, locale)) throw new RangeError("Unsupported locale");
  return (await dictionaries[locale]()).default;
}

export async function changeLocale(locale: Locale) {
  const apply = prepareLocale(locale);
  return apply(await getMessages(locale));
}
