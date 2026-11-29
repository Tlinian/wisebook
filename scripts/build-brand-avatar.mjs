import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'assets/brand');
const dependencyRoot = process.env.WISEBOOK_IMAGE_DEPENDENCIES;
if (!dependencyRoot) throw new Error('Set WISEBOOK_IMAGE_DEPENDENCIES to the directory containing sharp.');
const sharp = createRequire(path.join(dependencyRoot, 'package.json'))('sharp');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" role="img" aria-labelledby="title desc">
  <title id="title">智账头像</title>
  <desc id="desc">深绿底色，浅色账本与金色勾选，表达每一笔都记得清楚。</desc>
  <rect width="1024" height="1024" fill="#183F32"/>
  <rect x="236" y="264" width="398" height="520" rx="66" fill="#82A88D" transform="rotate(-10 435 524)"/>
  <rect x="324" y="220" width="452" height="584" rx="76" fill="#F7F5EA"/>
  <path d="M408 270V754" fill="none" stroke="#D9DFD2" stroke-width="14" stroke-linecap="round"/>
  <path d="M472 356H650M472 442H586" fill="none" stroke="#285B43" stroke-width="34" stroke-linecap="round"/>
  <path d="M478 596L550 668L690 516" fill="none" stroke="#D8AE60" stroke-width="56" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'wisebook-avatar-v1.svg'), svg + '\n');
for (const size of [1024, 512]) {
  await sharp(Buffer.from(svg)).resize(size, size).png().toFile(path.join(output, `wisebook-avatar-v1-${size}.png`));
}
const previewSize = 360;
const circleMask = Buffer.from(`<svg width="${previewSize}" height="${previewSize}"><circle cx="180" cy="180" r="180" fill="white"/></svg>`);
const circular = await sharp(Buffer.from(svg)).resize(previewSize, previewSize)
  .composite([{ input: circleMask, blend: 'dest-in' }]).png().toBuffer();
await sharp({ create: { width: 480, height: 480, channels: 4, background: '#F4F7F5' } })
  .composite([{ input: circular, left: 60, top: 60 }]).png().toFile(path.join(output, 'wisebook-avatar-v1-circle-preview.png'));
console.log('Created vector master, 512px/1024px PNGs, and a circular-crop preview in ' + output);
