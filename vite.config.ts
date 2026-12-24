import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  define: {
    // Only a public namespace is embedded. Keep old device history separate.
    "import.meta.env.VITE_STALL_NAMESPACE": JSON.stringify(
      process.env.LP_MODE === "prisma" ||
        (!process.env.LP_MODE &&
          (process.env.LP_DATABASE_URL_POOLED || process.env.LP_DATABASE_URL))
        ? "lp.prisma"
        : "lp",
    ),
    ...(process.env.SUPABASE_URL && {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(
        process.env.SUPABASE_URL,
      ),
    }),
    ...((process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY) && {
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify(
        process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY,
      ),
    }),
  },
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("@firebase/firestore")) return "firestore";
          if (id.includes("@firebase/auth")) return "authentication";
        },
      },
    },
  },
  server: {
    watch: { ignored: ["**/.local/**"] },
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/.local/**",
        "**/server/**",
        "**/api/**",
      ],
    },
  },
});
