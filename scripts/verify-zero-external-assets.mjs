#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_EXTERNAL_DOMAINS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'i.ytimg.com',
  'img.youtube.com',
  'avatars.githubusercontent.com',
  'raw.githubusercontent.com',
  'googletagmanager.com',
  'img.shields.io',
];

const targetDir = path.resolve(process.cwd(), process.argv[2] || 'dist');

if (!fs.existsSync(targetDir)) {
  console.error(`[zero-external-assets] Build output directory not found: ${targetDir}`);
  process.exit(1);
}

const indexHtml = path.join(targetDir, 'index.html');
const editionsIndex = path.join(targetDir, 'editions', 'index.json');

if (!fs.existsSync(indexHtml)) {
  console.error(`[zero-external-assets] Missing prerendered index.html in ${targetDir}`);
  process.exit(1);
}
if (!fs.existsSync(editionsIndex)) {
  console.error(`[zero-external-assets] Missing same-origin editions/index.json in ${targetDir}`);
  process.exit(1);
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

const assetFiles = walkFiles(targetDir).filter((file) => /\.(html|css|js|mjs)$/i.test(file));
const violations = [];

for (const filePath of assetFiles) {
  const content = fs.readFileSync(filePath, 'utf-8');
  for (const domain of FORBIDDEN_EXTERNAL_DOMAINS) {
    if (content.includes(domain)) {
      violations.push(`${path.relative(targetDir, filePath)} contains forbidden domain "${domain}"`);
    }
  }
}

if (violations.length > 0) {
  console.error('[zero-external-assets] FAILED — forbidden external asset domains detected:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(
  `[zero-external-assets] PASS — scanned ${assetFiles.length} HTML/CSS/JS files in ${path.relative(process.cwd(), targetDir) || '.'}; 0 forbidden external domains found.`,
);
