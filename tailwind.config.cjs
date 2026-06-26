/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        glass: {
          border: "rgba(255,255,255,0.45)",
          panel: "rgba(255,255,255,0.58)",
          ink: "#182032",
          muted: "#5f6b7d",
        },
      },
      boxShadow: {
        glass: "0 24px 80px rgba(38, 47, 76, 0.16)",
        soft: "0 16px 42px rgba(31, 41, 55, 0.12)",
      },
      fontFamily: {
        sans: [
          "var(--font-geist-sans)",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
