// markdownlint 0.42's resolve-module.cjs eagerly captures a Node require
// even with its browser exports. Supply its bundler hook before
// importing the engine, only in this dedicated worker. No modules are loaded.
if (typeof document === "undefined" && !("__non_webpack_require__" in globalThis)) {
  Object.defineProperty(globalThis, "__non_webpack_require__", {
    value: Object.freeze({}),
    configurable: true,
  });
}
