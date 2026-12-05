// 从《城市自由人》H5 单文件里抽取：主游戏脚本 / HUD CSS / HUD 标记（打包成 JS 字符串模块）
const fs = require('fs');
const path = require('path');
const { applyYieldTransform } = require('./_yield_transform');

const SRC = 'C:\\Users\\lenovo\\OneDrive\\Desktop\\10.13CITYFREE\\城市自由人.html';
const OUT = 'C:\\Users\\lenovo\\OneDrive\\Desktop\\10.13CITYFREE\\douyin';

const html = fs.readFileSync(SRC, 'utf8');
const lines = html.split(/\r?\n/);

const idxGameboot = lines.findIndex(l => l.includes('id="__gameboot"'));
if (idxGameboot < 0) throw new Error('找不到 __gameboot');

let end = -1;
for (let i = idxGameboot + 1; i < lines.length; i++) {
  if (lines[i].trim() === '</script>') { end = i; break; }
}
if (end < 0) throw new Error('找不到 gameboot 结束标签');

let mainCode = lines.slice(idxGameboot + 1, end).join('\n');

// 【抖音移植补丁·跟手】原版相机位置/注视点都用 0.145s 时间常数插值，真机低帧率下滑动视角要
// 等画面"追上来"。拖动期间（lookActive）收紧到 1~2 帧内跟上，松手恢复原平滑手感。
// 只作用于抖音小游戏生成物，不改网页版源文件。
mainCode = mainCode
  .replace('camPos.lerp(_camTmp, 1 - Math.pow(0.001, dt))',
    'camPos.lerp(_camTmp, 1 - Math.pow((typeof lookActive !== \'undefined\' && lookActive) ? 1e-12 : 0.001, dt))')
  .replace('camLook.lerp(_camLookA, 1 - Math.pow(0.001, dt))',
    'camLook.lerp(_camLookA, 1 - Math.pow((typeof lookActive !== \'undefined\' && lookActive) ? 1e-12 : 0.001, dt))');

// 【抖音移植补丁·可玩性】
// 1) 上车判定 6m → 9m（手机上够不到 6m，按钮一直不出现）
// 2) 钩爪：原版先扣 15 体力再判断目标，对着空气点几次体力就空了，一直提示"体力不足"，
//    看起来像钩爪坏了。改成确认有目标后才扣体力（提示语也写明需要多少体力）。
mainCode = mainCode
  .replace('return best && bd < 6.0 ? best : null;', 'return best && bd < 9.0 ? best : null;')
  .replace('return best && bd < (best.isHelicopter ? 10.0 : 6.0) ? best : null;',
    'return best && bd < (best.isHelicopter ? 10.0 : 9.0) ? best : null;')
  .replace(/if \(player\.stamina < HOOK_COST\) \{ setHint\('体力不足，无法使用钩爪'\); return; \}\s*player\.stamina = Math\.max\(0, player\.stamina - HOOK_COST\);/,
    "if (player.stamina < HOOK_COST) { setHint('体力不足（钩爪需 ' + HOOK_COST + ' 点体力）'); return; }")
  .replace("if (!tgt) { setHint('准心没有可勾的目标'); return; }",
    "if (!tgt) { setHint('准心没有可勾的目标（把准星对准墙面/车辆/NPC）'); return; }\n  player.stamina = Math.max(0, player.stamina - HOOK_COST);")
  // 3) 设置里的「开发者模式」入口原版是 openDevPanel()，不自动聚焦输入框。
  //    移植版没有系统输入法，必须点一下输入框才弹出游戏内键盘；而小屏上确认/取消
  //    紧贴着输入框，一点就变成"密码错误"。改成 openDevPanel(true)，点进来键盘直接展开。
  .replace("_setDevBtn.addEventListener('click', () => { try { openDevPanel(); } catch (e) {} });",
    "_setDevBtn.addEventListener('click', () => { try { openDevPanel(true); } catch (e) {} });");

// 【抖音移植补丁·真机反馈】旋翼运动模糊桨盘、动态对象保护、返航按钮直接触摸。
// 与生成物 src/main.js 同步；重新抽取桌面 HTML 时也必须保留这些修复。
mainCode = mainCode
  .replace(`function __bindTap(el, fn) {
  if (!el) return;
  el.__tapFn = fn;
  el.style.touchAction = "manipulation";
  try { el.style.pointerEvents = "auto"; } catch (e0) {}
  window.__tapEls = window.__tapEls || [];
  if (window.__tapEls.indexOf(el) < 0) window.__tapEls.push(el);
}`, `function __bindTap(el, fn) {
  if (!el) return;
  el.__tapFn = fn;
  el.style.touchAction = "manipulation";
  try { el.style.pointerEvents = "auto"; } catch (e0) {}
  // 抖音移植层的元素事件不会继续冒泡到 window，不能依赖全局捕获兜底。
  // 直接绑在按钮上；touchstart 阻止默认行为后，dom.js 不会再补 mousedown/click。
  if (!el.__tapDirectBound) {
    el.__tapDirectBound = true;
    const press = e => {
      try { e.preventDefault(); e.stopPropagation(); } catch (e1) {}
      if (typeof el.__tapFn === 'function') el.__tapFn();
    };
    el.addEventListener("touchstart", press);
    el.addEventListener("mousedown", press);
  }
  window.__tapEls = window.__tapEls || [];
  if (window.__tapEls.indexOf(el) < 0) window.__tapEls.push(el);
}`)
  .replace(/\/\/ 【fix243】按钮点不动[\s\S]*?\(function installTapCapture\(\) \{[\s\S]*?\n\}\)\(\);\n/,
    '// 【fix243】按钮直接接收 touchstart/mousedown；不再从 window 做坐标捕获。\n// 这样多指操作时也不会误读另一根手指的坐标。\n\n')
  .replace(`  g.add(mainRotorGroup);
  g.userData.mainRotor = mainRotorGroup;`, `  g.add(mainRotorGroup);
  g.userData.mainRotor = mainRotorGroup;
  // 低帧率下五叶桨会产生时间混叠：每帧恰好转过约一个桨叶角，看起来像完全没转。
  // 真实高速旋翼本来就应呈现半透明桨盘；启用后即使 15~20fps 也能明确看出正在工作。
  const rotorBlurM = new THREE.MeshBasicMaterial({ color: 0x263026, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  const mainRotorDisc = new THREE.Mesh(new THREE.CylinderGeometry(7.65, 7.65, 0.025, 40), rotorBlurM);
  mainRotorDisc.visible = false;
  mainRotorGroup.add(mainRotorDisc);
  g.userData.mainRotorDisc = mainRotorDisc;`)
  .replace(`  g.add(tailRotor);
  g.userData.tailRotor = tailRotor;`, `  g.add(tailRotor);
  g.userData.tailRotor = tailRotor;
  const tailRotorDisc = new THREE.Mesh(new THREE.CircleGeometry(0.85, 24), rotorBlurM);
  tailRotorDisc.rotation.y = Math.PI / 2;
  tailRotorDisc.visible = false;
  tailRotor.add(tailRotorDisc);
  g.userData.tailRotorDisc = tailRotorDisc;`)
  .replace(`    heliGroup.position.set(padX, baseGy + 2.5, padZ);
    scene.add(heliGroup);`, `    heliGroup.position.set(padX, baseGy + 2.5, padZ);
    registerDynamicObject(heliGroup);
    scene.add(heliGroup);`)
  .replace(`      if (heli.group.userData.tailRotor) {
        // 桨叶绕 X 轴排布，必须在桨盘平面内转 X；写 Z 会把桨叶甩到垂尾外面去
        heli.group.userData.tailRotor.rotation.x = heli.rotorAngle * 3;
      }`, `      if (heli.group.userData.tailRotor) {
        // 桨叶绕 X 轴排布，必须在桨盘平面内转 X；写 Z 会把桨叶甩到垂尾外面去
        heli.group.userData.tailRotor.rotation.x = heli.rotorAngle * 3;
      }
      if (heli.group.userData.mainRotorDisc) heli.group.userData.mainRotorDisc.visible = true;
      if (heli.group.userData.tailRotorDisc) heli.group.userData.tailRotorDisc.visible = true;`)
  .replace(`  if (_mr) _mr.rotation.y = milHeli.rotor;
  if (_tr) _tr.rotation.x = milHeli.rotor * 2.2;`, `  if (_mr) _mr.rotation.y = milHeli.rotor;
  if (_tr) _tr.rotation.x = milHeli.rotor * 2.2;
  if (milHeli.group.userData.mainRotorDisc) milHeli.group.userData.mainRotorDisc.visible = true;
  if (milHeli.group.userData.tailRotorDisc) milHeli.group.userData.tailRotorDisc.visible = true;`)
  .replace('window.retBuy = retBuy;', 'window.retBuy = retBuy;\nwindow.openRetPanel = openRetPanel;\nwindow.closeRetPanel = closeRetPanel;')
  // 【fix588】建筑图鉴面板：横屏可视高度只有 393px，原排版（150px 大图 + 大字号）会把正文挤出屏幕。
  // 压紧图片与字号，确保「标题 + 正文 + 关闭」在 393px 高度内完整显示。
  .replace(/(<img id="wikiImg"[^>]*?)height:150px([^>]*?)border-radius:10px;margin-bottom:10px/, '$1height:78px$2border-radius:8px;margin-bottom:6px')
  .replace('max-height:80vh;overflow:auto;background:linear-gradient(180deg,#f7f1e0,#efe6d2);border:1px solid #b79b6a;border-radius:14px;padding:20px 18px',
    'max-height:90vh;overflow:auto;background:linear-gradient(180deg,#f7f1e0,#efe6d2);border:1px solid #b79b6a;border-radius:14px;padding:12px 14px')
  .replace('id="wikiTitle" style="font-size:21px;font-weight:700;color:#5a3a1a;margin-bottom:4px',
    'id="wikiTitle" style="font-size:18px;font-weight:700;color:#5a3a1a;margin-bottom:2px')
  .replace('id="wikiTag" style="font-size:13px;color:#8a6b42;margin-bottom:12px',
    'id="wikiTag" style="font-size:12px;color:#8a6b42;margin-bottom:6px')
  .replace('id="wikiText" style="font-size:14.5px;line-height:1.85',
    'id="wikiText" style="font-size:13px;line-height:1.62')
  .replace('id="wikiClose" style="margin-top:16px;text-align:center;padding:12px;border-radius:10px;background:#5a3a1a;color:#f7f1e0;font-size:15px',
    'id="wikiClose" style="margin-top:10px;text-align:center;padding:9px;border-radius:9px;background:#5a3a1a;color:#f7f1e0;font-size:14px')
  // 【fix588·性能】火把逐帧动画在手机上隔帧跑（30Hz 视觉无差）；可见性判断 6 帧→10 帧。
  .replace('  try { updateWallTorches(performance.now() / 1000); } catch (e) {}   // 【fix204】火把火焰跳动',
    '  // 【fix588·性能】城墙火把每帧改 45 组缩放/透明度/材质，手机上纯属 CPU 空转：\n  // 火焰闪烁是视觉动画，30Hz 完全看不出差别，隔帧更新把这块开销直接砍半。\n  if (!isMobile || (_frameCnt & 1) === 0) {\n    try { updateWallTorches(performance.now() / 1000); } catch (e) {}   // 【fix204】火把火焰跳动\n  }')
  .replace('  if (_frameCnt % 6 === 0) updateDynamicVisibility();',
    '  // 【fix588·性能】可见性/LOD 只是纯视觉判断，带 40~50m 迟滞，手机上 10 帧一次（≈6Hz）足够，\n  // 原来 6 帧一次要对全城物体逐个算距离，是手机 CPU 的固定开销。\n  if (_frameCnt % (isMobile ? 10 : 6) === 0) updateDynamicVisibility();')
  // 【fix588】帧率自测：抖音没有地址栏，支持启动参数 debug=1（预览二维码 --minigame-query debug=1）
  .replace(`function updateDebugHud() {
  if (!/[?&]debug(=|&|$)/.test(location.search)) { if (_dbgHud) _dbgHud.style.display = 'none'; return; }`,
    `// 【fix588】帧率自测开关：网页版用 ?debug=1；抖音小游戏没有地址栏，改成启动参数 debug=1
// （预览二维码可用 --minigame-query debug=1 生成）。结果只算一次缓存，避免每帧问原生层。
let _dbgEnabled = null;
function debugHudEnabled() {
  if (_dbgEnabled !== null) return _dbgEnabled;
  _dbgEnabled = false;
  try { if (/[?&]debug=1/.test(location.search || '')) _dbgEnabled = true; } catch (e0) {}
  if (!_dbgEnabled) {
    try {
      const q = (typeof tt !== 'undefined' && tt.getLaunchOptionsSync && tt.getLaunchOptionsSync().query) || {};
      if (q && (q.debug === '1' || q.debug === 1 || q.debug === true)) _dbgEnabled = true;
    } catch (e1) {}
  }
  return _dbgEnabled;
}
function updateDebugHud() {
  if (!debugHudEnabled()) { if (_dbgHud) _dbgHud.style.display = 'none'; return; }`)
  // 【fix589】商店商品图标：网页版是内联 <svg>，移植版 DOM 不会画 SVG → 回退 emoji。
  .replace('function renderShopList() {', `var SHOP_ICON_EMOJI = {
  pistol: '🔫', smg: '🔫', shotgun: '🔫', rifle: '🔫', ak47: '🔫', sniper: '🎯',
  rpg: '🚀', rpg4: '🚀', minigun: '🔫',
  knife: '🔪', bat: '🏏', sword: '⚔️', axe: '🪓', hammer: '🔨',
  chainsaw: '🪚', katana: '⚔️', nunchaku: '🥋', fist: '✊'
};
function shopIconHtml(item) {
  if (!item) return '📦';
  const ic = item.icon;
  if (!ic || (typeof ic === 'string' && ic.replace(/^\\s+/, '').slice(0, 4).toLowerCase() === '<svg')) {
    return SHOP_ICON_EMOJI[item.key] || '📦';
  }
  return ic;
}
function renderShopList() {`)
  .replace("'<span class=\"shop-item-icon\">' + item.icon + '</span>' +", "'<span class=\"shop-item-icon\">' + shopIconHtml(item) + '</span>' +")
  // 【fix589】手机 30fps 就"卡"：降级阈值 28→38，且 30~38fps 只减同屏对象、不降分辨率。
  .replace(`  if (fps < 28) {
    _qBad++; _qGood = 0;
    if (_qBad >= 3) {          // 连续 3 个 1 秒窗都低于 28fps 才动手（偶发掉帧不降质）
      const prMin = ecoPixelMin();`, `  if (fps < (isMobile ? 38 : 28)) {   // 【fix589】手机 30fps 体感就已经"卡"，阈值 28→38
    _qBad++; _qGood = 0;
    if (_qBad >= 3) {          // 连续 3 个 1 秒窗都低于阈值才动手（偶发掉帧不降质）
      // 【fix589】30~38fps 这一段先只走「省电档」（收窄 AI 半径/减少同屏对象），不动分辨率：
      // 用户明确反馈"降分辨率还是很卡还更糊"，说明瓶颈在 CPU 不在填充率。
      if (isMobile && fps >= 30 && _cpuEco < 2) {
        _cpuEco++;
        _qBad = 0; _qCooldownUntil = now + 7000;
        try { setHint('已开启「省电模式」：减少同屏对象以保流畅'); } catch (e) {}
        return;
      }
      const prMin = ecoPixelMin();`)
  .replace('  } else if (fps >= 34) {      // 回到 34fps 就升回来（原来要 55fps，机器永远够不到）',
    '  } else if (fps >= (isMobile ? 44 : 34)) {      // 回升阈值必须高于降级阈值，否则会在 34~38 之间反复横跳')
  // 【fix590】真实性能指标：逻辑 / 3D / HUD 分段耗时 + 真实 draw call / 三角形。
  .replace(`    if (!pausedNow) {
      update(dt);
      recyclePedestrians(dt);   // 路人远处回收：保持"街上一直有人"，见函数注释
      updateSiren(dt);          // 警笛：音量随最近警车距离变化
      saveTimer += dt;`, `    if (!pausedNow) {
      const _u0 = performance.now();
      update(dt);
      recyclePedestrians(dt);   // 路人远处回收：保持"街上一直有人"，见函数注释
      updateSiren(dt);          // 警笛：音量随最近警车距离变化
      const _S = (window.__cfStats || (window.__cfStats = {}));
      _S.msUpdate = performance.now() - _u0;   // 【fix590】逻辑耗时，和 3D/HUD 分开看
      saveTimer += dt;`)
  .replace(`  const info = renderer.info ? renderer.info.render : null;
  _dbgHud.textContent =
    'FPS ' + _dbgFps +
    '\\n渲染调用 ' + (info ? info.calls : 0) +
    '\\n三角形 ' + (info ? Math.round(info.triangles / 1000) : 0) + 'k' +`, `  const info = renderer.info ? renderer.info.render : null;
  const S = window.__cfStats || {};
  const ms = v => Math.round((v || 0) * 10) / 10;
  _dbgHud.textContent =
    'FPS ' + _dbgFps +
    '\\n3D调用 ' + (S.calls || 0) + ' 三角 ' + Math.round((S.tris || 0) / 1000) + 'k' +
    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms HUD ' + ms(S.msDraw) + 'ms' +`)
  .replace('let _dbgHud = null, _dbgLast = 0, _dbgFrames = 0, _dbgFps = 0;',
    'let _dbgHud = null, _dbgLast = 0, _dbgFrames = 0, _dbgFps = 0, _dbgRPrev = 0;')
  .replace(`  _dbgFps = Math.round(_dbgFrames * 1000 / (now - _dbgLast));
  _dbgFrames = 0; _dbgLast = now;`, `  _dbgFps = Math.round(_dbgFrames * 1000 / (now - _dbgLast));
  // 【fix590】每帧实际调了几次 renderer.render：>1 说明有额外渲染源（小场景/半透明层）
  const _rNow = (window.__cfDiag && window.__cfDiag.render) || 0;
  const _rPer = _dbgFrames > 0 ? (_rNow - (_dbgRPrev || 0)) / _dbgFrames : 0;
  _dbgRPrev = _rNow;
  _dbgFrames = 0; _dbgLast = now;`)
  .replace("'\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms HUD ' + ms(S.msDraw) + 'ms' +",
    "'\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms HUD ' + ms(S.msDraw) + 'ms R/帧 ' + _rPer.toFixed(1) +")
  // 【fix591】HUD 低配模式：告诉 dom.js 关掉文字阴影模糊/逐字字距，显著降低 2D 重绘耗时。
  .replace("const renderer = new THREE.WebGLRenderer({ antialias: !isMobile, powerPreference: 'high-performance' });",
    "const renderer = new THREE.WebGLRenderer({ antialias: !isMobile, powerPreference: 'high-performance' });\n// 【fix591】让 HUD 引擎知道是手机：关文字阴影模糊、放弃逐字字距，明显降低 2D 重绘耗时。\ntry { window.__cfLowHud = !!isMobile; } catch (eLH) {}\n// 【fix593】手机端远平面 560→440：真机实测 3D 有 952~964 个 draw call、约 20.8ms，\n// 基本就是每调用 ~21µs 的固定开销。收窄可视范围能直接砍掉远处建筑的调用。\n// 雾最远只到 540（已经在全糊状态），收窄到 440 不会露出明显边界。\nif (isMobile) { try { camera.far = 440; camera.updateProjectionMatrix(); } catch (eFar) {} }")
  // 【fix593】摇杆松手后仍残留方向：identifier 对不上导致 hideJoy 没执行，用剩余手指兜底复位。
  .replace(`addEventListener('touchend', e => {
  for (const t of e.changedTouches) {
    if (t.identifier === joyId) hideJoy();
    else if (t.identifier === lookId) { lookActive = false; lookId = null; }
  }
});
addEventListener('touchcancel', e => {
  for (const t of e.changedTouches) {
    if (t.identifier === joyId) hideJoy();
    else if (t.identifier === lookId) { lookActive = false; lookId = null; }
  }
});`, `addEventListener('touchend', e => {
  for (const t of e.changedTouches) {
    if (t.identifier === joyId) hideJoy();
    else if (t.identifier === lookId) { lookActive = false; lookId = null; }
  }
  // 【fix593】用户："有时候松开轮盘，人物还一直朝那个方向走"。
  // 根因是松手那一下的 identifier 和按下时对不上（宿主/多点触控会改 id），于是 hideJoy 没执行，
  // 残留的方向一直生效。这里用「当前仍按在屏上的手指」做兜底核对，对不上就强制复位。
  const _left = e.touches || [];
  if (joyActive || joyId !== null) {
    let _still = false;
    for (const t of _left) if (t.identifier === joyId) { _still = true; break; }
    if (!_still) hideJoy();
  }
  if (lookActive && lookId !== null) {
    let _stillLook = false;
    for (const t of _left) if (t.identifier === lookId) { _stillLook = true; break; }
    if (!_stillLook) { lookActive = false; lookId = null; }
  }
  if (_left.length === 0) { hideJoy(); lookActive = false; lookId = null; }   // 最后一根手指抬起，彻底复位
});
addEventListener('touchcancel', e => {
  for (const t of e.changedTouches) {
    if (t.identifier === joyId) hideJoy();
    else if (t.identifier === lookId) { lookActive = false; lookId = null; }
  }
  hideJoy(); lookActive = false; lookId = null;   // 【fix593】系统打断（来电/切后台）也必须复位
});`)
  .replace('  scene.fog.far = 360 + d * 180;',
    '  scene.fog.far = isMobile ? Math.min(440, 360 + d * 180) : (360 + d * 180);   // 【fix593】手机端雾不超出远平面，避免裁切露边')
  // 【fix594】飘字动画：原版靠 CSS @keyframes，移植版 DOM 不解析动画 → 数字固定不动、2 秒后消失。
  .replace(`  el.style.fontSize = '24px';   // 稍微小一点
  el.style.left = (50 + (Math.random() * 40 - 20)) + 'vw';   // 拾取显示更分散
  el.style.top = (35 + Math.random() * 10) + 'vh';   // 垂直也分散
  document.body.appendChild(el);
  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 2000);   // 显示时间稍微长一点`, `  el.style.fontSize = '24px';   // 稍微小一点
  el.style.left = (50 + (Math.random() * 40 - 20)) + 'vw';   // 拾取显示更分散
  const _ftTop = 35 + Math.random() * 10;   // 垂直也分散
  el.style.top = _ftTop + 'vh';
  document.body.appendChild(el);
  // 【fix594】原版靠 CSS @keyframes 让数字"往上冒 + 渐隐"，移植版自研 DOM 不解析 CSS 动画，
  // 于是数字一直钉在原地、2 秒后突然消失。改成 JS 逐帧驱动；HUD 本身有按帧节流，
  // 这里只改样式、不额外触发重绘频率。
  const _ftNow = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const _ft0 = _ftNow(), _ftDur = 1500;
  const _ftStep = () => {
    const p = (_ftNow() - _ft0) / _ftDur;
    if (p >= 1) { if (el.parentNode) el.parentNode.removeChild(el); return; }
    el.style.top = (_ftTop - p * 12) + 'vh';                          // 向上飘
    el.style.opacity = String(Math.max(0, 1 - p * p * 1.05));          // 后段加速淡出
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_ftStep);
    else setTimeout(_ftStep, 33);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_ftStep);
  else setTimeout(_ftStep, 33);
  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 2000);`)
  // 【fix595】手机端收窄可见半径与 LOD 切换距离：draw call 主要来自远处的行人与车辆。
  .replace(`const CULL_DISTANCE = isMobile ? 300 : 320;            // 行人/警察可见半径（旧版手机 200；上一版被误改成 450）
const CULL_DISTANCE_CAR = isMobile ? 400 : 550;        // 车辆可见半径`, `const CULL_DISTANCE = isMobile ? 130 : 320;            // 【fix596】手机可见半径：300→180→130，真机 180m 内仍有 58 个行人、700+ draw call
const CULL_DISTANCE_CAR = isMobile ? 170 : 550;        // 【fix596】车辆 400→240→170`)
  .replace(`const LOD_PERSON_DISTANCE = isMobile ? 55 : 80;        // 超过此距离的行人换成"会走路的廉价骨架"（5 个 mesh，见 makeCheapHumanRig）
const LOD_ARM_DISTANCE = isMobile ? 66 : 100;          // 超过此距离连远景骨架的胳膊也省掉（只剩 3 个 mesh）`, `const LOD_PERSON_DISTANCE = isMobile ? 30 : 80;        // 【fix596】更早换廉价骨架
const LOD_ARM_DISTANCE = isMobile ? 40 : 100;          // 【fix596】更早省掉远景胳膊`)
  // 【fix597】性能：把"静态合批"升级成顶点色合批 + 更细分块 + 远景单网格行人 + 远处车辆减件。
  // 真机数据：704 次绘制调用 / 759k 三角形 / 3D 16ms。原来静态合批按"材质颜色"分组，
  // 每栋楼一个独有颜色 → 每栋楼仍各画 2~3 次。改成把颜色烘进顶点色后，一个 200m 格子里
  // 所有不透明静态件融成 1 个网格；视锥剔除粒度也从 300m 降到 200m。
  .replace(`const LOD_ARM_DISTANCE = isMobile ? 40 : 100;          // 【fix596】更早省掉远景胳膊`,
    `const LOD_ARM_DISTANCE = isMobile ? 40 : 100;          // 【fix596】更早省掉远景胳膊
const LOD_FAR_RIG_DISTANCE = isMobile ? 55 : 200;      // 【fix597】超过此距离整人合成 1 个网格（腿不再摆动）`)
  .replace(`  const batches = new Map();
  // 【手机性能】静态合批分块：80m 太细`, `  const batches = new Map();
  // 【fix597】静态合批升级：原来按"材质颜色"分组，而城市里**每栋楼都有自己的颜色**，
  // 于是每栋楼仍然各自 2~3 次绘制（16 个街区格子 × 几十种颜色 = 300+ 次）。
  // 现在把材质颜色烘进顶点色，同一种"渲染方式"（Lambert/Basic、雾、自发光）的静态件
  // 在同一个格子里融成 1 个网格 —— 绘制调用直接跟"颜色种类"脱钩。
  const VC_WHITE = new THREE.Color(0xffffff);
  const staticVcMatCache = new Map();
  const staticVcMaterial = (fog, emissive) => {
    const key = (fog ? 1 : 0) + '|' + (emissive || 0);
    let m = staticVcMatCache.get(key);
    if (!m) {
      const opts = { vertexColors: true, color: 0xffffff, fog: !!fog };
      if (emissive) opts.emissive = emissive;
      m = new THREE.MeshLambertMaterial(opts);
      staticVcMatCache.set(key, m);
    }
    return m;
  };
  // 【手机性能】静态合批分块：80m 太细`)
  .replace(`  const cellSize = 300;   // 手机与桌面统一 300m（见上面的注释）`,
    `  // 【fix597】手机 200m：顶点色合批后每格只剩 2~4 个网格，把格子收细换来更精确的视锥剔除
  // （以前 300m 一格，视锥内一个格子会把背后/侧面的整片建筑也画掉，三角形虚高）。
  const cellSize = isMobile ? 200 : 300;`)
  .replace(`    if (names.some(name => !['position', 'normal', 'uv', 'color'].includes(name))) return;
    const keyMaterial = materialKey(object.material);
    if (!keyMaterial) return;
    const worldPosition = new THREE.Vector3();
    object.getWorldPosition(worldPosition);
    const cell = Math.floor((worldPosition.x + HALF) / cellSize) + ',' + Math.floor((worldPosition.z + HALF) / cellSize);
    const key = cell + '#' + keyMaterial + '#' + names.join(',') + '#' + (object.renderOrder || 0);
    let batch = batches.get(key);
    if (!batch) {
      batch = { material: object.material, meshes: [], names };
      batches.set(key, batch);
    }
    batch.meshes.push(object);
  });`, `    if (names.some(name => !['position', 'normal', 'uv', 'color'].includes(name))) return;
    const worldPosition = new THREE.Vector3();
    object.getWorldPosition(worldPosition);
    const cell = Math.floor((worldPosition.x + HALF) / cellSize) + ',' + Math.floor((worldPosition.z + HALF) / cellSize);
    // 【fix597】能安全烘顶点色的材质：只处理 Lambert（不透明、无贴图、正面、正常混合、写深度）。
    // 刻意不碰 MeshBasicMaterial —— 路灯灯罩/霓虹这类基础材质会在夜里被运行时改颜色，
    // 烘进顶点色后就改不动了；它们数量本来就少，交给下面的按材质合批。
    // 自发光按"自发光颜色"单独分组（夜里亮灯的窗户通常只有几种自发光色，仍能并成少数几个网格）。
    const m = object.material;
    const emi = (m.emissive && m.emissive.getHex()) || 0;
    const vcOk = m.isMeshLambertMaterial &&
      (!geometry.attributes.color || m.vertexColors) &&
      !m.map && !m.alphaMap && !m.normalMap && !m.emissiveMap && !m.lightMap &&
      !m.transparent && m.opacity === 1 && m.blending === THREE.NormalBlending &&
      m.side === THREE.FrontSide && m.depthWrite !== false && !m.alphaTest && !m.flatShading;
    if (vcOk) {
      const key = cell + '#vc#' + (m.fog === false ? 0 : 1) + '#' + emi;
      let batch = batches.get(key);
      if (!batch) {
        batch = { vc: true, material: staticVcMaterial(m.fog !== false, emi), meshes: [], names };
        batches.set(key, batch);
      }
      batch.meshes.push(object);
      return;
    }
    const keyMaterial = materialKey(m);
    if (!keyMaterial) return;
    const key = cell + '#' + keyMaterial + '#' + names.join(',') + '#' + (object.renderOrder || 0);
    let batch = batches.get(key);
    if (!batch) {
      batch = { material: m, meshes: [], names };
      batches.set(key, batch);
    }
    batch.meshes.push(object);
  });`)
  .replace(`    if (batch.meshes.length < 2) continue;
    const geometries = [];
    let totalVertices = 0;
    let valid = true;
    try {
      for (const object of batch.meshes) {
        const geometry = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
        geometry.applyMatrix4(object.matrixWorld);
        for (const name of batch.names) {
          const source = batch.meshes[0].geometry.attributes[name];
          const target = geometry.attributes[name];
          if (!target || !source || target.itemSize !== source.itemSize) valid = false;
        }
        geometries.push(geometry);
        totalVertices += geometry.attributes.position.count;
      }
      if (!valid) {
        for (const geometry of geometries) geometry.dispose();
        continue;
      }
      const merged = new THREE.BufferGeometry();
      for (const name of batch.names) {
        const itemSize = batch.meshes[0].geometry.attributes[name].itemSize;`, `    if (batch.meshes.length < 2) continue;
    const mergeNames = batch.vc ? ['position', 'normal', 'color'] : batch.names;
    const geometries = [];
    let totalVertices = 0;
    let valid = true;
    try {
      for (const object of batch.meshes) {
        const geometry = batch.vc
          ? prepGeoWithColor(object.geometry, object.material.color || VC_WHITE)
          : (object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone());
        geometry.applyMatrix4(object.matrixWorld);
        if (batch.vc) {
          if (!geometry.attributes.color) valid = false;
        } else {
          for (const name of mergeNames) {
            const source = batch.meshes[0].geometry.attributes[name];
            const target = geometry.attributes[name];
            if (!target || !source || target.itemSize !== source.itemSize) valid = false;
          }
        }
        geometries.push(geometry);
        totalVertices += geometry.attributes.position.count;
      }
      if (!valid) {
        for (const geometry of geometries) geometry.dispose();
        continue;
      }
      const merged = new THREE.BufferGeometry();
      for (const name of mergeNames) {
        const itemSize = geometries[0].attributes[name].itemSize;`)
  .replace(`      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      scene.add(mesh);`, `      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.userData.staticBatch = true;   // 【fix597】供 updateDynamicVisibility 做整格距离剔除
      scene.add(mesh);`)
  .replace(`  } else if (kind === 'arm') {`, `  } else if (kind === 'bodyLegs') {
    // 【fix597】55m 外的远景：躯干+头+双腿合成 1 个网格（腿不再摆动）。
    // 那个距离的人在手机上只有十几像素高，看不出迈腿，但每人省 2 次绘制调用。
    const torso = new THREE.CylinderGeometry(0.11, 0.13, 0.46, 6); torso.translate(0, 0.22, 0);
    const head = new THREE.SphereGeometry(0.23, 6, 5); head.translate(0, 0.66, 0);
    const parts = [prepGeo(torso), prepGeo(head)];
    for (const s of [-1, 1]) {
      const leg = new THREE.CylinderGeometry(0.052, 0.05, 0.62, 5);
      leg.translate(s * 0.08, -0.31, 0);
      parts.push(prepGeo(leg));
    }
    g = mergeGeos(parts);
  } else if (kind === 'arm') {`)
  .replace(`  for (const s of [['legL', -1], ['legR', 1]]) {
    const j = new THREE.Group(); j.position.set(s[1] * 0.08, 0, 0); hip.add(j);
    push(j, cheapHumanGeo('leg'), pantM);
    rig.userData[s[0]] = j;
  }
  return rig;`, `  for (const s of [['legL', -1], ['legR', 1]]) {
    const j = new THREE.Group(); j.position.set(s[1] * 0.08, 0, 0); hip.add(j);
    push(j, cheapHumanGeo('leg'), pantM);
    rig.userData[s[0]] = j;
  }
  // 【fix597】远景单网格版本（身体+双腿，腿不摆动），默认隐藏，由 updateDynamicVisibility 切换
  const farMesh = new THREE.Mesh(cheapHumanGeo('bodyLegs'), clothM);
  farMesh.userData.lodShared = true;
  farMesh.visible = false;
  rig.add(farMesh);
  rig.userData.far = farMesh;
  return rig;`)
  .replace(`              if (rig.userData.armL.visible !== showArms) {
                rig.userData.armL.visible = showArms;
                rig.userData.armR.visible = showArms;
              }
            }
          }`, `              if (rig.userData.armL.visible !== showArms) {
                rig.userData.armL.visible = showArms;
                rig.userData.armR.visible = showArms;
              }
            }
            // 【fix597】55m 外整人换成一个网格（身体+双腿），这一步只切换 hip 和 far 的显隐。
            if (rig && rig.userData.far) {
              const useFar = dist > LOD_FAR_RIG_DISTANCE;
              if (rig.userData.far.visible !== useFar) {
                rig.userData.far.visible = useFar;
                if (rig.userData.hip) rig.userData.hip.visible = !useFar;
              }
            }
          }`)
  .replace(`      item.group.visible = dist <= limit;
      if (item.group.visible) {`, `      item.group.visible = dist <= limit;
      if (item.group.visible) {
        // 【fix597】80m 外的车：关掉 4 个轮子和司机。车辆没有 detail/lod 子组（attachLod 对
        // 车辆直接返回），所以这段放在详情/LOD 判断之外。80m 处整车在手机屏上只有 6~7 像素高，
        // 轮子/司机本来就是一两个像素，关掉能省 5 次绘制调用 —— 街上十几辆车就是几十次。
        if (isVehicle) {
          const far = dist > LOD_CAR_DISTANCE;
          if (item.group.userData.farHidden !== far) {
            item.group.userData.farHidden = far;
            const wh = item.group.userData.wheels;
            if (wh) for (let i = 0; i < wh.length; i++) { const w = wh[i]; if (w && w.group) w.group.visible = !far; }
            const drv = item.group.userData.driver;
            if (drv) drv.visible = !far;
          }
        }`)
  .replace(`function updateDynamicVisibility() {
  const px = playerWorldX(), py = playerWorldY(), pz = playerWorldZ();`, `function updateDynamicVisibility() {
  const px = playerWorldX(), py = playerWorldY(), pz = playerWorldZ();
  // 【fix597】静态合批网格按"整格距离"剔除。
  // three.js 只按包围球和视锥求交：200m 一格的合并网格，只要格子擦到视锥边缘就会把
  // 整格的三角形全画出来（相机背后/侧面看不见的部分也在画）。这里再加一道距离闸门，
  // 超过 420m（≈远平面/雾）的格子直接不画，远处城市三角形立刻少一大截。
  if (isMobile) {
    const STATIC_DRAW_DIST = 420;
    const kids = scene.children;
    for (let i = 0; i < kids.length; i++) {
      const o = kids[i];
      if (!o.userData || !o.userData.staticBatch) continue;
      const bs = o.geometry && o.geometry.boundingSphere;
      let d = 0;
      if (bs) d = Math.hypot(bs.center.x - px, bs.center.z - pz) - bs.radius * 0.55;
      o.visible = d <= STATIC_DRAW_DIST;
    }
  }`)
  .replace(`  scene.traverse(object => {
    if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh || !isVisible(object) || !object.geometry || !object.geometry.attributes || !object.geometry.attributes.position || Array.isArray(object.material) || isDynamic(object)) return;
    const geometry = object.geometry;`, `  scene.traverse(object => {
    if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh || !isVisible(object) || !object.geometry || !object.geometry.attributes || !object.geometry.attributes.position || Array.isArray(object.material) || isDynamic(object)) return;
    // 【fix597·关键】已经合批过的网格不能再参与第二次合批！
    // 合批网格的世界坐标是 (0,0,0)（几何体已烘进世界坐标），第二次 batchStaticScene()
    // 会把全图所有已合批网格都算进"第 0 号格子"，再融成一个覆盖整张地图的巨网格 ——
    // 视锥剔除彻底失效，相机背后/侧面的城市三角形也照画。
    if (object.userData && object.userData.staticBatch) return;
    const geometry = object.geometry;`)
  .replace(`  let visRes = 0, visCop = 0;
  for (const r of residents) if (r.group && r.group.visible) visRes++;
  for (const c of cops) if (c.group && c.group.visible) visCop++;`, `  let visRes = 0, visCop = 0;
  for (const r of residents) if (r.group && r.group.visible) visRes++;
  for (const c of cops) if (c.group && c.group.visible) visCop++;
  // 【fix597】绘制调用分类统计（debug=1 时每 500ms 一次）：一眼看出是静态城市场景、
  // 行人、车辆还是其他东西在吃 draw call。
  let nStatic = 0, nPeople = 0, nCar = 0, nOther = 0;
  try {
    const counted = new Set();
    const visMeshes = root => {
      let n = 0;
      root.traverse(o => {
        if (!o.isMesh) return;
        for (let p = o; p; p = p.parent) { if (p.visible === false) return; }
        n++;
      });
      return n;
    };
    for (const r of residents) { if (!r || !r.group) continue; counted.add(r.group); if (r.group.visible) nPeople += visMeshes(r.group); }
    for (const c of cops) { if (!c || !c.group) continue; counted.add(c.group); if (c.group.visible) nPeople += visMeshes(c.group); }
    for (const list of [cars, traffic, policeCars]) for (const v of list) { if (!v || !v.group) continue; counted.add(v.group); if (v.group.visible) nCar += visMeshes(v.group); }
    for (const o of scene.children) {
      if (counted.has(o) || o.visible === false) continue;
      const n = visMeshes(o);
      if (o.userData && o.userData.staticBatch) nStatic += n; else nOther += n;
    }
  } catch (e) {}`)
  .replace(`    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms HUD ' + ms(S.msDraw) + 'ms R/帧 ' + _rPer.toFixed(1) +`, `    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms HUD ' + ms(S.msDraw) + 'ms R/帧 ' + _rPer.toFixed(1) +
    '\\n绘制 静' + nStatic + ' 人' + nPeople + ' 车' + nCar + ' 其他' + nOther +`)
  .replace("material.emissiveMap && material.emissiveMap.uuid, material.emissive && material.emissive.getHex(),\n      material.side, material.transparent", "material.emissiveMap && material.emissiveMap.uuid, material.lightMap && material.lightMap.uuid,\n      material.emissive && material.emissive.getHex(),\n      material.side, material.transparent")
  .replace("安全性：materialKey 里已经包含 material.vertexColors，所以同一批次的几何体要么都有\n    // color、要么都没有，mergeGeos 不会遇到属性不齐的情况。\n    if (names.some(name => !['position', 'normal', 'uv', 'color'].includes(name))) return;", "安全性：materialKey 里已经包含 material.vertexColors，所以同一批次的几何体要么都有\n    // color、要么都没有，mergeGeos 不会遇到属性不齐的情况。\n    // 【fix598】放行 'uv2'：带 lightMap（光照贴图，用第二套 UV）的建筑之前被整类挡在合批外，\n    // 每栋楼各自一次绘制。uv2 会随 mergeNames 一起被合并保留，材质分组也已包含 lightMap uuid，\n    // 所以并批安全。\n    if (names.some(name => !['position', 'normal', 'uv', 'uv2', 'color'].includes(name))) return;")
  .replace("if (o.userData && o.userData.staticBatch) nStatic += n; else nOther += n;\n    }\n  } catch (e) {}\n  const info = renderer.info ? renderer.info.render : null;", "if (o.userData && o.userData.staticBatch) nStatic += n; else nOther += n;\n    }\n    // 【fix598】把「其他」拆成原因，定位下一步该合批谁。debug 专用，每 500ms 跑一次。\n    const cls = { tex: 0, basic: 0, trans: 0, flat: 0, miss: 0, extra: 0, inst: 0, arr: 0 };\n    for (const o of scene.children) {\n      if (counted.has(o) || o.visible === false) continue;\n      if (o.userData && o.userData.staticBatch) continue;\n      o.traverse(mm => {\n        if (!mm.isMesh) return;\n        for (let p = mm; p; p = p.parent) if (p.visible === false) return;\n        if (mm.isInstancedMesh) { cls.inst++; return; }\n        const m = mm.material;\n        if (Array.isArray(m)) { cls.arr++; return; }\n        const g = mm.geometry;\n        if (g && g.attributes) {\n          const nms = Object.keys(g.attributes);\n          if (nms.some(n => !['position', 'normal', 'uv', 'uv2', 'color'].includes(n))) { cls.extra++; return; }\n        }\n        if (m && (m.map || m.emissiveMap || m.alphaMap || m.normalMap || m.lightMap)) { cls.tex++; return; }\n        if (m && m.transparent) { cls.trans++; return; }\n        if (m && m.isMeshBasicMaterial) { cls.basic++; return; }\n        if (m && m.flatShading) { cls.flat++; return; }\n        cls.miss++;   // Lambert 不透明无贴图：本该被顶点色合批，没合上 = 漏网\n      });\n    }\n    window.__cfCls = cls;\n  } catch (e) {}\n  const oCls = window.__cfCls || { tex: 0, basic: 0, trans: 0, flat: 0, miss: 0, extra: 0, inst: 0, arr: 0 };\n  const info = renderer.info ? renderer.info.render : null;")
  .replace("ms HUD ' + ms(S.msDraw) + 'ms R/帧 ' + _rPer.toFixed(1) +", "ms HUD ' + ms(S.msDraw) + 'ms@PR' + (S.hudPr || '?') + ' R/帧 ' + _rPer.toFixed(1) +")
  .replace("其他' + nOther +\n    '\\n可见居民 ' + visRes + '/' + residents.length", "其他' + nOther +\n    '\\n其他 贴' + oCls.tex + ' 基' + oCls.basic + ' 透' + oCls.trans + ' 漏' + oCls.miss + ' 特' + oCls.extra + (oCls.inst ? ' 实' + oCls.inst : '') + (oCls.arr ? ' 组' + oCls.arr : '') +\n    '\\n可见居民 ' + visRes + '/' + residents.length")
  .replace("    if (invDeployOpen || ferrisPanelOpen || devPanelOpen || islandPanelOpen || flightPanelOpen || retPanelOpen || (window.__wikiPanelOpen && window.__wikiPanelOpen())) return;   // 【fix574b】部署面板让位；【fix237】民居百科面板也让位     // 【fix234】返程面板也要让位，否则手机点不动\n  if (typeof achvPanelOpen === 'function' && achvPanelOpen()) return;   // 【fix507】成就面板打开时触摸让位，别把摇杆拉起来\n  // 【2026-10-15】足球开赛面板开着时同样让位：否则点「开赛」「取消」会穿透到游戏里、把摇杆拉起来\n  if (typeof SOC !== 'undefined' && SOC && SOC.panelOn) return;", "    // 【fix599】面板弹出手指被面板接管时，\"按下摇杆那一根手指\"的 touchend 可能收不到 →\n    // joyActive 一直为真、方向停在最后值，松手后人物还朝那个方向走。\n    // 只要面板开着还收到新触摸，就顺手把摇杆状态清零（hideJoy 幂等，不影响面板自身点击）。\n    if (invDeployOpen || ferrisPanelOpen || devPanelOpen || islandPanelOpen || flightPanelOpen || retPanelOpen || (window.__wikiPanelOpen && window.__wikiPanelOpen())) { hideJoy(); return; }   // 【fix574b】部署面板让位；【fix237】民居百科面板也让位     // 【fix234】返程面板也要让位，否则手机点不动\n  if (typeof achvPanelOpen === 'function' && achvPanelOpen()) { hideJoy(); return; }   // 【fix507】成就面板打开时触摸让位，别把摇杆拉起来\n  // 【2026-10-15】足球开赛面板开着时同样让位：否则点「开赛」「取消」会穿透到游戏里、把摇杆拉起来\n  if (typeof SOC !== 'undefined' && SOC && SOC.panelOn) { hideJoy(); return; }")
  .replace("      panel.innerHTML = '<div style=\"width:min(92vw,470px);box-sizing:border-box;max-height:90vh;overflow:auto;background:linear-gradient(180deg,#f7f1e0,#efe6d2);border:1px solid #b79b6a;border-radius:14px;padding:12px 14px;box-shadow:0 10px 40px rgba(0,0,0,.6);color:#2b2218\">' +\n        '<img id=\"wikiImg\" referrerpolicy=\"no-referrer\" style=\"display:none;width:100%;height:78px;object-fit:cover;border-radius:8px;margin-bottom:6px;background:#e4d9c0\">' +\n        '<div id=\"wikiTitle\" style=\"font-size:18px;font-weight:700;color:#5a3a1a;margin-bottom:2px\"></div>' +\n        '<div id=\"wikiTag\" style=\"font-size:12px;color:#8a6b42;margin-bottom:6px\"></div>' +\n        '<div id=\"wikiText\" style=\"font-size:13px;line-height:1.62\"></div>' +\n        '<div id=\"wikiClose\" style=\"margin-top:10px;text-align:center;padding:9px;border-radius:9px;background:#5a3a1a;color:#f7f1e0;font-size:14px;font-weight:700\">关闭</div></div>';", "      // 【fix599】科普卡片三个问题一起修：\n      //  ① 原来用渐变 + 内层没有实底色，真机上整张卡是\"看得见游戏、看不清字\" → 改纯色 #f7f1e0；\n      //  ② 原来 max-height:90vh + overflow:auto 在没有真实滚动条的移植层里既滚不动、又被裁掉 → \n      //     改成\"卡头固定 + 正文固定高度 38vh 独立滚动 + 底部固定关闭键\"，正文可上下拖动；\n      //  ③ 打开时立刻收回摇杆（见下面 show 末尾），防止\"拖摇杆时弹卡 → 松手后人物继续走\"。\n      panel.innerHTML = '<div id=\"wikiCard\" style=\"width:min(92vw,470px);box-sizing:border-box;background:#f7f1e0;border:1px solid #b79b6a;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.6);color:#2b2218;overflow:hidden\">' +\n        '<div style=\"padding:12px 14px 0 14px;box-sizing:border-box\">' +\n        '<img id=\"wikiImg\" referrerpolicy=\"no-referrer\" style=\"display:none;width:100%;height:78px;object-fit:cover;border-radius:8px;margin-bottom:6px;background:#e4d9c0\">' +\n        '<div id=\"wikiTitle\" style=\"font-size:18px;font-weight:700;color:#5a3a1a;margin-bottom:2px\"></div>' +\n        '<div id=\"wikiTag\" style=\"font-size:12px;color:#8a6b42;margin-bottom:4px\"></div></div>' +\n        '<div id=\"wikiText\" style=\"height:38vh;overflow-y:auto;padding:0 14px;box-sizing:border-box;font-size:13.5px;line-height:1.72\"></div>' +\n        '<div id=\"wikiScrollTip\" style=\"text-align:center;font-size:11px;color:#8a6b42;padding:2px 0 0 0\">上下滑动正文查看全部</div>' +\n        '<div id=\"wikiClose\" style=\"margin:8px 14px 12px;text-align:center;padding:10px;border-radius:9px;background:#5a3a1a;color:#f7f1e0;font-size:15px;font-weight:700\">关闭</div></div>';")
  .replace("      window.__bindTap(panel.querySelector('#wikiClose'), function () { panel.style.display = 'none'; open = false; window.__wikiCd = performance.now() + 4000; });", "      window.__bindTap(panel.querySelector('#wikiClose'), function () { panel.style.display = 'none'; open = false; window.__wikiCd = performance.now() + 4000; try { if (typeof hideJoy === 'function') hideJoy(); } catch (eJ) {} });")
  .replace("    panel.style.display = 'flex';\n    open = true;\n    if (btn) btn.style.display = 'none';", "    try { if (typeof hideJoy === 'function') hideJoy(); } catch (eJ) {}   // 【fix599】卡片弹出先停摇杆\n    panel.style.display = 'flex';\n    open = true;\n    if (btn) btn.style.display = 'none';")
  .replace("border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.6);color:#2b2218;overflow:hidden\">' +", "border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.6);color:#2b2218\">' +")
  .replace("style=\"display:none;width:100%;height:78px;object-fit:cover;border-radius:8px;margin-bottom:6px;background:#e4d9c0\"", "style=\"display:none;width:100%;height:78px;object-fit:cover;margin-bottom:6px;background:#e4d9c0\"")
  .replace("function updateDynamicVisibility() {", "// 【fix601】未合批静态小物件（古建构件/灯笼/摊位/围栏…）的距离剔除表。\n// 只做\"远处隐藏\"，近处只恢复被我们隐藏过的（mine），不干扰游戏自身的显隐逻辑。\nvar _propCullList = null, _propCullX = 1e9, _propCullZ = 1e9;\nfunction rebuildPropCull() {\n  const dynRoots = [\n    person, ropeLine, ropeCyl, garageDoor && garageDoor.mesh,\n    ...cars.map(v => v && v.group), ...traffic.map(v => v && v.group), ...policeCars.map(v => v && v.group),\n    ...cops.map(v => v && v.group), ...residents.map(v => v && v.group), ...trashCans.map(v => v && v.group),\n    ...gasBarrels.map(v => v && v.group), ...effects.map(v => v && (v.group || v.mesh || v)),\n    ...smokes.map(v => v && (v.group || v.mesh || v)), ...wrecks.map(v => v && (v.group || v.mesh || v)),\n    ...tracers.map(v => v && (v.group || v.mesh || v)), ...drops.map(v => v && (v.group || v.mesh || v)),\n    ...flying.map(v => v && (v.group || v.mesh || v)), ...ragdolls.map(v => v && (v.group || v.mesh || v)),\n    ...dynamicExtras\n  ].filter(v => v && v.isObject3D);\n  const dyn = new Set(dynRoots);\n  if (typeof runtimeDynamic !== 'undefined') for (const o of runtimeDynamic) if (o && o.isObject3D) dyn.add(o);\n  const isDyn = node => { for (let n = node; n; n = n.parent) if (dyn.has(n)) return true; return false; };\n  const list = [];\n  try { scene.updateMatrixWorld(true); } catch (eM) {}\n  const wp = new THREE.Vector3();\n  scene.traverse(o => {\n    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) return;\n    if (o.userData && o.userData.staticBatch) return;\n    const m = o.material;\n    if (!m || Array.isArray(m) || m.transparent) return;\n    if (isDyn(o)) return;\n    if (!o.geometry) return;\n    if (!o.geometry.boundingSphere) { try { o.geometry.computeBoundingSphere(); } catch (eB) { return; } }\n    const bs = o.geometry.boundingSphere;\n    if (!bs) return;\n    try { o.getWorldPosition(wp); } catch (eW) { return; }\n    list.push({ o: o, x: wp.x, z: wp.z, r: bs.radius || 0, mine: false });\n  });\n  _propCullList = list;\n}\nfunction updatePropCull(px, pz) {\n  if (!_propCullList || Math.hypot(px - _propCullX, pz - _propCullZ) > 120) {\n    _propCullX = px; _propCullZ = pz;\n    rebuildPropCull();\n  }\n  const L = _propCullList, D = 170;\n  for (let i = 0; i < L.length; i++) {\n    const it = L[i];\n    const d = Math.hypot(it.x - px, it.z - pz) - it.r;\n    if (d > D) { if (it.o.visible) { it.o.visible = false; it.mine = true; } }\n    else if (it.mine) { it.o.visible = true; it.mine = false; }\n  }\n}\nfunction updateDynamicVisibility() {")
  .replace("      o.visible = d <= STATIC_DRAW_DIST;\n    }\n  }\n  const update = (list, isVehicle) => {", "      o.visible = d <= STATIC_DRAW_DIST;\n    }\n    // 【fix601】再给\"未合批的小物件\"加一道距离闸门（古城里 1300+ 个独立网格是 3D 25ms 的主因）\n    try { updatePropCull(px, pz); } catch (eP) {}\n  }\n  const update = (list, isVehicle) => {")
  .replace("    try { o.getWorldPosition(wp); } catch (eW) { return; }\n    list.push({ o: o, x: wp.x, z: wp.z, r: bs.radius || 0, mine: false });", "    try { o.getWorldPosition(wp); } catch (eW) { return; }\n    // 安全阀：高处物件（天空/日/月/星）和大件（半径>80m）不剔除，只在 y 接近地面时参与\n    if ((bs.radius || 0) > 80) return;\n    if (wp.y - _propPy > 60) return;\n    list.push({ o: o, x: wp.x, z: wp.z, r: bs.radius || 0, mine: false });")
  .replace("  const list = [];\n  try { scene.updateMatrixWorld(true); } catch (eM) {}", "  const list = [];\n  const _propPy = (typeof playerWorldY === 'function') ? playerWorldY() : 0;\n  try { scene.updateMatrixWorld(true); } catch (eM) {}")
  .replace("function updatePropCull(px, pz) {\n  if (!_propCullList || Math.hypot(px - _propCullX, pz - _propCullZ) > 120) {\n    _propCullX = px; _propCullZ = pz;\n    rebuildPropCull();\n  }\n  const L = _propCullList, D = 170;", "function updatePropCull(px, pz) {\n  // 【fix602】只建一次表。原来\"每移动 120m 重建一次\"在钩爪/飞行时几乎每 1~2 秒触发一次，\n  // 每次都要 scene.updateMatrixWorld(true) + 全场景取世界坐标 → 反而把飞行帧率打到 5~6fps。\n  // 静态物件不会移动，建一次就够；万一抛错也置成空表，绝不再每帧重试。\n  if (!_propCullList) {\n    _propCullList = [];\n    try { rebuildPropCull(); } catch (eR) { _propCullList = []; }\n  }\n  const L = _propCullList, D = 170;")
  .replace("    const STATIC_DRAW_DIST = 420;", "    // 【fix603】静态合批 420→300（手机）：夜景雾远端约 360m，远楼本来就被雾吃掉，\n    // 但 420m 让每帧多画几十万三角形（实测 624k tris / 3D 22ms）。桌面端保持 420。\n    const STATIC_DRAW_DIST = isMobile ? 300 : 420;")
  .replace("const TRACER_CAP = isMobile ? 60 : 100;           // 【fix581】轨迹变长后略提上限，仍远低于粒子上限", "// 【fix607·性能】手机端 60→24：每条 stream 弹道是 head+halo+beam+3~5 颗光珠（约 5~8 次 draw call），\n// 真机枪战时同屏 20+ 条 = 一两百次 draw call，3D 耗时被顶上 21ms（用户实测战斗 16fps）。\n// 上限收到 24 条后最坏情况也只有原来 1/3 的调用量，密集弹幕视觉差异很小（本来就是 0.3s 就消失的曳光）。\nconst TRACER_CAP = isMobile ? 24 : 100;           // 【fix581】轨迹变长后略提上限，仍远低于粒子上限")
  .replace("  const N = 5;   // 从 7 减到 5，密集枪战时 mesh 数更少，火线视觉差异很小", "  // 【fix607·性能】手机端光珠 5→3：每颗光珠是一次独立 draw call，火线视觉几乎无差别。\n  const N = isMobile ? 3 : 5;   // 从 7 减到 5，密集枪战时 mesh 数更少，火线视觉差异很小")
  .replace("  const cap = isMobile ? 22 : 30;   // 【fix418】齐发四发需要十几个火球，原来 5 个上限把前面的顶掉了", "  // 【fix607·性能】手机端火球 22→12：加色半透明大球是纯填充率开销，叠多了直接压垮 GPU。\n  const cap = isMobile ? 12 : 30;   // 【fix418】齐发四发需要十几个火球，原来 5 个上限把前面的顶掉了")
  .replace("  const cap = isMobile ? 14 : 18;   // 【fix418】冲击波上限同步放大", "  // 【fix607·性能】手机端冲击波环 14→8：大面积双面加色贴地圆环，填充率同样很贵。\n  const cap = isMobile ? 8 : 18;   // 【fix418】冲击波上限同步放大")
  .replace("  const N = 7, cone = 1.15;               // 张角（米/米距离）", "  // 【fix607·性能】手机端霰弹曳光 7→4：每颗弹丸 3 次 draw call，一次扣扳机就是 21 次调用。\n  const N = isMobile ? 4 : 7, cone = 1.15;               // 张角（米/米距离）")
  .replace("function floatText(t, color) {\n  const el = document.createElement('div');\n  el.className = 'float-text';\n  el.textContent = t;\n  el.style.color = color || '#fff';\n  el.style.fontSize = '24px';   // 稍微小一点\n  el.style.left = (50 + (Math.random() * 40 - 20)) + 'vw';   // 拾取显示更分散\n  const _ftTop = 35 + Math.random() * 10;   // 垂直也分散\n  el.style.top = _ftTop + 'vh';\n  document.body.appendChild(el);\n  // 【fix594】原版靠 CSS @keyframes 让数字\"往上冒 + 渐隐\"，移植版自研 DOM 不解析 CSS 动画，\n  // 于是数字一直钉在原地、2 秒后突然消失。改成 JS 逐帧驱动；HUD 本身有按帧节流，\n  // 这里只改样式、不额外触发重绘频率。\n  const _ftNow = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();\n  const _ft0 = _ftNow(), _ftDur = 1500;\n  const _ftStep = () => {\n    const p = (_ftNow() - _ft0) / _ftDur;\n    if (p >= 1) { if (el.parentNode) el.parentNode.removeChild(el); return; }\n    el.style.top = (_ftTop - p * 12) + 'vh';                          // 向上飘\n    el.style.opacity = String(Math.max(0, 1 - p * p * 1.05));          // 后段加速淡出\n    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_ftStep);\n    else setTimeout(_ftStep, 33);\n  };\n  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_ftStep);\n  else setTimeout(_ftStep, 33);\n  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 2000);\n}", "// 【fix607·性能】手机端飘字登记表 + 节流：\n// 旧实现只要屏上有飘字，就每帧改 style.top/opacity → VERSION++ → 整张 HUD 每帧标脏，\n// 战斗时\"击杀 +1 / +星 / 拾取\"飘字不断，HUD 就被逼着按最快节奏重绘（10ms 级尖峰），\n// 帧节奏被打成\"一顿一顿\"。现在手机上改成 10Hz 步进（肉眼几乎无差别），并限制同屏 6 条。\nvar _floatTextEls = [];\nfunction _floatTextKill(el) {\n  if (!el) return;\n  if (el.parentNode) el.parentNode.removeChild(el);\n  const i = _floatTextEls.indexOf(el);\n  if (i >= 0) _floatTextEls.splice(i, 1);\n}\nfunction floatText(t, color) {\n  const el = document.createElement('div');\n  el.className = 'float-text';\n  el.textContent = t;\n  el.style.color = color || '#fff';\n  el.style.fontSize = '24px';   // 稍微小一点\n  el.style.left = (50 + (Math.random() * 40 - 20)) + 'vw';   // 拾取显示更分散\n  const _ftTop = 35 + Math.random() * 10;   // 垂直也分散\n  el.style.top = _ftTop + 'vh';\n  document.body.appendChild(el);\n  _floatTextEls.push(el);\n  if (isMobile && _floatTextEls.length > 6) _floatTextKill(_floatTextEls[0]);\n  // 【fix594】原版靠 CSS @keyframes 让数字\"往上冒 + 渐隐\"，移植版自研 DOM 不解析 CSS 动画，\n  // 于是数字一直钉在原地、2 秒后突然消失。改成 JS 驱动。\n  const _ftNow = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();\n  const _ft0 = _ftNow(), _ftDur = 1500;\n  const _ftStep = () => {\n    const p = (_ftNow() - _ft0) / _ftDur;\n    if (p >= 1) { _floatTextKill(el); return; }\n    el.style.top = (_ftTop - p * 12) + 'vh';                          // 向上飘\n    el.style.opacity = String(Math.max(0, 1 - p * p * 1.05));          // 后段加速淡出\n    if (isMobile) setTimeout(_ftStep, 100);                            // 手机：10Hz 足够\n    else if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_ftStep);\n    else setTimeout(_ftStep, 33);\n  };\n  if (isMobile) setTimeout(_ftStep, 60);\n  else if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_ftStep);\n  else setTimeout(_ftStep, 33);\n  setTimeout(() => _floatTextKill(el), 2000);\n}")
  .replace("  _dbgHud.textContent =\n    'FPS ' + _dbgFps +", "  _dbgHud.textContent =\n    'FPS ' + _dbgFps + ' v1.0.28' +")
  .replace("  _dbgHud.textContent =\n    'FPS ' + _dbgFps + ' v1.0.28' +", "  _dbgHud.textContent =\n    'FPS ' + _dbgFps + ' v1.0.30' +")
  .replace("    'FPS ' + _dbgFps + ' v1.0.30' +", "    'FPS ' + _dbgFps + ' v1.0.31' +")
  .replace("      '<span class=\"shop-item-icon\">' + shopIconHtml(item) + '</span>' +\n      '<div class=\"shop-item-info\"><div class=\"shop-item-name\">' + item.name + '</div>' +", "      // 【fix612】图标占位加宽、文字整体右移并下移一点，解决\"图标和字混在一起\"\n      '<span class=\"shop-item-icon\" style=\"flex:0 0 40px;width:40px;margin-right:10px;align-self:center\">' + shopIconHtml(item) + '</span>' +\n      '<div class=\"shop-item-info\" style=\"padding-top:4px;padding-left:2px\"><div class=\"shop-item-name\">' + item.name + '</div>' +")
  .replace("  const _ft0 = _ftNow(), _ftDur = 1500;", "  const _ft0 = _ftNow(), _ftDur = 1200;")
  .replace("    el.style.top = (_ftTop - p * 12) + 'vh';                          // 向上飘", "    el.style.top = (_ftTop - p * 20) + 'vh';                          // 向上飘（【fix612】加速：12→20vh）")
  .replace("    if (isMobile) setTimeout(_ftStep, 100);                            // 手机：10Hz 足够", "    if (isMobile) setTimeout(_ftStep, 80);                             // 手机：12.5Hz，比 10Hz 更跟手")
  .replace("    'FPS ' + _dbgFps + ' v1.0.31' +", "    'FPS ' + _dbgFps + ' v1.0.32' +")
  .replace("  const _ft0 = _ftNow(), _ftDur = 1200;", "  const _ft0 = _ftNow(), _ftDur = 1500;")
  .replace("    el.style.top = (_ftTop - p * 20) + 'vh';                          // 向上飘（【fix612】加速：12→20vh）", "    el.style.top = (_ftTop - p * 12) + 'vh';                          // 向上飘")
  .replace("    if (isMobile) setTimeout(_ftStep, 80);                             // 手机：12.5Hz，比 10Hz 更跟手", "    if (isMobile) setTimeout(_ftStep, 100);                            // 手机：10Hz 足够")
  .replace("    'FPS ' + _dbgFps + ' v1.0.32' +", "    'FPS ' + _dbgFps + ' v1.0.33' +")
  .replace("    'FPS ' + _dbgFps + ' v1.0.33' +", "    'FPS ' + _dbgFps + ' v1.0.34' +")
  .replace("    const STATIC_DRAW_DIST = isMobile ? 300 : 420;", "    // 【fix616】上游持续加内容后手机上 3D 调用又回到 1400+ / 漏 680+，帧率掉到 16。\n    // 静态合批距离 300→240：白天远楼在雾里也看不清，砍掉比留着的收益大。\n    const STATIC_DRAW_DIST = isMobile ? 240 : 420;")
  .replace("  const L = _propCullList, D = 170;", "  // 【fix616】未合批小物件剔除距离 170→140：这类独立网格是 draw call 大头。\n  const L = _propCullList, D = 140;")
  .replace("    'FPS ' + _dbgFps + ' v1.0.34' +", "    'FPS ' + _dbgFps + ' v1.0.35' +")
  .replace("    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms HUD ' + ms(S.msDraw) + 'ms@PR' + (S.hudPr || '?') + ' R/帧 ' + _rPer.toFixed(1) +", "    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms' +\n    '\\nHUD ' + ms(S.msDraw) + 'ms @PR' + (S.hudPr || '?') + ' 帧/次 ' + _rPer.toFixed(1) +")
  .replace("    'FPS ' + _dbgFps + ' v1.0.35' +", "    'FPS ' + _dbgFps + ' v1.0.36' +")
  // ===== 【fix622】v1.0.37：调试 HUD 每帧标脏 / 场景灯光上限 / GPU 耗时采样 =====
  .replace(`  updateAutoQuality();   // 自适应分辨率：连续掉帧就把像素比压下去（见函数注释）
  renderer.render(scene, camera);
  updateDebugHud();`, `  updateAutoQuality();   // 自适应分辨率：连续掉帧就把像素比压下去（见函数注释）
  // 【fix622】首帧前把场景灯光裁到上限（见 capSceneLights 注释）
  if (!_lightsCapped) { _lightsCapped = true; try { capSceneLights(); } catch (eL) {} }
  // 【fix622】debug=1 时每 3 秒用 gl.finish() 采一次 GPU 真实耗时：
  // 3D 那行只是 CPU 提交耗时，只有 finish 才能看出"到底是不是 GPU 画不完"。
  const _gpuNow = performance.now();
  if ((_dbgQueryOn() || PROGRESS.showPerf) && _gpuNow - _gpuSampleAt > 3000) {
    _gpuSampleAt = _gpuNow;
    const _gt0 = performance.now();
    renderer.render(scene, camera);
    try { const _gl = renderer.getContext(); if (_gl && _gl.finish) _gl.finish(); } catch (eG) {}
    const _S = window.__cfStats || (window.__cfStats = {});
    _S.gpu = performance.now() - _gt0;
  } else {
    renderer.render(scene, camera);
  }
  updateDebugHud();`)
  .replace(`let _dbgHud = null, _dbgLast = 0, _dbgFrames = 0, _dbgFps = 0, _dbgRPrev = 0;`,
    `let _dbgHud = null, _dbgLast = 0, _dbgFrames = 0, _dbgFps = 0, _dbgRPrev = 0, _dbgShown = false;`)
  .replace(`// ===== 调试 HUD（URL 加 ?debug=1 才显示，用于定位卡顿：FPS/渲染调用/三角形/可见人数）=====`, `// ===== 【fix622】场景灯光上限：低端机 GPU 填充率的第一杀手 =====
// three.js 的 Lambert 片元着色器会给场景里**每一盏** PointLight/SpotLight 各跑一轮光照计算，
// 强度是 0 也照样跑。项目里主城路灯 + 古建城/商铺/庙宇的火盆和装饰灯是两位数，
// 每个像素就要做几十轮光照 → 真机表现为"CPU 只用了 44ms，但一帧 100ms"（GPU 画不完在等）。
// 这里在首帧前永久裁到 8 盏（手机端）：按强度降序、同强度保留先创建的，
// 即主城常驻灯优先，后加进来的装饰灯被裁掉。只执行一次，避免运行中灯数变化引发着色器不断重编译。
// 桌面端不处理（性能足够，保留全部夜景灯）。
let _lightsCapped = false, _gpuSampleAt = 0;
function capSceneLights() {
  if (!isMobile) return;
  const MAX_LIGHTS = 8;
  const pts = [];
  scene.traverse(o => { if (o.isPointLight || o.isSpotLight) pts.push(o); });
  const S = window.__cfStats || (window.__cfStats = {});
  S.lightsOrig = pts.length;
  S.lights = pts.length;
  if (pts.length <= MAX_LIGHTS) return;
  pts.sort((a, b) => (b.intensity || 0) - (a.intensity || 0));
  for (const L of pts.slice(MAX_LIGHTS)) {
    try { if (L.parent) L.parent.remove(L); if (L.dispose) L.dispose(); } catch (eL) {}
  }
  S.lights = MAX_LIGHTS;
}
// ===== 调试 HUD（URL 加 ?debug=1 才显示，用于定位卡顿：FPS/渲染调用/三角形/可见人数）=====`)
  .replace(`  if (!debugHudEnabled()) { if (_dbgHud) _dbgHud.style.display = 'none'; return; }`,
    `  if (!debugHudEnabled()) { if (_dbgHud && _dbgShown) { _dbgHud.style.display = 'none'; _dbgShown = false; } return; }`)
  .replace(`  _dbgHud.style.display = 'block';
  _dbgFrames++;`, `  // 【fix622】只在显示状态变化时写 style：shim 里每次写 style 都会 VERSION++ →
  // 原来每帧一行 style.display='block' 就等于每帧把 HUD 标脏，白白多出一次 39ms 的重绘。
  if (!_dbgShown) { _dbgHud.style.display = 'block'; _dbgShown = true; }
  _dbgFrames++;`)
  .replace(`    window.__cfCls = cls;
  } catch (e) {}`, `    window.__cfCls = cls;
    // 【fix622】场景里的点光/聚光数量：每盏灯在片元着色器里都是一轮光照，是 GPU 填充率大户
    let nL = 0;
    scene.traverse(o => { if (o.isPointLight || o.isSpotLight) nL++; });
    window.__cfLightN = nL;
  } catch (e) {}`)
  .replace(`    'FPS ' + _dbgFps + ' v1.0.36' +
    '\\n3D调用 ' + (S.calls || 0) + ' 三角 ' + Math.round((S.tris || 0) / 1000) + 'k' +
    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms' +
    '\\nHUD ' + ms(S.msDraw) + 'ms @PR' + (S.hudPr || '?') + ' 帧/次 ' + _rPer.toFixed(1) +`, `    'FPS ' + _dbgFps + ' v1.0.37' +
    '\\n3D调用 ' + (S.calls || 0) + ' 三角 ' + Math.round((S.tris || 0) / 1000) + 'k' +
    '\\n3D ' + ms(S.ms3d) + 'ms 逻辑 ' + ms(S.msUpdate) + 'ms' +
    '\\nGPU ' + (S.gpu ? ms(S.gpu) : '?') + 'ms 灯光 ' + (window.__cfLightN || S.lights || 0) + (S.lightsOrig && S.lightsOrig > S.lights ? '(原' + S.lightsOrig + ')' : '') +
    '\\nHUD ' + ms(S.msDraw) + 'ms @PR' + (S.hudPr || '?') + ' 次/s ' + (S.hudRate || 0).toFixed(1) + ' R' + _rPer.toFixed(1) +
    '\\n画质 ' + (PROGRESS.gfx || 'auto') + ' eco' + (_cpuEco | 0) + ' PR' + renderer.getPixelRatio() +`)
  // ===== 【fix623】v1.0.38：运行时车辆零件合并（3D 调用 1317 次里车辆占 566）=====
  .replace(`  // 【fix622】首帧前把场景灯光裁到上限（见 capSceneLights 注释）
  if (!_lightsCapped) { _lightsCapped = true; try { capSceneLights(); } catch (eL) {} }`, `  // 【fix622】首帧前把场景灯光裁到上限（见 capSceneLights 注释）
  if (!_lightsCapped) {
    _lightsCapped = true;
    try { capSceneLights(); } catch (eL) {}
    // 【fix623】车辆零件合并：真机 1317 次 draw call 里 566 次来自车辆（上游新加的
    // 警用/军用载具没走 makeCar 的顶点色合并），每次调用的固定开销约 36µs → 光车辆就 20ms。
    try { mergeLateVehicleParts(); } catch (eM) {}
    _mergeAt = performance.now() + 10000;
  } else if (_mergeAt && performance.now() > _mergeAt) {
    // 之后每 4 秒补扫一次：警察增援/新刷车流是运行时创建的，创建时还没合并过
    _mergeAt = performance.now() + 4000;
    try { mergeLateVehicleParts(); } catch (eM) {}
    // 【fix632】战斗中新加的探照灯/警灯会突破 8 盏上限（真机战斗时又从 8 涨到 15）
    try { capSceneLights(); } catch (eL2) {}
  }`)
  // ===== 【fix632】v1.0.44：无人机打不中（null.isHelicopter 崩溃）=====
  .replace(`!cars.some(v => v.isHelicopter && !v.exploded)`, `!cars.some(v => v && v.isHelicopter && !v.exploded)`)
  .replace(`if (!cars.some(v => v.isHelicopter && !v.exploded) && window.spawnMilitaryHeli) window.spawnMilitaryHeli();`, `if (!cars.some(v => v && v.isHelicopter && !v.exploded) && window.spawnMilitaryHeli) window.spawnMilitaryHeli();`)
  .replace(`    if (!c.isHelicopter || c === currentCar || c.exploded) continue;`, `    if (!c || !c.isHelicopter || c === currentCar || c.exploded) continue;`)
  .replace(`  S.lights = MAX_LIGHTS;
}`, `  S.lights = MAX_LIGHTS;
}
// ===== 【fix623】运行时车辆零件合并（只合并"不会动"的零件）=====
// 背景：真机 3D 调用 1317 次 / 3D 48ms，其中 车 566 个网格（8 辆车 ≈ 70 个/辆）。
// 主城 makeCar 出来的车已经用 mergeVehicleByVertexColor 合过了，但这批上游新加的
// 警用/军用/城管载具是另一条创建路径，零件全散着 —— 每辆车几十次绘制调用。
// 这里复用同一套合并函数（同样的安全规则：车轮/车门/司机/警灯/带贴图的贴花/keepAnimated 全部保留），
// 把剩下的不透明零件按"顶点色材质"融成 1~2 个网格。每辆车只处理一次（_vcDone 标记）。
let _mergeAt = 0;
function mergeLateVehicleParts() {
  if (!isMobile) return;
  const S = window.__cfStats || (window.__cfStats = {});
  let made = 0, touched = 0;
  const one = v => {
    const g = v && v.group;
    if (!g || !g.isObject3D) return;
    if (g.userData && g.userData._vcDone) return;
    g.userData._vcDone = true;
    const ud = g.userData || {};
    const keep = [];
    const push = o => { if (o && o.isObject3D) keep.push(o); };
    if (ud.wheels) for (const w of ud.wheels) push(w && w.group ? w.group : w);
    push(ud.doorL); push(ud.doorR); push(ud.driver);
    push(ud.lightbar); push(ud.lightbarR); push(ud.lightbarB);
    push(ud.lightbarFlareR); push(ud.lightbarFlareB);
    push(ud.detail); push(ud.lod);
    try {
      g.traverse(o => {
        if (!o.isMesh) return;
        if (o.userData && (o.userData.keepAnimated || o.userData.copDecal)) keep.push(o);
        if (o.material && !Array.isArray(o.material) && o.material.map) keep.push(o);
      });
      const n = mergeVehicleByVertexColor(g, keep);
      if (n > 0) { made += n; touched++; }
    } catch (e) {}
  };
  for (const list of [cars, traffic, policeCars]) {
    if (!list) continue;
    for (let i = 0; i < list.length; i++) one(list[i]);
  }
  S.vcMerged = (S.vcMerged || 0) + made;
  S.vcCars = (S.vcCars || 0) + touched;
}`)
  .replace(`    'FPS ' + _dbgFps + ' v1.0.37' +`, `    'FPS ' + _dbgFps + ' v1.0.44' +`)
  .replace(`    '\\n绘制 静' + nStatic + ' 人' + nPeople + ' 车' + nCar + ' 其他' + nOther +`, `    '\\n绘制 静' + nStatic + ' 人' + nPeople + ' 车' + nCar + ' 其他' + nOther + ' 合' + (S.vcMerged || 0) +`)
  // ===== 【fix624】恢复「debug=1」启动参数入口（上游改成只认设置开关，测试二维码进不去面板）=====
  .replace(`function updateDebugHud() {
  if (!PROGRESS.showPerf && !/[?&]debug(=|&|\$)/.test(location.search)) { if (_dbgHud) _dbgHud.style.display = 'none'; return; }`, `// 【fix624】上游把「debug=1」的启动参数入口删了，只剩设置开关；测试仍需用 API 参数开面板，
// 这里补一个缓存判断（小游戏没有地址栏，只能问启动参数），不重复调原生层。
let _dbgQOn = null;
function _dbgQueryOn() {
  if (_dbgQOn !== null) return _dbgQOn;
  _dbgQOn = false;
  try {
    const q = (typeof tt !== 'undefined' && tt.getLaunchOptionsSync && tt.getLaunchOptionsSync().query) || {};
    if (q && (q.debug === '1' || q.debug === 1 || q.debug === true)) _dbgQOn = true;
  } catch (e) {}
  return _dbgQOn;
}
function updateDebugHud() {
  if (!PROGRESS.showPerf && !_dbgQueryOn() && !/[?&]debug(=|&|\$)/.test(location.search || '')) { if (_dbgHud && _dbgShown) { _dbgHud.style.display = 'none'; _dbgShown = false; } return; }`)
  // ===== 【fix627】补齐 1.0.38 漏掉的灯光上限 + 车辆合并定义（上游改锚点导致整段没插进去 → 黑屏）=====
  .replace(`// ===== 调试 HUD（URL 加 ?debug=1，或设置里打开「显示性能数据」才显示：FPS/渲染调用/三角形/可见人数）=====`, `// ===== 【fix627】场景灯光上限 + 车辆零件合并（1.0.38 因上游改了下方注释锚点，这段被整段漏掉，
// 导致 frameLoop 里引用未声明的 _lightsCapped → 首帧 ReferenceError → 黑屏。这里补齐并稳定锚点）=====
// 灯光：three.js 的 Lambert 片元着色器会给场景里每一盏 PointLight/SpotLight 各跑一轮光照计算，
// 强度是 0 也照样跑；项目里路灯/商铺/庙宇装饰灯是两位数，每个像素几十轮光照 → GPU 填充率被吃干。
// 首帧前永久裁到 8 盏（手机端，强度降序、同强度保留先创建的），只执行一次，避免着色器反复重编译。
let _lightsCapped = false, _gpuSampleAt = 0;
function capSceneLights() {
  if (!isMobile) return;
  const MAX_LIGHTS = 8;
  const pts = [];
  scene.traverse(o => { if (o.isPointLight || o.isSpotLight) pts.push(o); });
  const S = window.__cfStats || (window.__cfStats = {});
  S.lightsOrig = pts.length;
  S.lights = pts.length;
  if (pts.length <= MAX_LIGHTS) return;
  pts.sort((a, b) => (b.intensity || 0) - (a.intensity || 0));
  for (const L of pts.slice(MAX_LIGHTS)) {
    try { if (L.parent) L.parent.remove(L); if (L.dispose) L.dispose(); } catch (eL) {}
  }
  S.lights = MAX_LIGHTS;
}
// 车辆合并：真机 1317 次 draw call 里 566 次来自车辆（8 辆 ≈ 70 网格/辆，上游新加的警用/军用载具
// 没走 makeCar 的顶点色合并），每次调用约 36µs → 光车辆就 20ms。复用同一套合并函数，
// 车轮/车门/司机/警灯/带贴图的贴花/keepAnimated 全部保留，其余不透明零件融成 1~2 个网格。
let _mergeAt = 0;
function mergeLateVehicleParts() {
  if (!isMobile) return;
  const S = window.__cfStats || (window.__cfStats = {});
  let made = 0, touched = 0;
  const one = v => {
    const g = v && v.group;
    if (!g || !g.isObject3D) return;
    if (g.userData && g.userData._vcDone) return;
    g.userData._vcDone = true;
    const ud = g.userData || {};
    const keep = [];
    const push = o => { if (o && o.isObject3D) keep.push(o); };
    if (ud.wheels) for (const w of ud.wheels) push(w && w.group ? w.group : w);
    push(ud.doorL); push(ud.doorR); push(ud.driver);
    push(ud.lightbar); push(ud.lightbarR); push(ud.lightbarB);
    push(ud.lightbarFlareR); push(ud.lightbarFlareB);
    push(ud.detail); push(ud.lod);
    try {
      g.traverse(o => {
        if (!o.isMesh) return;
        if (o.userData && (o.userData.keepAnimated || o.userData.copDecal)) keep.push(o);
        if (o.material && !Array.isArray(o.material) && o.material.map) keep.push(o);
      });
      const n = mergeVehicleByVertexColor(g, keep);
      if (n > 0) { made += n; touched++; }
    } catch (e) {}
  };
  for (const list of [cars, traffic, policeCars]) {
    if (!list) continue;
    for (let i = 0; i < list.length; i++) one(list[i]);
  }
  S.vcMerged = (S.vcMerged || 0) + made;
  S.vcCars = (S.vcCars || 0) + touched;
}
// ===== 调试 HUD（URL 加 ?debug=1，或设置里打开「显示性能数据」才显示：FPS/渲染调用/三角形/可见人数）=====`)
  // ===== 【fix630】v1.0.42：战斗杂物距离剔除 + 调试行新增杂物数量 =====
  .replace(`    try { updatePropCull(px, pz); } catch (eP) {}`, `    try { updatePropCull(px, pz); } catch (eP) {}
    // 【fix630】战斗杂物（残骸/尸体/掉落/烟尘/爆炸粒子/曳光弹）也要距离剔除：
    // 它们不在合批名单里（会动/会消失），每个都是一次独立绘制；开战后数量暴涨，
    // 真机战斗时 3D 调用从 279 冲到 1200 主要就是这批东西 + 增援警车。
    // 这些物件在手机上本来就只有几个像素，远处隐藏肉眼无感。
    try {
      const cullFar = (list, maxD) => {
        if (!list) return;
        const m2 = maxD * maxD;
        for (let i = 0; i < list.length; i++) {
          const it = list[i];
          if (!it) continue;
          if (it.keepVisible || it.questAlwaysVisible) continue;
          const g = it.group || it.mesh || (it.isObject3D ? it : null);
          if (!g || !g.isObject3D) continue;
          const dx = g.position.x - px, dz = g.position.z - pz;
          const vis = dx * dx + dz * dz <= m2;
          if (g.visible !== vis) g.visible = vis;
        }
      };
      cullFar(drops, 26);
      cullFar(smokes, 45);
      cullFar(wrecks, 60);
      cullFar(ragdolls, 35);
      cullFar(effects, 40);
    } catch (eC) {}`)
  .replace(`    '\\n车流 ' + (traffic ? traffic.length : 0) + ' 城管车 ' + (policeCars ? policeCars.length : 0) +`, `    '\\n车流 ' + (traffic ? traffic.length : 0) + ' 城管车 ' + (policeCars ? policeCars.length : 0) +
    '\\n杂物 骸' + wrecks.length + ' 尸' + ragdolls.length + ' 掉' + drops.length + ' 效' + effects.length + ' 弹' + tracers.length +`)
  // ===== 【fix643】v1.0.49：pre-main 启动页在同步建城的稳定阶段主动刷新 =====
  .replace(`// ========== 地形 / 城市 ==========`, `// 【fix643】启动页：同步建城期间在稳定阶段主动刷新，避免只有第一帧海报后长时间静止。
try { if (window.__cfBootStage) window.__cfBootStage(1, renderer); } catch (eBoot1) {}
// ========== 地形 / 城市 ==========`)
  .replace(`try { renderer.compile(scene, camera); } catch (e) { console.warn('[precompile]', e); }`, `try { if (window.__cfBootStage) window.__cfBootStage(2, renderer); } catch (eBoot2) {}
try { renderer.compile(scene, camera); } catch (e) { console.warn('[precompile]', e); }`)
  .replace(`try {
  const _pwTrash = [];`, `try { if (window.__cfBootStage) window.__cfBootStage(3, renderer); } catch (eBoot3) {}
try {
  const _pwTrash = [];`)
  .replace(`renderer.setAnimationLoop(frameLoop);
// 页面隐藏（切后台/关标签页）：停音效与音乐；回来时恢复`, `try { if (window.__cfBootStage) window.__cfBootStage(4, renderer); } catch (eBoot4) {}
renderer.setAnimationLoop(frameLoop);
// 页面隐藏（切后台/关标签页）：停音效与音乐；回来时恢复`)
  // ===== 【fix644】v1.0.50：启动期着色器预编译推迟到渲染循环后，避免阻塞触发"卡住了" =====
  // 真机上两次 renderer.compile 同步执行要 4~8 秒，主线程占满、帧率归零，超过抖音 watchdog
  // 阈值就弹"卡住了，是否帮你重启小游戏"。改成主循环先启动（帧率不为 0），再后台 compile。
  .replace(`try { if (window.__cfBootStage) window.__cfBootStage(2, renderer); } catch (eBoot2) {}
try { renderer.compile(scene, camera); } catch (e) { console.warn('[precompile]', e); }`, `try { if (window.__cfBootStage) window.__cfBootStage(2, renderer); } catch (eBoot2) {}
// 【fix644】v1.0.50：着色器预编译推迟到渲染循环启动后执行。同步 compile 在真机上单次 2~4 秒，
// 连续阻塞主线程会触发抖音"卡住了，是否帮你重启小游戏"。先让主循环跑起来（帧率不为 0），
// 再在后台 compile，避开启动期 watchdog。
window.__cfDeferCompile = window.__cfDeferCompile || [];
window.__cfDeferCompile.push(function () { try { renderer.compile(scene, camera); } catch (e) { console.warn('[precompile]', e); } });`)
  .replace(`try { if (window.__cfBootStage) window.__cfBootStage(3, renderer); } catch (eBoot3) {}
try {
  const _pwTrash = [];
  for (const heavy of [false, true]) {
    const pw = new THREE.Mesh(smokeGeometry(heavy),
      new THREE.MeshBasicMaterial({ color: heavy ? 0x3a3a3a : 0x5a5a5a, transparent: true, opacity: heavy ? 0.33 : 0.42 }));
    pw.visible = true; scene.add(pw); _pwTrash.push(pw);
  }
  if (!headSpot) {
    headSpot = new THREE.SpotLight(0xfff2d8, 0, 46, 0.62, 0.55, 1.4);
    headSpot.castShadow = false;          // 投影是夜里最大的一笔开销，不开
    scene.add(headSpot);
    scene.add(headSpot.target);
  }
  renderer.compile(scene, camera);
  for (const pw of _pwTrash) scene.remove(pw);
} catch (e) { console.warn('[prewarm-drive]', e); }`, `try { if (window.__cfBootStage) window.__cfBootStage(3, renderer); } catch (eBoot3) {}
// 【fix644】headSpot 必须在主循环启动前建好（updateDayNight 每帧会用），保留同步；
// 烟材质预热 + compile 推迟到主循环后，避免阻塞启动。
try {
  if (!headSpot) {
    headSpot = new THREE.SpotLight(0xfff2d8, 0, 46, 0.62, 0.55, 1.4);
    headSpot.castShadow = false;          // 投影是夜里最大的一笔开销，不开
    scene.add(headSpot);
    scene.add(headSpot.target);
  }
} catch (e) { console.warn('[prewarm-headspot]', e); }
window.__cfDeferCompile.push(function () {
  try {
    const _pwTrash = [];
    for (const heavy of [false, true]) {
      const pw = new THREE.Mesh(smokeGeometry(heavy),
        new THREE.MeshBasicMaterial({ color: heavy ? 0x3a3a3a : 0x5a5a5a, transparent: true, opacity: heavy ? 0.33 : 0.42 }));
      pw.visible = true; scene.add(pw); _pwTrash.push(pw);
    }
    renderer.compile(scene, camera);
    for (const pw of _pwTrash) scene.remove(pw);
  } catch (e) { console.warn('[prewarm-drive]', e); }
});`)
  .replace(`try { if (window.__cfBootStage) window.__cfBootStage(4, renderer); } catch (eBoot4) {}
renderer.setAnimationLoop(frameLoop);`, `try { if (window.__cfBootStage) window.__cfBootStage(4, renderer); } catch (eBoot4) {}
renderer.setAnimationLoop(frameLoop);
// 【fix644】主循环已启动（帧率不为 0），再在后台跑推迟的着色器预编译，避开启动期 watchdog。
try {
  var __cfDcList = window.__cfDeferCompile;
  if (__cfDcList && __cfDcList.length) {
    setTimeout(function () {
      for (var __cfDcI = 0; __cfDcI < __cfDcList.length; __cfDcI++) { try { __cfDcList[__cfDcI](); } catch (__cfDcErr) {} }
    }, 0);
  }
} catch (eDC) {}`)
  // ===== 【fix633】v1.0.45：战斗帧率压测——万花筒曳光弹透明叠加把 GPU 填充率压到个位数 =====
  // 真机 v1.0.44 最卡帧：GPU 47.8ms / FPS 9，其中 透 215 里约 120 个是曳光弹网格（每条=头+晕+长束+珠），
  // 万花筒一轮 13 条、~11 发/秒把 TRACER_CAP 顶满。以下只减"视觉绘制"，命中/伤害/DPS 全部保留。
  .replace(`const TRACER_CAP = isMobile ? 24 : 100;           // 【fix581】轨迹变长后略提上限，仍远低于粒子上限`, `const TRACER_CAP = isMobile ? 16 : 100;           // 【fix633】手机 24→16：每条曳光弹=头+晕+束+珠 多次透明绘制，24 条叠画把 GPU 填充率压到个位数`)
  .replace(`    const len = Math.hypot(dx, dy, dz);
    if (len > 0.02) {
      tr.beam.visible = true;
      tr.beam.scale.y = len;
      tr.beam.position.set((tr.sx + ex) / 2, (tr.sy + ey) / 2, (tr.sz + ez) / 2);
      tr.beam.quaternion.setFromUnitVectors(_tFrom, _tTo.set(dx / len, dy / len, dz / len));
    } else {
      tr.beam.visible = false;
    }`, `    const len = Math.hypot(dx, dy, dz);
    if (len > 0.02) {
      tr.beam.visible = true;
      // 【fix633】手机端长弹道只画枪口前 56m：180m 全束是透明长圆柱，十几条叠画是填充率杀手；
      // 远端在屏上只有几个像素，截短肉眼无感，方向与落点仍由弹头（走完全程）读出。
      let visLen = len;
      if (isMobile && len > 56) visLen = 56;
      const ux = dx / len, uy = dy / len, uz = dz / len;   // 方向归一化（始终用全长）
      tr.beam.scale.y = visLen;
      // 束锚在枪口、指向目标：截短时从枪口往目标方向量 visLen/2
      tr.beam.position.set(tr.sx + ux * visLen * 0.5, tr.sy + uy * visLen * 0.5, tr.sz + uz * visLen * 0.5);
      tr.beam.quaternion.setFromUnitVectors(_tFrom, _tTo.set(ux, uy, uz));
    } else {
      tr.beam.visible = false;
    }`)
  .replace(`  const _fpMagic = !!(typeof PROGRESS !== 'undefined' && PROGRESS.firstPerson && state === 'walk');
  for (const sp of volley) {
    const a = baseA + sp.s + (Math.random() - 0.5) * (sp.k === 'shotgun' ? 0.030 : 0.022);`, `  const _fpMagic = !!(typeof PROGRESS !== 'undefined' && PROGRESS.firstPerson && state === 'walk');
  // 【fix633】手机端视觉降载：13 条弹道的命中/伤害全部保留（DPS / 手感不变），但曳光弹只画一半
  // （火箭弹必画，给爆炸反馈）。万花筒满屏光柱本就看不清每条，少画一半透明绘制直降，GPU 回暖。
  let _mvIdx = 0;
  for (const sp of volley) {
    const _drawTracer = !isMobile || sp.rkt || (_mvIdx % 2 === 0);
    const a = baseA + sp.s + (Math.random() - 0.5) * (sp.k === 'shotgun' ? 0.030 : 0.022);`)
  .replace(`    spawnTracer(px + dx * 0.6, _visY0, pz + dz * 0.6, tx, _visTy, tz, sp.k === 'shotgun' ? 'pistol' : sp.k, sp.rkt ? 0.5 : 0.34);`, `    if (_drawTracer) spawnTracer(px + dx * 0.6, _visY0, pz + dz * 0.6, tx, _visTy, tz, sp.k === 'shotgun' ? 'pistol' : sp.k, sp.rkt ? 0.5 : 0.34);`)
  .replace(`        inv588MagicBlast(tx, tz, R, dmg, sp.rkt, ty);
      } catch (e) {}
    });
  }
}`, `        inv588MagicBlast(tx, tz, R, dmg, sp.rkt, ty);
      } catch (e) {}
    });
    _mvIdx++;
  }
}`)
  .replace(`  const cap = isMobile ? 12 : 30;   // 【fix418】齐发四发需要十几个火球，原来 5 个上限把前面的顶掉了`, `  const cap = isMobile ? ((typeof invasionActive !== 'undefined' && invasionActive) ? 8 : 12) : 30;   // 【fix633】战斗中再降：加色半透明大球叠画是填充率大户`)
  .replace(`  const cap = isMobile ? 8 : 18;   // 【fix418】冲击波上限同步放大`, `  const cap = isMobile ? ((typeof invasionActive !== 'undefined' && invasionActive) ? 5 : 8) : 18;   // 【fix633】战斗中再降：大面积加色贴地圆环填充率很贵`)
  // ===== 【fix640】v1.0.47：战损比手机端适配 + 消除被错误撑高的灰色背景框 =====
  .replace(`  const html = '⚔ 战损比' +
    '<span class="ws-sep">异族击杀我方</span><span class="ws-foe">' + INV_WAR_SCORE.foe + '</span>' +
    '<span class="ws-sep">:</span><span class="ws-def">' + INV_WAR_SCORE.def + '</span><span class="ws-sep">我方击杀异族</span>';`, `  // 【fix640】HUD shim 会把行内 span 高度竖向累加，导致面板变成大灰框；
  // 手机端改为纯文本单行，宽度/高度都按完整文字测量，保留全部信息。
  el.textContent = '⚔ 异族杀我 ' + INV_WAR_SCORE.foe + ' : 我杀异族 ' + INV_WAR_SCORE.def;`)
  .replace(`    'FPS ' + _dbgFps + ' v1.0.44' +`, `    'FPS ' + _dbgFps + ' v1.0.49' +`)
  .replace(`    'FPS ' + _dbgFps + ' v1.0.49' +`, `    'FPS ' + _dbgFps + ' v1.0.50' +`)
  // 【fix645】v1.0.51：主循环启动后通知启动封面撤掉（main.js 已异步化，封面要持续绘制到循环启动）
  .replace(`    'FPS ' + _dbgFps + ' v1.0.50' +`, `    'FPS ' + _dbgFps + ' v1.0.51' +`)
  .replace(`renderer.setAnimationLoop(frameLoop);`, `renderer.setAnimationLoop(frameLoop);\n// 【fix645】主循环已启动：异步建城期间启动封面持续绘制保活，现在通知它撤掉。\ntry { if (window.__cfBootFinish) window.__cfBootFinish(); } catch (eBootFin) {}`)
  ;;
// 【fix645】v1.0.51：把同步建城分帧异步化（真实时间门控 800ms 让步），避免主线程超 8s 触发抖音卡死弹窗。
mainCode = applyYieldTransform(mainCode);

const cssStart = lines.findIndex(l => l.trim() === '<style>');
const cssEnd = lines.findIndex((l, i) => i > cssStart && l.trim() === '</style>');
const css = lines.slice(cssStart + 1, cssEnd).join('\n')
  // 【fix639】战损比手机端：字号 13→12、收窄内边距、限宽防溢出（#ffe9e5 是该条独有的文字色，保证只改这一处）
  .replace('border-radius: 8px; padding: 6px 14px; color: #ffe9e5; font-size: 13px; font-weight: bold;', 'border-radius: 8px; padding: 5px 12px; color: #ffe9e5; font-size: 12px; font-weight: bold; max-width: 96vw; box-sizing: border-box;');

const bodyStart = lines.findIndex(l => l.includes('<div id="hud">'));
let firstScriptAfterBody = bodyStart;
for (let i = bodyStart; i < lines.length; i++) {
  if (lines[i].includes('<script')) { firstScriptAfterBody = i; break; }
}
const markup = lines.slice(bodyStart, firstScriptAfterBody).join('\n');
const buildMatch = /<meta name="cf-build" content="([^"]*)"/.exec(html);
const build = buildMatch ? buildMatch[1] : 'dev';

fs.mkdirSync(path.join(OUT, 'src'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'ui'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'lib'), { recursive: true });

fs.writeFileSync(path.join(OUT, 'src', 'main.js'), mainCode, 'utf8');
fs.writeFileSync(path.join(OUT, 'ui', 'hud.css'), css, 'utf8');
fs.writeFileSync(path.join(OUT, 'ui', 'hud.html'), markup, 'utf8');
fs.writeFileSync(
  path.join(OUT, 'ui', 'huddata.js'),
  'module.exports = {\n  build: ' + JSON.stringify(build) + ',\n  html: ' + JSON.stringify(markup) + ',\n  css: ' + JSON.stringify(css) + '\n};\n',
  'utf8'
);
fs.copyFileSync('C:\\Users\\lenovo\\OneDrive\\Desktop\\10.13CITYFREE\\_app\\three.min.js', path.join(OUT, 'lib', 'three.min.js'));

console.log(JSON.stringify({
  mainBytes: Buffer.byteLength(mainCode, 'utf8'),
  cssBytes: Buffer.byteLength(css, 'utf8'),
  markupBytes: Buffer.byteLength(markup, 'utf8'),
}, null, 2));
