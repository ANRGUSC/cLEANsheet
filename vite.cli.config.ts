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
    // Keep the distributed CLI self-contained.
    noExternal: ['smol-toml', 'yaml'],
  },
});
