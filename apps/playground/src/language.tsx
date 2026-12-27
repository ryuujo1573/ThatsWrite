import {
  LOCALES,
  changeLocale,
  getLocale,
  subscribeLocale,
  t,
  type Locale,
} from "@thatswrite/core";
import { Languages } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

const preferenceKey = "thatswrite:language:v1";
const locales = Object.keys(LOCALES) as Locale[];

export function matchLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const lower = language.toLowerCase();
    if (lower === "zh-x-dave") return "zh-x-dave";
    if (/^zh(?:-|$)/.test(lower)) {
      if (/^zh-hans(?:-|$)/.test(lower)) return "zh-CN";
      return /-(?:hant|tw|hk|mo)(?:-|$)/.test(lower) ? "zh-TW" : "zh-CN";
    }
    const base = lower.split("-")[0]!;
    if (Object.hasOwn(LOCALES, base)) return base as Locale;
  }
  return "en";
}

export function preferredLocale(): Locale {
  try {
    const value = window.localStorage.getItem(preferenceKey);
    if (value && Object.hasOwn(LOCALES, value)) return value as Locale;
  } catch {
    /* UI remains usable with storage blocked. */
  }
  return matchLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

export async function setLanguage(locale: Locale, remember = true) {
  if (!(await changeLocale(locale))) return;
  const root = document.documentElement;
  root.lang = locale;
  root.dir = locale === "ar" ? "rtl" : "ltr";
  document
    .querySelector('meta[name="description"]')
    ?.setAttribute("content", t("本地 Markdown 编辑器，支持离线写作、实时预览和源码编辑。"));
  if (remember) {
    try {
      localStorage.setItem(preferenceKey, locale);
    } catch {
      /* session only */
    }
  }
}

export function useLanguage() {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

export function LanguagePicker({ expanded = false }: { expanded?: boolean }) {
  const locale = useLanguage();
  const [error, setError] = useState(false);
  return (
    <label
      className={"pg-button pg-language" + (expanded ? " expanded" : " icon-only")}
      title={error ? t("无法加载语言包，请重试。") : t("语言") + " · " + LOCALES[locale]}
    >
      <Languages size={16} aria-hidden="true" />
      {expanded && (
        <span>
          {t("语言")} · <bdi>{LOCALES[locale]}</bdi>
        </span>
      )}
      <select
        aria-label={t("语言")}
        value={locale}
        onChange={(event) => {
          setError(false);
          void setLanguage(event.target.value as Locale).catch(() => setError(true));
        }}
      >
        {locales.map((value) => (
          <option key={value} value={value} lang={value} dir="auto">
            {LOCALES[value]}
          </option>
        ))}
      </select>
      {error && (
        <span className="pg-language-error" role="alert">
          {t("无法加载语言包，请重试。")}
        </span>
      )}
    </label>
  );
}
