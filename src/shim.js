// H5 运行环境适配：把浏览器 BOM 能力用抖音小游戏的 tt API 补出来。
// 只保留《城市自由人》实际用到的部分，未实现的音频真正发声（静音），
// 但所有对象/方法都存在，保证游戏逻辑不会因为缺少 API 而崩溃。

function install(G, sys) {
  var W = sys.windowWidth;
  var H = sys.windowHeight;
  var PR = sys.pixelRatio || 2;

  G.window = G;
  G.self = G;
  // 游戏启动时会调用 window.focus()；宿主自带的 focus 是原生函数，直接调用会 Illegal invocation
  G.focus = function () {};
  G.blur = function () {};

  G.navigator = G.navigator || {
    userAgent: 'Mozilla/5.0 (Linux; Android 12; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    language: 'zh-CN',
    languages: ['zh-CN'],
    maxTouchPoints: 5,
    onLine: true,
  };
  // 宿主环境可能已经有一个 location（但没有 search/hash 字段），
  // 而游戏里 location.search.indexOf('dbg') 会直接抛错 → 这里统一补齐。
  var hostLoc = G.location;
  try {
    G.location = {
      protocol: (hostLoc && hostLoc.protocol) || 'file:',
      host: (hostLoc && hostLoc.host) || '',
      hostname: (hostLoc && hostLoc.hostname) || '',
      origin: (hostLoc && hostLoc.origin) || 'game://cityfree',
      href: (hostLoc && hostLoc.href) || 'game://cityfree/',
      pathname: (hostLoc && hostLoc.pathname) || '/game.js',
      search: (hostLoc && hostLoc.search) || '',
      hash: (hostLoc && hostLoc.hash) || '',
      reload: function () {},
      replace: function () {},
      assign: function () {},
    };
  } catch (e) {}
  G.devicePixelRatio = PR;
  G.innerWidth = W;
  G.innerHeight = H;
  G.outerWidth = W;
  G.outerHeight = H;
  G.screen = { width: sys.screenWidth || W, height: sys.screenHeight || H };
  G.scrollX = 0;
  G.scrollY = 0;
  G.pageXOffset = 0;
  G.pageYOffset = 0;

  G.matchMedia = function (q) {
    var query = String(q || '');
    var matches = false;
    if (/pointer\s*:\s*coarse/.test(query)) matches = true;
    if (/pointer\s*:\s*fine/.test(query)) matches = false;
    if (/hover/.test(query)) matches = false;
    if (/orientation\s*:\s*landscape/.test(query)) matches = true;
    if (/orientation\s*:\s*portrait/.test(query)) matches = false;
    return {
      matches: matches,
      media: query,
      onchange: null,
      addListener: function () {},
      removeListener: function () {},
      addEventListener: function () {},
      removeEventListener: function () {},
    };
  };

  if (!G.performance) G.performance = { now: function () { return Date.now(); } };
  else if (!G.performance.now) G.performance.now = function () { return Date.now(); };

  if (!G.requestAnimationFrame) {
    // 旧实现 setTimeout(fn,16) 的真实帧周期 = 16ms + 本帧渲染耗时：
    // 渲染只要花 10ms，帧率就从 60 掉到 38，滑动视角的延迟肉眼可见（"不跟手"）。
    // 这里改成按 16ms 网格自校正：本帧没超时就只等到下一个网格点，不再额外叠加 16ms；
    // 已经超时（弱机渲染慢）就立刻排下一帧，让帧率贴着设备上限跑，而不是被固定延时拖累。
    var _rafNext = 0, _rafSeq = 0, _rafTimers = {};
    G.requestAnimationFrame = function (fn) {
      var id = ++_rafSeq;
      var now = Date.now();
      if (!_rafNext || now - _rafNext > 250) _rafNext = now + 16;   // 首次 / 切后台回来重新对齐
      var wait = _rafNext - now;
      if (wait < 0) wait = 0;
      _rafNext += 16;
      _rafTimers[id] = setTimeout(function () {
        delete _rafTimers[id];
        fn(Date.now());
      }, wait);
      return id;
    };
    G.cancelAnimationFrame = function (id) {
      if (_rafTimers[id]) { clearTimeout(_rafTimers[id]); delete _rafTimers[id]; }
      else clearTimeout(id);
    };
    G.requestAnimationFrame.__shim = true;
  }
  if (!G.cancelAnimationFrame) {
    G.cancelAnimationFrame = function (id) { clearTimeout(id); };
  }

  // ---------- 存储 ----------
  function makeStorage(prefix, persistent) {
    var cache = {};
    var loaded = false;
    function load() {
      if (loaded) return;
      loaded = true;
      if (!persistent) return;
      try {
        var keys = tt.getStorageInfoSync().keys || [];
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (k.indexOf(prefix) === 0) {
            cache[k.slice(prefix.length)] = String(tt.getStorageSync(k));
          }
        }
      } catch (e) {}
    }
    return {
      getItem: function (k) { load(); k = String(k); return Object.prototype.hasOwnProperty.call(cache, k) ? cache[k] : null; },
      setItem: function (k, v) {
        load();
        k = String(k); v = String(v);
        cache[k] = v;
        if (persistent) { try { tt.setStorageSync(prefix + k, v); } catch (e) {} }
      },
      removeItem: function (k) {
        load();
        k = String(k);
        delete cache[k];
        if (persistent) { try { tt.removeStorageSync(prefix + k); } catch (e) {} }
      },
      clear: function () {
        load();
        var ks = Object.keys(cache);
        for (var i = 0; i < ks.length; i++) this.removeItem(ks[i]);
      },
      key: function (i) { load(); return Object.keys(cache)[i] || null; },
      get length() { load(); return Object.keys(cache).length; },
    };
  }
  G.localStorage = G.localStorage || makeStorage('cf_ls:', true);
  G.sessionStorage = G.sessionStorage || makeStorage('cf_ss:', false);

  // ---------- 图片 ----------
  G.Image = function Image() {
    var img = tt.createImage();
    img.crossOrigin = 'anonymous';
    return img;
  };

  // ---------- 音频（静音兜底，保证不报错） ----------
  G.Audio = function Audio(src) {
    var ctx = null;
    var api = {
      _src: '',
      volume: 1,
      loop: false,
      muted: false,
      preload: 'auto',
      currentTime: 0,
      duration: 0,
      paused: true,
      onended: null,
      onload: null,
      onerror: null,
    };
    Object.defineProperty(api, 'src', {
      get: function () { return api._src; },
      set: function (v) {
        api._src = v || '';
        try {
          if (ctx) { ctx.stop(); ctx.destroy(); ctx = null; }
          if (/^https?:/i.test(api._src)) {
            ctx = tt.createInnerAudioContext();
            ctx.src = api._src;
            ctx.loop = api.loop;
            ctx.volume = api.volume;
            ctx.onEnded(function () { if (api.onended) api.onended(); });
            ctx.onError(function (e) { if (api.onerror) api.onerror(e); });
            if (api.onload) setTimeout(function () { api.onload(); }, 0);
          } else if (api.onload) {
            setTimeout(function () { api.onload(); }, 0);
          }
        } catch (e) {}
      },
    });
    api.play = function () { try { if (ctx) { ctx.loop = api.loop; ctx.volume = api.volume; ctx.play(); } } catch (e) {} api.paused = false; return Promise.resolve(); };
    api.pause = function () { try { if (ctx) ctx.pause(); } catch (e) {} api.paused = true; };
    api.load = function () {};
    api.cloneNode = function () { return G.Audio(api._src); };
    api.addEventListener = function (t, fn) { if (t === 'ended') api.onended = fn; if (t === 'error') api.onerror = fn; };
    api.removeEventListener = function () {};
    if (src) api.src = src;
    return api;
  };

  // ---------- WebAudio 桩 ----------
  function Param(v) {
    return {
      value: v == null ? 1 : v,
      defaultValue: v == null ? 1 : v,
      setValueAtTime: function () {},
      linearRampToValueAtTime: function () {},
      exponentialRampToValueAtTime: function () {},
      setTargetAtTime: function () {},
      cancelScheduledValues: function () {},
      setValueCurveAtTime: function () {},
    };
  }
  function Node() {
    return {
      connect: function (x) { return x; },
      disconnect: function () {},
      start: function () {},
      stop: function () {},
      onended: null,
      buffer: null,
      loop: false,
    };
  }
  function FakeAudioContext() {
    this.currentTime = 0;
    this.state = 'running';
    this.sampleRate = 44100;
    this.destination = Node();
    this.listener = { setPosition: function () {}, setOrientation: function () {} };
  }
  FakeAudioContext.prototype.createGain = function () { var n = Node(); n.gain = Param(1); return n; };
  FakeAudioContext.prototype.createOscillator = function () { var n = Node(); n.frequency = Param(440); n.type = 'sine'; n.detune = Param(0); return n; };
  FakeAudioContext.prototype.createBiquadFilter = function () { var n = Node(); n.frequency = Param(350); n.Q = Param(1); n.gain = Param(0); n.type = 'lowpass'; return n; };
  FakeAudioContext.prototype.createBufferSource = function () { var n = Node(); n.playbackRate = Param(1); n.buffer = null; return n; };
  FakeAudioContext.prototype.createBuffer = function (ch, len, rate) {
    var data = [];
    for (var i = 0; i < ch; i++) data.push(new Float32Array(len));
    return { numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, getChannelData: function (i) { return data[i]; } };
  };
  FakeAudioContext.prototype.createDynamicsCompressor = function () { var n = Node(); n.threshold = Param(-24); n.knee = Param(30); n.ratio = Param(12); n.attack = Param(0.003); n.release = Param(0.25); return n; };
  FakeAudioContext.prototype.createStereoPanner = function () { var n = Node(); n.pan = Param(0); return n; };
  FakeAudioContext.prototype.decodeAudioData = function (buf, ok, err) { if (err) setTimeout(function () { err(new Error('decodeAudioData unsupported')); }, 0); };
  FakeAudioContext.prototype.resume = function () { this.state = 'running'; return Promise.resolve(); };
  FakeAudioContext.prototype.suspend = function () { this.state = 'suspended'; return Promise.resolve(); };
  FakeAudioContext.prototype.close = function () { return Promise.resolve(); };
  G.AudioContext = FakeAudioContext;
  G.webkitAudioContext = FakeAudioContext;

  // ---------- 网络 / 弹窗 ----------
  G.fetch = function () { return Promise.reject(new Error('fetch unsupported in mini game')); };
  G.XMLHttpRequest = function () {
    this.readyState = 0; this.status = 0; this.responseText = ''; this.response = null;
    this.onload = null; this.onerror = null; this.onreadystatechange = null; this.onprogress = null;
    this.open = function () {}; this.send = function () { var s = this; setTimeout(function () { s.readyState = 4; s.status = 0; if (s.onerror) s.onerror(new Error('xhr unsupported')); }, 0); };
    this.setRequestHeader = function () {}; this.abort = function () {}; this.getAllResponseHeaders = function () { return ''; };
  };
  G.alert = function (msg) { try { tt.showToast({ title: String(msg || ''), icon: 'none' }); } catch (e) {} };
  G.confirm = function () { return false; };
  G.prompt = function () { return ''; };
  if (!G.getComputedStyle) G.getComputedStyle = function () { return {}; };

  return { width: W, height: H, pixelRatio: PR };
}

module.exports = { install: install };
