import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCALES, getLocale, setLocale, subscribeLocale, t, type Locale } from "../i18n.js";
import { changeLocale, getMessages } from "../locales/index.js";

const languages = Object.keys(LOCALES) as Locale[];
const variant = /#(zero|one|two|few|many|other)$/;
const tokens = (text: string) => text.match(/\{[.\w]+\}/g)?.sort() ?? [];

afterEach(() => setLocale("zh-CN"));

describe("shipped message catalogs", () => {
  it("does not overwrite an explicit host dictionary when an older import finishes", async () => {
    const pending = changeLocale("fr");
    setLocale("en", { 文档大纲: "Contents" });
    expect(await pending).toBe(false);
    expect(t("文档大纲")).toBe("Contents");
    await expect(getMessages("constructor" as Locale)).rejects.toThrow(RangeError);
  });

  it.each(languages.filter((code) => code !== "zh-CN"))(
    "%s has complete, usable translations",
    async (code) => {
      const entries = await getMessages(code);
      const base = (data: typeof entries) =>
        Object.keys(data)
          .filter((k) => !variant.test(k))
          .sort();
      const reference = base(await getMessages("en"));
      expect(base(entries)).toEqual(reference);
      const failures: string[] = [];
      const forms = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
      for (const [key, value] of Object.entries(entries)) {
        const form = variant.exec(key);
        if (
          form &&
          (!Object.hasOwn(entries, key.replace(variant, "")) ||
            !forms.includes(form[1] as Intl.LDMLPluralRule))
        )
          failures.push(key);
        if (!value.trim() || tokens(key).join() !== tokens(value).join()) failures.push(key);
        if (!["zh-TW", "zh-x-dave", "ja"].includes(code) && /\p{Script=Han}/u.test(value))
          failures.push(key);
      }
      expect(failures).toEqual([]);
      await changeLocale(code);
      expect(getLocale()).toBe(code);
      const name = "draft.{n}.$&.md";
      expect(t("已保存「{name}」。", { name })).toContain(name);
      expect(t("https://example.com")).toBe("https://example.com");
      expect(t("日落前选好前景。==对焦后切到手动模式=={.cyan}，避免相机在暗处反复对焦。")).toMatch(
        /==.+==\{\.cyan\}/,
      );
    },
  );

  it("lets only the last requested language take effect", async () => {
    const calls = vi.fn();
    const unsubscribe = subscribeLocale(calls);
    try {
      const before = changeLocale("en");
      const after = changeLocale("ar");
      expect(await Promise.all([before, after])).toEqual([false, true]);
      expect(calls).toHaveBeenCalledTimes(1);
      expect(getLocale()).toBe("ar");
      const selection = new Set(
        [0, 1, 2, 3, 11, 100].map((n) => t("{n} 行", { n }).replace(/\d+/g, "n")),
      );
      expect(selection.size).toBeGreaterThanOrEqual(4);
    } finally {
      unsubscribe();
    }
    await changeLocale("zh-CN");
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("uses exact plural forms and falls back to the host's source string", async () => {
    await changeLocale("en");
    expect(t("{n} 行", { n: 1 })).toBe("1 line");
    expect(t("{n} 行", { n: 2 })).toBe("2 lines");
    expect(t("constructor")).toBe("constructor");
    expect(t("Host {x} {y}", { x: "$&{y}" })).toBe("Host $&{y} {y}");
    expect(() => setLocale("toString" as Locale)).toThrow(RangeError);
  });
});
