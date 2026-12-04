// 极简 DOM + CSS 引擎：让《城市自由人》原本的 HTML/CSS HUD 在抖音小游戏里继续工作。
// 能力范围：元素树、样式级联（#id/.class/标签/后代）、fixed/absolute/静态布局、
// 基础 flex、文本换行、背景/边框/圆角/渐变、pointer/touch/click 事件派发。
// 渲染方式：离屏 2D 画布绘制 HUD → 作为纹理在 WebGL 主画布上叠加一层。

function install(G, sys, ui, mainCanvasEl) {
  var VW = sys.windowWidth;
  var VH = sys.windowHeight;
  // HUD 纹理分辨率：按设备像素比渲染，否则文字被放大后必然发虚。
  // 但不能无脑 3x（每帧上传的像素量 = 宽×高×PR²，真机会被纹理上传拖死），
  // 所以封顶 2x，并限制总像素约 200 万。
  var PR = 1;
  try {
    var _dpr = (sys && sys.pixelRatio) || 1;
    PR = Math.max(1, Math.min(2, _dpr));
    var _maxPx = 2.0e6;
    if (VW * VH * PR * PR > _maxPx) PR = Math.max(1, Math.sqrt(_maxPx / (VW * VH)));
    PR = Math.round(PR * 2) / 2;
  } catch (ePR) { PR = 1; }

  var VERSION = 1;          // 样式变更计数
  var TEXT_VERSION = 1;     // 文本变更计数

  // ============ 文本/数值工具 ============
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim();
    if (str === 'transparent') return [0, 0, 0, 0];
    if (str.charAt(0) === '#') {
      var h = str.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      if (h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
      if (h.length === 6 || h.length === 8) {
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16),
          h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
      }
    }
    var m = /^rgba?\(([^)]+)\)$/.exec(str);
    if (m) {
      var p = m[1].split(',');
      return [parseFloat(p[0]) | 0, parseFloat(p[1]) | 0, parseFloat(p[2]) | 0, p[3] == null ? 1 : parseFloat(p[3])];
    }
    var named = {
      white: [255, 255, 255, 1], black: [0, 0, 0, 1], red: [255, 0, 0, 1], green: [0, 128, 0, 1],
      blue: [0, 0, 255, 1], yellow: [255, 255, 0, 1], orange: [255, 165, 0, 1], gray: [128, 128, 128, 1],
      grey: [128, 128, 128, 1], silver: [192, 192, 192, 1], purple: [128, 0, 128, 1], pink: [255, 192, 203, 1],
      cyan: [0, 255, 255, 1], lime: [0, 255, 0, 1], gold: [255, 215, 0, 1],
    };
    return named[str.toLowerCase()] || null;
  }
  function cssColor(c, alphaMul) {
    if (!c) return 'rgba(0,0,0,0)';
    var a = c[3] * (alphaMul == null ? 1 : alphaMul);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }
  function firstColorIn(str) {
    if (!str) return null;
    var m = /(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|[a-zA-Z]+)/.exec(str);
    return m ? parseColor(m[1]) : null;
  }
  function lastColorIn(str) {
    if (!str) return null;
    var all = str.match(/#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)/g);
    if (!all || !all.length) return null;
    return parseColor(all[all.length - 1]);
  }

  var ROOT_FONT = 14;

  // 解析尺寸：支持 px / vw / vh / % / em / rem / min()/max()/calc(简单)
  function resolveLen(v, base, fontSize) {
    if (v == null || v === '' || v === 'auto') return null;
    if (isNum(v)) return v;
    var s = String(v).trim();
    var mMin = /^min\((.+)\)$/.exec(s);
    if (mMin) {
      var parts = mMin[1].split(',');
      var vals = parts.map(function (p) { return resolveLen(p, base, fontSize); }).filter(function (x) { return x != null; });
      return vals.length ? Math.min.apply(null, vals) : null;
    }
    var mMax = /^max\((.+)\)$/.exec(s);
    if (mMax) {
      var parts2 = mMax[1].split(',');
      var vals2 = parts2.map(function (p) { return resolveLen(p, base, fontSize); }).filter(function (x) { return x != null; });
      return vals2.length ? Math.max.apply(null, vals2) : null;
    }
    var mCalc = /^calc\((.+)\)$/.exec(s);
    if (mCalc) {
      // 支持 "50% + 3px"、"-50% + 12px"、"100% - 2*4px" 这类简单的加减式。
      // 旧实现用 /([^+\-]+)/ 切分，碰到负号开头的 -50% 直接解析失败 → 摇杆滑块 / 准星位移全部失效。
      var expr = mCalc[1];
      var total = 0, found = false;
      var termRe = /([+-]?)\s*(\d*\.?\d+)\s*(px|vw|vh|%|em|rem)?/g, tm;
      while ((tm = termRe.exec(expr))) {
        var sign = tm[1] === '-' ? -1 : 1;
        var num = parseFloat(tm[2]);
        if (isNaN(num)) continue;
        var unit = tm[3] || 'px';
        var unitBase = unit === '%' ? base : null;
        var v = unit === 'vw' ? VW * num / 100
          : unit === 'vh' ? VH * num / 100
            : unit === '%' ? (unitBase == null ? null : unitBase * num / 100)
              : unit === 'rem' ? ROOT_FONT * num
                : unit === 'em' ? (fontSize || ROOT_FONT) * num
                  : num;
        if (v == null) continue;
        total += sign * v;
        found = true;
      }
      return found ? total : null;
    }
    var n = parseFloat(s);
    if (isNaN(n)) return null;
    if (/vw$/.test(s)) return VW * n / 100;
    if (/vh$/.test(s)) return VH * n / 100;
    if (/%$/.test(s)) return base == null ? null : base * n / 100;
    if (/rem$/.test(s)) return ROOT_FONT * n;
    if (/em$/.test(s)) return (fontSize || ROOT_FONT) * n;
    return n;
  }

  // ============ CSS 解析 ============
  var rules = [];          // {sel:[parts], decls:{}, spec, order}
  var ruleIndex = { id: {}, cls: {}, tag: {}, any: [] };

  function camel(prop) {
    return prop.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
  }
  function parseDecls(text) {
    var out = {};
    var arr = String(text).split(';');
    for (var i = 0; i < arr.length; i++) {
      var kv = arr[i];
      var idx = kv.indexOf(':');
      if (idx < 0) continue;
      var k = kv.slice(0, idx).trim().toLowerCase();
      var v = kv.slice(idx + 1).trim();
      if (!k || !v) continue;
      // !important：单独收集，计算样式时最后覆盖
      var isImp = /!\s*important\s*$/i.test(v);
      if (isImp) {
        v = v.replace(/!\s*important\s*$/i, '').trim();
        if (!v) continue;
      }
      if (k === 'background-color') k = 'background-color';
      if (isImp) {
        (out.__imp || (out.__imp = {}))[camel(k)] = v;
      } else {
        out[camel(k)] = v;
      }
    }
    return out;
  }

  function parseSelectorPart(p) {
    var part = { tag: null, id: null, cls: [], attr: null, attrVal: null, pseudo: null };
    if (!p) return part;
    var mpz = /::?(before|after)\b/i.exec(p);
    if (mpz) part.pseudo = mpz[1].toLowerCase();
    p = p.replace(/::?[a-zA-Z-]+(\([^)]*\))?/g, ''); // 去掉伪类/伪元素
    if (!p || p === '*') return part;
    var m = /#([\w-]+)/.exec(p); if (m) part.id = m[1];
    var mc = /\.([\w-]+)/g, cm;
    while ((cm = mc.exec(p))) part.cls.push(cm[1]);
    var ma = /\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(p);
    if (ma) {
      part.attr = ma[1];
      part.attrVal = ma[2] != null ? ma[2] : (ma[3] != null ? ma[3] : (ma[4] != null ? ma[4] : null));
    }
    var mt = /^[a-zA-Z][\w-]*/.exec(p); if (mt) part.tag = mt[0].toLowerCase();
    return part;
  }

  // 把选择器拆成 [{p:部分, comb:'desc'|'child'|'none'}]。
  // 旧实现直接按空白切分，'>' 会被当成一个"匹配任何元素"的标签，
  // 于是 `#mapPanel > canvas` 这样的规则永远匹配不上（地图画布铺不满、底栏样式丢失）。
  function tokenizeSelector(raw) {
    raw = String(raw).replace(/\s*>\s*/g, ' > ').replace(/\s*\+\s*/g, ' > ').replace(/\s*~\s*/g, ' > ');
    var toks = raw.replace(/\s+/g, ' ').trim().split(' ');
    var items = [], pendingChild = false;
    for (var i = 0; i < toks.length; i++) {
      if (!toks[i]) continue;
      if (toks[i] === '>') { pendingChild = true; continue; }
      items.push({ p: parseSelectorPart(toks[i]), comb: pendingChild ? 'child' : (items.length ? 'desc' : 'none') });
      pendingChild = false;
    }
    return items;
  }

  function matchSimplePart(el, part) {
    if (!part) return false;
    if (part.id && el.id !== part.id) return false;
    if (part.tag && el.tagName !== part.tag.toUpperCase()) return false;
    if (part.cls.length) {
      var cls = ' ' + el.className + ' ';
      for (var i = 0; i < part.cls.length; i++) if (cls.indexOf(' ' + part.cls[i] + ' ') < 0) return false;
    }
    if (part.attr) {
      var av = el._attrs[part.attr];
      if (av == null) return false;
      if (part.attrVal != null && String(av) !== String(part.attrVal)) return false;
    }
    return true;
  }

  function addRule(selector, decls) {
    var sels = selector.split(',');
    for (var i = 0; i < sels.length; i++) {
      var raw = sels[i].trim();
      if (!raw || raw.charAt(0) === '@') continue;
      var items = tokenizeSelector(raw);
      if (!items.length) continue;
      var spec = 0;
      for (var j = 0; j < items.length; j++) {
        var p = items[j].p;
        if (p.id) spec += 100;
        spec += p.cls.length * 10;
        if (p.tag) spec += 1;
      }
      var rule = { items: items, decls: decls, spec: spec, order: rules.length };
      rules.push(rule);
      var last = items[items.length - 1].p;
      if (last.id) (ruleIndex.id[last.id] = ruleIndex.id[last.id] || []).push(rule);
      else if (last.cls.length) {
        for (var c = 0; c < last.cls.length; c++) {
          var key = last.cls[c];
          (ruleIndex.cls[key] = ruleIndex.cls[key] || []).push(rule);
        }
      } else if (last.tag) (ruleIndex.tag[last.tag] = ruleIndex.tag[last.tag] || []).push(rule);
      else ruleIndex.any.push(rule);
    }
  }

  function parseCSS(css) {
    css = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
    // 去掉 @media 块（内部规则当作不生效）
    css = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    css = css.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    var re = /([^{}]+)\{([^{}]*)\}/g, m;
    while ((m = re.exec(css))) {
      var sel = m[1].trim();
      if (!sel || sel.charAt(0) === '@') continue;
      addRule(sel, parseDecls(m[2]));
    }
  }

  // ============ 元素 ============
  var idMap = {};
  var allEls = [];
  var VOID = { input: 1, br: 1, img: 1, hr: 1, meta: 1, link: 1 };

  var STYLE_PROPS = ['display', 'position', 'top', 'left', 'right', 'bottom', 'inset', 'width', 'height',
    'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight',
    'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight',
    'color', 'background', 'backgroundColor', 'backgroundImage', 'border', 'borderColor', 'borderWidth', 'borderStyle',
    'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'borderRadius', 'fontSize', 'fontWeight', 'fontFamily', 'font', 'lineHeight', 'textAlign', 'letterSpacing',
    'whiteSpace', 'opacity', 'zIndex', 'transform', 'transformOrigin', 'boxShadow', 'textShadow', 'overflow',
    'overflowX', 'overflowY', 'visibility', 'pointerEvents', 'flexDirection', 'justifyContent', 'alignItems', 'gap',
    'flexWrap', 'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'boxSizing', 'cursor', 'touchAction', 'filter', 'outline', 'verticalAlign', 'transition'];

  function makeStyle(el) {
    var s = { _p: {}, _el: el };
    for (var i = 0; i < STYLE_PROPS.length; i++) {
      (function (p) {
        Object.defineProperty(s, p, {
          get: function () { return this._p[p] == null ? '' : this._p[p]; },
          set: function (v) {
            v = v == null ? '' : String(v);
            // 与浏览器一致：置空 = 删除内联属性，不能留空串把 CSS 规则盖掉
            if (v === '') {
              if (this._p[p] === undefined) return;
              delete this._p[p];
            } else {
              if (this._p[p] === v) return;
              this._p[p] = v;
            }
            el._styleDirty = 1;
            VERSION++;
          },
          enumerable: true,
        });
      })(STYLE_PROPS[i]);
    }
    Object.defineProperty(s, 'cssText', {
      get: function () { return ''; },
      set: function (v) {
        var d = parseDecls(v);
        for (var k in d) { if (d.hasOwnProperty(k)) this._p[k] = d[k]; }
        el._styleDirty = 1;
        VERSION++;
      },
    });
    s.setProperty = function (k, v) { this._p[camel(String(k).replace(/^--/, ''))] = String(v); el._styleDirty = 1; VERSION++; };
    s.getPropertyValue = function (k) { return this._p[camel(String(k).replace(/^--/, ''))] || ''; };
    s.removeProperty = function (k) { delete this._p[camel(k)]; el._styleDirty = 1; VERSION++; };
    return s;
  }

  function El(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.childNodes = this.children;
    this.parentNode = null;
    this.parentElement = null;
    this._attrs = {};
    this._listeners = {};
    this._text = '';
    this._dirty = 1;
    this._styleDirty = 1;
    this._cs = null;
    this._csVer = -1;
    this._box = { x: 0, y: 0, w: 0, h: 0, visible: false };
    this.id = '';
    this.className = '';
    this.style = makeStyle(this);
    this._canvas = null;
    if (this.tagName === 'CANVAS') {
      this._createCanvas();
    }
  }
  El.prototype._createCanvas = function () {
    this._canvas = tt.createCanvas();
    this._canvas.width = 300;
    this._canvas.height = 150;
  };
  Object.defineProperty(El.prototype, 'classList', {
    get: function () {
      var self = this;
      if (this._classList) return this._classList;
      var list = {
        add: function () { var a = [].slice.call(arguments); var set = self.className.split(/\s+/).filter(Boolean); a.forEach(function (c) { if (set.indexOf(c) < 0) set.push(c); }); self.className = set.join(' '); VERSION++; },
        remove: function () { var a = [].slice.call(arguments); var set = self.className.split(/\s+/).filter(function (c) { return c && a.indexOf(c) < 0; }); self.className = set.join(' '); VERSION++; },
        toggle: function (c, force) { var has = self.className.split(/\s+/).indexOf(c) >= 0; var want = force == null ? !has : !!force; if (want && !has) list.add(c); else if (!want && has) list.remove(c); return want; },
        contains: function (c) { return self.className.split(/\s+/).indexOf(c) >= 0; },
      };
      this._classList = list;
      return list;
    },
  });
  Object.defineProperty(El.prototype, 'textContent', {
    get: function () {
      if (this.children.length) {
        var s = this._text || '';
        for (var i = 0; i < this.children.length; i++) s += this.children[i].textContent || '';
        return s;
      }
      return this._text || '';
    },
    set: function (v) {
      var next = v == null ? '' : String(v);
      // 主循环和返航面板会反复写入相同文字；相同叶子节点不应让整张 HUD 重排重绘。
      if (!this.children.length && this._text === next) return;
      this.children.length = 0;
      this._text = next;
      this._segments = [{ t: this._text }];
      this._dirty = 1;
      TEXT_VERSION++;
      // 动态 <style>：游戏里足球模式等用 document.createElement('style') + textContent 注入规则，
      // 旧实现只存文本不解析，body.soccer-mode 之类的样式永远不生效。
      if (this.tagName === 'STYLE' && this._text !== this._cssParsed) {
        this._cssParsed = this._text;
        try { parseCSS(this._text); VERSION++; } catch (eSt) {}
      }
    },
  });
  Object.defineProperty(El.prototype, 'innerText', {
    get: function () { return this.textContent; },
    set: function (v) { this.textContent = v; },
  });
  Object.defineProperty(El.prototype, 'innerHTML', {
    get: function () { return ''; },
    set: function (v) {
      this.children.length = 0;
      this._text = '';
      this._segments = [];
      parseHTMLFragment(v == null ? '' : String(v), this);
      this._dirty = 1;
      TEXT_VERSION++;
    },
  });
  Object.defineProperty(El.prototype, 'firstChild', {
    get: function () { return this.children[0] || null; },
  });
  Object.defineProperty(El.prototype, 'lastChild', {
    get: function () { return this.children[this.children.length - 1] || null; },
  });
  Object.defineProperty(El.prototype, 'nextSibling', {
    get: function () {
      var p = this.parentNode;
      if (!p) return null;
      var i = p.children.indexOf(this);
      return i >= 0 ? (p.children[i + 1] || null) : null;
    },
  });
  Object.defineProperty(El.prototype, 'previousSibling', {
    get: function () {
      var p = this.parentNode;
      if (!p) return null;
      var i = p.children.indexOf(this);
      return i > 0 ? (p.children[i - 1] || null) : null;
    },
  });
  // clientWidth / clientHeight / offsetWidth 等尺寸属性在后面统一实现（见 getBoundingClientRect 附近）。
  El.prototype.insertAdjacentHTML = function (pos, html) {
    var frag = new El('fragment');
    parseHTMLFragment(html == null ? '' : String(html), frag);
    var kids = frag.children.slice();
    pos = String(pos || '').toLowerCase();
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (pos === 'afterbegin') {
        var ref = this.children.length ? this.children[0] : null;
        if (ref) this.insertBefore(k, ref); else this.appendChild(k);
      } else if ((pos === 'beforebegin' || pos === 'afterend') && this.parentNode) {
        if (pos === 'beforebegin') this.parentNode.insertBefore(k, this);
        else if (this.nextSibling) this.parentNode.insertBefore(k, this.nextSibling);
        else this.parentNode.appendChild(k);
      } else {
        this.appendChild(k);
      }
    }
  };
  El.prototype.appendChild = function (c) {
    if (!c) return c;
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    c.parentElement = this;
    this.children.push(c);
    if (c.id) idMap[c.id] = c;   // 动态创建的元素也要能被 getElementById 找到（去重守卫依赖它）
    (this._segments = this._segments || []).push({ el: c });
    this._dirty = 1;
    TEXT_VERSION++;
    return c;
  };
  El.prototype.removeChild = function (c) {
    var i = this.children.indexOf(c);
    if (i >= 0) {
      this.children.splice(i, 1);
      c.parentNode = null; c.parentElement = null;
      if (c.id && idMap[c.id] === c) delete idMap[c.id];
      if (this._segments) {
        for (var s = this._segments.length - 1; s >= 0; s--) if (this._segments[s].el === c) this._segments.splice(s, 1);
      }
      this._dirty = 1; TEXT_VERSION++;
    }
    return c;
  };
  El.prototype.insertBefore = function (c, ref) {
    var i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) return this.appendChild(c);
    c.parentNode = this; c.parentElement = this;
    this.children.splice(i, 0, c);
    if (c.id) idMap[c.id] = c;
    this._dirty = 1; TEXT_VERSION++;
    return c;
  };
  El.prototype.setAttribute = function (k, v) {
    this._attrs[k] = String(v);
    if (k === 'id') { this.id = String(v); idMap[this.id] = this; }
    if (k === 'class') this.className = String(v);
    if (k === 'style') this.style.cssText = String(v);
    if (k === 'width' && this._canvas) this.width = v;
    if (k === 'height' && this._canvas) this.height = v;
    if (/^on[a-z]+$/.test(k)) this[k] = String(v);
    VERSION++;
  };
  El.prototype.getAttribute = function (k) {
    if (k === 'id') return this.id;
    if (k === 'class') return this.className;
    return this._attrs[k] == null ? null : this._attrs[k];
  };
  El.prototype.removeAttribute = function (k) { delete this._attrs[k]; VERSION++; };
  El.prototype.hasAttribute = function (k) { return this._attrs[k] != null; };
  // ---- 事件处理属性（el.onclick = fn / HTML 内联 onclick="..."）----
  // 浏览器里 onXxx 属性和内联属性都是合法的监听方式；原游戏代码里
  // 「⚙ 开发者模式」「路牌配色」「音乐开关」等按钮就是用它绑定的，
  // 引擎不支持的话这些按钮点了没反应。
  var HANDLER_PROPS = ['onclick', 'ondblclick', 'onchange', 'oninput', 'onfocus', 'onblur',
    'onkeydown', 'onkeyup', 'onmousedown', 'onmouseup', 'onmousemove', 'onmouseover', 'onmouseout',
    'ontouchstart', 'ontouchmove', 'ontouchend', 'ontouchcancel',
    'onpointerdown', 'onpointerup', 'onpointermove', 'oncontextmenu'];
  for (var hpI = 0; hpI < HANDLER_PROPS.length; hpI++) {
    (function (prop) {
      var type = prop.slice(2);
      Object.defineProperty(El.prototype, prop, {
        configurable: true, enumerable: true,
        get: function () { return (this._hp && this._hp[type]) || null; },
        set: function (fn) { this._hp = this._hp || {}; this._hp[type] = fn; },
      });
    })(HANDLER_PROPS[hpI]);
  }
  // ---- 输入框（摩天轮祝福 / 岛上立牌 / 内测密码）----
  // 抖音小游戏没有网页输入框，tt.showKeyboard 在多数机型 / 模拟器里不弹（真机实测
  // 内测密码根本没法输入）。这里直接画一套游戏内键盘，点输入框就在弹窗里展开，
  // 不依赖任何宿主 API。
  var kbEl = null, kbInput = null, kbMode = 'en', zhPage = 0;
  // 【fix598】中文输入：抖音宿主没有可用的系统 IME，这里内置一个可选汉字面板，
  // 中/EN 一键切换，覆盖祝福、命名、留言等所有输入框。
  var ZH_PHRASES = ['平安喜乐', '身体健康', '万事如意', '心想事成', '吉祥如意',
    '阖家幸福', '一帆风顺', '步步高升', '笑口常开', '岁岁平安'];
  var ZH_CHARS = Array.from(new Set((
    '平安喜乐身体健康万事如意心想事成恭喜发财吉祥如意福寿安康阖家幸福一帆风顺步步高升前程似锦' +
    '龙马精神吉星高照五福临门笑口常开岁岁平安年年有余招财进宝花开富贵喜气洋洋团团圆圆和和美美' +
    '顺顺利利平平安安健健康康快快乐乐开开心心圆圆满满幸幸福福甜甜蜜蜜长长久久恩恩爱爱美美满满' +
    '的一是不了在有人我他这中大上个来国到说们为子和你地出也就对生能而要她会着没看去道过自己得那年与把被让从向给以于' +
    '上下左右前后里外中间高低大小长短多少远近新旧好坏快慢冷热明暗早晚春夏秋冬东南西北日月星辰山水火木金土雨雪风云花草树林鸟鱼虫兽' +
    '爸妈儿女兄弟姐妹爷爷奶奶外公外婆朋友老师同学你好谢谢再见欢迎对不起没关系请' +
    '王李张刘陈杨黄赵吴周徐孙马朱胡林郭何高罗郑梁谢宋唐许韩冯邓曹彭曾萧田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦傅方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤' +
    '城市自由人游戏玩家勇士英雄战士法师射手刺客坦克治疗辅助装备武器技能等级经验金币钻石商店背包任务地图探索冒险战斗胜利失败成功加油厉害牛棒赞酷美丽善良勇敢聪明勤劳坚强温柔可爱漂亮帅气开心快乐伤心难过生气害怕惊讶惊喜感动'
  ).split(''))).join('');
  var ZH_PAGE = 40;
  function hideKb() {
    if (kbEl && kbEl.parentNode) kbEl.parentNode.removeChild(kbEl);
    kbEl = null; kbInput = null; kbMode = 'en'; zhPage = 0; VERSION++; hudDirty = true;
  }
  function rebuildKb() {
    if (!kbInput || !kbInput.parentNode) return;
    if (kbEl && kbEl.parentNode) kbEl.parentNode.removeChild(kbEl);
    var wrap = buildKbWrap();
    kbInput.parentNode.appendChild(wrap);
    kbEl = wrap;
    VERSION++; hudDirty = true;
  }
  function kbType(ch) {
    var inp = kbInput;
    if (!inp) return;
    if (ch === '中') { kbMode = 'zh'; zhPage = 0; rebuildKb(); return; }
    if (ch === 'EN') { kbMode = 'en'; rebuildKb(); return; }
    if (ch === '拼') { kbSwitchToSystem(); return; }   // 【fix633】切到系统键盘（带拼音 IME）
    if (ch === '◀') { zhPage = Math.max(0, zhPage - 1); rebuildKb(); return; }
    if (ch === '▶') {
      var total = Math.max(1, Math.ceil(ZH_CHARS.length / ZH_PAGE));
      zhPage = Math.min(total - 1, zhPage + 1); rebuildKb(); return;
    }
    var v = String(inp.value || '');
    if (ch === '收起') { hideKb(); return; }
    if (ch === '⌫') v = v.slice(0, v.length - 1);
    else {
      var ml = parseInt(inp._attrs.maxlength, 10);
      if (!(ml > 0) || v.length < ml) v += ch;
    }
    inp.value = v;
    VERSION++; TEXT_VERSION++; hudDirty = true;
    try { fireTo(inp, makeEvent('input', inp, 0, 0, [], [])); } catch (eI) {}
  }
  function buildKbWrap() {
    var wrap = new El('div');
    wrap.className = 'cf-kb';
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;margin-top:8px;align-self:stretch;';
    function addRow(items, opt) {
      opt = opt || {};
      var row = new El('div');
      row.style.cssText = 'display:flex;gap:4px;' + (opt.wrap ? 'flex-wrap:wrap;' : '');
      for (var i = 0; i < items.length; i++) {
        (function (ch) {
          var key = new El('div');
          var isLabel = typeof ch === 'string' && /^\d+\/\d+$/.test(ch);
          var isPhrase = !isLabel && ch.length > 1;
          var h = opt.h || 26;
          var bg = '#2b2447';
          if (isLabel) bg = '#1c1730';
          else if (ch === '收起') bg = '#4a3b78';
          else if (ch === '⌫') bg = '#5a3350';
          else if (ch === '中' || ch === 'EN' || ch === '◀' || ch === '▶' || ch === '拼') bg = '#3a2f63';
          else if (isPhrase) bg = '#3d2f5f';
          key.style.cssText = 'flex:1;min-width:0;height:' + h + 'px;line-height:' + h + 'px;border-radius:6px;' +
            'background:' + bg + ';color:#e6dcff;font:' + (isPhrase ? 'bold 12px' : (isLabel ? 'bold 11px' : 'bold 15px')) +
            ' sans-serif;text-align:center;' + (isLabel ? 'pointer-events:none;' : '');
          key.textContent = ch;
          if (!isLabel) key.addEventListener('touchstart', function (e) {
            if (e && e.preventDefault) e.preventDefault();
            kbType(ch);
          });
          row.appendChild(key);
        })(items[i]);
      }
      wrap.appendChild(row);
    }
    if (kbMode === 'zh') {
      addRow(ZH_PHRASES.slice(0, 5), { h: 24 });
      if (ZH_PHRASES.length > 5) addRow(ZH_PHRASES.slice(5, 10), { h: 24 });
      var total = Math.max(1, Math.ceil(ZH_CHARS.length / ZH_PAGE));
      if (zhPage >= total) zhPage = total - 1;
      var start = zhPage * ZH_PAGE;
      var pageChars = ZH_CHARS.slice(start, start + ZH_PAGE);
      for (var r = 0; r < 5; r++) {
        var rowItems = pageChars.slice(r * 8, r * 8 + 8);
        if (!rowItems.length) break;
        addRow(rowItems, { h: 28 });
      }
      addRow(['◀', String(zhPage + 1) + '/' + total, '▶', '⌫', '拼', 'EN', '收起'], { h: 26 });
    } else {
      addRow(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
      addRow(['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p']);
      addRow(['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '⌫']);
      addRow(['中', '拼', 'z', 'x', 'c', 'v', 'b', 'n', 'm', '收起']);
    }
    return wrap;
  }
  // 【fix633·键盘】唤起系统键盘（手机自带拼音 IME）。true=已调用；
  // 调用后挂回退定时器：700ms 内系统键盘无任何输入响应 → 回退自绘键盘。
  function trySysKb(inp) {
    var tried = false;
    try {
      if (typeof tt !== 'undefined' && tt && tt.showKeyboard) {
        var ml = inp && parseInt(inp._attrs && inp._attrs.maxlength, 10);
        tt.showKeyboard({ defaultValue: (inp && inp.value) || '', maxLength: ml > 0 ? ml : 140, multiple: false, confirmType: 'done' });
        tried = true;
      }
    } catch (e) { tried = false; }
    if (tried) {
      G.__sysKbFired = false;
      if (G.__kbFallbackT) { clearTimeout(G.__kbFallbackT); G.__kbFallbackT = null; }
      G.__kbFallbackT = setTimeout(function () {
        G.__kbFallbackT = null;
        if (G.__activeInput === inp && !G.__sysKbFired) {
          try { if (typeof tt !== 'undefined' && tt && tt.hideKeyboard) tt.hideKeyboard(); } catch (eK) {}
          showKb(inp);
        }
      }, 700);
    }
    return tried;
  }
  function kbSwitchToSystem() {
    var inp = kbInput;
    hideKb();
    if (!trySysKb(inp)) showKb(inp);
  }
  function showKb(inp) {
    hideKb();
    if (!inp || !inp.parentNode) return;
    kbMode = 'en'; zhPage = 0; kbInput = inp;
    var wrap = buildKbWrap();
    inp.parentNode.appendChild(wrap);
    kbEl = wrap;
    VERSION++; hudDirty = true;
  }
  El.prototype.focus = function () {
    documentObj.activeElement = this;
    G.__activeInput = this;
    if (G.__kbFallbackT) { clearTimeout(G.__kbFallbackT); G.__kbFallbackT = null; }
    // 【fix633·键盘】优先系统键盘（拼音 IME）；不弹/不响应才回退自绘键盘
    if (!trySysKb(this)) {
      try { if (typeof tt !== 'undefined' && tt && tt.hideKeyboard) tt.hideKeyboard(); } catch (eK) {}
      showKb(this);
    }
    if (this._listeners.focus) fireTo(this, makeEvent('focus', this, 0, 0, [], []));
  };
  El.prototype.blur = function () {
    if (G.__activeInput === this) G.__activeInput = null;
    if (G.__kbFallbackT) { clearTimeout(G.__kbFallbackT); G.__kbFallbackT = null; }   // 【fix633】清回退定时器
    try { if (typeof tt !== 'undefined' && tt && tt.hideKeyboard) tt.hideKeyboard(); } catch (eK) {}   // 【fix633】收起系统键盘
    hideKb();
    if (this._listeners.blur) fireTo(this, makeEvent('blur', this, 0, 0, [], []));
  };
  El.prototype.addEventListener = function (type, fn) {
    if (!fn) return;
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  };
  El.prototype.removeEventListener = function (type, fn) {
    var arr = this._listeners[type];
    if (!arr) return;
    var i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  };
  El.prototype.dispatchEvent = function (ev) {
    fire(this, ev);
    return true;
  };
  El.prototype.getBoundingClientRect = function () {
    var b = this._box || { x: 0, y: 0, w: 0, h: 0 };
    return { left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h, width: b.w, height: b.h, x: b.x, y: b.y };
  };
  Object.defineProperty(El.prototype, 'offsetWidth', { get: function () { return this._box ? this._box.w : 0; } });
  Object.defineProperty(El.prototype, 'offsetHeight', { get: function () { return this._box ? this._box.h : 0; } });
  Object.defineProperty(El.prototype, 'clientWidth', { get: function () { return this._box ? this._box.w : 0; } });
  Object.defineProperty(El.prototype, 'clientHeight', { get: function () { return this._box ? this._box.h : 0; } });
  Object.defineProperty(El.prototype, 'offsetLeft', { get: function () { return this._box ? this._box.x : 0; } });
  Object.defineProperty(El.prototype, 'offsetTop', { get: function () { return this._box ? this._box.y : 0; } });
  Object.defineProperty(El.prototype, 'value', {
    get: function () { return this._value == null ? '' : this._value; },
    set: function (v) { this._value = String(v); TEXT_VERSION++; },
  });
  Object.defineProperty(El.prototype, 'hidden', {
    get: function () { return this.style.display === 'none'; },
    set: function (v) { this.style.display = v ? 'none' : ''; },
  });
  Object.defineProperty(El.prototype, 'width', {
    get: function () { return this._canvas ? this._canvas.width : (parseFloat(this._attrs.width) || 0); },
    set: function (v) { if (this._canvas) this._canvas.width = v | 0; this._attrs.width = v; },
  });
  Object.defineProperty(El.prototype, 'height', {
    get: function () { return this._canvas ? this._canvas.height : (parseFloat(this._attrs.height) || 0); },
    set: function (v) { if (this._canvas) this._canvas.height = v | 0; this._attrs.height = v; },
  });
  El.prototype.getContext = function (type, opts) {
    if (!this._canvas) return null;
    try { return this._canvas.getContext(type, opts); } catch (e) { return null; }
  };
  // 注意：focus/blur 在输入框那一节已经实现（会展开游戏内键盘），这里不能再覆盖，
  // 否则输入框又变回"点不动、打不了字"。
  El.prototype.querySelector = function (sel) {
    var r = queryAll(sel, this);
    return r.length ? r[0] : null;
  };
  El.prototype.querySelectorAll = function (sel) { return queryAll(sel, this); };
  El.prototype.getElementsByTagName = function (tag) { return queryAll(String(tag), this); };
  El.prototype.contains = function (node) {
    var n = node;
    while (n) { if (n === this) return true; n = n.parentNode; }
    return false;
  };
  // closest / matches：游戏主逻辑大量使用（isUiTouch 判断点击是不是落在 UI 上），
  // 缺少 closest 时所有 HUD 点击都会被当成"点了场景"，摇杆被误拉起来、按钮还点不动。
  El.prototype.matches = function (sel) {
    var groups = String(sel).split(',');
    for (var g = 0; g < groups.length; g++) {
      var items = tokenizeSelector(groups[g]);
      if (!items.length) continue;
      var base = items[items.length - 1];
      if (base.p.pseudo) continue;
      if (matchSimplePart(this, base.p) && (items.length === 1 || matchItemChain(this, items))) return true;
    }
    return false;
  };
  El.prototype.closest = function (sel) {
    var n = this;
    while (n && n.nodeType === 1) {
      if (n.matches && n.matches(sel)) return n;
      n = n.parentNode;
    }
    return null;
  };
  El.prototype.click = function () { dispatch('click', this, 0, 0); };

  function parseHTMLFragment(html, parent) {
    var stack = [parent];
    var i = 0;
    var len = html.length;
    var buf = '';
    function flush() {
      if (!buf) return;
      var txt = buf.replace(/\s+/g, ' '); // HTML 空白折叠
      if (txt) {
        var cur = stack[stack.length - 1];
        cur._text = (cur._text || '') + txt;
        (cur._segments = cur._segments || []).push({ t: txt });
      }
      buf = '';
    }
    while (i < len) {
      var lt = html.indexOf('<', i);
      if (lt < 0) { buf += html.slice(i); break; }
      buf += html.slice(i, lt);
      if (html.substr(lt, 4) === '<!--') {
        var ce = html.indexOf('-->', lt + 4);
        i = ce < 0 ? len : ce + 3;
        continue;
      }
      var gt = html.indexOf('>', lt);
      if (gt < 0) { buf += html.slice(lt); break; }
      var raw = html.slice(lt + 1, gt);
      i = gt + 1;
      if (raw.charAt(0) === '/') {
        flush();
        var tag = raw.slice(1).trim().toLowerCase();
        for (var s = stack.length - 1; s > 0; s--) {
          if (stack[s].tagName === tag.toUpperCase()) { stack.length = s; break; }
        }
        continue;
      }
      flush();
      var selfClose = /\/$/.test(raw);
      raw = raw.replace(/\/$/, '');
      var tm = /^([a-zA-Z][\w-]*)/.exec(raw);
      if (!tm) continue;
      var tagName = tm[1].toLowerCase();
      var el = new El(tagName);
      // 属性
      var attrRe = /([\w:-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g, am;
      var rest = raw.slice(tagName.length);
      while ((am = attrRe.exec(rest))) {
        var k = am[1];
        if (k === tagName) continue;
        var v = am[3] != null ? am[3] : (am[4] != null ? am[4] : (am[5] != null ? am[5] : ''));
        el._attrs[k] = v;
        if (k === 'id') el.id = v;
        if (k === 'class') el.className = v;
        if (k === 'style') { var d = parseDecls(v); for (var kk in d) if (d.hasOwnProperty(kk)) el.style._p[kk] = d[kk]; }
        if (k === 'width' && el._canvas) el._canvas.width = parseInt(v, 10) || 300;
        if (k === 'height' && el._canvas) el._canvas.height = parseInt(v, 10) || 150;
        if (k === 'value') el._value = v;
        if (/^on[a-z]+$/.test(k)) el[k] = v;   // 内联事件属性 onclick="..."
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClose && !VOID[tagName]) stack.push(el);
    }
    flush();
  }

  // ============ 文档 ============
  var body = new El('body');
  var html = new El('html');
  var head = new El('head');
  html.appendChild(head);
  html.appendChild(body);

  var documentListeners = {};
  var windowListeners = {};

  var documentObj = {
    nodeType: 9,
    readyState: 'complete',
    documentElement: html,
    body: body,
    head: head,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    createElement: function (tag) { return createEl(String(tag)); },
    createElementNS: function (ns, tag) { return createEl(String(tag), true); },
    createDocumentFragment: function () { return new El('fragment'); },
    createTextNode: function (t) { var e = new El('text'); e._text = String(t); return e; },
    getElementById: function (id) { return idMap[id] || null; },
    querySelector: function (sel) { var list = queryAll(sel); return list.length ? list[0] : null; },
    querySelectorAll: function (sel) { return queryAll(sel); },
    getElementsByClassName: function (c) { return queryAll('.' + c); },
    addEventListener: function (t, fn) { (documentListeners[t] = documentListeners[t] || []).push(fn); },
    removeEventListener: function (t, fn) { var a = documentListeners[t]; if (a) { var i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
    dispatchEvent: function (ev) { fireTo(documentObj, ev); return true; },
    write: function () {},
    getComputedStyle: function (el) { return computedStyle(el) || {}; },
    execCommand: function () { return false; },
  };

  var nsCanvasUsed = false;
  function createEl(tag, viaNS) {
    if (tag.toLowerCase() === 'canvas' && viaNS && !nsCanvasUsed) {
      nsCanvasUsed = true;
      return mainCanvasEl;
    }
    return new El(tag);
  }

  function queryAll(sel, root) {
    sel = String(sel).trim();
    var out = [];
    if (!sel) return out;
    // 选择器列表（逗号）：逐个匹配后合并
    var groups = sel.split(',');
    for (var gi = 0; gi < groups.length; gi++) {
      var items = tokenizeSelector(groups[gi]);
      if (!items.length) continue;
      if (items[items.length - 1].p.pseudo) continue;   // 伪元素不是真实节点
      var pool;
      if (root) {
        pool = [];
        (function walk(n) {
          for (var i = 0; i < n.children.length; i++) {
            var c = n.children[i];
            if (c.nodeType !== 1) continue;
            pool.push(c);
            walk(c);
          }
        })(root);
      } else {
        pool = allEls.slice();
      }
      var matches = [];
      for (var pi = 0; pi < pool.length; pi++) {
        if (matchItemChain(pool[pi], items)) matches.push(pool[pi]);
      }
      for (var mi = 0; mi < matches.length; mi++) if (out.indexOf(matches[mi]) < 0) out.push(matches[mi]);
    }
    return out;
  }

  // 用带组合符的 items 链匹配元素（支持后代 / 子元素）
  function matchItemChain(el, items) {
    var last = items[items.length - 1];
    if (!matchSimplePart(el, last.p)) return false;
    var node = el.parentNode;
    for (var i = items.length - 2; i >= 0; i--) {
      var comb = items[i + 1].comb;
      var part = items[i].p;
      if (comb === 'child') {
        if (!node || node.nodeType !== 1 || !matchSimplePart(node, part)) return false;
        node = node.parentNode;
      } else {
        var found = false;
        while (node && node.nodeType === 1) {
          if (matchSimplePart(node, part)) { found = true; node = node.parentNode; break; }
          node = node.parentNode;
        }
        if (!found) return false;
      }
    }
    return true;
  }

  // ============ 样式计算 ============
  var DEFAULT_TAGS = {
    DIV: 'block', BODY: 'block', HTML: 'block', P: 'block', H1: 'block', H2: 'block', H3: 'block', H4: 'block',
    UL: 'block', LI: 'block', SPAN: 'inline', B: 'inline', I: 'inline', SMALL: 'inline', EM: 'inline', STRONG: 'inline',
    CANVAS: 'inline-block', INPUT: 'inline-block', BUTTON: 'inline-block', IMG: 'inline-block',
  };
  var INHERIT_PROPS = ['color', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'textAlign', 'letterSpacing', 'whiteSpace', 'visibility', 'cursor'];

  var rootCS = {
    display: 'block', color: 'rgb(255,255,255)', fontSize: '14px', fontFamily: 'sans-serif', fontWeight: '400',
    lineHeight: 'normal', textAlign: 'left', letterSpacing: '0px', whiteSpace: 'normal', visibility: 'visible',
    opacity: '1', pointerEvents: 'auto', position: 'static', zIndex: 'auto',
  };

  function matchRule(el, rule) {
    return matchItemChain(el, rule.items);
  }

  // 收集所有可能匹配该元素的规则（按 id/class/tag/通配 建索引，避免全表扫描）
  function collectRules(el) {
    var list = [];
    if (el.id && ruleIndex.id[el.id]) list = list.concat(ruleIndex.id[el.id]);
    var cls = el.className ? el.className.split(/\s+/) : [];
    for (var i = 0; i < cls.length; i++) if (ruleIndex.cls[cls[i]]) list = list.concat(ruleIndex.cls[cls[i]]);
    if (ruleIndex.tag[el.tagName.toLowerCase()]) list = list.concat(ruleIndex.tag[el.tagName.toLowerCase()]);
    if (ruleIndex.any.length) list = list.concat(ruleIndex.any);
    list.sort(function (a, b) { return a.spec - b.spec || a.order - b.order; });
    return list;
  }

  // 伪元素（::before / ::after）样式：继承宿主元素的可继承属性，再叠加匹配的伪元素规则。
  function pseudoStyle(el, which) {
    if (!el._pcs) el._pcs = {};
    var cached = el._pcs[which];
    if (cached && cached.ver === VERSION) return cached.cs;
    var base = computedStyle(el);
    var cs = {};
    for (var i = 0; i < INHERIT_PROPS.length; i++) {
      var k = INHERIT_PROPS[i];
      if (base[k] != null) cs[k] = base[k];
    }
    cs.position = 'absolute';
    cs.display = 'block';
    cs.opacity = '1';
    cs.overflow = 'visible';
    var list = collectRules(el);
    for (var j = 0; j < list.length; j++) {
      var last = list[j].items[list[j].items.length - 1];
      if (last.p.pseudo !== which) continue;
      if (!matchRule(el, list[j])) continue;
      var d = list[j].decls;
      for (var dk in d) if (d.hasOwnProperty(dk)) cs[dk] = d[dk];
    }
    el._pcs[which] = { cs: cs, ver: VERSION };
    return cs;
  }

  // 把 var(--x, fallback) 换成实际值（#scopeOverlay 的十字用了 --sx/--sy）
  function substVars(value, el) {
    if (value == null) return value;
    var s = String(value);
    if (s.indexOf('var(') < 0) return s;
    return s.replace(/var\(\s*--([\w-]+)\s*(?:,\s*([^)]*))?\)/g, function (_, name, fb) {
      var v = el && el.style._p[camel(name)];
      if (v == null || v === '') v = fb != null ? fb : '';
      return v;
    });
  }

  function computedStyle(el) {
    if (el._cs && el._csVer === VERSION) return el._cs;
    var parentCS = (el.parentNode && el.parentNode.nodeType === 1) ? computedStyle(el.parentNode) : rootCS;
    var cs = {};
    var i;
    for (i = 0; i < INHERIT_PROPS.length; i++) {
      var k = INHERIT_PROPS[i];
      if (parentCS[k] != null) cs[k] = parentCS[k];
    }
    if (!cs.fontSize) cs.fontSize = '14px';
    if (!cs.color) cs.color = 'rgb(255,255,255)';
    if (!cs.fontFamily) cs.fontFamily = 'sans-serif';
    cs.display = DEFAULT_TAGS[el.tagName] || 'block';
    cs.position = 'static';
    cs.opacity = '1';
    cs.pointerEvents = 'auto';
    cs._peSet = false;   // pointer-events 是否在样式里显式声明过（hitTest 判定用）
    cs.zIndex = 'auto';
    cs.overflow = 'visible';
    cs.visibility = 'visible';

    // 规则
    var list = collectRules(el);
    for (i = 0; i < list.length; i++) {
      if (list[i].items[list[i].items.length - 1].p.pseudo) continue;
      if (matchRule(el, list[i])) {
        var d = list[i].decls;
        for (var dk in d) if (d.hasOwnProperty(dk) && dk !== '__imp') {
          if (dk === 'pointerEvents') cs._peSet = true;
          cs[dk] = d[dk];
        }
      }
    }
    // 内联
    for (var ik in el.style._p) if (el.style._p.hasOwnProperty(ik)) {
      if (ik === 'pointerEvents') cs._peSet = true;
      cs[ik] = el.style._p[ik];
    }
    // !important 规则最后覆盖（优先级高于普通声明和内联样式）
    for (i = 0; i < list.length; i++) {
      if (list[i].items[list[i].items.length - 1].p.pseudo) continue;
      var impD = list[i].decls.__imp;
      if (!impD) continue;
      if (matchRule(el, list[i])) {
        for (var ik2 in impD) if (impD.hasOwnProperty(ik2)) {
          if (ik2 === 'pointerEvents') cs._peSet = true;
          cs[ik2] = impD[ik2];
        }
      }
    }

    // font 简写：font: bold 17px/96px sans-serif
    // 关键：行高带 px 时必须保留单位。旧实现把 "96px" 存成裸数字 96，
    // lineHeightOf 再按"无单位=倍数"算成 96×17px → 文字被画到按钮下方 800px 外，
    // 表现就是攻击/跳/疾跑这些圆按钮里一个字都没有。
    if (cs.font) {
      var fm = /(\d+(?:\.\d+)?)px(?:\s*\/\s*([\d.]+)(px)?)?\s*(.*)$/.exec(cs.font);
      if (fm) {
        cs.fontSize = fm[1] + 'px';
        if (fm[2]) {
          if (fm[3]) cs.lineHeight = fm[2] + 'px';
          else if (/^\d+$/.test(fm[2]) && parseFloat(fm[2]) >= 4) cs.lineHeight = fm[2] + 'px';
          else cs.lineHeight = fm[2];
        }
        if (fm[4]) cs.fontFamily = fm[4];
        var fw = /(bold|bolder|lighter|\d{3})/.exec(cs.font);
        if (fw) cs.fontWeight = fw[1];
      }
    }
    if (cs.whiteSpace === 'nowrap') cs.whiteSpace = 'nowrap';
    el._cs = cs;
    el._csVer = VERSION;
    return cs;
  }

  // ============ 布局 ============
  function boxSizing(cs) { return cs.boxSizing === 'border-box'; }
  function pxOr(v, cs) { var r = resolveLen(v, null, fontSizeOf(cs)); return r == null ? 0 : r; }
  function fontSizeOf(cs) { return resolveLen(cs.fontSize, null, ROOT_FONT) || ROOT_FONT; }
  function fontString(cs) {
    var size = fontSizeOf(cs);
    var weight = cs.fontWeight === 'bold' ? 'bold' : (cs.fontWeight === 'bolder' ? 'bold' : (cs.fontWeight === 'lighter' ? '300' : (cs.fontWeight && /^\d+$/.test(cs.fontWeight) ? cs.fontWeight : 'normal')));
    var family = cs.fontFamily || 'sans-serif';
    return weight + ' ' + size + 'px ' + family;
  }
  function lineHeightOf(cs) {
    var lh = cs.lineHeight;
    if (!lh || lh === 'normal') return fontSizeOf(cs) * 1.3;
    var lhNum = parseFloat(lh);
    if (/^[\d.]+$/.test(String(lh).trim())) return fontSizeOf(cs) * lhNum;
    return resolveLen(lh, null, fontSizeOf(cs)) || fontSizeOf(cs) * 1.3;
  }
  function padOf(cs, side) {
    var base = fontSizeOf(cs);
    if (side === 'Top' || side === 'Bottom') {
      if (cs['padding' + side] != null) return resolveLen(cs['padding' + side], VH, base) || 0;
      if (cs.padding != null) {
        var p = String(cs.padding).split(/\s+/);
        if (p.length === 1) return resolveLen(p[0], VH, base) || 0;
        if (p.length === 2) return resolveLen(p[0], VH, base) || 0;
        if (p.length === 3) return resolveLen(p[side === 'Top' ? 0 : 2], VH, base) || 0;
        if (p.length === 4) return resolveLen(p[side === 'Top' ? 0 : 2], VH, base) || 0;
      }
      return 0;
    }
    if (cs['padding' + side] != null) return resolveLen(cs['padding' + side], VW, base) || 0;
    if (cs.padding != null) {
      var q = String(cs.padding).split(/\s+/);
      if (q.length === 1) return resolveLen(q[0], VW, base) || 0;
      if (q.length === 2) return resolveLen(q[1], VW, base) || 0;
      if (q.length === 3) return resolveLen(q[1], VW, base) || 0;
      if (q.length === 4) return resolveLen(q[side === 'Left' ? 3 : 1], VW, base) || 0;
    }
    return 0;
  }
  function marginOf(cs, side) {
    var key = 'margin' + side;
    if (cs[key] != null) return resolveLen(cs[key], side === 'Left' || side === 'Right' ? VW : VH, fontSizeOf(cs)) || 0;
    if (cs.margin != null) {
      var p = String(cs.margin).split(/\s+/);
      var idx = { Top: 0, Right: 1, Bottom: 2, Left: 3 }[side];
      if (p.length === 1) return resolveLen(p[0], VW, fontSizeOf(cs)) || 0;
      if (p.length === 2) return resolveLen(p[idx < 2 ? 0 : 1], VW, fontSizeOf(cs)) || 0;
      if (p.length === 3) return resolveLen(p[idx === 0 ? 0 : (idx === 1 ? 1 : 2)], VW, fontSizeOf(cs)) || 0;
      if (p.length === 4) return resolveLen(p[idx], VW, fontSizeOf(cs)) || 0;
    }
    return 0;
  }
  function borderW(cs) {
    var b = cs.borderWidth;
    if (!b && cs.border) {
      var m = /(\d+(?:\.\d+)?)px/.exec(cs.border);
      if (m) return parseFloat(m[1]);
      if (/thin/.test(cs.border)) return 1;
    }
    if (b) return pxOr(b, cs);
    return 0;
  }
  function radiusOf(cs) {
    var r = cs.borderRadius;
    if (!r) return 0;
    var m = /(\d+(?:\.\d+)?)/.exec(String(r));
    if (!m) return 0;
    var n = parseFloat(m[1]);
    if (/%$/.test(String(r).trim())) return n; // 百分比圆角按比例画时再换算
    return resolveLen(String(r), null, fontSizeOf(cs)) || 0;
  }

  var measureCtx = null;
  function ensureMeasure() {
    if (!measureCtx) {
      var cv = tt.createCanvas();
      cv.width = 8; cv.height = 8;
      measureCtx = cv.getContext('2d');
    }
    return measureCtx;
  }

  function measureTextWidth(text, cs) {
    var ctx = ensureMeasure();
    ctx.font = fontString(cs);
    return ctx.measureText(text).width + (parseFloat(cs.letterSpacing) || 0) * Math.max(0, text.length - 1);
  }

  function wrapText(text, cs, maxW) {
    var lines = [];
    var paras = String(text).split('\n');
    var nowrap = cs.whiteSpace === 'nowrap';
    for (var p = 0; p < paras.length; p++) {
      var s = paras[p];
      if (!s) { lines.push(''); continue; }
      if (nowrap || maxW == null) { lines.push(s); continue; }
      var line = '';
      // 按"码点"切分：emoji 是代理对，按 UTF-16 单元切会被拆成两半，
      // 宽度不够时会多折一行（成就标题/图标行高度翻倍就是这么来的）
      var chars = s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
      for (var i = 0; i < chars.length; i++) {
        var ch = chars[i];
        var test = line + ch;
        if (measureTextWidth(test, cs) > maxW && line) {
          lines.push(line);
          line = ch;
        } else {
          line = test;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  function contentSize(el, cs, maxW) {
    // 文本尺寸（直接文本）
    // 纯空白文本节点（换行/缩进）在块级布局里不产生行高，否则每个带缩进的容器都会多出一行高度
    var text = (el._text && String(el._text).trim()) ? el._text : '';
    // <input> 没有文本子节点（内容在 value / placeholder 里），不补上的话内容高度是 0，
    // 输入框只剩上下 padding（实测 24px），字会溢出到框外，看着像"输入不了"。
    if (el.tagName === 'INPUT' && !text) {
      text = el.value || el.getAttribute('placeholder') || '';
    }
    var lines = text ? wrapText(text, cs, maxW) : [];
    var lh = lineHeightOf(cs);
    var h = lines.length * lh;
    var w = 0;
    for (var i = 0; i < lines.length; i++) w = Math.max(w, measureTextWidth(lines[i], cs));
    // 子元素（静态流）
    if (el.children.length) {
      var cy = 0, cw = 0;
      // 有自身文字时，行内子元素（<b>/<span>）的文字已经并进上面的文本流里，
      // 不能再把它们的行高累加一遍，否则每段说明文字高度翻倍、行距看起来很怪。
      var foldInline = !!String(text).trim();
      // flex 横向：高度取最高子项；纵向/普通块：累加
      var flexRow = cs.display === 'flex' && !(cs.flexDirection && String(cs.flexDirection).indexOf('column') === 0);
      // flex-wrap:wrap 的容器高度 = 各行高度之和（成就卡片网格）
      var flexWrapRow = flexRow && cs.flexWrap === 'wrap';
      var wrapGap = flexWrapRow ? (resolveLen(cs.gap, maxW, fontSizeOf(cs)) || 0) : 0;
      var wrapLineW = 0, wrapLineH = 0, wrapDone = 0;
      for (var c = 0; c < el.children.length; c++) {
        var ch = el.children[c];
        if (ch.nodeType !== 1) continue;
        var ccs = computedStyle(ch);
        if (ccs.display === 'none') continue;
        if (ccs.position === 'absolute' || ccs.position === 'fixed') continue; // 脱离文档流，不撑高父级
        if (foldInline && ccs.display !== 'block' && ccs.display !== 'flex' && ccs.display !== 'grid') continue;
        var cb = ch._box;
        var chPadW = padOf(ccs, 'Left') + padOf(ccs, 'Right') + borderW(ccs) * 2;
        var chPadH = padOf(ccs, 'Top') + padOf(ccs, 'Bottom') + borderW(ccs) * 2;
        var chH, chW;
        if (!cb || cb.w < 1) {
          // 这个子元素还从没被排过（祖先 display:none 时整棵子树不参与布局），
          // 直接读 _box 会拿到 0 高度/0 宽度，于是文字按 0 宽逐字折行、
          // 父容器高度被撑大且不会自动收敛。这里现场递归算一次内容尺寸。
          var sz2 = contentSize(ch, ccs, maxW == null ? null : Math.max(0, maxW - chPadW));
          chW = sz2.w + chPadW;
          chH = sz2.h + chPadH;
        } else {
          chW = cb.w; chH = cb.h;
        }
        var chHOuter = chH + marginOf(ccs, 'Top') + marginOf(ccs, 'Bottom');
        if (flexWrapRow) {
          var addW2 = chW + (wrapLineW > 0 ? wrapGap : 0);
          if (wrapLineW > 0 && maxW != null && wrapLineW + addW2 > maxW) {
            wrapDone += wrapLineH + wrapGap; wrapLineW = 0; wrapLineH = 0; addW2 = chW;
          }
          wrapLineW += addW2;
          if (chHOuter > wrapLineH) wrapLineH = chHOuter;
        } else if (flexRow) { if (chHOuter > cy) cy = chHOuter; }
        else cy += chHOuter;
        cw = Math.max(cw, chW);
      }
      if (flexWrapRow) cy = wrapDone + wrapLineH;
      h += cy;
      w = Math.max(w, cw);
    }
    return { w: w, h: h, lines: lines, lh: lh };
  }

  function layoutEl(el, cx, cy, cw, ch, containing, isFlexItem, fixedW, fixedH) {
    var cs = computedStyle(el);
    var box = el._box;
    if (el._forceHidden || cs.display === 'none' || cs.visibility === 'hidden') {
      box.visible = false;
      return;
    }
    box.visible = true;
    var padT = padOf(cs, 'Top'), padB = padOf(cs, 'Bottom'), padL = padOf(cs, 'Left'), padR = padOf(cs, 'Right');
    var bw = borderW(cs);
    var innerW = cw - padL - padR - bw * 2;
    if (innerW < 0) innerW = 0;

    var wSpec = resolveLen(cs.width, cw, fontSizeOf(cs));
    var hSpec = resolveLen(cs.height, ch, fontSizeOf(cs));
    var minW = resolveLen(cs.minWidth, cw, fontSizeOf(cs));
    var maxW = resolveLen(cs.maxWidth, cw, fontSizeOf(cs));
    var minH = resolveLen(cs.minHeight, ch, fontSizeOf(cs));
    var maxH = resolveLen(cs.maxHeight, ch, fontSizeOf(cs));

    var contentMaxW = (wSpec != null ? wSpec - padL - padR - bw * 2 : innerW);
    var size = contentSize(el, cs, contentMaxW);

    var w = fixedW != null ? fixedW : (wSpec != null ? wSpec : (size.w + padL + padR + bw * 2));
    // 普通块级元素 width:auto → 撑满父级内容宽（#hud 里的 #stars 等靠这个居中）
    // 注意：这里必须用参数 cw（父级内容宽）。旧代码写的是 contentW —— 那是本函数后面
    // 才声明的局部变量，因变量提升此刻是 undefined，于是所有 width:auto 的块级元素
    // 宽度全变成 NaN，连带子元素、flex 行、设置页、角色属性页全部错位/文字竖排。
    // flex/grid 容器本身也是块级；flex item 例外（CSS 里是"收缩包裹"）。
    if (wSpec == null && !isFlexItem && cs.position !== 'absolute' && cs.position !== 'fixed' &&
      (cs.display === 'block' || cs.display === 'flex' || cs.display === 'grid')) {
      w = cw - marginOf(cs, 'Left') - marginOf(cs, 'Right');
      if (w < 0) w = 0;
    }
    if (minW != null && w < minW) w = minW;
    if (maxW != null && w > maxW) w = maxW;
    var h = fixedH != null ? fixedH : (hSpec != null ? hSpec : (size.h + padT + padB + bw * 2));
    // 绝对定位且没写高度 = CSS 的"收缩包裹"：高度由子元素撑开。
    // 旧实现只能吃上一帧的子元素尺寸，第一帧是 0 → 底栏（地图底下那排 人物属性/成就/设置）
    // 被算成 12px 高并定位到屏幕外，玩家看到的就是"设置按钮没有加上"。
    if (fixedH == null && hSpec == null && (cs.position === 'absolute' || cs.position === 'fixed')) {
      var ownW = w - padL - padR - bw * 2;
      if (ownW < 0) ownW = 0;
      // 横向 flex（如地图底栏）高度 = 最高的子项，而不是累加；
      // 旧实现一律累加，底栏被算成 162px 高，按钮整体上移、提示文字位置错乱。
      var isRowFlex = cs.display === 'flex' && !(cs.flexDirection && String(cs.flexDirection).indexOf('column') === 0);
      var mh = 0, hasFlowKid = false;
      for (var mc = 0; mc < el.children.length; mc++) {
        var mck = el.children[mc];
        if (mck.nodeType !== 1) continue;
        var mkcs = computedStyle(mck);
        if (mkcs.display === 'none') continue;
        if (mkcs.position === 'absolute' || mkcs.position === 'fixed') continue;
        hasFlowKid = true;
        layoutEl(mck, 0, 0, ownW, 2048, { x: 0, y: 0, w: ownW, h: 2048 }, isRowFlex);
        var mbb = mck._box;
        var mkh = mbb.h + marginOf(mkcs, 'Top') + marginOf(mkcs, 'Bottom');
        if (isRowFlex) { if (mkh > mh) mh = mkh; }
        else mh += mkh;
      }
      if (hasFlowKid && mh > 0) h = mh + padT + padB + bw * 2;
    }
    if (minH != null && h < minH) h = minH;
    if (maxH != null && h > maxH) h = maxH;

    var x = cx, y = cy;
    var pos = cs.position;
    if (pos === 'fixed') {
      containing = { x: 0, y: 0, w: VW, h: VH };
      pos = 'absolute';
    }
    if (pos === 'absolute') {
      var base = containing || { x: 0, y: 0, w: VW, h: VH };
      var L = resolveLen(cs.left, base.w, fontSizeOf(cs));
      var R = resolveLen(cs.right, base.w, fontSizeOf(cs));
      var T = resolveLen(cs.top, base.h, fontSizeOf(cs));
      var B = resolveLen(cs.bottom, base.h, fontSizeOf(cs));
      if (cs.inset != null) {
        var ins = String(cs.inset).split(/\s+/);
        if (L == null) L = resolveLen(ins[1] != null ? ins[1] : ins[0], VW, fontSizeOf(cs));
        if (R == null) R = resolveLen(ins[1] != null ? ins[1] : ins[0], VW, fontSizeOf(cs));
        if (T == null) T = resolveLen(ins[0], VH, fontSizeOf(cs));
        if (B == null) B = resolveLen(ins[2] != null ? ins[2] : ins[0], VH, fontSizeOf(cs));
      }
      // 左右/上下同时给值且没写宽高时，盒子按浏览器规则拉伸填满（#hud、inset:0 的遮罩都靠这个）
      if (wSpec == null && L != null && R != null) {
        w = base.w - L - R;
        if (w < 0) w = 0;
      }
      if (hSpec == null && T != null && B != null) {
        h = base.h - T - B;
        if (h < 0) h = 0;
      }
      box.w = w; box.h = h;
      if (L != null) x = base.x + L;
      else if (R != null) x = base.x + base.w - R - w;
      if (T != null) y = base.y + T;
      else if (B != null) y = base.y + base.h - B - h;
      // 绝对定位的 margin 参与位置计算（摇杆箭头用 margin-left:-7px 居中）
      x += marginOf(cs, 'Left');
      y += marginOf(cs, 'Top');
    }

    box.x = x; box.y = y; box.w = w; box.h = h;
    box.padT = padT; box.padB = padB; box.padL = padL; box.padR = padR; box.bw = bw;
    box.cs = cs;

    // 子元素
    var innerX = x + padL + bw;
    var innerY = y + padT + bw;
    var contentW = w - padL - padR - bw * 2;
    var contentH = h - padT - padB - bw * 2;
    if (contentW < 0) contentW = 0;
    if (contentH < 0) contentH = 0;

    var kids = [];
    for (var i = 0; i < el.children.length; i++) {
      var k = el.children[i];
      if (k.nodeType === 1 && computedStyle(k).display !== 'none' && computedStyle(k).position !== 'absolute' && computedStyle(k).position !== 'fixed') kids.push(k);
    }
    var isFlex = cs.display === 'flex' || cs.display === 'inline-flex';
    if (isFlex) {
      var dir = cs.flexDirection === 'column' ? 'column' : 'row';
      var gap = resolveLen(cs.gap, dir === 'row' ? contentW : contentH, fontSizeOf(cs)) || 0;
      // 先测量
      var sizes = [];
      var total = 0;
      for (var s = 0; s < kids.length; s++) {
        var kcs = computedStyle(kids[s]);
        layoutEl(kids[s], 0, 0, contentW, contentH, { x: innerX, y: innerY, w: contentW, h: contentH }, true);
        var kb = kids[s]._box;
        sizes.push({ w: kb.w, h: kb.h, el: kids[s] });
        total += dir === 'row' ? kb.w : kb.h;
      }
      total += gap * Math.max(0, kids.length - 1);
      var jc = cs.justifyContent || 'flex-start';
      var start = dir === 'row' ? innerX : innerY;
      var avail = dir === 'row' ? contentW : contentH;
      var extra = avail - total;
      // flex-grow：地图标题(flex:1)、设置页分段按钮都靠它撑满剩余空间
      var growSum = 0;
      for (var g = 0; g < sizes.length; g++) {
        var gcs = computedStyle(sizes[g].el);
        var gv = parseFloat(gcs.flexGrow);
        if (isNaN(gv)) {
          var fv = gcs.flex != null ? String(gcs.flex).trim() : '';
          gv = fv ? (/^auto/.test(fv) ? 1 : (parseFloat(fv) || 0)) : 0;
        }
        if (!(gv > 0)) gv = 0;
        sizes[g].grow = gv;
        growSum += gv;
      }
      var alignMain = cs.alignItems || 'stretch';
      // ---- flex-wrap: wrap（成就卡片这种"一行放不下就换行"的网格）----
      // 只处理横向换行；默认 nowrap 走下面的单行逻辑，行为不变。
      if (dir === 'row' && cs.flexWrap === 'wrap' && sizes.length) {
        var linesArr = [];
        var curLine = [], curW = 0;
        for (var w1 = 0; w1 < sizes.length; w1++) {
          var it1 = sizes[w1];
          var addW = it1.w + (curLine.length ? gap : 0);
          if (curLine.length && curW + addW > contentW + 0.5) {
            linesArr.push({ items: curLine, w: curW });
            curLine = []; curW = 0; addW = it1.w;
          }
          curLine.push(it1); curW += addW;
        }
        if (curLine.length) linesArr.push({ items: curLine, w: curW });
        var lineY = innerY;
        for (var l1 = 0; l1 < linesArr.length; l1++) {
          var LN = linesArr[l1];
          var free = contentW - LN.w;
          var gsum = 0;
          for (var q1 = 0; q1 < LN.items.length; q1++) gsum += LN.items[q1].grow || 0;
          if (gsum > 0 && free > 0) {
            for (var q2 = 0; q2 < LN.items.length; q2++) {
              if (!LN.items[q2].grow) continue;
              LN.items[q2].w += free * LN.items[q2].grow / gsum;
            }
            free = 0;
          }
          var sx = innerX, usedGap = gap;
          if (jc === 'center') sx += free / 2;
          else if (jc === 'flex-end') sx += free;
          else if (jc === 'space-between' && LN.items.length > 1) usedGap = gap + free / (LN.items.length - 1);
          else if (jc === 'space-around') { var g4 = free / LN.items.length; sx += g4 / 2; usedGap = gap + g4; }
          var lineH = 0, cx2 = sx;
          for (var q3 = 0; q3 < LN.items.length; q3++) {
            var it2 = LN.items[q3];
            // 注意：cw 要传容器内容宽（百分数按容器解析），不能传子项自己的宽度，
            // 否则 width:calc(50% - 6px) 会变成"自己的 50%"。
            layoutEl(it2.el, cx2, lineY, contentW, contentH, { x: innerX, y: innerY, w: contentW, h: contentH }, true, it2.grow ? it2.w : null, null);
            if (it2.el._box.h > lineH) lineH = it2.el._box.h;
            cx2 += it2.w + usedGap;
          }
          // 同一行内 align-items:stretch → 统一成最高的那一项
          if (alignMain === 'stretch' && lineH > 0) {
            var cx3 = sx;
            for (var q4 = 0; q4 < LN.items.length; q4++) {
              var it3 = LN.items[q4];
              if (Math.abs(it3.el._box.h - lineH) > 0.5) {
                layoutEl(it3.el, cx3, lineY, contentW, contentH, { x: innerX, y: innerY, w: contentW, h: contentH }, true, it3.grow ? it3.w : null, lineH);
              }
              cx3 += it3.w + usedGap;
            }
          }
          lineY += lineH + gap;
        }
      } else {
      if (growSum > 0 && extra > 0) {
        for (var g2i = 0; g2i < sizes.length; g2i++) {
          if (!sizes[g2i].grow) continue;
          var add = extra * sizes[g2i].grow / growSum;
          if (dir === 'row') sizes[g2i].w += add; else sizes[g2i].h += add;
        }
        total = avail;
        extra = 0;
      }
      if (jc === 'center') start += extra / 2;
      else if (jc === 'flex-end') start += extra;
      else if (jc === 'space-between' && kids.length > 1) gap += extra / (kids.length - 1);
      else if (jc === 'space-around') { var g2 = extra / kids.length; start += g2 / 2; gap += g2; }
      var cursor = start;
      for (var s2 = 0; s2 < sizes.length; s2++) {
        var it = sizes[s2];
        var ax = dir === 'row' ? cursor : innerX;
        var ay = dir === 'row' ? innerY : cursor;
        if (dir === 'row') {
          if (alignMain === 'center') ay = innerY + (contentH - it.h) / 2;
          else if (alignMain === 'flex-end') ay = innerY + contentH - it.h;
        } else {
          if (alignMain === 'center') ax = innerX + (contentW - it.w) / 2;
          else if (alignMain === 'flex-end') ax = innerX + contentW - it.w;
        }
        // align-items: stretch（默认）—— 交叉轴拉满容器。
        // 注意：只有在交叉轴尺寸"确定"时才能拉满，否则会形成
        // 容器高度取自子项、子项高度又取自容器的循环，逐帧膨胀。
        var fixedW = it.grow ? it.w : null;
        var fixedH = null;
        if (alignMain === 'stretch') {
          var itcs = computedStyle(it.el);
          if (dir === 'column' && !fixedW) {
            var defW = wSpec != null || !isFlexItem;
            if (defW) {
              var sw = contentW - marginOf(itcs, 'Left') - marginOf(itcs, 'Right');
              if (sw > it.w) fixedW = sw;
            }
          } else if (dir === 'row' && hSpec != null) {
            var sh = contentH - marginOf(itcs, 'Top') - marginOf(itcs, 'Bottom');
            if (sh > it.h) fixedH = sh;
          }
        }
        layoutEl(it.el, ax, ay, contentW, contentH, { x: innerX, y: innerY, w: contentW, h: contentH }, true, fixedW, fixedH);
        cursor += (dir === 'row' ? it.w : it.h) + gap;
      }
      }
    } else {
      // 静态流：块级竖排 + inline 横排
      var flowY = innerY;
      var lineX = innerX, lineH = 0;
      for (var c = 0; c < el.children.length; c++) {
        var ch = el.children[c];
        if (ch.nodeType !== 1) continue;
        var ccs = computedStyle(ch);
        if (ccs.display === 'none' || ccs.visibility === 'hidden') { ch._box.visible = false; continue; }
        if (ccs.position === 'absolute' || ccs.position === 'fixed') {
          layoutEl(ch, innerX, innerY, contentW, contentH, { x: x, y: y, w: w, h: h });
          continue;
        }
        var mt = marginOf(ccs, 'Top'), mb = marginOf(ccs, 'Bottom');
        var ml = marginOf(ccs, 'Left'), mr = marginOf(ccs, 'Right');
        var isInline = ccs.display === 'inline' || ccs.display === 'inline-block';
        // 块级元素前面还有未结束的行内行时，必须先换行并回到行首，再排这个块。
        // 旧实现把换行放在布局之后，导致「输入框后面的按钮行」被接在输入框右边（x 直接接排）。
        if (!isInline && lineH > 0) { flowY += lineH; lineX = innerX; lineH = 0; }
        // margin:auto —— 固定宽度块级元素水平居中（#hud .line1/.line2 靠这个居中）
        if (!isInline && (ccs.marginLeft === 'auto' || ccs.marginRight === 'auto')) {
          var pw = resolveLen(ccs.width, contentW, fontSizeOf(ccs));
          if (pw == null) {
            var szA = contentSize(ch, ccs, contentW);
            pw = szA.w + padOf(ccs, 'Left') + padOf(ccs, 'Right') + borderW(ccs) * 2;
          }
          if (pw > contentW) pw = contentW;
          if (ccs.marginLeft === 'auto' && ccs.marginRight === 'auto') lineX = innerX + (contentW - pw) / 2;
          else if (ccs.marginLeft === 'auto') lineX = innerX + contentW - pw;
          else lineX = innerX;
        }
        layoutEl(ch, lineX + ml, flowY + mt, contentW, contentH - (flowY - innerY), { x: innerX, y: innerY, w: contentW, h: contentH });
        var cb = ch._box;
        if (isInline) {
          lineX += cb.w + ml + mr;
          lineH = Math.max(lineH, cb.h + mt + mb);
        } else {
          flowY += cb.h + mt + mb;
          lineX = innerX;
        }
      }
    }

    // 嵌套绝对定位元素（在 flex/flow 之后统一处理）
    for (var a = 0; a < el.children.length; a++) {
      var ac = el.children[a];
      if (ac.nodeType !== 1) continue;
      var acs = computedStyle(ac);
      if (acs.display === 'none') continue;
      if (acs.position === 'absolute' || acs.position === 'fixed') {
        layoutEl(ac, innerX, innerY, contentW, contentH, { x: x, y: y, w: w, h: h });
      }
    }

    // ---- 滚动容器（overflow-y:auto/scroll）：记录内容高度并约束 scrollTop ----
    var maxBottom = innerY;
    for (var cb2 = 0; cb2 < el.children.length; cb2++) {
      var ck = el.children[cb2];
      if (ck.nodeType !== 1) continue;
      var ckb = ck._box;
      if (!ckb || !ckb.visible) continue;
      if (ckb.y + ckb.h > maxBottom) maxBottom = ckb.y + ckb.h;
    }
    // 【fix599】元素自身直接放文字（没有子元素）时，旧实现的内容高度只统计"子元素盒子"，
    // 于是纯文字滚动容器（民居百科正文）的 _maxScroll 恒为 0 —— 看着溢出却完全滚不动。
    // 【fix600】但这里**绝不能**再跑一次 inlineTextOf + wrapText：layoutAll 每帧都跑，
    // 对屏上每个文字元素再折行一次，会把 HUD 重绘从 20ms 抬到 40ms 以上（用户："比之前还卡"）。
    // contentSize 已经算好 size.h（自身文字 + 子元素的内容高度），直接拿来用，零额外开销；
    // 并且只对真正的滚动容器生效。
    var _isScroller = cs.overflowY === 'auto' || cs.overflowY === 'scroll' ||
      cs.overflow === 'auto' || cs.overflow === 'scroll';
    if (_isScroller && size && size.h > 0 && innerY + size.h > maxBottom) maxBottom = innerY + size.h;
    box._contentH = (maxBottom - innerY) + padB + bw;
    var scrollableY = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
    if (scrollableY) {
      el._maxScroll = Math.max(0, box._contentH - contentH);
      if (!el._scrollTop) el._scrollTop = 0;
      if (el._scrollTop > el._maxScroll) el._scrollTop = el._maxScroll;
      if (el._scrollTop < 0) el._scrollTop = 0;
    } else {
      el._maxScroll = 0;
      el._scrollTop = 0;
    }
  }

  function layoutAll() {
    html._box = { x: 0, y: 0, w: VW, h: VH, visible: true };
    body._box = { x: 0, y: 0, w: VW, h: VH, visible: true, cs: computedStyle(body) };
    var cs = computedStyle(body);
    // 小屏适配：main.js 里那几个「position:fixed;bottom:xxx」的常驻按钮是按桌面高窗口摆的，
    // 在 393 高的横屏手机上会压到左上角小地图/面板标题。这里统一挪位并在全屏面板打开时隐藏。
    var folkDex = idMap['folkDex'];
    if (folkDex) {
      if (folkDex._placed !== 1) {
        folkDex._placed = 1;
        folkDex.style.top = '128px';
        folkDex.style.bottom = 'auto';
      }
      var panelOpen = false;
      var panelIds = ['mapPanel', 'statsPanel', 'setPanel', 'achvPanel'];
      for (var pi = 0; pi < panelIds.length; pi++) {
        var pe = idMap[panelIds[pi]];
        if (pe && computedStyle(pe).display !== 'none') { panelOpen = true; break; }
      }
      folkDex._forceHidden = panelOpen;
    }
    for (var i = 0; i < body.children.length; i++) {
      var c = body.children[i];
      if (c.nodeType !== 1) continue;
      layoutEl(c, 0, 0, VW, VH, null);
    }
  }

  // ============ 绘制 ============
  var hudCanvas = tt.createCanvas();
  hudCanvas.width = Math.round(VW * PR);
  hudCanvas.height = Math.round(VH * PR);
  var hctx;
  try { hctx = hudCanvas.getContext('2d', { willReadFrequently: true }); } catch (eC) { hctx = hudCanvas.getContext('2d'); }
  hctx.scale(PR, PR);

  var hudDirty = true;

  // 【fix598】自适应 HUD 像素比：真机上 drawHud 单次重绘动辄 30~40ms，
  // 每 ~70ms 来一次就把帧节奏打成「一顿一顿」。HUD 是 UI 纹理（不是 3D 画面），
  // 降到 1.5x / 1.0x 对可读性影响很小，但 paint + 纹理上传的像素量是 PR² 关系，
  // 2→1 直接省 75%。只在「重绘确实很慢」时才降，快机器保持原清晰度。
  function applyHudPr(npr) {
    npr = Number(npr) || 1;
    // 【fix615·按用户要求回退到 1.0.29 的 HUD 参数】下限 0.68：
    // 1.0.29 在真机上最稳（不闪、不消失），代价是文字偏糊；先保稳定，清晰度另开一版单独验证。
    if (npr < 0.68) npr = 0.68;
    if (npr > 2) npr = 2;
    if (Math.abs(npr - PR) < 0.02) return false;
    PR = npr;
    hudCanvas.width = Math.round(VW * PR);
    hudCanvas.height = Math.round(VH * PR);
    try { hctx.setTransform(PR, 0, 0, PR, 0, 0); } catch (eS) {}
    // 【fix614·关键】这里绝对不能再 hudTex.needsUpdate = true！
    // 改 canvas.width/height 会立刻把画布清空，如果此时标记上传，GPU 会先收到一张
    // **空白 HUD 贴图**，要等下一次 drawHud 才恢复 → 真机上就是"UI 一闪一闪/整层消失"。
    // 正确做法：只标记 hudDirty，等 drawHud 画完再接上传（见 render 钩子里的 finally）。
    VERSION++; hudDirty = true;
    return true;
  }
  var _hudSlowStreak = 0;
  function _hudPrNext() {
    // 【fix615·回退 1.0.29】1.0/1.5/2.0 → 0.75 → 0.68，两档就到底，不来回抖
    return PR > 0.76 ? 0.75 : 0.68;
  }
  function maybeLowerHudPr(dur) {
    // 【fix615·回退 1.0.29】单次 >24ms 立即降；12~24ms 累计 3 次再降。
    if (dur > 24) {
      _hudSlowStreak = 0;
      applyHudPr(_hudPrNext());
    } else if (dur > 12) {
      _hudSlowStreak++;
      if (_hudSlowStreak >= 3) {
        _hudSlowStreak = 0;
        applyHudPr(_hudPrNext());
      }
    } else {
      _hudSlowStreak = 0;
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function parseShadow(str) {
    if (!str) return null;
    var color = null;
    var cm = /(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|[a-zA-Z]+)\s*$/.exec(str);
    if (cm) color = parseColor(cm[1]);
    var nums = String(str).match(/-?\d+(?:\.\d+)?px/g) || [];
    var v = nums.map(function (n) { return parseFloat(n); });
    return { x: v[0] || 0, y: v[1] || 0, blur: v[2] || 0, color: color || [0, 0, 0, 0.5] };
  }

  // 顶层逗号切分（calc(...) 里的逗号不能当参数分隔符）
  function splitTopLevel(str) {
    var out = [], depth = 0, cur = '';
    for (var i = 0; i < String(str).length; i++) {
      var ch = str.charAt(i);
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out;
  }

  // 把 transform 拆成 [{name, args}]，手动配对括号（正则处理不了嵌套 calc()）
  function parseTransformList(t) {
    var list = [], i = 0, s = String(t);
    while (i < s.length) {
      var open = s.indexOf('(', i);
      if (open < 0) break;
      var name = s.slice(i, open).replace(/[\s,]+/g, '').toLowerCase();
      var depth = 1, j = open + 1;
      while (j < s.length && depth > 0) {
        if (s.charAt(j) === '(') depth++;
        else if (s.charAt(j) === ')') depth--;
        j++;
      }
      list.push({ name: name, args: s.slice(open + 1, j - 1) });
      i = j;
    }
    return list;
  }

  // 应用 CSS transform。旧实现只认第一个 translate(...) 且不支持 calc() + 百分比，
  // 于是摇杆滑块不动、准星位移被吃掉、地图关闭键这类 translateX(-50%) 的按钮也偏一半。
  function applyTransform(cs, box) {
    var t = cs.transform;
    if (!t || t === 'none') return false;
    var ox = box.x + box.w / 2, oy = box.y + box.h / 2;
    var to = cs.transformOrigin;
    if (to) {
      var op = splitTopLevel(to);
      var vx = resolveLen(op[0], box.w, fontSizeOf(cs));
      var vy = resolveLen(op[1] != null ? op[1] : '50%', box.h, fontSizeOf(cs));
      if (vx != null) ox = box.x + vx;
      if (vy != null) oy = box.y + vy;
    }
    hctx.translate(ox, oy);
    var fs = fontSizeOf(cs);
    var list = parseTransformList(t);
    for (var i = 0; i < list.length; i++) {
      var fn = list[i].name;
      var args = splitTopLevel(list[i].args);
      if (fn === 'translate' || fn === 'translate3d' || fn === 'translatez') {
        var tx = resolveLen(String(args[0] || '0').trim(), box.w, fs) || 0;
        var ty = resolveLen(String(args[1] || '0').trim(), box.h, fs) || 0;
        hctx.translate(tx, ty);
      } else if (fn === 'translatex') {
        hctx.translate(resolveLen(String(args[0] || '0').trim(), box.w, fs) || 0, 0);
      } else if (fn === 'translatey') {
        hctx.translate(0, resolveLen(String(args[0] || '0').trim(), box.h, fs) || 0);
      } else if (fn === 'scale' || fn === 'scale3d') {
        var sx = parseFloat(args[0]); if (isNaN(sx)) sx = 1;
        var sy = args[1] != null ? parseFloat(args[1]) : sx; if (isNaN(sy)) sy = sx;
        hctx.scale(sx, sy);
      } else if (fn === 'scalex') {
        var sx2 = parseFloat(args[0]); hctx.scale(isNaN(sx2) ? 1 : sx2, 1);
      } else if (fn === 'scaley') {
        var sy2 = parseFloat(args[0]); hctx.scale(1, isNaN(sy2) ? 1 : sy2);
      } else if (fn === 'rotate') {
        hctx.rotate((parseFloat(args[0]) || 0) * Math.PI / 180);
      }
    }
    hctx.translate(-ox, -oy);
    return true;
  }

  // ---- transform 的命中测试 ----
  // 绘制时 applyTransform 会把元素整体平移/缩放/旋转（例如商店面板 left:50%;top:50% +
  // translate(-50%,-50%) 才真正居中），但布局盒子仍是未变换的坐标。hitTest 如果不做逆变换，
  // 点"看起来在中间"的商店列表其实落在屏幕外——表现就是面板里所有按钮都点不动。
  function matMul(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  }
  function matInvert(m) {
    var det = m[0] * m[3] - m[1] * m[2];
    if (!det || !isFinite(det)) return null;
    var ia = m[3] / det, ib = -m[1] / det, ic = -m[2] / det, id = m[0] / det;
    return [ia, ib, ic, id, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
  }
  function transformMatrixOf(cs, box) {
    var t = cs.transform;
    if (!t || t === 'none') return null;
    var ox = box.x + box.w / 2, oy = box.y + box.h / 2;
    var to = cs.transformOrigin;
    if (to) {
      var op = splitTopLevel(to);
      var vx = resolveLen(op[0], box.w, fontSizeOf(cs));
      var vy = resolveLen(op[1] != null ? op[1] : '50%', box.h, fontSizeOf(cs));
      if (vx != null) ox = box.x + vx;
      if (vy != null) oy = box.y + vy;
    }
    var fs = fontSizeOf(cs);
    var m = [1, 0, 0, 1, ox, oy];        // T(origin)
    var list = parseTransformList(t);
    for (var i = 0; i < list.length; i++) {
      var fn = list[i].name;
      var args = splitTopLevel(list[i].args);
      if (fn === 'translate' || fn === 'translate3d' || fn === 'translatez') {
        var tx = resolveLen(String(args[0] || '0').trim(), box.w, fs) || 0;
        var ty = resolveLen(String(args[1] || '0').trim(), box.h, fs) || 0;
        m = matMul(m, [1, 0, 0, 1, tx, ty]);
      } else if (fn === 'translatex') {
        m = matMul(m, [1, 0, 0, 1, resolveLen(String(args[0] || '0').trim(), box.w, fs) || 0, 0]);
      } else if (fn === 'translatey') {
        m = matMul(m, [1, 0, 0, 1, 0, resolveLen(String(args[0] || '0').trim(), box.h, fs) || 0]);
      } else if (fn === 'scale' || fn === 'scale3d') {
        var sx = parseFloat(args[0]); if (isNaN(sx)) sx = 1;
        var sy = args[1] != null ? parseFloat(args[1]) : sx; if (isNaN(sy)) sy = sx;
        m = matMul(m, [sx, 0, 0, sy, 0, 0]);
      } else if (fn === 'scalex') {
        var sx2 = parseFloat(args[0]); m = matMul(m, [isNaN(sx2) ? 1 : sx2, 0, 0, 1, 0, 0]);
      } else if (fn === 'scaley') {
        var sy2 = parseFloat(args[0]); m = matMul(m, [1, 0, 0, isNaN(sy2) ? 1 : sy2, 0, 0]);
      } else if (fn === 'rotate') {
        var r = (parseFloat(args[0]) || 0) * Math.PI / 180;
        m = matMul(m, [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]);
      }
    }
    m = matMul(m, [1, 0, 0, 1, -ox, -oy]);   // T(-origin)
    return m;
  }

  function paintBg(cs, x, y, w, h, radius) {
    var bg = cs.backgroundColor || cs.background;
    if (!bg || bg === 'none' || bg === 'transparent') return;
    if (String(bg).indexOf('gradient') >= 0) {
      var c1 = firstColorIn(bg), c2 = lastColorIn(bg);
      var grad;
      if (String(bg).indexOf('radial-gradient') >= 0) {
        grad = hctx.createRadialGradient(x + w / 2, y + h * 0.25, 1, x + w / 2, y + h / 2, Math.max(w, h) / 2);
      } else {
        grad = hctx.createLinearGradient(0, y, 0, y + h);
      }
      grad.addColorStop(0, cssColor(c1 || [0, 0, 0, 0]));
      grad.addColorStop(1, cssColor(c2 || c1 || [0, 0, 0, 0]));
      hctx.fillStyle = grad;
    } else {
      var col = parseColor(bg);
      hctx.fillStyle = col ? cssColor(col) : bg;
    }
    if (radius > 0) { roundRect(hctx, x, y, w, h, radius); hctx.fill(); }
    else hctx.fillRect(x, y, w, h);
  }

  function paintBorder(cs, x, y, w, h, radius, bw) {
    if (bw <= 0) return;
    var bc = parseColor(cs.borderColor) || (cs.border ? firstColorIn(cs.border) : null) || [255, 255, 255, 0.2];
    hctx.strokeStyle = cssColor(bc);
    hctx.lineWidth = bw;
    if (radius > 0) { roundRect(hctx, x + bw / 2, y + bw / 2, w - bw, h - bw, radius); hctx.stroke(); }
    else hctx.strokeRect(x + bw / 2, y + bw / 2, w - bw, h - bw);
  }

  // 文本绘制：垂直居中（旧实现 textBaseline='top' 把字顶在盒子顶端，
  // 所以圆按钮里的“攻击/跳/疾跑”这些字看起来都是偏上的）
  function paintText(cs, x, y, w, h, text, padT, padB, padL, padR, bw) {
    if (!text) return;
    var innerW = w - padL - padR - bw * 2;
    if (innerW < 0) innerW = 0;
    var lines = wrapText(text, cs, innerW);
    var lh = lineHeightOf(cs);
    var lhCss = lh;
    hctx.font = fontString(cs);
    var col = parseColor(cs.color) || [255, 255, 255, 1];
    hctx.fillStyle = cssColor(col);
    var align = cs.textAlign || 'left';
    hctx.textAlign = align === 'center' ? 'center' : (align === 'right' ? 'right' : 'left');
    var tx = align === 'center' ? x + w / 2
      : (align === 'right' ? x + w - padR - bw : x + padL + bw);
    var contentH = h - padT - padB - bw * 2;
    var linesH = lines.length * lhCss;
    var top = y + padT + bw;
    if (contentH > linesH) top += (contentH - linesH) / 2;
    hctx.textBaseline = 'middle';
    var sh = parseShadow(cs.textShadow);
    // 【fix629】手机端完全不吃文字阴影：fix591 只把模糊半径设 0，但 (0,2px) 的**偏移**仍在，
    // 真机上表现为"黄字后面还叠一层黑字"。用户明确要求去掉，这里直接跳过阴影设置。
    if (sh && !G.__cfLowHud) {
      hctx.shadowColor = cssColor(sh.color);
      // 【fix591】手机上把文字阴影的模糊半径去掉、只保留偏移：阴影模糊是 2D 画布里最贵的操作之一，
      // 整屏几十处文字每帧都做会直接吃掉十几毫秒；保留偏移仍能保证亮天空下的可读性。
      hctx.shadowBlur = G.__cfLowHud ? 0 : sh.blur;
      hctx.shadowOffsetX = sh.x;
      hctx.shadowOffsetY = sh.y;
    }
    // 【fix591】手机端放弃逐字绘制：letter-spacing 会让每个字符都 measureText + fillText，
    // 整屏文字累加非常贵；小屏上字距差异也几乎看不出。
    var ls = G.__cfLowHud ? 0 : (parseFloat(cs.letterSpacing) || 0);
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li];
      var ly = top + li * lhCss + lhCss / 2;
      ly = Math.round(ly * 2) / 2;   // 半像素对齐：文字不糊的关键
      if (ls) {
        var totalW = measureTextWidth(line, cs);
        var sx0 = align === 'center' ? tx - totalW / 2 : (align === 'right' ? tx - totalW : tx);
        var cx0 = sx0;
        for (var ci = 0; ci < line.length; ci++) {
          hctx.fillText(line[ci], cx0, ly);
          cx0 += measureTextWidth(line[ci], cs) + ls;
        }
      } else {
        hctx.fillText(line, align === 'left' ? Math.round(tx * 2) / 2 : tx, ly);
      }
    }
    hctx.shadowColor = 'rgba(0,0,0,0)';
    hctx.shadowBlur = 0;
    hctx.shadowOffsetX = 0;
    hctx.shadowOffsetY = 0;
  }

  // 伪元素（::before / ::after）：准星、摇杆方向盘箭头、半颗星都靠它
  function paintPseudo(el, which, hostBox) {
    var pcs = pseudoStyle(el, which);
    if (!pcs || pcs.display === 'none') return;
    var content = pcs.content;
    if (content == null) return;
    content = String(content).trim();
    if (content === 'none' || content === 'normal' || content === '""' || content === "''") content = '';
    content = content.replace(/^["']|["']$/g, '');
    content = substVars(content, el);

    var padL = hostBox.padL || 0, padT = hostBox.padT || 0;
    var padR = hostBox.padR || 0, padB = hostBox.padB || 0;
    var cbw = hostBox.bw || 0;
    var contX = hostBox.x + padL + cbw, contY = hostBox.y + padT + cbw;
    var contW = hostBox.w - padL - padR - cbw * 2, contH = hostBox.h - padT - padB - cbw * 2;
    if (contW < 0) contW = 0;
    if (contH < 0) contH = 0;

    var fs = fontSizeOf(pcs);
    var lh = lineHeightOf(pcs);
    var wSpec = resolveLen(substVars(pcs.width, el), contW, fs);
    var hSpec = resolveLen(substVars(pcs.height, el), contH, fs);
    var L = resolveLen(substVars(pcs.left, el), contW, fs);
    var R = resolveLen(substVars(pcs.right, el), contW, fs);
    var T = resolveLen(substVars(pcs.top, el), contH, fs);
    var B = resolveLen(substVars(pcs.bottom, el), contH, fs);
    var bw = borderW(pcs);

    var w, h;
    if (wSpec != null) w = wSpec;
    else if (L != null && R != null) w = Math.max(0, contW - L - R);
    else if (content) w = measureTextWidth(content, pcs) + bw * 2;
    else w = 0;
    if (hSpec != null) h = hSpec;
    else if (T != null && B != null) h = Math.max(0, contH - T - B);
    else if (content) h = lh + bw * 2;
    else h = 0;

    var x = contX + (L != null ? L : (R != null ? contW - R - w : 0));
    var y = contY + (T != null ? T : (B != null ? contH - B - h : 0));

    hctx.save();
    if (pcs.transform && pcs.transform !== 'none') applyTransform(pcs, { x: x, y: y, w: w, h: h });
    var radius = radiusOf(pcs);
    paintBg(pcs, x, y, w, h, radius);
    paintBorder(pcs, x, y, w, h, radius, bw);
    if (content) {
      hctx.save();
      if (pcs.overflow === 'hidden' || pcs.overflowX === 'hidden') {
        hctx.beginPath(); hctx.rect(x, y, w, h); hctx.clip();
      }
      paintText(pcs, x, y, w, h, content, 0, 0, 0, 0, 0);
      hctx.restore();
    }
    hctx.restore();
  }

  // 行内文本：按解析时的原始顺序拼接（_segments 记录了文本/子元素先后），
  // 这样 "内测用。开启后：<b>金币无限</b>、<b>耐力常满</b>；…" 不会被拼成两段错位文字。
  function inlineTextOf(el) {
    var i, s = '';
    if (el._segments) {
      for (i = 0; i < el._segments.length; i++) {
        var sg = el._segments[i];
        if (sg.t != null) { s += sg.t; continue; }
        var c = sg.el;
        if (!c || c.nodeType !== 1) continue;
        var cs = computedStyle(c);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (cs.display === 'block' || cs.display === 'flex' || cs.display === 'grid') continue;
        if (cs.position === 'absolute' || cs.position === 'fixed') continue;
        s += inlineTextOf(c);
      }
      return s;
    }
    s = el._text || '';
    for (i = 0; i < el.children.length; i++) {
      var ch = el.children[i];
      if (ch.nodeType !== 1) continue;
      var ccs = computedStyle(ch);
      if (ccs.display === 'none' || ccs.visibility === 'hidden') continue;
      if (ccs.display === 'block' || ccs.display === 'flex' || ccs.display === 'grid') continue;
      if (ccs.position === 'absolute' || ccs.position === 'fixed') continue;
      s += inlineTextOf(ch);
    }
    return s;
  }

  // CSS 三角形（border 技巧）：摇杆四个方向箭头就是 width/height:0 + 四边不同颜色的边框
  function paintTriangle(cs, box) {
    if (box.w > 0.5 || box.h > 0.5) return false;
    var sides = ['Top', 'Right', 'Bottom', 'Left'];
    var wd = {}, ws = 0;
    for (var i = 0; i < 4; i++) {
      var sw = cs['border' + sides[i] + 'Width'];
      var v = sw != null ? pxOr(sw, cs) : null;
      if (v == null) v = borderW(cs);
      wd[sides[i]] = v || 0;
      if (wd[sides[i]] > 0) ws++;
    }
    if (!ws) return false;
    // 至少要有一边是可见颜色，否则不是三角形
    var anyColor = false;
    for (var j = 0; j < 4; j++) {
      var c = parseColor(cs['border' + sides[j] + 'Color']);
      if (c && c[3] > 0.02) anyColor = true;
    }
    if (!anyColor) return false;
    var x = box.x, y = box.y;
    var bt = wd.Top, br = wd.Right, bb = wd.Bottom, bl = wd.Left;
    var pts = {
      Top: [[x - bl, y - bt], [x + br, y - bt], [x, y]],
      Bottom: [[x - bl, y + bb], [x + br, y + bb], [x, y]],
      Left: [[x - bl, y - bt], [x - bl, y + bb], [x, y]],
      Right: [[x + br, y - bt], [x + br, y + bb], [x, y]],
    };
    for (var k = 0; k < 4; k++) {
      var side = sides[k];
      var col = parseColor(cs['border' + side + 'Color']);
      if (!col || col[3] <= 0.02) continue;
      var p = pts[side];
      hctx.fillStyle = cssColor(col);
      hctx.beginPath();
      hctx.moveTo(p[0][0], p[0][1]);
      hctx.lineTo(p[1][0], p[1][1]);
      hctx.lineTo(p[2][0], p[2][1]);
      hctx.closePath();
      hctx.fill();
    }
    return true;
  }

  // 【fix608】通缉星级：不再依赖字体里的 ★/☆ 字形（小游戏 canvas 的系统字体经常缺这两个符号，
  // 结果 #stars 一整行空白，用户："没有星级、没有星星的形式"）。这里直接用 canvas 路径画五角星，
  // 整星填金、半星左半金、空星空心白，亮天空下也带深色描边，任何设备都能显示。
  function starPath(cx, cy, R, r) {
    hctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var a = -Math.PI / 2 + i * Math.PI / 5;
      var rr = (i % 2 === 0) ? R : r;
      var px = cx + Math.cos(a) * rr, py = cy + Math.sin(a) * rr;
      if (i === 0) hctx.moveTo(px, py); else hctx.lineTo(px, py);
    }
    hctx.closePath();
  }
  function paintStars(el, box, cs) {
    // 首帧 starsEl 还没写入时也画 5 颗空心星，避免"开场完全没有星级"
    var n = el.children.length || 5;
    var step = Math.min(26, Math.max(14, (box.w - 16) / n));
    var R = Math.max(5, Math.min(10.5, step * 0.42));
    var cy = box.y + Math.max(box.h, R * 2) * 0.5;
    var cx0 = box.x + box.w / 2 - step * (n - 1) / 2;
    // 【fix608】星条底下垫一层半透明深色胶囊：亮天空/白墙上空心星也不会"消失"
    var padX = 7, padY = 3;
    var pillW = step * (n - 1) + R * 2 + padX * 2;
    roundRect(hctx, cx0 - R - padX, cy - R - padY, pillW, R * 2 + padY * 2, 10);
    hctx.fillStyle = 'rgba(0,0,0,0.32)';
    hctx.fill();
    for (var i = 0; i < n; i++) {
      var ch = el.children[i];
      var cls = ch ? String(ch.className || '') : 'st-off';
      var kind = cls.indexOf('st-full') >= 0 ? 'full' : (cls.indexOf('st-half') >= 0 ? 'half' : 'off');
      var col = (ch ? parseColor(computedStyle(ch).color) : null) || [255, 255, 255, 1];
      var cx = cx0 + step * i;
      // 深色底影：白天亮天空/白墙前也看得见
      starPath(cx + 0.6, cy + 0.7, R, R * 0.44);
      hctx.fillStyle = 'rgba(0,0,0,0.45)';
      hctx.fill();
      if (kind === 'full') {
        starPath(cx, cy, R, R * 0.44);
        hctx.fillStyle = cssColor(col);
        hctx.fill();
      } else if (kind === 'half') {
        starPath(cx, cy, R, R * 0.44);
        hctx.fillStyle = 'rgba(255,255,255,0.42)';
        hctx.fill();
        hctx.save();
        hctx.beginPath();
        hctx.rect(cx - R - 1, cy - R - 1, R + 1, R * 2 + 2);
        hctx.clip();
        starPath(cx, cy, R, R * 0.44);
        hctx.fillStyle = '#f1c40f';
        hctx.fill();
        hctx.restore();
      } else {
        starPath(cx, cy, R, R * 0.44);
        hctx.strokeStyle = 'rgba(255,255,255,0.8)';
        hctx.lineWidth = 1.7;
        hctx.stroke();
      }
    }
  }

  function paint(el, clip) {
    var box = el._box;
    if (!box || !box.visible) return;
    var cs = box.cs || computedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;

    var alpha = parseFloat(cs.opacity);
    if (isNaN(alpha)) alpha = 1;
    var prevAlpha = hctx.globalAlpha;
    hctx.globalAlpha = prevAlpha * clamp(alpha, 0, 1);
    // 【fix608】星级行不参与常规绘制：任务追踪条(#questTracker, z94)会整条盖住顶部中央，
    // 星星画在那里永远看不见。改为在 drawHud 最后固定画到右上角血量面板下方（见 drawHud）。
    if (el.id === 'stars') return;

    var saveCount = 0;
    if (cs.transform && cs.transform !== 'none') {
      hctx.save();
      saveCount++;
      applyTransform(cs, box);
    }

    var radius = radiusOf(cs);
    var tri = paintTriangle(cs, box);
    if (!tri) {
      paintBg(cs, box.x, box.y, box.w, box.h, radius);
      paintBorder(cs, box.x, box.y, box.w, box.h, radius, box.bw || 0);
    }

    // 裁剪 / 滚动容器
    var scrollY = el._scrollTop || 0;
    var overflowClip = cs.overflow === 'hidden' || cs.overflowY === 'hidden' || cs.overflowX === 'hidden';
    var scrollable = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && (el._maxScroll || 0) > 0;
    if (overflowClip || scrollable) {
      hctx.save();
      saveCount++;
      if (radius > 0) { roundRect(hctx, box.x, box.y, box.w, box.h, radius); hctx.clip(); }
      else { hctx.beginPath(); hctx.rect(box.x, box.y, box.w, box.h); hctx.clip(); }
      if (scrollY) hctx.translate(0, -scrollY);
    }

    // 伪元素 ::before
    paintPseudo(el, 'before', box);

    // canvas 元素
    if (el.tagName === 'CANVAS' && el._canvas) {
      try {
        hctx.drawImage(el._canvas, box.x + (box.bw || 0), box.y + (box.bw || 0), box.w - (box.bw || 0) * 2, box.h - (box.bw || 0) * 2);
      } catch (e) {}
    }

    // img 元素：建筑图鉴的照片是 base64 data URI，以前完全不画，只剩一块空占位。
    // 先加载（优先用 HUD 画布自己的 createImage，小游戏里只有本画布创建的图才能 drawImage），
    // 加载完成后再按 object-fit:cover 居中裁剪绘制。
    if (el.tagName === 'IMG') {
      var imgSrc = el.getAttribute('src') || '';
      if (!imgSrc) { el._imgEl = null; el._imgReady = false; el._imgSrc = ''; }
      else if (el._imgSrc !== imgSrc) {
        el._imgSrc = imgSrc;
        el._imgReady = false;
        el._imgEl = null;
        try {
          var im = (hudCanvas && hudCanvas.createImage) ? hudCanvas.createImage() : null;
          if (!im && typeof tt !== 'undefined' && tt.createImage) im = tt.createImage();
          if (im) {
            im.onload = function () { el._imgReady = true; VERSION++; hudDirty = true; };
            im.onerror = function () { el._imgReady = false; el._imgFailed = true; VERSION++; hudDirty = true; };
            im.src = imgSrc;
            el._imgEl = im;
          }
        } catch (eI) { el._imgEl = null; }
      }
      if (el._imgEl && el._imgReady) {
        try {
          var ix = box.x + (box.bw || 0), iy = box.y + (box.bw || 0);
          var iw0 = box.w - (box.bw || 0) * 2, ih0 = box.h - (box.bw || 0) * 2;
          if (iw0 > 0 && ih0 > 0) {
            var srcW = el._imgEl.width || 1, srcH = el._imgEl.height || 1;
            var fit = Math.max(iw0 / srcW, ih0 / srcH);          // object-fit: cover
            var dw = srcW * fit, dh = srcH * fit;
            hctx.save();
            if (radius > 0) { roundRect(hctx, ix, iy, iw0, ih0, radius); hctx.clip(); }
            else { hctx.beginPath(); hctx.rect(ix, iy, iw0, ih0); hctx.clip(); }
            hctx.drawImage(el._imgEl, ix + (iw0 - dw) / 2, iy + (ih0 - dh) / 2, dw, dh);
            hctx.restore();
          }
        } catch (eD) {}
      }
    }

    // 直接文本（把行内子元素 <b>/<span> 的文字一起按行内排进去，
    // 否则父元素文字和 <b> 会被画在互相重叠的位置，设置页说明看起来是乱码）
    var foldText = !!(el._text && String(el._text).trim());   // 纯空白不算"有文字"，否则行内子元素会被吞掉
    var fullText = foldText ? inlineTextOf(el) : '';
    var textCs = cs;
    if (el.tagName === 'INPUT') {
      fullText = el.value;
      if (!fullText) {
        fullText = el.getAttribute('placeholder') || '';
        if (fullText) {
          textCs = {};
          for (var tk in cs) if (cs.hasOwnProperty(tk)) textCs[tk] = cs[tk];
          textCs.color = 'rgba(255,255,255,0.42)';
        }
      }
    }
    if (fullText) {
      // 【fix611】用户："漂浮的数字上面是黄的、下面有一层黑的，把黑的去掉"
      // 那层黑是 .float-text 的 text-shadow 偏移投影；飘字只在 3D 画面上短暂出现，不需要投影。
      var _tcs = textCs;
      if (el.className && String(el.className).indexOf('float-text') >= 0) {
        _tcs = {};
        for (var _tk in textCs) if (textCs.hasOwnProperty(_tk)) _tcs[_tk] = textCs[_tk];
        _tcs.textShadow = 'none';
      }
      paintText(_tcs, box.x, box.y, box.w, box.h, fullText,
        box.padT || 0, box.padB || 0, box.padL || 0, box.padR || 0, box.bw || 0);
    }

    // 子元素按 z-index 排序
    var kids = [];
    for (var i = 0; i < el.children.length; i++) {
      var k = el.children[i];
      if (k.nodeType !== 1) continue;
      var kcs = computedStyle(k);
      if (kcs.display === 'none' || kcs.visibility === 'hidden') continue;
      if (foldText && kcs.display !== 'block' && kcs.display !== 'flex' && kcs.display !== 'grid' &&
        kcs.position !== 'absolute' && kcs.position !== 'fixed') continue;   // 已并入行内文本
      kids.push({ el: k, z: parseInt(kcs.zIndex, 10) || 0, order: i });
    }
    kids.sort(function (a, b) { return a.z - b.z || a.order - b.order; });
    // 【fix615】子元素逐个 try/catch：某个元素（未加载完成的图/特殊标签）绘制异常时，
    // 不再中断整棵 HUD 树的绘制（那会导致"刚开始没有按钮，过一会才出现"）。
    for (var j = 0; j < kids.length; j++) {
      try { paint(kids[j].el, clip); } catch (eK) {
        if (G.__cfDiag && !G.__cfDiag.err) G.__cfDiag.err = String(eK && eK.message);
      }
    }

    // 伪元素 ::after
    paintPseudo(el, 'after', box);

    while (saveCount > 0) { hctx.restore(); saveCount--; }
    hctx.globalAlpha = prevAlpha;
  }

  // ===== 【fix632】启动封面：直接画在 HUD 画布上 =====
// 真机上 three 的纹理上传不认 tt.Image（小游戏里只有本画布 createImage 出来的图才能 drawImage），
// 所以启动海报必须在 hudCanvas 上用 2D 绘制，不能用独立 3D 场景。
var _spImg = null, _spState = 0, _spStart = 0, _spLoadAt = 0;
function splashTick() {
  if (_spState === 3) return false;
  if (_spState === 0) {
    _spState = 1; _spLoadAt = Date.now();
    try {
      var im = (hudCanvas && hudCanvas.createImage) ? hudCanvas.createImage() : null;
      if (!im && typeof tt !== 'undefined' && tt.createImage) im = tt.createImage();
      if (!im) { _spState = 3; return false; }
      im.onload = function () { _spImg = im; _spState = 2; _spStart = Date.now(); };
      im.onerror = function () { _spState = 3; };
      im.src = 'images/splash.png';
    } catch (e) { _spState = 3; }
    return true;
  }
  if (_spState === 1) { if (Date.now() - _spLoadAt > 3000) { _spState = 3; return false; } return true; }
  if (Date.now() - _spStart > 2000) { _spState = 3; return false; }
  return true;
}
function drawSplashOnHud() {
  var W = hudCanvas.width, H = hudCanvas.height;
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.fillStyle = '#000';
  hctx.fillRect(0, 0, W, H);
  if (_spImg) {
    // cover：铺满屏幕，多出来的部分裁掉
    var iw = _spImg.width || 1, ih = _spImg.height || 1;
    var s = Math.max(W / iw, H / ih);
    var dw = iw * s, dh = ih * s;
    hctx.drawImage(_spImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
  try { hctx.setTransform(PR, 0, 0, PR, 0, 0); } catch (e) {}
}
function drawHud() {
    layoutAll();
    hctx.setTransform(PR, 0, 0, PR, 0, 0);
    hctx.clearRect(0, 0, VW, VH);
    // 顶层也要按 z-index 排序：#mapPanel(z95) 必须盖住 HUD 按钮，
    // 而动态 append 的按钮（侧边栏福利）在文档最后，不排序会画到地图上面。
    var roots = [];
    for (var i = 0; i < body.children.length; i++) {
      var c = body.children[i];
      if (c.nodeType !== 1) continue;
      roots.push({ el: c, z: parseInt(computedStyle(c).zIndex, 10) || 0, order: i });
    }
    roots.sort(function (a, b) { return a.z - b.z || a.order - b.order; });
    // 【fix614】单个元素绘制异常不再让整层 HUD 空白：逐个 try/catch，坏元素跳过、其余照常显示。
    for (var j = 0; j < roots.length; j++) {
      try { paint(roots[j].el, null); } catch (eR) {
        if (G.__cfDiag) G.__cfDiag.err = String(eR && eR.message);
        console.error('[hud-paint]', (roots[j].el && roots[j].el.id) || '?', eR && eR.message);
      }
    }
    // 【fix608】通缉星级：固定画在右上角血量面板正下方。
    // 原因：顶部中央会被任务追踪条(#questTracker, z-index:94, 整条不透明卡片)完全盖住，
    // 原来星级画在那里永远看不见（用户："星星还是没显示"）。右上角这一块永远不被遮挡。
    try {
      var stEl = idMap['stars'];
      var vtEl = idMap['vitals'];
      if (stEl && vtEl && vtEl._box && vtEl._box.visible) {
        var vb = vtEl._box;
        if (vb.w > 0) {
          // 往下让开右上角的调试悬浮按钮（"…"和齿轮），否则星条会被它们盖住
          paintStars(stEl, { x: vb.x, y: vb.y + vb.h + 34, w: vb.w, h: 22 }, null);
        }
      }
    } catch (eStars) {}
    // 【fix639·调试】预览参数带 dbghud=1 时，给每个可见 HUD 元素画彩色外框 + id/class，
    // 用来定位屏幕中央那个来历不明的灰色矩形：有框=DOM 元素（看标签），没框=3D 物体。
    try {
      if (!window.__cfDbgHudBox) {
        try {
          var _q = (typeof tt !== 'undefined' && tt.getLaunchOptionsSync && tt.getLaunchOptionsSync().query) || {};
          window.__cfDbgHudBox = !!_q.dbghud || /dbghud/.test((typeof location !== 'undefined' && location.search) || '');
        } catch (eQ) { window.__cfDbgHudBox = false; }
      }
      if (window.__cfDbgHudBox) {
        var _cols = ['#ff4b3e', '#4dff88', '#ffd24a', '#5ab0ff', '#ff7ad9', '#b28dff'];
        var _walkEl = function (el, d) {
          if (!el || !el._box || !el._box.visible) return;
          var b = el._box;
          if (b.w > 1 && b.h > 1 && b.x + b.w > 0 && b.y + b.h > 0 && b.x < VW && b.y < VH) {
            hctx.strokeStyle = _cols[d % _cols.length];
            hctx.lineWidth = 1;
            hctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
            var _tag = (el.id ? '#' + el.id : (el.className ? '.' + String(el.className).split(' ')[0] : ((el.tagName && el.tagName.toLowerCase()) || '?')));
            hctx.fillStyle = _cols[d % _cols.length];
            hctx.font = '9px monospace';
            hctx.fillText(_tag, b.x + 2, b.y + 9);
          }
          if (el.children) { for (var k = 0; k < el.children.length; k++) _walkEl(el.children[k], d + 1); }
        };
        for (var _i = 0; _i < body.children.length; _i++) _walkEl(body.children[_i], 0);
      }
    } catch (eDBG) {}
  }

  // ============ 事件 ============
  var capturing = null;

  function makeEvent(type, target, x, y, touches, changed) {
    var ev = {
      type: type,
      target: target,
      currentTarget: target,
      clientX: x, clientY: y,
      pageX: x, pageY: y,
      screenX: x, screenY: y,
      offsetX: x, offsetY: y,
      button: 0, buttons: 1,
      pointerId: 1, pointerType: 'touch', isPrimary: true,
      touches: touches || [], targetTouches: touches || [], changedTouches: changed || [],
      defaultPrevented: false,
      timeStamp: Date.now(),
      preventDefault: function () { this.defaultPrevented = true; },
      stopPropagation: function () { this._stop = true; },
      stopImmediatePropagation: function () { this._stop = true; this._imm = true; },
    };
    return ev;
  }

  function fire(el, ev) {
    ev.currentTarget = el;
    var arr = el._listeners && el._listeners[ev.type];
    if (arr) {
      for (var i = 0; i < arr.length; i++) {
        try { arr[i].call(el, ev); } catch (e) { console.error('[hud-event]', ev.type, e && e.message); }
        if (ev._imm) return;
      }
    }
    var hp = el._hp && el._hp[ev.type];
    if (hp) {
      try {
        if (typeof hp === 'function') hp.call(el, ev);
        else if (typeof hp === 'string') {
          // 内联 onclick="..."：编译一次缓存，后续直接调用
          var cache = el._hpFn || (el._hpFn = {});
          var fn = cache[ev.type] || (cache[ev.type] = new Function('event', hp));
          fn.call(el, ev);
        }
      } catch (e2) { console.error('[hud-event]', ev.type, e2 && e2.message); }
    }
  }

  function fireTo(target, ev) {
    var node = target;
    ev._stop = false;
    while (node) {
      fire(node, ev);
      if (ev._stop) return;
      var _p = node.parentNode;
      // 【fix599】目标元素可能已经被移除（弹层被销毁/重建/换位置），parentNode 为 null 时
      // 旧代码直接跳出循环 → **window 上的 touchend 永远收不到** → 摇杆/长按状态卡住
      // （用户："拖着摇杆时弹出卡片，松手后人物还一直朝一个方向走"）。
      // 这里保证无论元素是否还挂在树上，事件最终一定送达 window 监听器。
      if (!_p) { if (node !== G) fire(G, ev); return; }
      if (_p === G) { fire(G, ev); return; }
      node = _p;
    }
    fire(G, ev);
  }

  // pointer-events 继承规则：离元素最近的显式声明说了算。
  // 之前引擎完全忽略它，于是 #joy（pointer-events:none）也会挡住触摸 ——
  // 摇杆一旦被拖到屏幕中间，那块区域就再也点不动了。
  // 只有"样式里真的写过 pointer-events"的元素才算数（computedStyle 默认值也是 auto，
  // 不能靠 auto 判断"显式恢复"）。父级 none + 子级显式 auto 时必须能点，
  // 例如地图底栏 .map-foot{pointer-events:none} + .map-foot > *{pointer-events:auto}。
  function pointerBlocked(el) {
    var n = el;
    while (n && n.nodeType === 1) {
      var cs = computedStyle(n);
      if (cs._peSet) return cs.pointerEvents === 'none';
      n = n.parentNode;
    }
    return false;
  }

  function hitTest(el, x, y) {
    var box = el._box;
    if (!box || !box.visible) return null;
    var cs = computedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    // 元素自身有 transform：先把屏幕坐标逆变换回元素内部坐标，
    // 否则 translate(-50%,-50%) 居中的面板（商店/弹窗）整块都点不到。
    if (cs.transform && cs.transform !== 'none') {
      var tm = transformMatrixOf(cs, box);
      var inv = tm && matInvert(tm);
      if (inv) {
        var lx = inv[0] * x + inv[2] * y + inv[4];
        var ly = inv[1] * x + inv[3] * y + inv[5];
        x = lx; y = ly;
      }
    }
    // 不能在这里整棵剪掉：父级 pointer-events:none 的子元素可以显式改回 auto，
    // 剪掉子树会导致地图底栏按钮全点不动。放到最后按"最近显式声明"再判定。
    // 滚动/裁剪容器：先判断点是否在可视区内，子元素坐标要减去 scrollTop
    var scrollable = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && (el._maxScroll || 0) > 0;
    if (scrollable) {
      if (x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) return null;
    }
    var scrollY = scrollable ? (el._scrollTop || 0) : 0;
    // 子元素优先（后绘制在上）
    var kids = [];
    for (var i = 0; i < el.children.length; i++) {
      var k = el.children[i];
      if (k.nodeType !== 1) continue;
      kids.push({ el: k, order: i, z: parseInt(computedStyle(k).zIndex, 10) || 0 });
    }
    kids.sort(function (a, b) { return a.z - b.z || a.order - b.order; });
    for (var j = kids.length - 1; j >= 0; j--) {
      var found = hitTest(kids[j].el, x, y + scrollY);
      if (found) return found;
    }
    // 子元素吃不到的地方，宿主自己吃掉鼠标（提示文字之类会挡住按钮，所以只在自己有背景时算数）
    if (scrollable) {
      if (y < box.y || y > box.y + box.h) return null;
    }
    var inside = x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
    if (!inside) return null;
    if (pointerBlocked(el)) return null;
    return el;
  }

  function findTarget(x, y) {
    // 按 z-index 从上到下命中（地图/面板盖住 HUD 时，底下的按钮不能被点到）
    var roots = [];
    for (var i = 0; i < body.children.length; i++) {
      var c = body.children[i];
      if (c.nodeType !== 1) continue;
      roots.push({ el: c, z: parseInt(computedStyle(c).zIndex, 10) || 0, order: i });
    }
    roots.sort(function (a, b) { return b.z - a.z || b.order - a.order; });
    for (var j = 0; j < roots.length; j++) {
      var t = hitTest(roots[j].el, x, y);
      if (t) return t;
    }
    return null;
  }

  var touchStartTarget = null;
  var touchStartX = 0, touchStartY = 0, touchStartAt = 0;
  var moved = false;

  var touchTargets = {};   // identifier → 起始命中的元素（多点触控必须按手指分开记）
  var dropAllTouches = null;   // bindInput 里赋值：把仍在按下的手指全部补发 touchend
  var touchStates = {};    // identifier → {x0,y0,t0,moved,scrollEl,lastY,scrolled}

  function ttTouches(list) {
    var out = [];
    if (!list) return out;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var id = t.identifier == null ? i : t.identifier;
      out.push({
        identifier: id,
        clientX: t.clientX, clientY: t.clientY,
        pageX: t.clientX, pageY: t.clientY,
        force: t.force || 1, radiusX: 1, radiusY: 1,
        // 浏览器里每个 touch 都带 target；主逻辑用 t.target.closest(...) 判断是不是点了 UI，
        // 少了它所有按钮点击都会被当成“点了场景”（摇杆乱跑、按钮点不动、疾跑断触）。
        target: touchTargets[id] || null,
      });
    }
    return out;
  }

  function dispatchAll(type, x, y, touches, changed, target) {
    var t = target || findTarget(x, y);
    var ev = makeEvent(type, t || documentObj, x, y, touches, changed);
    // 多指手势（地图双指缩放）靠 pointerId 区分手指，必须和 touch 的 identifier 对齐
    if (changed && changed.length) {
      ev.pointerId = changed[0].identifier;
      ev.isPrimary = changed.length === 1;
    }
    if (t) fireTo(t, ev); else fireTo(documentObj, ev);
    // 返回事件本身：调用方需要知道处理函数有没有 preventDefault
    // （浏览器里 preventDefault 之后不会再补发 click，我们也要一致）。
    return ev;
  }

  function findScrollParent(node) {
    while (node && node.nodeType === 1) {
      var cs = computedStyle(node);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && (node._maxScroll || 0) > 0) return node;
      node = node.parentNode;
    }
    return null;
  }

  function bindInput() {
    var doc = G.document;

    // 兜底：如果系统漏发某根手指的 touchend（真机上偶发，尤其多指交错抬起/切后台），
    // 它会一直留在 touchTargets 里，摇杆/视角就"松手了还在动、回到不了原位"。
    // 每次 start/move 时对照 e.touches，把已经不在的指头补一个 touchend。
    function endTouchById(key, x, y, tg) {
      var idNum = isNaN(Number(key)) ? key : Number(key);
      var fake = [{
        identifier: idNum, clientX: x, clientY: y, pageX: x, pageY: y,
        force: 1, radiusX: 1, radiusY: 1, target: tg || null,
      }];
      dispatchAll('pointerup', x, y, [], fake, tg);
      dispatchAll('touchend', x, y, [], fake, tg);
      dispatchAll('mouseup', x, y, [], fake, tg);
      delete touchTargets[key];
      delete touchStates[key];
    }
    function sweepLostTouches(currentRaw) {
      // 事件里没带 touches 或为空时不要乱补，避免把正按着的手指全部误判为抬起
      if (!currentRaw || typeof currentRaw.length !== 'number' || currentRaw.length === 0) return;
      var present = {};
      var list = currentRaw || [];
      for (var i = 0; i < list.length; i++) {
        var t = list[i];
        present[t.identifier == null ? i : t.identifier] = 1;
      }
      for (var key in touchTargets) {
        if (present[key]) continue;
        var st = touchStates[key] || {};
        var px = st.lastX != null ? st.lastX : (st.x0 || 0);
        var py = st.lastY != null ? st.lastY : (st.y0 || 0);
        endTouchById(key, px, py, touchTargets[key]);
      }
    }
    dropAllTouches = function () { sweepLostTouches([{ identifier: -999 }]); };

    // 按 changedTouches 逐根手指派发：与浏览器行为一致（每按下一根手指一个事件），
    // 这样 identifier 才能和摇杆/视角/按钮一一对应，多指同时按下不会串。
    tt.onTouchStart(function (e) {
      var changedRaw = e.changedTouches || [];
      var all = ttTouches(e.touches);
      // 【防重复】抖音模拟器/部分机型会把同一次点击派发两次 touchstart（间隔 60~110ms）。
      // 不去重的话：游戏内键盘一次点键输入两个字符（内测密码永远打不对）、
      // 开关类按钮会瞬间开了又关。这里对"同一位置、120ms 内的第二次单指按下"直接忽略。
      if (changedRaw.length === 1) {
        var dx0 = changedRaw[0].clientX != null ? changedRaw[0].clientX : changedRaw[0].x;
        var dy0 = changedRaw[0].clientY != null ? changedRaw[0].clientY : changedRaw[0].y;
        var now0 = Date.now();
        if (G.__cfLastTap && now0 - G.__cfLastTap.t < 120 &&
            Math.abs(dx0 - G.__cfLastTap.x) < 4 && Math.abs(dy0 - G.__cfLastTap.y) < 4) {
          return;
        }
        G.__cfLastTap = { x: dx0, y: dy0, t: now0 };
      }
      for (var i = 0; i < changedRaw.length; i++) {
        var raw = changedRaw[i];
        var id = raw.identifier == null ? i : raw.identifier;
        var x = raw.clientX != null ? raw.clientX : raw.x;
        var y = raw.clientY != null ? raw.clientY : raw.y;
        var target = findTarget(x, y);
        var sEl = findScrollParent(target);
        touchTargets[id] = target;
        touchStates[id] = {
          x0: x, y0: y, t0: Date.now(), moved: false,
          scrollEl: sEl, lastY: y, lastX: x,
        };
        var changed = ttTouches([raw]);
        dispatchAll('pointerdown', x, y, all, changed, target);
        var evTs = dispatchAll('touchstart', x, y, all, changed, target);
        // 记录 touchstart 是否被 preventDefault：游戏里很多按钮（商店/摇杆/小地图/上车）
        // 自己在 touchstart 里 preventDefault 并处理，touchend 就绝不能再补发 click，
        // 否则商店这种 toggle 会被连开再关，表现为"点商店没反应"。
        var tsPrevented = !!(evTs && evTs.defaultPrevented);
        // 真机上 touchstart 被 preventDefault 后，浏览器不会再补发 mousedown/click。
        // 之前我们无条件补发 mousedown：上车按钮同时绑了 touchstart 和 mousedown，
        // 结果一按就"上车→马上下车"，看起来像根本不能上车。
        if (!tsPrevented) dispatchAll('mousedown', x, y, all, changed, target);
        if (touchStates[id]) touchStates[id].pd = tsPrevented;
      }
      sweepLostTouches(e.touches);
    });

    tt.onTouchMove(function (e) {
      var changedRaw = e.changedTouches || [];
      var all = ttTouches(e.touches);
      // 部分宿主/自动化工具在 move 阶段只给 touches、不给 changedTouches，
      // 此时按 touches 处理，否则长面板（设置/成就/角色属性）永远滑不动。
      if (!changedRaw.length && e.touches && e.touches.length) changedRaw = e.touches;
      for (var i = 0; i < changedRaw.length; i++) {
        var raw = changedRaw[i];
        var id = raw.identifier == null ? i : raw.identifier;
        var x = raw.clientX != null ? raw.clientX : raw.x;
        var y = raw.clientY != null ? raw.clientY : raw.y;
        var target = touchTargets[id] || findTarget(x, y);
        var st = touchStates[id];
        if (st) {
          if (Math.abs(x - st.x0) > 8 || Math.abs(y - st.y0) > 8) st.moved = true;
          // 滚动容器（设置/商店/成就这类长面板）：竖向拖动改 scrollTop
          if (st.scrollEl) {
            var dyTotal = Math.abs(y - st.y0), dxTotal = Math.abs(x - st.x0);
            if (dyTotal > 6 && dyTotal > dxTotal - 2) {
              var sc = st.scrollEl;
              var max = sc._maxScroll || 0;
              if (max > 0) {
                var next = (sc._scrollTop || 0) + (st.lastY - y);
                if (next < 0) next = 0;
                if (next > max) next = max;
                if (next !== (sc._scrollTop || 0)) {
                  sc._scrollTop = next;
                  VERSION++;
                  hudDirty = true;
                  st.moved = true;
                }
              }
            }
          }
          st.lastY = y;
          st.lastX = x;
        }
        var changed = ttTouches([raw]);
        dispatchAll('pointermove', x, y, all, changed, target);
        dispatchAll('touchmove', x, y, all, changed, target);
        dispatchAll('mousemove', x, y, all, changed, target);
      }
      sweepLostTouches(e.touches);
    });

    tt.onTouchEnd(function (e) {
      var changedRaw = e.changedTouches || [];
      var all = ttTouches(e.touches);
      for (var i = 0; i < changedRaw.length; i++) {
        var raw = changedRaw[i];
        var id = raw.identifier == null ? i : raw.identifier;
        var x = raw.clientX != null ? raw.clientX : raw.x;
        var y = raw.clientY != null ? raw.clientY : raw.y;
        var target = touchTargets[id] || findTarget(x, y);
        var st = touchStates[id];
        var changed = ttTouches([raw]);
        dispatchAll('pointerup', x, y, all, changed, target);
        dispatchAll('touchend', x, y, all, changed, target);
        dispatchAll('mouseup', x, y, all, changed, target);
        if (target && st && !st.moved && !st.pd && Date.now() - st.t0 < 600) {
          if (target.tagName === 'INPUT' && target.focus) target.focus();
          dispatchAll('click', x, y, [], changed, target);
        }
        delete touchTargets[id];
        delete touchStates[id];
      }
    });

    tt.onTouchCancel(function (e) {
      var changedRaw = e.changedTouches || [];
      var all = ttTouches(e.touches);
      for (var i = 0; i < changedRaw.length; i++) {
        var raw = changedRaw[i];
        var id = raw.identifier == null ? i : raw.identifier;
        var x = raw.clientX, y = raw.clientY;
        var target = touchTargets[id] || findTarget(x, y);
        var changed = ttTouches([raw]);
        dispatchAll('pointercancel', x, y, all, changed, target);
        dispatchAll('touchcancel', x, y, all, changed, target);
        delete touchTargets[id];
        delete touchStates[id];
      }
    });
    doc.hidden = false;

    // 原生键盘事件 → 当前聚焦的输入框
    function onKb(e) {
      var inp = G.__activeInput;
      if (!inp) return;
      G.__sysKbFired = true;                                               // 【fix633】系统键盘有响应 → 取消回退
      if (G.__kbFallbackT) { clearTimeout(G.__kbFallbackT); G.__kbFallbackT = null; }
      if (kbEl && kbEl.parentNode) hideKb();                               // 系统键盘接管，关掉自绘键盘避免两层叠加
      if (e && e.value != null) inp._value = String(e.value);
      VERSION++;
      hudDirty = true;
      var ev = makeEvent('input', inp, 0, 0, [], []);
      ev.value = inp.value;
      if (inp._listeners.input) fireTo(inp, ev);
    }
    try {
      if (tt.onKeyboardInput) tt.onKeyboardInput(onKb);
      if (tt.onKeyboardConfirm) tt.onKeyboardConfirm(function (e) { onKb(e); var i = G.__activeInput; if (i) i.blur(); });
      if (tt.onKeyboardComplete) tt.onKeyboardComplete(function (e) { onKb(e); });
    } catch (eKB) {}
  }

  // ============ 安装 ============
  // 移植层补丁样式：源 HTML 里用 @media 写的规则会被丢弃，这里补上必须生效的几条，
  // 并把全屏长面板（设置/成就/商店）压紧一点，配合引擎新增的滚动能力使用。
  var PATCH_CSS = [
    '#mapPanel > canvas{position:absolute;left:0;top:0;width:100%;height:100%;z-index:1}',
    '#mapPanel .map-head{z-index:3}',
    '#mapPanel .map-foot{z-index:3}',
    '#mapClose{position:absolute;left:4px;right:auto;top:4px;width:54px;height:44px;font-size:26px;text-align:center;z-index:4}',
    // 抖音小游戏右上角有系统「退出/更多」按钮，页面关闭按钮统一挪到标题栏左侧，避免叠在一起
    '#mapPanel .map-head{padding-left:64px}',
    '#setPanel .st-head,#statsPanel .st-head,#achvPanel .st-head{position:relative;padding-left:64px}',
    '#setPanel .st-close,#statsPanel .st-close,#achvPanel .st-close{position:absolute;left:4px;right:auto;top:6px;width:54px;height:44px;display:block;font-size:26px;text-align:center}',
    '#shop .shop-close{left:12px;right:auto;font-size:24px}',
    // 商店按钮放在生命/耐力条左侧：vitals 外宽 190 + right 12 + 间距 8 = 210。
    '#shopBtn{right:210px}',
    // 右上角「build 版本号」是网页版调试标记：移植包里没有 cf-build meta，会显示成
    // “build undefined”，既没意义又挡视线，直接隐藏。
    '#build{display:none!important}',
    '#setPanel .set-sec{padding:10px 14px}',
    '#setPanel .set-desc{margin:0 0 8px;line-height:1.55;font-size:12px}',
    '#setPanel .set-desc.set-dim{font-size:11px}',
    '#setPanel .set-row{margin-bottom:10px}',
    '#setPanel .st-head{padding:10px 14px}',
    '#setPanel .set-sec h4{margin:0 0 6px}',
    '#setPanel .mode-tab{padding:8px 6px}',
    '#setPanel .map-btn{padding:9px 18px}',
    '#achvPanel .achv-list{display:flex;flex-wrap:wrap;gap:10px}',
    '#achvPanel .achv-card{width:calc(50% - 6px);box-sizing:border-box}',
    // 引擎不支持 CSS Grid；角色属性的基础值网格原来是 auto-fill 多列，
    // 不补这几条会变成"一行只放一项"，数值被甩到屏幕最右边，看起来像排版坏了。
    '#statsPanel .st-bgrid{display:flex;flex-wrap:wrap;gap:6px 14px}',
    '#statsPanel .st-bcell{width:calc(20% - 12px);box-sizing:border-box;min-width:130px}',
    // 商店右下角悬浮的「开发者模式」会盖住商品详情里的购买按钮（小屏更严重）。
    // 设置面板里已有同样入口（#setDevBtn），这里隐藏悬浮按钮，避免挡住购买。
    '#shopDevBtn{display:none!important}',
    // 手机横屏只有 393px 高：原版详情列（152px 预览 + 名称/类型/属性/购买）会溢出，
    // 购买按钮被挤到看不见的地方。整体压缩一点，保证「价格/购买」始终露出来。
    '#shop .shop-view{height:84px!important;margin:2px 0 4px!important}',
    '#shop .shop-detail{width:220px!important;min-width:200px!important;padding:6px 10px!important}',
    '#shop .shop-detail-name{font-size:15px!important;margin-bottom:2px!important}',
    '#shop .shop-detail-type{margin-bottom:4px!important}',
    '#shop .shop-detail-stats{gap:3px!important;margin-bottom:6px!important}',
    '#shop .shop-stat{padding:2px 6px!important}',
    // 简介最多两行，避免把「价格/购买」挤到面板外面
    '#shop .shop-detail-desc{max-height:30px!important;overflow:hidden!important;margin-bottom:6px!important;padding:4px 6px!important}',
    '#shop .shop-buy-btn{padding:8px!important;margin-top:2px!important}',
    // 【fix589】商店列表滑不下去：.shop-mid 是 flex 行里的子项，高度被内容撑开（不是容器高度），
    // 于是 _maxScroll 恒为 0，overflow-y:auto 形同虚设，内容直接被 #shop 的 overflow:hidden 切掉。
    // 给它一个明确的 100% 高度（父级 .shop-body 是定高），滚动才真正生效。
    '#shop{max-height:86vh!important}',
    '#shop .shop-body{height:calc(86vh - 56px)!important;overflow:hidden!important}',
    '#shop .shop-cats,#shop .shop-mid,#shop .shop-detail{height:100%!important;box-sizing:border-box!important}',
  ].join('\n');
  parseCSS(ui.css + '\n' + PATCH_CSS);
  parseHTMLFragment(ui.html, body);
  // meta[name="cf-build"]：游戏主脚本要读这个版本号
  (function () {
    var meta = new El('meta');
    meta._attrs.name = 'cf-build';
    meta._attrs.content = ui.build || 'dev';
    head.appendChild(meta);
    allEls.push(meta);
  })();
  // 建索引
  (function indexAll(el) {
    for (var i = 0; i < el.children.length; i++) {
      var c = el.children[i];
      if (c.nodeType !== 1) continue;
      allEls.push(c);
      if (c.id) idMap[c.id] = c;
      indexAll(c);
    }
  })(body);

  G.document = documentObj;
  // elementFromPoint：游戏在捕获阶段用它判断"这次触摸是不是落在自制面板上"，
  // 命中 #retPanel/#wikiPanel/#folkDex 时手动补发 click。缺少它时 try/catch 直接吞掉，
  // 于是返程机票、民居百科、建筑图鉴这些面板的按钮在手机上全点不动。
  documentObj.elementFromPoint = function (x, y) {
    try { return findTarget(x, y) || body; } catch (e) { return body; }
  };
  G.DocumentFragment = El;
  G.Node = El;
  G.Element = El;
  G.HTMLElement = El;
  G.getComputedStyle = function (el) { return computedStyle(el); };
  G.addEventListener = function (t, fn) { (windowListeners[t] = windowListeners[t] || []).push(fn); };
  G.removeEventListener = function (t, fn) { var a = windowListeners[t]; if (a) { var i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } };
  // window 作为事件链末端
  G._listeners = windowListeners;

  bindInput();

  // ============ 与 three 的叠加 ============
  var hudTex = null, hudScene = null, hudCam = null;

  function wrapThree(THREE) {
    var Orig = THREE.WebGLRenderer;
    var used = false;
    function Patched(params) {
      var r = new Orig(params);
      if (!used) { used = true; attachOverlay(THREE, r); }
      return r;
    }
    Patched.prototype = Orig.prototype;
    THREE.WebGLRenderer = Patched;
  }

  function attachOverlay(THREE, r) {
    try {
      hudTex = new THREE.CanvasTexture(hudCanvas);
      hudTex.minFilter = THREE.LinearFilter;
      hudTex.magFilter = THREE.LinearFilter;
      hudTex.generateMipmaps = false;
      hudScene = new THREE.Scene();
      hudCam = new THREE.OrthographicCamera(-VW / 2, VW / 2, VH / 2, -VH / 2, -10, 10);
      hudCam.position.z = 5;
      var geo = new THREE.PlaneGeometry(VW, VH);
      var mat = new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, depthTest: false, depthWrite: false });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      hudScene.add(mesh);
      var lastDrawMs = 0;
      // 【fix592】HUD 节流改为「按帧数 + 按耗时」双闸：实测真机 HUD 单次重绘 30.9ms，
      // 而帧本身只有 9fps(111ms)，原来 120ms 的时间间隔几乎每帧都到期 → 等于每帧都重绘。
      // 现在强制最多每 hudFrameGap 帧画一次，慢机上按耗时自动拉到 3~4 帧一次。
      // 【fix617】低帧率下 HUD 重绘本身成了大头（真机诊断行显示 HUD 耗时异常高）。
      // 【fix622】再降一档：最快每 6 帧、间隔 200ms；慢的时候拉到 10 帧，把时间让给 3D。
      var hudFrameNo = 0, lastHudFrame = 0, hudFrameGap = 6;
      var hudInterval = 200;
      // 【fix622】HUD 每秒实际重绘次数：调试行直接显示，确认节流真的生效
      // （之前只显示单次耗时，看不出"每秒画了几次"，无法判断是不是在每帧重画）
      var _hudDrawCnt = 0, _hudRateT0 = 0;
      var origRender = r.render;
      r.render = function (scene, camera) {
        if (G.__cfDiag) G.__cfDiag.render++;
        // 【fix590】真实性能指标：必须在 3D 那趟 render 之后立刻取 info，
        // 否则会被后面的 HUD 那次 render 覆盖成「调用 1 / 三角 0」（之前诊断图就是这个假数据）。
        var _S = G.__cfStats || (G.__cfStats = {});
        var _hasPerf = (typeof performance !== 'undefined' && performance.now);
        var _t0 = _hasPerf ? performance.now() : 0;
        origRender.call(r, scene, camera);
        if (_hasPerf) _S.ms3d = performance.now() - _t0;
        var _inf = r.info && r.info.render;
        if (_inf) { _S.calls = _inf.calls; _S.tris = _inf.triangles; }
        // 【fix632】启动封面：整层改画海报（2 秒后自动进入），期间不画任何 HUD 元素
        var _spBefore = _spState;
        if (splashTick()) {
          try { drawSplashOnHud(); hudTex.needsUpdate = true; } catch (eSp) {}
          return;
        }
        if (_spBefore !== 3) hudDirty = true;   // 封面刚结束这一帧：强制重画正常 HUD，避免残留海报
        hudFrameNo++;
        var nowMs = Date.now();
        if (hudDirty && (hudFrameNo - lastHudFrame) >= hudFrameGap && nowMs - lastDrawMs > hudInterval) {
          lastHudFrame = hudFrameNo;
          lastDrawMs = nowMs;
          var _d0 = _hasPerf ? performance.now() : 0;
          try {
            drawHud();
            // 【fix614】绘制成功后才上传贴图；万一中途异常，保留上一帧纹理（不闪空白/残缺 UI）。
            hudTex.needsUpdate = true;
          } catch (e) {
            if (G.__cfDiag) G.__cfDiag.err = String(e && e.message);
            console.error('[hud-draw]', e && e.message);
          }
          if (_hasPerf) {
            var _dur = performance.now() - _d0;
            _S.msDraw = _dur;
            _hudDrawCnt++;
            // 单次重绘越贵，间隔越大：>40ms→10 帧，>25ms→8 帧，>12ms→7 帧，很快→6 帧。
            // 【fix622】下限从 4 帧提到 6 帧：HUD 单次 30~40ms 时 4 帧一次仍然太密。
            if (_dur > 40) hudFrameGap = 10;
            else if (_dur > 25) hudFrameGap = 8;
            else if (_dur > 12) hudFrameGap = 7;
            else if (_dur < 6) hudFrameGap = 6;
            // 【fix598】持续偏慢就降 HUD 像素比，从根上压低每次重绘的耗时。
            _S.hudPr = PR;
            maybeLowerHudPr(_dur);
          }
          hudDirty = false;
        }
        // 【fix622】每秒统计一次 HUD 实际重绘次数 → 调试行 "HUD 次/s"
        if (_hasPerf) {
          var _rn = performance.now();
          if (!_hudRateT0) _hudRateT0 = _rn;
          else if (_rn - _hudRateT0 >= 1000) {
            _S.hudRate = _hudDrawCnt * 1000 / (_rn - _hudRateT0);
            _hudDrawCnt = 0; _hudRateT0 = _rn;
          }
        }
        if (hudScene) {
          var ac = r.autoClear;
          r.autoClear = false;
          origRender.call(r, hudScene, hudCam);
          r.autoClear = ac;
        }
        if (G.__cfDiag) G.__cfDiag.hud++;
      };
    } catch (e) {
      console.error('[hud-overlay]', e && e.message);
    }
  }

  // 每帧检查脏标记（样式/文本变化 → 重绘）
  var lastVer = 0, lastTextVer = 0, diagTick = 0;
  setInterval(function () {
    if (VERSION !== lastVer || TEXT_VERSION !== lastTextVer) {
      lastVer = VERSION; lastTextVer = TEXT_VERSION;
      hudDirty = true;
    }
    diagTick++;
    if (diagTick % 30 === 0 && G.__cfDiag) {
      try { console.log('[hud] render=' + G.__cfDiag.render + ' hud=' + G.__cfDiag.hud + ' err=' + (G.__cfDiag.err || 'none')); } catch (e) {}
    }
  }, 100);

  return {
    wrapThree: wrapThree,
    markDirty: function () { hudDirty = true; },
    layout: layoutAll,
    redraw: drawHud,
    hudCanvas: hudCanvas,
    root: body,
    get version() { return VERSION; },
    // 切后台/失去焦点时调用：把所有还按着的手指当作抬起，避免摇杆卡住
    dropAllTouches: function () { try { dropAllTouches(); } catch (e) {} },
    // 让 HUD 纹理分辨率跟随 3D 绘制缓冲的分辨率（1:1 不重采样，字最清楚）
    setHudPixelRatio: function (pr) { applyHudPr(pr); },
    getHudPixelRatio: function () { return PR; },
  };
}

module.exports = { install: install };
