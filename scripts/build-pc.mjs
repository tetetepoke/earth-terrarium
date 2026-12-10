// PC 計算エンジンを1つのファイルにまとめ、Windows 用の起動ファイルと一緒に ZIP にする（dist/earth-terrarium-pc.zip）
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';
let commit = 'unknown';
try { commit = execSync('git rev-parse --short HEAD').toString().trim(); } catch { /* git が無い環境 */ }

const out = 'dist/pc';
fs.mkdirSync(out, { recursive: true });
await build({
  entryPoints: ['pc/earth-pc.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: `${out}/earth-pc.mjs`,
  define: { __DROPBOX_APP_KEY__: JSON.stringify(process.env.VITE_DROPBOX_APP_KEY ?? ''), __COMMIT__: JSON.stringify(commit), 'import.meta.env': '{}' },
  logLevel: 'warning', legalComments: 'none'
});
const files = [['earth-pc.mjs', fs.readFileSync(`${out}/earth-pc.mjs`)]];
for (const f of fs.readdirSync('pc/windows')) {
  let data = fs.readFileSync(path.join('pc/windows', f));
  // Windows の改行（CRLF）に。.bat は cmd が CRLF を前提に読み、.ps1 は Windows PowerShell 5 が BOM の無い UTF-8 を ANSI として読むため BOM を付ける
  if (/\.(bat|ps1|txt)$/.test(f)) data = Buffer.from(data.toString('utf8').replace(/\r?\n/g, '\r\n'), 'utf8');
  if (f.endsWith('.txt') || f.endsWith('.ps1')) data = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), data]); // メモ帳・PowerShell で文字化けしないよう BOM を付ける
  files.push([f, data]);
}

// ZIP（deflate）。外部のライブラリは使わない
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const local = [], central = [];
let offset = 0;
for (const [name, data] of files) {
  const nameBuf = Buffer.from(`earth-terrarium-pc/${name}`, 'utf8');
  const comp = zlib.deflateRawSync(data, { level: 9 }), crc = crc32(data);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
  h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nameBuf.length, 26);
  local.push(h, nameBuf, comp);
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
  c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
  central.push(c, nameBuf);
  offset += 30 + nameBuf.length + comp.length;
}
const cd = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
fs.writeFileSync('dist/earth-terrarium-pc.zip', Buffer.concat([...local, cd, end]));
console.log(`dist/earth-terrarium-pc.zip（${files.length} ファイル、${(fs.statSync('dist/earth-terrarium-pc.zip').size / 1024).toFixed(0)} KB）`);
