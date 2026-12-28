// Resolves the Herdr-only bare imports of src/usages/main.js to local stubs.
import { registerHooks } from "node:module";
const STUBS = { "gpui-kit": "gpui-kit.mjs", "gpui-base": "gpui-base.mjs", herdr: "herdr.mjs" };
registerHooks({
  resolve(specifier, context, next) {
    if (STUBS[specifier]) return { url: new URL(`./stubs/${STUBS[specifier]}`, import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
});
