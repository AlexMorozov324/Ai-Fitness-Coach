import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  server: {
    port: 3000,
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        // http-proxy (bundled with vite) only aborts the upstream request on
        // req 'aborted', an event Node 17+ no longer fires reliably — so a
        // cancelled chat kept running on the backend in dev while working fine
        // in prod. Forward the disconnect explicitly.
        //
        // Watch the RESPONSE, not the request: req 'close' also fires when a
        // request finishes being read, which would kill every normal GET before
        // its response arrived. writableEnded distinguishes "client left" from
        // "we already replied".
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, _req, res) => {
            res.on('close', () => { if (!res.writableEnded) proxyReq.destroy(); });
          });
        },
      },
    },
  },
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
