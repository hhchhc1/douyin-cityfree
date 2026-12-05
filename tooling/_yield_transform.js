// 给 main.js 注入分帧 yield：包 async IIFE + 时间门控 __cfYieldIfDue + 顶层 checkpoint
// + 目标函数(batchStaticScene/initFlightScenery/buildOuterRoadMeshes/buildLinhaiCity)改 async，
//   并递归其内部嵌套的函数声明与 IIFE 也改 async、在循环体插 yield、对直接调用加 await。
//   跳过作为回调参数 / 赋值的函数表达式与箭头函数，避免破坏 map/filter/traverse 等回调。
// 用法: node _yield_transform.js <in> <out>
// acorn 解析器：构建目录用本地 node_modules；仓库 tooling/ 内置 _acorn.js（自包含 dist），无需安装。
let acorn;
try { acorn = require('./node_modules/acorn'); } catch (e) {
  try { acorn = require('./_acorn'); } catch (e2) { acorn = require('acorn'); }
}

const TARGET_FNS = new Set(['batchStaticScene', 'initFlightScenery', 'buildOuterRoadMeshes', 'buildLinhaiCity']);
const YIELD = 'await __cfYieldIfDue();';

// 运行时被改 async 的函数名（目标函数 + 递归进去的嵌套函数声明），调用点需 await。
const ASYNC_FNS = new Set(TARGET_FNS);
// 预扫：所有 IIFE 的 callee（函数表达式/箭头）起始位置。
const ALL_IIFE = new Set();
// 实际被改 async 的 IIFE 起始位置（嵌套在 async 函数内的才会进来）。
const MADE_ASYNC_IIFE = new Set();

const HELPER = `var __cfYieldT0=(typeof performance!=='undefined'&&performance.now)?performance.now():Date.now();
function __cfYieldIfDue(){
  var n=(typeof performance!=='undefined'&&performance.now)?performance.now():Date.now();
  if(n-__cfYieldT0<800) return;
  __cfYieldT0=n;
  return new Promise(function(res){
    if(typeof requestAnimationFrame==='function') requestAnimationFrame(function(){res();});
    else setTimeout(function(){res();},16);
  });
}
`;

// 预扫所有 IIFE（callee 是函数表达式/箭头的 CallExpression）的 callee 起始位置
function collectIifes(node) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'CallExpression') {
    const c = node.callee;
    if (c && (c.type === 'FunctionExpression' || c.type === 'ArrowFunctionExpression')) ALL_IIFE.add(c.start);
  }
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) v.forEach(ch => collectIifes(ch));
    else if (v && typeof v.type === 'string') collectIifes(v);
  }
}

function applyYieldTransform(code) {
  ASYNC_FNS.clear(); TARGET_FNS.forEach(n => ASYNC_FNS.add(n));
  ALL_IIFE.clear(); MADE_ASYNC_IIFE.clear();
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, ranges: true });
  collectIifes(ast);
  const edits = [];

  // 1. 包 async IIFE + helper
  edits.push({ pos: 0, text: '(async function () {\n' + HELPER, rank: 0 });
  edits.push({ pos: code.length, text: '\n})().catch(function(e){try{console.error("[main-async]",e&&e.message,e);}catch(_){}try{if(window.__cfBootFinish)window.__cfBootFinish();}catch(_){}});\n', rank: 0 });

  // 2. 每条顶层语句前插 checkpoint（800ms 门控让步）
  for (const stmt of ast.body) {
    edits.push({ pos: stmt.start, text: ';' + YIELD, rank: 1 });
  }

  // 3. 走 AST：inTarget=是否已处于某个被改 async 的函数内（顶层包装不算）
  function walk(node, inTarget) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration') {
      // 目标函数 OR 已在 async 函数内 → 改 async；顶层非目标函数保持同步
      const makeAsync = !!(node.id && TARGET_FNS.has(node.id.name)) || inTarget;
      if (makeAsync) {
        edits.push({ pos: node.start, text: 'async ', rank: 2 });
        if (node.id) ASYNC_FNS.add(node.id.name);
        walk(node.body, true);
        return;
      }
      walk(node.body, false);
      return;
    }
    if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      // 只有 IIFE 且在 async 函数内才改 async；回调/赋值不动
      const makeAsync = ALL_IIFE.has(node.start) && inTarget;
      if (makeAsync) {
        MADE_ASYNC_IIFE.add(node.start);
        edits.push({ pos: node.start, text: 'async ', rank: 2 });
        walk(node.body, true);
        return;
      }
      walk(node.body, false);
      return;
    }
    if (inTarget && (node.type === 'ForStatement' || node.type === 'ForOfStatement' || node.type === 'ForInStatement' || node.type === 'WhileStatement' || node.type === 'DoWhileStatement')) {
      if (node.body && node.body.type === 'BlockStatement') {
        edits.push({ pos: node.body.start + 1, text: YIELD, rank: 0 });
      }
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(c => walk(c, inTarget));
      else if (v && typeof v.type === 'string') walk(v, inTarget);
    }
  }
  walk(ast, false);

  // 4. 调用点加 await：awaitable = 顶层（async IIFE 内）或在 async 函数内
  function walkCalls(node, awaitable) {
    if (!node || typeof node.type !== 'string') return;
    let childAwait = awaitable;
    if (node.type === 'FunctionDeclaration') {
      childAwait = !!(node.id && ASYNC_FNS.has(node.id.name));
    } else if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      childAwait = MADE_ASYNC_IIFE.has(node.start);
    }
    if (node.type === 'ExpressionStatement' && node.expression && node.expression.type === 'CallExpression') {
      const callee = node.expression.callee;
      const want = callee && (
        (callee.type === 'Identifier' && ASYNC_FNS.has(callee.name)) ||
        ((callee.type === 'FunctionExpression' || callee.type === 'ArrowFunctionExpression') && MADE_ASYNC_IIFE.has(callee.start))
      );
      if (want && awaitable) {
        // rank 高于顶层 checkpoint(rank 1)：同位置时 checkpoint 在左、await 在右，避免 "await ;await"
        edits.push({ pos: node.expression.start, text: 'await ', rank: 2 });
      }
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(c => walkCalls(c, childAwait));
      else if (v && typeof v.type === 'string') walkCalls(v, childAwait);
    }
  }
  walkCalls(ast, true);

  edits.sort((a, b) => (b.pos - a.pos) || (b.rank - a.rank));
  let out = code;
  for (const e of edits) {
    out = out.slice(0, e.pos) + e.text + out.slice(e.pos);
  }
  return out;
}

if (require.main === module) {
  const fs = require('fs');
  const code = fs.readFileSync(process.argv[2], 'utf8');
  fs.writeFileSync(process.argv[3], applyYieldTransform(code), 'utf8');
  console.log('transformed ->', process.argv[3]);
}

module.exports = { applyYieldTransform };
