import { onRequest as __proxy___path___js_onRequest } from "/workspace/MMTV-093dczus/functions/proxy/[[path]].js"
import { onRequest as ___middleware_js_onRequest } from "/workspace/MMTV-093dczus/functions/_middleware.js"

export const routes = [
    {
      routePath: "/proxy/:path*",
      mountPath: "/proxy",
      method: "",
      middlewares: [],
      modules: [__proxy___path___js_onRequest],
    },
  {
      routePath: "/",
      mountPath: "/",
      method: "",
      middlewares: [___middleware_js_onRequest],
      modules: [],
    },
  ]