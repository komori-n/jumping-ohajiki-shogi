import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vitest/config';

/**
 * Ships the repository LICENSE and NOTICE with the built site. A UTF-8 BOM is prepended so
 * browsers decode the Japanese text correctly when the server sends no charset.
 */
function licenseFiles(): Plugin {
  return {
    name: 'license-files',
    generateBundle() {
      for (const name of ['LICENSE', 'NOTICE']) {
        this.emitFile({ type: 'asset', fileName: `licenses/${name}.txt`, source: '\ufeff' + readFileSync(name, 'utf8') });
      }
    },
  };
}

/**
 * Open Graph / X card tags. Crawlers need absolute URLs, so the deploy workflow passes the
 * Pages address as SITE_URL; without it (local builds) the image path stays relative.
 */
function socialMeta(): Plugin {
  const site = process.env.SITE_URL?.replace(/\/?$/, '/') ?? '';
  const title = 'ジャンプ台おはじき将棋';
  const description = '将棋盤がジャンプ台!! 駒を弾いて相手の駒をぜんぶ落とせ! ブラウザで遊べる 3D おはじき将棋';
  const tags: [string, string, string][] = [
    ['property', 'og:type', 'website'],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:image', `${site}og.jpg`],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['name', 'twitter:card', 'summary_large_image'],
  ];
  if (site) tags.push(['property', 'og:url', site]);
  return {
    name: 'social-meta',
    transformIndexHtml: () => tags.map(([key, value, content]) => ({ tag: 'meta', attrs: { [key]: value, content }, injectTo: 'head' })),
  };
}

export default defineConfig({
  base: './',
  plugins: [licenseFiles(), socialMeta()],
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
