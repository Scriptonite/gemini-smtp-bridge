"use strict";

/**
 * CommonJS entrypoint for cPanel "Setup Node.js App" (Phusion Passenger).
 * Point cPanel's "Application startup file" to `app.cjs` after running `npm run build`.
 */
process.env.CPANEL_PASSENGER_BOOTSTRAP = "1";

import("./dist/http.js").catch((err) => {
  console.error("[gemini-smtp-bridge] Failed to start Passenger app:", err);
  process.exit(1);
});
