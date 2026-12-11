/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        wa: {
          dark: '#075E54',
          teal: '#128C7E',
          green: '#25D366',
          bubble: '#DCF8C6',
          bg: '#ECE5DD',
          bar: '#F0F2F5',
          tick: '#34B7F1',
        },
      },
      keyframes: {
        // 110 BPM -> one beat every ~545ms
        cpr: {
          '0%': { transform: 'scale(1)', opacity: '0.85' },
          '25%': { transform: 'scale(1.22)', opacity: '0.45' },
          '100%': { transform: 'scale(1)', opacity: '0.85' },
        },
        'soft-pulse': {
          '0%, 100%': { boxShadow: '0 0 0 0 rgba(220,38,38,0.45)' },
          '50%': { boxShadow: '0 0 0 18px rgba(220,38,38,0)' },
        },
        // Live voice waveform bars (108 call panel)
        wave: {
          '0%, 100%': { transform: 'scaleY(0.35)' },
          '50%': { transform: 'scaleY(1)' },
        },
      },
      animation: {
        cpr: 'cpr 545ms ease-out infinite',
        'soft-pulse': 'soft-pulse 2s ease-in-out infinite',
        wave: 'wave 900ms ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
