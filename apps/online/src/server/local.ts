import { check, sha256, type Env } from "./common.js";
import { serve } from "./router.js";
export { Identity } from "./sessions.js";
export { Library } from "./library.js";

// Development-only entry point. Never deployed by the production config.
const accounts = new Map([
  ["lin", "林晓"],
  ["chen", "陈舟"],
  ["yan", "颜可"],
]);
export default {
  async fetch(req: Request, env: Env) {
    // Browsers allow local WebAuthn ceremonies on localhost but reject IP RP IDs.
    const { origin, host } = new URL(req.url);
    if (
      env.ORIGIN !== "http://127.0.0.1:8789" ||
      (origin !== env.ORIGIN && origin !== "http://localhost:8789") ||
      req.headers.get("host") !== host
    ) {
      return new Response("Local preview only", { status: 403 });
    }
    return serve(req, { ...env, ORIGIN: origin }, async (choice) => {
      check(typeof choice === "string" && accounts.has(choice));
      return { id: await sha256("local:" + choice), name: accounts.get(choice)! };
    });
  },
};
