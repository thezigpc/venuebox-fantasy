import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: the client runs on :5190 and talks to the server on :3018.
export default defineConfig({
  // Relative asset URLs: the app may be served under a path (venue.example.com/fantasy/).
  base: "./",
  plugins: [react()],
  server: {
    host: true,
    port: 5190,
    proxy: {
      "/api": "http://localhost:3018",
      "/__bargames": "http://localhost:3018",
    },
  },
});
