/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: '#07080a',
          900: '#0d0f14',
          850: '#12151c',
          800: '#171b24',
          700: '#212734',
          600: '#2d3546',
        },
        bronze: {
          200: '#f3d9a4',
          300: '#e8c179',
          400: '#d8a653',
          500: '#c38c39',
          600: '#9e6c24',
        },
      },
      fontFamily: {
        sans: ['"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['"Space Grotesk"', '"Inter"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};
