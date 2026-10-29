import type { Config } from "tailwindcss";
import { screens } from "./client/src/design-system/breakpoints";

export default {
  darkMode: ["class"],
  content: ["./client/index.html", "./client/src/**/*.{js,jsx,ts,tsx}"],
  theme: {
    screens,
    extend: {
      borderRadius: {
        lg: "var(--radius-lg)",
        md: "var(--radius-md)",
        sm: "var(--radius-sm)",
        xl: "var(--radius-xl)",
        "2xl": "var(--radius-2xl)",
        control: "var(--control-radius)",
        panel: "var(--card-radius)",
        dialog: "var(--dialog-radius)",
      },
      spacing: {
        1: "var(--space-1)", 2: "var(--space-2)", 3: "var(--space-3)",
        4: "var(--space-4)", 6: "var(--space-6)", 8: "var(--space-8)",
      },
      fontSize: {
        xs: ["var(--text-xs)", "var(--leading-xs)"],
        sm: ["var(--text-sm)", "var(--leading-sm)"],
        base: ["var(--text-base)", "var(--leading-base)"],
        lg: ["var(--text-lg)", "1.75rem"],
        xl: ["var(--text-xl)", "1.75rem"],
        "2xl": ["var(--text-2xl)", "2rem"],
        "3xl": ["var(--text-3xl)", "2.25rem"],
        "4xl": ["var(--text-4xl)", "2.5rem"],
      },
      fontWeight: {
        normal: "var(--font-weight-regular)", medium: "var(--font-weight-medium)",
        semibold: "var(--font-weight-semibold)", bold: "var(--font-weight-bold)",
      },
      letterSpacing: { tight: "var(--tracking-heading)" },
      transitionDuration: { fast: "var(--motion-fast)", overlay: "var(--motion-overlay)" },
      boxShadow: {
        raised: "var(--shadow-raised)",
        modal: "var(--shadow-modal)",
      },
      colors: {
        action: {
          DEFAULT: "hsl(var(--action) / <alpha-value>)",
          hover: "hsl(var(--action-hover) / <alpha-value>)",
          foreground: "hsl(var(--action-foreground) / <alpha-value>)",
          link: "hsl(var(--action-link) / <alpha-value>)",
        },
        selected: { DEFAULT: "hsl(var(--selection) / <alpha-value>)", foreground: "hsl(var(--selection-foreground) / <alpha-value>)" },
        control: {
          DEFAULT: "hsl(var(--control-surface) / <alpha-value>)",
          foreground: "hsl(var(--control-text) / <alpha-value>)",
          border: "hsl(var(--control-border) / <alpha-value>)",
        },
        "surface-hover": "hsl(var(--surface-hover) / <alpha-value>)",
        danger: { DEFAULT: "hsl(var(--danger-action) / <alpha-value>)", hover: "hsl(var(--danger-action-hover) / <alpha-value>)", foreground: "hsl(var(--danger-action-foreground) / <alpha-value>)" },
        feedback: {
          danger: "hsl(var(--feedback-danger) / <alpha-value>)",
          success: "hsl(var(--feedback-success) / <alpha-value>)",
          warning: "hsl(var(--feedback-warning) / <alpha-value>)",
          info: "hsl(var(--feedback-info) / <alpha-value>)",
        },
        // Flat / base colors (regular buttons)
        background: "hsl(var(--background) / <alpha-value>)",
        foreground: "hsl(var(--foreground) / <alpha-value>)",
        border: "hsl(var(--border) / <alpha-value>)",
        input: "hsl(var(--input) / <alpha-value>)",
        card: {
          DEFAULT: "hsl(var(--card) / <alpha-value>)",
          foreground: "hsl(var(--card-foreground) / <alpha-value>)",
          border: "hsl(var(--card-border) / <alpha-value>)",
        },
        popover: {
          DEFAULT: "hsl(var(--popover) / <alpha-value>)",
          foreground: "hsl(var(--popover-foreground) / <alpha-value>)",
          border: "hsl(var(--popover-border) / <alpha-value>)",
        },
        primary: {
          DEFAULT: "hsl(var(--primary) / <alpha-value>)",
          foreground: "hsl(var(--primary-foreground) / <alpha-value>)",
          border: "var(--primary-border)",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary) / <alpha-value>)",
          foreground: "hsl(var(--secondary-foreground) / <alpha-value>)",
          border: "var(--secondary-border)",
        },
        muted: {
          DEFAULT: "hsl(var(--muted) / <alpha-value>)",
          foreground: "hsl(var(--muted-foreground) / <alpha-value>)",
          border: "var(--muted-border)",
        },
        accent: {
          DEFAULT: "hsl(var(--accent) / <alpha-value>)",
          foreground: "hsl(var(--accent-foreground) / <alpha-value>)",
          border: "var(--accent-border)",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive) / <alpha-value>)",
          foreground: "hsl(var(--destructive-foreground) / <alpha-value>)",
          border: "var(--destructive-border)",
        },
        ring: "hsl(var(--ring) / <alpha-value>)",
        chart: {
          "1": "hsl(var(--chart-1) / <alpha-value>)",
          "2": "hsl(var(--chart-2) / <alpha-value>)",
          "3": "hsl(var(--chart-3) / <alpha-value>)",
          "4": "hsl(var(--chart-4) / <alpha-value>)",
          "5": "hsl(var(--chart-5) / <alpha-value>)",
        },
        sidebar: {
          ring: "hsl(var(--sidebar-ring) / <alpha-value>)",
          DEFAULT: "hsl(var(--sidebar) / <alpha-value>)",
          foreground: "hsl(var(--sidebar-foreground) / <alpha-value>)",
          border: "hsl(var(--sidebar-border) / <alpha-value>)",
        },
        "sidebar-primary": {
          DEFAULT: "hsl(var(--sidebar-primary) / <alpha-value>)",
          foreground: "hsl(var(--sidebar-primary-foreground) / <alpha-value>)",
          border: "var(--sidebar-primary-border)",
        },
        "sidebar-accent": {
          DEFAULT: "hsl(var(--sidebar-accent) / <alpha-value>)",
          foreground: "hsl(var(--sidebar-accent-foreground) / <alpha-value>)",
          border: "var(--sidebar-accent-border)"
        },
        status: {
          online: "rgb(34 197 94)",
          away: "rgb(245 158 11)",
          busy: "rgb(239 68 68)",
          offline: "rgb(156 163 175)",
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)"],
        serif: ["var(--font-serif)"],
        mono: ["var(--font-mono)"],
        display: ["var(--font-display)"],
        body: ["var(--font-body)"],
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [require("tailwindcss-animate"), require("@tailwindcss/typography")],
} satisfies Config;
