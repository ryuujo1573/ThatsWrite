import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getMessages, getLocale, LOCALES, type Locale } from "@thatswrite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localizeSample, freshWorkspace } from "./document-session.js";
import { matchLocale, preferredLocale, setLanguage } from "./language.js";
import { SAMPLE_DOCS } from "./sample-docs.js";
import { notesText, sampleText } from "./localized-samples.js";

afterEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  await setLanguage("zh-CN", false);
});

describe("workbench internationalization", () => {
  it("keeps the localized app description and OS launch commands in sync", async () => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "../public/manifest.webmanifest"), "utf8"),
    );
    for (const lang of Object.keys(LOCALES) as Locale[]) {
      const messages = await getMessages(lang);
      const value = manifest.description_localized[lang];
      expect(value.value ?? value).toBe(messages[manifest.description] ?? manifest.description);
      for (const shortcut of manifest.shortcuts) expect(shortcut.name_localized[lang]).toBeTruthy();
    }
  });

  it.each([
    ["zh-HK", "zh-TW"],
    ["zh-Hant-HK", "zh-TW"],
    ["ZH-tw", "zh-TW"],
    ["zh-Hans-HK", "zh-CN"],
    ["zh-SG", "zh-CN"],
    ["zh-x-dave", "zh-x-dave"],
    ["fr-CA", "fr"],
    ["ko-KR", "ko"],
    ["ar-EG", "ar"],
    ["km-KH", "km"],
  ])("recognizes %s", (source, target) => {
    expect(matchLocale(["xx", source!])).toBe(target);
  });

  it("uses explicit settings first and stays usable with storage disabled", async () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fi", "es-MX"]);
    expect(preferredLocale()).toBe("es");
    await setLanguage("ar");
    expect(preferredLocale()).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(preferredLocale()).toBe("es");
    await setLanguage("ja");
    expect(document.documentElement.dir).toBe("ltr");
    expect(getLocale()).toBe("ja");
    expect(matchLocale(["fi", "pl"])).toBe("en");
  });

  it("only translates untouched examples, preserving user prose and clean buffers after undo", async () => {
    const initial = freshWorkspace().docs[0]!;
    const dirty = { ...initial, text: "我的笔记 · {n}" };
    const undone = { ...initial, edited: true };
    const local = { id: "private", title: "加粗.md", text: "原文", saved: "原文" };
    await setLanguage("en");
    expect(localizeSample(initial).text).not.toBe(initial.text);
    expect(localizeSample(dirty).text).toBe(dirty.text);
    expect(localizeSample(undone).text).toBe(initial.text);
    expect(localizeSample(local)).toBe(local);
    for (const lang of Object.keys(LOCALES) as Locale[]) {
      await setLanguage(lang);
      for (const sample of SAMPLE_DOCS) {
        const text = sampleText(sample);
        if (sample.id === "blank") expect(text).toBe("");
        else expect(text).toMatch(/^# /);
        expect(text).not.toContain("[object Object]");
      }
      expect(notesText()).toMatch(/^## /);
    }
  });

  it("covers UI literals in core, React, the workbench and dynamic plugin and sample labels", async () => {
    // Test the actual sources so adding a key missing in *every* locale fails
    // too. Catalog parity for each language lives in the core tests.
    const english = await getMessages("en");
    const missing = new Set<string>();
    for (const folder of ["./", "../../../packages/core/src", "../../../packages/react/src"]) {
      const root = join(import.meta.dirname, folder);
      for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        if (!/\.tsx?$/.test(path) || /__tests__|\.test\.|^locales[/\\]/.test(path)) continue;
        const source = readFileSync(join(root, path), "utf8");
        for (const match of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) {
          const literal = JSON.parse('"' + match[1] + '"');
          if (!Object.hasOwn(english, literal)) missing.add(literal);
        }
        if (["plugin-library.tsx", "App.tsx", "sample-docs.ts"].includes(path)) {
          const labels = source.matchAll(
            /\b(?:name|title|subtitle|detail|pure|source|live):\s*"([^"]*?\p{Script=Han}[^"]*)"/gu,
          );
          for (const [, key] of labels) if (key && !Object.hasOwn(english, key)) missing.add(key);
        }
      }
    }
    expect([...missing]).toEqual([]);
  });
});
