const fs = require('fs');
const path = require('path');
const LIVE = 'C:\\Users\\lenovo\\OneDrive\\Desktop\\10.13CITYFREE\\douyin\\src\\main.js';
const TMP = path.join(__dirname, '_tmpout', 'src', 'main.js');
const a = fs.readFileSync(LIVE, 'utf8').split(/\r?\n/);
const b = fs.readFileSync(TMP, 'utf8').split(/\r?\n/);
let i = 0, j = 0, diffs = 0;
while (i < a.length || j < b.length) {
  if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
  let found = -1, kj = -1;
  for (let w = 1; w <= 60; w++) {
    if (i + w >= a.length) break;
    const k = b.indexOf(a[i + w], j);
    if (k >= 0 && k - j <= 60) { found = w; kj = k; break; }
  }
  if (found > 0) {
    diffs++;
    console.log('=== diff #' + diffs + '  live[' + (i + 1) + '..' + (i + found) + ']  tmp[' + (j + 1) + '..' + (kj + 1) + '] ===');
    for (let x = i; x < i + found; x++) console.log('  LIVE ' + (x + 1) + ': ' + a[x]);
    for (let x = j; x < kj; x++) console.log('  TMP  ' + (x + 1) + ': ' + b[x]);
    i += found; j = kj;
    if (diffs > 20) { console.log('...truncated'); break; }
  } else {
    console.log('tail mismatch: live@' + (i + 1) + ' tmp@' + (j + 1));
    console.log('  LIVE tail: ' + a.slice(i, i + 3).join(' | '));
    console.log('  TMP  tail: ' + b.slice(j, j + 3).join(' | '));
    break;
  }
}
console.log('TOTAL diff blocks:', diffs);
