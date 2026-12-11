import { getStore } from "@netlify/blobs";
import { createAiProxyHandler } from "./lib/handlers.mjs";

export default createAiProxyHandler(() => getStore("athena-ff-ratelimit"));

export const config = {
  path: "/api/ff/ai",
};
