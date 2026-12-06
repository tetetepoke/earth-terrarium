import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
let revision = 'local';
try {
  revision = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch { /* ソースアーカイブからのビルドではGit情報がない */ }

export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify(`v${version} · ${revision}`) },
  worker: { format: 'es' },
  build: {
    target: 'safari15',
    rollupOptions: { output: { manualChunks: { three: ['three'] } } }
  },
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/setup.ts'], testTimeout: 120000 }
} as any);
