// 《城市自由人》抖音小游戏入口
// 启动顺序：环境适配 → 上屏画布 → HUD 引擎 → three.js → 游戏主逻辑

var G = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : this);
function mark(n, extra) {
  G.__bootStep = n;
  try { console.log('[boot] step ' + n + (extra ? ' ' + extra : '')); } catch (e) {}
}

mark(1, 'entry');
var sys = tt.getSystemInfoSync();
mark(2, 'sys ' + sys.windowWidth + 'x' + sys.windowHeight);

try {
  require('./src/shim.js').install(G, sys);
  mark(3, 'shim ok raf=' + (G.requestAnimationFrame && G.requestAnimationFrame.__shim ? 'shim' : 'native'));
} catch (e) {
  mark(3, 'shim fail ' + (e && e.message));
  console.error('[boot] shim 失败', e && e.message, e && e.stack);
}

// 第一个 tt.createCanvas() 才是上屏画布，必须最先创建
var mainCanvas = tt.createCanvas();
mark(4, 'canvas ' + !!mainCanvas);
G.canvas = mainCanvas;
// 抖音模拟器的 WebGL 不接受 canvas 直接当纹理源（texImage2D 重载失败），
// 这里包一层：遇到 canvas 参数就先 getImageData 成像素数组，再走数组重载。
// 同时强制回退 WebGL1，减少兼容分支。
var rawGetContext = mainCanvas.getContext.bind(mainCanvas);
function patchGL(gl) {
  if (!gl || gl.__cfPatched) return gl;
  gl.__cfPatched = true;
  function toPixels(cv) {
    try {
      var c2 = cv.getContext('2d');
      var w = cv.width | 0, h = cv.height | 0;
      if (!c2 || !w || !h) return null;
      var d = c2.getImageData(0, 0, w, h).data;
      // 模拟器/引擎已在纹理上传时处理了 Y 翻转，这里不能再翻一次
      return { data: new Uint8Array(d.buffer), w: w, h: h };
    } catch (e) { return null; }
  }
  var origTex = gl.texImage2D;
  gl.texImage2D = function () {
    var a = arguments;
    var last = a[a.length - 1];
    if (last && typeof last === 'object' && last.getContext && typeof last.width === 'number') {
      var px = toPixels(last);
      if (px) {
        if (a.length === 6) return origTex.call(gl, a[0], a[1], a[2], px.w, px.h, 0, a[3], a[4], px.data);
        if (a.length === 9) return origTex.call(gl, a[0], a[1], a[2], px.w, px.h, 0, a[6], a[7], px.data);
      }
    }
    return origTex.apply(gl, a);
  };
  var origSub = gl.texSubImage2D;
  gl.texSubImage2D = function () {
    var a = arguments;
    var last = a[a.length - 1];
    if (last && typeof last === 'object' && last.getContext && typeof last.width === 'number') {
      var px = toPixels(last);
      if (px && a.length === 7) return origSub.call(gl, a[0], a[1], a[2], a[3], px.w, px.h, a[4], a[5], px.data);
    }
    return origSub.apply(gl, a);
  };
  return gl;
}
mainCanvas.getContext = function (type, opts) {
  if (type === 'webgl2') return null;
  var gl = rawGetContext(type, opts);
  if (type === 'webgl' || type === 'experimental-webgl') patchGL(gl);
  return gl;
};
mainCanvas.style = mainCanvas.style || {};
mainCanvas.addEventListener = mainCanvas.addEventListener || function () {};
mainCanvas.removeEventListener = mainCanvas.removeEventListener || function () {};
mainCanvas.setAttribute = mainCanvas.setAttribute || function () {};
mainCanvas.getAttribute = mainCanvas.getAttribute || function () { return null; };
mainCanvas.getBoundingClientRect = mainCanvas.getBoundingClientRect || function () {
  return { left: 0, top: 0, right: sys.windowWidth, bottom: sys.windowHeight, width: sys.windowWidth, height: sys.windowHeight };
};

// 启动封面必须先于 HUD 和同步建城上屏；主画布仍保持 WebGL，不创建 2D context。
var bootSplash = null;
try {
  bootSplash = require('./src/bootSplash.js').create(G, tt, mainCanvas, sys);
  if (bootSplash) {
    G.__cfBootStage = bootSplash.stage;
    G.__cfBootFinish = bootSplash.finish;
  }
} catch (eBoot) {
  console.error('[boot] 启动封面失败，继续进入游戏', eBoot && eBoot.message, eBoot && eBoot.stack);
}

var dom = null;
try {
  var uiData = require('./ui/huddata.js');
  mark(5, 'uidata ' + (uiData && uiData.html ? ('html ' + uiData.html.length + ' css ' + uiData.css.length) : 'EMPTY'));
  dom = require('./src/dom.js').install(G, sys, uiData, mainCanvas);
  mark(6, 'dom ok');
} catch (e) {
  mark(6, 'dom fail ' + (e && e.message));
  console.error('[boot] HUD 引擎失败', e && e.message, e && e.stack);
}

// ===== 侧边栏复访能力（平台必接）=====
// 平台要求必须使用 tt.navigateToScene 调用；用户从抖音首页侧边栏重新进入后再回游戏。
var SIDEBAR_SCENES = ['021036', '021012', '101036', 21036, 21012, 101036];
var launchedFromSidebar = false;
try {
  var launchOpt = tt.getLaunchOptionsSync ? tt.getLaunchOptionsSync() : null;
  launchedFromSidebar = !!launchOpt && SIDEBAR_SCENES.indexOf(launchOpt.scene) >= 0;
} catch (e) {}

function openSidebar() {
  if (!tt.navigateToScene) {
    try { tt.showToast({ title: '当前宿主暂不支持侧边栏', icon: 'none' }); } catch (e1) {}
    return;
  }
  tt.navigateToScene({
    scene: 'sidebar',
    success: function () { mark(20, 'sidebar ok'); },
    fail: function (err) {
      mark(20, 'sidebar fail ' + (err && err.errMsg));
      try { tt.showToast({ title: '请从抖音首页侧边栏重新打开本游戏', icon: 'none' }); } catch (e2) {}
    }
  });
}
G.__cfOpenSidebar = openSidebar;

try {
  if (dom && G.document && G.document.body) {
    var sbBtn = G.document.createElement('div');
    sbBtn.id = 'sidebarBtn';
    sbBtn.textContent = '侧边栏福利';
    sbBtn.style.cssText = 'position:fixed;left:12px;top:230px;width:88px;height:32px;line-height:32px;border-radius:16px;' +
      'background:rgba(255,64,129,0.92);color:#fff;font:bold 12px sans-serif;text-align:center;z-index:26;' +
      'box-shadow:0 4px 12px rgba(0,0,0,0.45)';
    sbBtn.addEventListener('click', openSidebar);
    G.document.body.appendChild(sbBtn);
    mark(21, 'sidebar btn ok');
  }
} catch (e) {
  mark(21, 'sidebar btn fail ' + (e && e.message));
}

if (launchedFromSidebar) {
  setTimeout(function () {
    try { tt.showToast({ title: '欢迎从侧边栏回来！', icon: 'none' }); } catch (e) {}
  }, 1200);
}

try {
  var THREE = require('./lib/three.min.js');
  G.THREE = THREE;
  mark(7, 'three ' + (THREE && THREE.REVISION));
  if (dom) dom.wrapThree(THREE);
  // 清晰度：原版在手机上会把像素比一路压到 0.95（省电模式），而 HUD 是画进同一条
  // WebGL 缓冲再上屏的，分辨率一降字就糊。这里把下限抬到 1.15，并让 HUD 纹理
  // 跟着绘制缓冲走（1:1，不再从 2 倍降采样），文字会明显清楚一截。
  try {
    var _origSetPR = THREE.WebGLRenderer.prototype.setPixelRatio;
    THREE.WebGLRenderer.prototype.setPixelRatio = function (pr) {
      var p = Number(pr) || 1;
      // 下限只抬一点点：抬太高会明显吃帧，反而让滑动视角"不跟手"
      if (p < 1.05) p = 1.05;
      if (p > 2) p = 2;
      // HUD 纹理必须与实际 WebGL 绘制缓冲 1:1。强制 1.8 而 3D 只有 1.45 会再次缩采样，
      // 既让文字发虚，也多上传约 54% 的 HUD 像素；跟随实际值反而更清晰、更省性能。
      try { if (dom && dom.setHudPixelRatio) dom.setHudPixelRatio(p); } catch (eH) {}
      return _origSetPR.call(this, p);
    };
  } catch (ePR) { console.error('[boot] pixelRatio patch fail', ePR && ePR.message); }
} catch (e) {
  mark(7, 'three fail ' + (e && e.message));
  console.error('[boot] three.js 失败', e && e.message, e && e.stack);
}

// 诊断：离屏 canvas 是否支持 WebGL
G.__cfDiag = { render: 0, hud: 0, err: null, glMain: null, glOff: null };
try {
  var probe = tt.createCanvas();
  probe.width = 32; probe.height = 32;
  G.__cfDiag.glOff = !!probe.getContext('webgl');
  mark(10, 'offscreen webgl ' + G.__cfDiag.glOff);
} catch (e) { mark(10, 'probe fail ' + (e && e.message)); }

var mainRequired = false;
function runMain() {
  if (mainRequired) return;
  mainRequired = true;
  mark(8, 'require main');
  try {
    require('./src/main.js');
    // 【fix645】main.js 已改为异步分帧执行：require 返回只代表脚本开始运行，不代表建城完成。
    // 封面释放改由 main.js 主循环启动后调用 window.__cfBootFinish() 触发，不能在此提前撤掉。
    mark(9, 'main required');
  } catch (e) {
    mark(9, 'main fail ' + (e && e.message));
    console.error('[boot] 游戏主逻辑失败', e && e.message, e && e.stack);
    if (bootSplash) { try { bootSplash.finish(); } catch (eFin) {} }
  }

  G.__cfDiag.glMain = !!(mainCanvas.getContext && mainCanvas.getContext('webgl'));
  mark(11, 'main webgl ' + G.__cfDiag.glMain);
}
// 海报或回退背景真正上屏后再跑同步主逻辑；封面自身失败也不能阻断游戏。
if (bootSplash) bootSplash.ready(runMain);
else runMain();

if (typeof tt.onHide === 'function') tt.onHide(function () {
  // 切后台时把还按着的手指全部补发 touchend，避免回来时摇杆/视角卡在按住状态
  try { if (dom && dom.dropAllTouches) dom.dropAllTouches(); } catch (e) {}
  try { G.__cfPause && G.__cfPause(); } catch (e) {}
});
