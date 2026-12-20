'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const crateDir = path.join(rootDir, 'native', 'nfp-engine');
const manifestPath = path.join(crateDir, 'Cargo.toml');
const targetDir = path.join(crateDir, 'target', 'release');
const outPath = path.join(rootDir, 'native', 'nfp-engine.node');

function getCdylibName() {
  if (process.platform === 'win32') return 'nfp_engine.dll';
  if (process.platform === 'darwin') return 'libnfp_engine.dylib';
  return 'libnfp_engine.so';
}

console.log('Building Rust N-API geometry engine...');
const result = spawnSync('cargo', ['build', '--release', '--manifest-path', manifestPath], {
  cwd: rootDir,
  stdio: 'inherit'
});

if (result.error) {
  console.error('Failed to invoke cargo:', result.error.message);
  process.exit(1);
}

if (result.status !== 0) {
  process.exit(result.status || 1);
}

const libPath = path.join(targetDir, getCdylibName());
if (!fs.existsSync(libPath)) {
  console.error('Expected compiled library not found:', libPath);
  process.exit(1);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.copyFileSync(libPath, outPath);
console.log(`Built native addon: ${outPath}`);
