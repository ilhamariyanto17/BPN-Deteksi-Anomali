import { defineConfig } from 'vite'
import laravel from 'laravel-vite-plugin'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    laravel({
      input: ['resources/css/app.css', 'resources/js/main.jsx'],
      refresh: true,
    }),
    react(),
  ],
  server: {
    // Dipakai saat `npm run dev` berjalan berdampingan dengan `php artisan serve`.
    host: 'localhost',
    port: 5173,
  },
})
