/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        charcoal: {
          950: "#090B10",
          900: "#0F1218",
          850: "#151922",
          800: "#1C212C",
          700: "#272E3D",
        },
      },
    },
  },
  plugins: [],
};
