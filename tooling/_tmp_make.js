// 用当前 extract.js 重新抽取到 _tmpout（绝不碰线上目录），再和线上 main.js diff。
const fs = require('fs');
const path = require('path');
const BUILD = __dirname;
const extractPath = path.join(BUILD, 'extract.js');
let code = fs.readFileSync(extractPath, 'utf8');
const TMP = path.join(BUILD, '_tmpout');
// 用正则替换 OUT 行，避免反斜杠转义不一致导致替换失败、误写线上目录。
if (!/const OUT = /.test(code)) throw new Error('找不到 OUT 行');
code = code.replace(/const OUT = '[^']*';/, `const OUT = ${JSON.stringify(TMP)};`);
// 二次确认：源码里不再含有指向线上 douyin 的 OUT
if (/10\.13CITYFREE[\\/]douyin['"]/.test(code.replace(/^.*const OUT.*$/m, ''))) {
  throw new Error('仍可能写到线上目录，中止');
}
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
const m = { exports: {} };
const fn = new Function('module', 'exports', 'require', '__dirname', code);
fn(m, m.exports, require, BUILD);
console.log('extracted to', TMP);
