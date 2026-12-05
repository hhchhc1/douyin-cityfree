// 《城市自由人》启动封面：主逻辑执行前先上屏，同步建城期间按阶段主动刷新。
// 主画布始终使用 WebGL；海报/文字先画到离屏 2D 画布，再以像素数组上传。
(function () {
  'use strict';

  var TIPS = ['正在加载城市…', '正在铺设南岛沙滩…', '正在点亮路灯和球场泛光灯…', '正在召唤球员…', '马上就好…'];

  function create(G, T, mainCanvas, sys) {
    if (!mainCanvas || !T || !T.createCanvas) return null;

    // 与 main.js 的 isMobile 判断保持一致，提前创建 context 也不能改变原游戏的抗锯齿策略。
    var coarse = false;
    try { coarse = !!(G.matchMedia && G.matchMedia('(pointer: coarse)').matches); } catch (e) {}
    var nav = G.navigator || {};
    var mobile = coarse || /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '') || (nav.maxTouchPoints > 0);
    var gl = mainCanvas.getContext('webgl', {
      alpha: false, antialias: !mobile, depth: true, stencil: false,
      premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance'
    });
    if (!gl) return null;

    var dpr = Math.max(1, Math.min(2, Number(sys && sys.pixelRatio) || 1));
    var VW = Math.max(1, Number(sys && sys.windowWidth) || mainCanvas.width || 375);
    var VH = Math.max(1, Number(sys && sys.windowHeight) || mainCanvas.height || 667);
    var W = Math.max(1, Math.round(VW * dpr));
    var H = Math.max(1, Math.round(VH * dpr));
    mainCanvas.width = W;
    mainCanvas.height = H;

    var paintCanvas = T.createCanvas();
    paintCanvas.width = W;
    paintCanvas.height = H;
    var ctx;
    try { ctx = paintCanvas.getContext('2d', { willReadFrequently: true }); } catch (eCtx) { ctx = paintCanvas.getContext('2d'); }
    if (!ctx) throw new Error('启动页离屏 2D canvas 不可用');

    var program = null, vs = null, fs = null, buffer = null, texture = null;
    var aPos = -1, uTex = null;
    var image = null, imageSettled = false, armed = false, armedFrames = 0;
    var readyToRun = false, mainStarted = false, finishing = false, finished = false;
    var startCallback = null, rafId = 0, loadTimer = 0, tipTimer = 0;
    var stageIndex = 0, startAt = Date.now(), lastRenderer = null;
    var raf = G.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    var caf = G.cancelAnimationFrame || clearTimeout;

    function shader(type, source) {
      var s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        var log = gl.getShaderInfoLog(s) || 'unknown';
        gl.deleteShader(s);
        throw new Error('启动页 shader 编译失败: ' + log);
      }
      return s;
    }

    function initGL() {
      vs = shader(gl.VERTEX_SHADER,
        'attribute vec2 aPos;varying vec2 vUV;' +
        'void main(){vUV=vec2(aPos.x*0.5+0.5,0.5-aPos.y*0.5);gl_Position=vec4(aPos,0.0,1.0);}');
      fs = shader(gl.FRAGMENT_SHADER,
        'precision mediump float;uniform sampler2D uTex;varying vec2 vUV;' +
        'void main(){gl_FragColor=texture2D(uTex,vUV);}');
      program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error('启动页 program 链接失败: ' + (gl.getProgramInfoLog(program) || 'unknown'));
      }
      aPos = gl.getAttribLocation(program, 'aPos');
      uTex = gl.getUniformLocation(program, 'uTex');
      buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }

    function roundedRect(c, x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      c.beginPath();
      c.moveTo(x + r, y);
      c.lineTo(x + w - r, y);
      c.quadraticCurveTo(x + w, y, x + w, y + r);
      c.lineTo(x + w, y + h - r);
      c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      c.lineTo(x + r, y + h);
      c.quadraticCurveTo(x, y + h, x, y + h - r);
      c.lineTo(x, y + r);
      c.quadraticCurveTo(x, y, x + r, y);
      c.closePath();
    }

    function spacedText(text, cx, y, spacing) {
      var chars = text.split('');
      var widths = [], total = 0;
      for (var i = 0; i < chars.length; i++) {
        var w = ctx.measureText(chars[i]).width;
        widths.push(w);
        total += w + (i ? spacing : 0);
      }
      var oldAlign = ctx.textAlign;
      ctx.textAlign = 'left';
      var x = cx - total / 2;
      for (var j = 0; j < chars.length; j++) {
        ctx.fillText(chars[j], x, y);
        x += widths[j] + spacing;
      }
      ctx.textAlign = oldAlign;
    }

    function paint(now) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      var bg = ctx.createLinearGradient(0, 0, 0, VH);
      bg.addColorStop(0, '#071426');
      bg.addColorStop(0.58, '#0b1d32');
      bg.addColorStop(1, '#030812');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, VW, VH);

      if (image && (image.width || image.naturalWidth)) {
        var iw = image.width || image.naturalWidth;
        var ih = image.height || image.naturalHeight;
        var scale = Math.max(VW / iw, VH / ih);
        var dw = iw * scale, dh = ih * scale;
        ctx.drawImage(image, (VW - dw) / 2, (VH - dh) / 2, dw, dh);
        ctx.fillStyle = 'rgba(1,7,18,0.28)';
        ctx.fillRect(0, 0, VW, VH);
      }

      var titleY = Math.max(72, VH * 0.43);
      ctx.textBaseline = 'alphabetic';
      ctx.font = '800 40px sans-serif';
      var titleGradient = ctx.createLinearGradient(0, titleY - 40, 0, titleY + 6);
      titleGradient.addColorStop(0, '#ffffff');
      titleGradient.addColorStop(1, '#8fd0ff');
      ctx.fillStyle = titleGradient;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 2;
      spacedText('城市自由人', VW / 2, titleY, 8);
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.font = '12px sans-serif';
      ctx.fillStyle = '#7fa6d8';
      spacedText('C I T Y  F R E E', VW / 2, titleY + 27, 6);

      var barW = Math.min(220, VW * 0.62), barH = 6;
      var barX = (VW - barW) / 2, barY = titleY + 52;
      roundedRect(ctx, barX, barY, barW, barH, 4);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fill();
      ctx.save();
      roundedRect(ctx, barX, barY, barW, barH, 4);
      ctx.clip();
      var fillW = barW * 0.4;
      var t = ((now - startAt) % 1200) / 1200;
      t = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      var fillX = barX - fillW * 1.1 + fillW * 4.5 * t;
      var fg = ctx.createLinearGradient(fillX, barY, fillX + fillW, barY);
      fg.addColorStop(0, '#38bdf8');
      fg.addColorStop(1, '#a78bfa');
      ctx.fillStyle = fg;
      ctx.fillRect(fillX, barY, fillW, barH);
      ctx.restore();

      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#a9c6ea';
      ctx.fillText(TIPS[stageIndex] || TIPS[0], VW / 2, barY + 34);
    }

    function resetThree(renderer) {
      if (!renderer) return;
      try {
        renderer.resetState();
        renderer.setViewport(0, 0, G.innerWidth || VW, G.innerHeight || VH);
      } catch (e) {}
    }

    function draw(renderer) {
      if (finished || finishing) return;
      if (renderer) lastRenderer = renderer;
      paint(Date.now());
      var pixels = ctx.getImageData(0, 0, W, H).data;
      var outW = mainCanvas.width || W, outH = mainCanvas.height || H;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, outW, outH);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
      gl.uniform1i(uTex, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      resetThree(renderer || lastRenderer);
    }

    // 首次进入 main.js 前解除启动页绑定；资源保留给后续阶段刷新使用。
    function prepareForThree() {
      try {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.useProgram(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        if (aPos >= 0) gl.disableVertexAttribArray(aPos);
        gl.viewport(0, 0, mainCanvas.width || W, mainCanvas.height || H);
      } catch (e) {}
    }

    function stopAsync() {
      if (rafId) { try { caf(rafId); } catch (e) {} rafId = 0; }
      if (loadTimer) { clearTimeout(loadTimer); loadTimer = 0; }
      if (tipTimer) { clearInterval(tipTimer); tipTimer = 0; }
    }

    function maybeRun() {
      if (!readyToRun || !startCallback || mainStarted || finishing || finished) return;
      mainStarted = true;
      // 【fix645】不再 stopAsync：rAF 动画循环要贯穿整个异步建城期，构建期靠它保活。
      if (image) { image.onload = null; image.onerror = null; }
      prepareForThree();
      var cb = startCallback;
      startCallback = null;
      cb();
    }

    function drawWithoutBlocking() {
      try { draw(); } catch (e) {
        // 任何启动绘制异常都只能退化为回退页，不能让主逻辑永远等下去。
        imageSettled = true;
        armed = true;
        armedFrames = Math.max(armedFrames, 1);
        try { console.error('[boot] splash draw fail', e && e.message); } catch (e2) {}
      }
    }

    function animate() {
      rafId = 0;
      // 【fix645】mainStarted 后不再停画：main.js 已改异步分帧，构建期每次 yield 都会让出主线程，
      // 这里持续绘制既给用户看进度，更关键的是让"帧回调 + 渲染指令"持续触发，避开抖音 8s 卡死判定。
      if (finishing || finished) return;
      drawWithoutBlocking();
      if (!mainStarted) {
        if (armed) {
          armedFrames++;
          if (armedFrames >= 2) {
            readyToRun = true;
            maybeRun();
          }
        }
      }
      rafId = raf(animate);
    }

    function settle(img) {
      if (imageSettled || mainStarted || finishing || finished) return;
      imageSettled = true;
      if (img) image = img;
      if (loadTimer) { clearTimeout(loadTimer); loadTimer = 0; }
      armed = true;
      armedFrames = 0;
      drawWithoutBlocking();
    }

    function cleanup() {
      stopAsync();
      startCallback = null;
      if (image) { image.onload = null; image.onerror = null; }
      image = null;
      try {
        if (buffer) gl.deleteBuffer(buffer);
        if (texture) gl.deleteTexture(texture);
        if (program) gl.deleteProgram(program);
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
      } catch (e) {}
      buffer = texture = program = vs = fs = null;
      resetThree(lastRenderer);
      paintCanvas = null;
      ctx = null;
    }

    function ready(cb) {
      if (finished || finishing) { cb(); return; }
      startCallback = cb;
      maybeRun();
    }

    function stage(index, renderer) {
      if (!mainStarted || finishing || finished) return;
      stageIndex = Math.max(0, Math.min(TIPS.length - 1, index | 0));
      // 【fix644】同步建城期间主线程被占满，这里 draw 既上不了屏，全屏 getImageData/texImage2D
      // 还会徒增 100~300ms 阻塞、把启动推过 watchdog 阈值。只更新提示序号，画面刷新交给主循环。
    }

    function finish() {
      if (finishing || finished) return;
      finishing = true;
      stopAsync();
      if (image) { image.onload = null; image.onerror = null; }
      // 与原版一致：主循环启动后再等两帧，确保真实游戏已经上屏再释放封面资源。
      raf(function () { raf(function () { finished = true; cleanup(); }); });
    }

    try {
      initGL();
      draw();
    } catch (e) {
      try { cleanup(); } catch (e2) {}
      throw e;
    }

    try {
      var img = paintCanvas.createImage ? paintCanvas.createImage() : (T.createImage ? T.createImage() : null);
      if (!img) settle(null);
      else {
        img.onload = function () { settle(img); };
        img.onerror = function () { settle(null); };
        img.src = 'images/splash.jpg';
        loadTimer = setTimeout(function () { settle(null); }, 2000);
      }
    } catch (e) { settle(null); }

    tipTimer = setInterval(function () {
      if (!mainStarted && !finishing && !finished) stageIndex = (stageIndex + 1) % TIPS.length;
    }, 1300);
    rafId = raf(animate);

    return { ready: ready, stage: stage, finish: finish };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { create: create };
})();
