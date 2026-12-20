import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from 'tailwindcss';
import { defineConfig, type Plugin } from 'vite';
import tailwindConfig from './tailwind.config.ts';

// The dev command (scripts/dev.ts) sets VALMU_API_URL to the isolated server's URL.
const apiUrl = process.env['VALMU_API_URL'] ?? 'http://127.0.0.1:4870';

// Development server only (`T-008`): the page gets the server's token as the server would
// give it (scripts/dev.ts sets VALMU_TOKEN), and the proxy presents a request from the Vite
// page to the server with the server's own Host and Origin. A request from any other origin
// keeps its Origin and is refused by the server.
const devToken: Plugin = {
  name: 'valmu-dev-token',
  apply: 'serve',
  transformIndexHtml: () => {
    const token = process.env['VALMU_TOKEN'];
    return token ? [{ tag: 'meta', attrs: { name: 'valmu-token', content: token }, injectTo: 'head' }] : [];
  },
};

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), devToken],
  css: {
    // Tailwind runs as a PostCSS plugin (Tailwind 3); no separate PostCSS config file.
    postcss: { plugins: [tailwindcss(tailwindConfig)] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    strictPort: false,
    proxy: {
      '/api': {
        target: apiUrl,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            if (req.headers.origin === `http://${req.headers.host}`) proxyReq.setHeader('origin', apiUrl);
          });
        },
      },
    },
  },
});
