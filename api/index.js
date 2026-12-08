// Vercel serverless entry. `npm run build` bundles the Express app into dist/index.js
// (with the @shared path alias resolved); this file just hands requests to it.
// Local `npm run dev` / `npm start` still use server/index.ts directly.
export { default } from "../dist/index.js";
