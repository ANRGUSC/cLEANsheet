import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: 'v2/cli/index.ts',
    outDir: 'dist-cli',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: {
      output: {
        entryFileNames: 'cleansheet-cli.mjs',
        format: 'es',
      },
    },
  },
  ssr: {
    // Bundle tiny pure-JS dependencies (smol-toml) into the single CLI file
    noExternal: ['smol-toml'],
  },
});
