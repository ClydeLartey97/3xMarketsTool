import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    // Small, consistent radii everywhere. Overrides (not extends) the
    // defaults so existing rounded-xl / rounded-2xl classes collapse too.
    borderRadius: {
      none: "0",
      sm: "2px",
      DEFAULT: "3px",
      md: "3px",
      lg: "4px",
      xl: "4px",
      "2xl": "4px",
      "3xl": "4px",
      full: "9999px",
      card: "4px",
      pill: "3px",
    },
    extend: {
      colors: {
        bg:       "rgb(var(--bg) / <alpha-value>)",
        surface:  "rgb(var(--surface) / <alpha-value>)",
        well:     "rgb(var(--well) / <alpha-value>)",
        seam:     "rgb(var(--seam) / <alpha-value>)",
        "seam-hi":"rgb(var(--seam-hi) / <alpha-value>)",
        ink:      "rgb(var(--ink) / <alpha-value>)",
        accent:   "rgb(var(--accent) / <alpha-value>)",
        "accent-fg": "rgb(var(--accent-fg) / <alpha-value>)",
        "price-up":  "rgb(var(--price-up) / <alpha-value>)",
        "price-dn":  "rgb(var(--price-dn) / <alpha-value>)",
        "price-hot": "rgb(var(--price-hot) / <alpha-value>)",
        "price-warn":"rgb(var(--price-warn) / <alpha-value>)",
        "price-info":"rgb(var(--price-info) / <alpha-value>)",

        signal:   "rgb(var(--price-hot) / <alpha-value>)",
        positive: "rgb(var(--price-up) / <alpha-value>)",
        caution:  "rgb(var(--price-warn) / <alpha-value>)",
        danger:   "rgb(var(--price-dn) / <alpha-value>)",
      },
      fontFamily: {
        sans:    ["-apple-system", "BlinkMacSystemFont", "Inter", "Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
        display: ["-apple-system", "BlinkMacSystemFont", "Inter", "Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
        mono:    ["SF Mono", "SFMono-Regular", "ui-monospace", "Menlo", "Consolas", "monospace"],
      },
      letterSpacing: {
        tight: "0",
        tighter: "0",
      },
      // Flat UI: nothing on the page casts a shadow except true overlays.
      boxShadow: {
        sm: "none",
        DEFAULT: "none",
        md: "none",
        lg: "0 4px 16px rgba(0,0,0,0.18)",
        xl: "0 4px 16px rgba(0,0,0,0.18)",
        "2xl": "0 4px 16px rgba(0,0,0,0.18)",
        panel: "none",
        "panel-dark": "none",
        glow: "none",
        "glow-danger": "none",
        float: "0 4px 16px rgba(0,0,0,0.25)",
      },
      animation: {
        "fade-in": "none",
        "slide-up": "none",
      },
    },
  },
  plugins: [],
};

export default config;
