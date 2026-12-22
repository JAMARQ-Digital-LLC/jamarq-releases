import { handle, type Env } from "./core/feed.ts";

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env),
};
