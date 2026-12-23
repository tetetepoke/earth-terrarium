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
    rollupOptions: {
      // play.html は Phase G1「人類の始まり」先行プレイ版、earth.html は統合版（動かない地球＋図鑑）（科学シミュレーションの index.html とは別ページ）
      input: { main: new URL('./index.html', import.meta.url).pathname, play: new URL('./play.html', import.meta.url).pathname, earth: new URL('./earth.html', import.meta.url).pathname },
      output: { manualChunks: { three: ['three'] } }
    }
  },
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/setup.ts'], testTimeout: 120000 }
} as any);
