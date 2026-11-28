import { defineConfig } from 'vite';

export default defineConfig({
  base: '/cLEANsheet/',
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
