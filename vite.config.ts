import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vitest/config';

/** Ships the repository LICENSE and NOTICE with the built site. */
function licenseFiles(): Plugin {
  return {
    name: 'license-files',
    generateBundle() {
      for (const name of ['LICENSE', 'NOTICE']) {
        this.emitFile({ type: 'asset', fileName: `licenses/${name}.txt`, source: readFileSync(name, 'utf8') });
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [licenseFiles()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
  worker: {
    format: 'es',
  },
  test: {
    environment: 'node',
    testTimeout: 60000,
    exclude: ['tests/_*', 'node_modules/**'],
  },
});
