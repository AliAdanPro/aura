import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const API_PORT = process.env.PORT ?? '8787';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Everything under /api goes to the Node process, so the browser sees a
    // single origin and session cookies work without any CORS setup.
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${API_PORT}`,
        changeOrigin: false,
      },
    },
    watch: {
      // The SQLite database and uploads live under the project root. Without
      // this, every write (including its -wal/-shm churn) triggers an HMR
      // reload and throws away whatever you were doing on screen.
      ignored: ['**/data/**', '**/dist/**'],
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
