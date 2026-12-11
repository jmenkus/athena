import { getStore } from "@netlify/blobs";
import { createFeedbackHandler } from "./lib/handlers.mjs";

export default createFeedbackHandler(() => getStore("athena-ff-feedback"));

export const config = {
  path: "/api/ff/feedback",
};
