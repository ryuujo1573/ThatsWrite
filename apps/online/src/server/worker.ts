import { serve } from "./router.js";
import type { Env } from "./common.js";
export { Identity } from "./sessions.js";
export { Library } from "./library.js";

export default {
  fetch(req: Request, env: Env) {
    return serve(req, env);
  },
};
