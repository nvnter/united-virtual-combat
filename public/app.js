/* United Virtual Combat — client JS
   (a) attribute / frame steppers with the 60-point creation budget
   (b) division frame limits (window.UVC_FRAME)
   (c) premium 2D 8-bit pixel fighter studio preview (224x304 canvas)
   No external dependencies. */
(function () {
  'use strict';

  var ATTR_BASE = 30;      // every attribute starts at 30
  var ATTR_MIN = 10;       // creation floor
  var ATTR_MAX = 60;       // creation cap per attribute
  var POINTS_BUDGET = 60;  // total points above base that may be spent

  /* Fallback mirrors the server FRAME table; window.UVC_FRAME wins when present.
     Values are [min, max] for height (in), weight (lb), reach (in). */
  var FALLBACK_FRAME = {
    "Men's Flyweight":     { h: [60, 70], w: [115, 140], r: [58, 72] },
    "Men's Lightweight":   { h: [64, 74], w: [140, 170], r: [62, 78] },
    "Men's Heavyweight":   { h: [68, 80], w: [205, 285], r: [68, 86] },
    "Women's Flyweight":   { h: [58, 68], w: [105, 130], r: [56, 70] },
    "Women's Lightweight": { h: [61, 71], w: [130, 160], r: [60, 76] },
    "Women's Heavyweight": { h: [65, 76], w: [175, 250], r: [64, 82] }
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function intVal(input, fallback) {
    var v = parseInt(input && input.value, 10);
    return isNaN(v) ? fallback : v;
  }
  /* Height is stored/submitted in total inches; members always see
     feet and inches (Jay, Dec 31): 70 -> 5'10" */
  function heightFmt(inches) {
    var v = Math.round(+inches || 0);
    return Math.floor(v / 12) + "'" + (v % 12) + '"';
  }
  function syncHeightDisplay() {
    var hidden = document.getElementById('height');
    var display = document.getElementById('heightDisplay');
    if (hidden && display) display.value = heightFmt(intVal(hidden, 70));
  }

  /* ---------------------------------------------------------------
     (b) Frame limits
     window.UVC_FRAME may be division -> {h:[lo,hi], w:[lo,hi], r:[lo,hi]}
     (what server.js emits) or division -> [hRange, wRange, rRange].
     --------------------------------------------------------------- */
  function frameFor(division) {
    var raw = (window.UVC_FRAME && window.UVC_FRAME[division]) ||
              FALLBACK_FRAME[division];
    if (!raw) return null;
    if (Array.isArray(raw)) return { h: raw[0], w: raw[1], r: raw[2] };
    return { h: raw.h, w: raw.w, r: raw.r || raw.reach };
  }

  var FRAME_FIELDS = [
    { id: 'height', key: 'h', label: 'height', unit: 'in' },
    { id: 'reach',  key: 'r', label: 'reach',  unit: 'in' },
    { id: 'weight', key: 'w', label: 'weight', unit: 'lb' }
  ];

  function currentFrame() {
    var division = $('#division');
    return division ? frameFor(division.value) : null;
  }

  /* setMid=true (division changed): reset frame to mid-range defaults.
     setMid=false (page load): keep in-range values, pull out-of-range
     values to the mid-range default so the form never starts illegal. */
  function applyFrame(setMid) {
    var division = $('#division');
    if (!division) return;
    var frame = frameFor(division.value);
    if (!frame) return;

    FRAME_FIELDS.forEach(function (field) {
      var input = document.getElementById(field.id);
      var range = frame[field.key];
      if (!input || !range) return;
      var mid = Math.round((range[0] + range[1]) / 2);
      var value = intVal(input, mid);
      input.min = range[0];
      input.max = range[1];
      input.value = (setMid || value < range[0] || value > range[1])
        ? mid
        : clamp(value, range[0], range[1]);
    });

    var note = $('#frame-note');
    if (note) {
      note.textContent =
        division.value + ' limits: height ' + heightFmt(frame.h[0]) + '–' + heightFmt(frame.h[1]) + ' · ' +
        'reach ' + frame.r[0] + '–' + frame.r[1] + ' in · ' +
        'weight ' + frame.w[0] + '–' + frame.w[1] + ' lb. ' +
        'Taller/longer helps range, costs footwork and gas. ' +
        'Heavier helps power, costs speed.';
    }
    syncHeightDisplay();
    refreshStepperStates();
  }

  /* ---------------------------------------------------------------
     (a) Steppers + attribute points budget
     --------------------------------------------------------------- */
  function attrInputs() { return $all('input[name^="attr_"]'); }
  function isAttrInput(input) {
    return !!input && input.name && input.name.indexOf('attr_') === 0;
  }
  function pointsSpent() {
    return attrInputs().reduce(function (sum, input) {
      return sum + Math.max(0, intVal(input, ATTR_BASE) - ATTR_BASE);
    }, 0);
  }
  function pointsLeft() { return POINTS_BUDGET - pointsSpent(); }

  function boundsFor(input) {
    if (isAttrInput(input)) return [ATTR_MIN, ATTR_MAX];
    var frame = currentFrame();
    if (frame) {
      for (var i = 0; i < FRAME_FIELDS.length; i++) {
        if (input.id === FRAME_FIELDS[i].id) return frame[FRAME_FIELDS[i].key];
      }
    }
    var lo = parseInt(input.min, 10);
    var hi = parseInt(input.max, 10);
    return [isNaN(lo) ? -Infinity : lo, isNaN(hi) ? Infinity : hi];
  }

  function refreshStepperStates() {
    var left = pointsLeft();
    $all('button[data-step]').forEach(function (button) {
      var wrap = button.closest ? button.closest('.stepper') : button.parentNode;
      var input = wrap ? $('input', wrap) : null;
      if (!input) return;
      var step = parseInt(button.getAttribute('data-step'), 10) || 0;
      var value = intVal(input, 0);
      var bounds = boundsFor(input);
      var disabled = false;
      if (step > 0) {
        disabled = value >= bounds[1] ||
                   (isAttrInput(input) && left <= 0);
      } else if (step < 0) {
        disabled = value <= bounds[0];
      }
      button.disabled = disabled;
      button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    });
  }

  function updatePoints() {
    var left = pointsLeft();
    var el = $('#points-left');
    if (el) {
      el.textContent = left;
      el.style.color = left <= 0 ? '#ff3355' : '';
    }
    refreshStepperStates();
    return left;
  }

  function onStepperClick(event) {
    var button = event.target.closest
      ? event.target.closest('button[data-step]')
      : null;
    if (!button || button.disabled) return;
    var wrap = button.closest('.stepper') || button.parentNode;
    var input = wrap ? $('input', wrap) : null;
    if (!input) return;

    var step = parseInt(button.getAttribute('data-step'), 10) || 0;
    if (!step) return;
    var value = intVal(input, isAttrInput(input) ? ATTR_BASE : 0);
    var next = value + step;

    if (isAttrInput(input)) {
      if (step > 0) {
        var left = pointsLeft();
        if (value >= ATTR_MAX || left <= 0) return; // budget / cap block
        next = Math.min(next, value + left);        // never overspend
      }
      next = clamp(next, ATTR_MIN, ATTR_MAX);
    } else {
      var bounds = boundsFor(input);
      next = clamp(next, bounds[0], bounds[1]);
    }

    if (next === value) { refreshStepperStates(); return; }
    input.value = next;
    syncHeightDisplay();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    updatePoints();
  }

  /* ---------------------------------------------------------------
     (c) Pixel fighter studio preview — 224x304, 4px blocks, 56x76 grid
     --------------------------------------------------------------- */
  var canvas = $('#pixelCanvas');
  var ctx = canvas ? canvas.getContext('2d') : null;
  var SCALE = 4, GRID_W = 56, GRID_H = 76;

  var look = {
    skin: '#f2c79b', hairStyle: 'short', hairColor: '#14141c',
    kit: '#c8102e', gloves: '#c8102e', tattoo: 'none', build: 'Athletic'
  };

  function fieldValue(name, fallback) {
    var checked = $('input[name="' + name + '"]:checked');
    if (checked) return checked.value;
    var field = document.querySelector(
      'select[name="' + name + '"], input[name="' + name + '"]');
    return field && field.value ? field.value : fallback;
  }

  function readLook() {
    look.skin = fieldValue('skin', look.skin);
    look.hairStyle = fieldValue('hairStyle', look.hairStyle);
    look.hairColor = fieldValue('hairColor', look.hairColor);
    look.kit = fieldValue('kit', look.kit);
    look.gloves = fieldValue('gloves', look.gloves);
    look.tattoo = fieldValue('tattoo', look.tattoo);
    look.build = fieldValue('build', look.build);
    return look;
  }

  /* Shade a #rrggbb colour by amt (-100..100). */
  function shade(hex, amt) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return hex || '#888';
    var n = parseInt(hex.slice(1), 16);
    function ch(v) {
      return clamp(Math.round(amt < 0 ? v * (1 + amt / 100)
                                      : v + (255 - v) * (amt / 100)), 0, 255);
    }
    var r = ch(n >> 16), g = ch((n >> 8) & 255), b = ch(n & 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  function drawFighter(now) {
    if (!ctx) return;
    var t = now || 0;
    var reduced = window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var bounce = reduced ? 0 : Math.round(Math.sin(t / 260) * 1.2); // idle bounce, grid units
    var gloveBob = reduced ? 0 : Math.round(Math.sin(t / 260 + 0.9));
    var build = look.build === 'Powerful' ? 3 : look.build === 'Lean' ? -2 : 0;
    var skin = look.skin, skinDark = shade(skin, -22), skinDeep = shade(skin, -38);
    var hair = look.hairColor, hairLight = shade(hair, 34), hairDark = shade(hair, -30);
    var kit = look.kit, kitDark = shade(kit, -30), kitLight = shade(kit, 26);
    var glove = look.gloves, gloveDark = shade(glove, -32), gloveLight = shade(glove, 34);
    var ink = '#1d1f2b', outline = '#07070d', gold = '#f5c542';

    ctx.imageSmoothingEnabled = false;

    /* --- arena backdrop --- */
    var bg = ctx.createLinearGradient(0, 0, 0, canvas.height);
    bg.addColorStop(0, '#171728'); bg.addColorStop(0.55, '#0c0c16');
    bg.addColorStop(1, '#07070c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    /* crowd speckle (deterministic) */
    var seed = 42;
    function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
    for (var i = 0; i < 150; i++) {
      var cx = rnd() * canvas.width, cy = rnd() * 118;
      if (cx > 62 && cx < 162 && cy > 26) continue; // keep the spotlight clear
      ctx.fillStyle = ['rgba(245,197,66,.30)', 'rgba(255,255,255,.20)',
                       'rgba(200,16,46,.34)', 'rgba(120,130,200,.26)'][i % 4];
      ctx.fillRect(cx, cy, 3, 3);
    }

    /* spotlight cone + halo */
    var cone = ctx.createLinearGradient(0, 0, 0, 292);
    cone.addColorStop(0, 'rgba(255,223,138,.34)');
    cone.addColorStop(1, 'rgba(255,223,138,.02)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(88, 0); ctx.lineTo(136, 0); ctx.lineTo(196, 292); ctx.lineTo(28, 292);
    ctx.closePath(); ctx.fill();
    var halo = ctx.createRadialGradient(112, 128, 8, 112, 128, 118);
    halo.addColorStop(0, 'rgba(245,197,66,.26)');
    halo.addColorStop(0.7, 'rgba(200,16,46,.10)');
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    /* octagon floor */
    ctx.beginPath();
    ctx.ellipse(112, 286, 96, 20, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#191927'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(245,197,66,.75)'; ctx.stroke();
    ctx.beginPath();
    for (var k = 0; k < 8; k++) {
      var a = (Math.PI / 4) * k + Math.PI / 8;
      var ox = 112 + Math.cos(a) * 84, oy = 286 + Math.sin(a) * 16;
      if (k === 0) ctx.moveTo(ox, oy); else ctx.lineTo(ox, oy);
    }
    ctx.closePath();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(200,16,46,.8)'; ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(112, 286, 44, 9, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.stroke();

    /* ground shadow (tightens as the fighter bounces up) */
    ctx.beginPath();
    ctx.ellipse(112, 290, 62 + bounce * 4, 8, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fill();

    /* --- pixel block helpers (grid units, fighter bounce applied) --- */
    function px(x, y, w, h, c) {
      ctx.fillStyle = c;
      ctx.fillRect(x * SCALE, (y + bounce) * SCALE, w * SCALE, h * SCALE);
    }
    function outlined(x, y, w, h, c) {
      px(x - 1, y - 1, w + 2, h + 2, outline);
      px(x, y, w, h, c);
    }

    var tx = 18 - build, tw = 20 + build * 2; // torso x / width

    /* --- back hair (behind body) --- */
    if (look.hairStyle === 'ponytail') {
      px(36, 5, 5, 5, hair); px(37, 9, 5, 8, hair); px(38, 16, 4, 8, hairDark);
      px(38, 23, 3, 6, hair); px(36, 4, 4, 2, gold); // tie
    } else if (look.hairStyle === 'braid') {
      for (var bRow = 0; bRow < 7; bRow++) {
        px(36 - (bRow % 2), 8 + bRow * 3, 4, 3, bRow % 2 ? hairDark : hair);
      }
      px(35, 29, 4, 2, gold);
    } else if (look.hairStyle === 'dreads') {
      [16, 36].forEach(function (sx) {
        for (var dRow = 0; dRow < 6; dRow++) {
          px(sx, 7 + dRow * 3, 4, 3, dRow % 2 ? hairDark : hair);
        }
        px(sx + 1, 25, 2, 2, gold);
      });
    } else if (look.hairStyle === 'afro') {
      outlined(16, 1, 24, 9, hair);
      px(18, 0, 20, 3, hair); px(15, 4, 26, 5, hair);
      [[19, 2], [25, 1], [32, 2], [21, 5], [29, 4], [35, 5]].forEach(function (p) {
        px(p[0], p[1], 3, 2, hairLight);
      });
      [[22, 3], [30, 6], [17, 6]].forEach(function (p) { px(p[0], p[1], 3, 2, hairDark); });
    }

    /* --- legs & shoes (fighting stance) --- */
    outlined(18, 46, 8, 11, skin); outlined(30, 46, 8, 11, skin);       // thighs
    px(18, 52, 8, 2, skinDark); px(30, 52, 8, 2, skinDark);             // knees
    outlined(17, 56, 6, 12, skin); outlined(33, 56, 6, 12, skin);        // shins
    px(17, 56, 2, 12, skinDark); px(37, 56, 2, 12, skinDark);            // calf shade
    px(17, 65, 6, 3, kit); px(33, 65, 6, 3, kit);                        // ankle wraps
    px(17, 65, 6, 1, gold); px(33, 65, 6, 1, gold);
    outlined(15, 68, 11, 4, '#15151d'); outlined(30, 68, 11, 4, '#15151d'); // shoes
    px(15, 71, 11, 1, gold); px(30, 71, 11, 1, gold);
    px(15, 68, 4, 2, glove); px(37, 68, 4, 2, glove);

    /* --- torso --- */
    px(24, 18, 8, 5, skinDark);                                          // neck
    outlined(tx, 21, tw, 16, skin);
    px(tx, 21, 3, 16, skinDark); px(tx + tw - 3, 21, 3, 16, skinDark);   // side shade
    px(tx + 2, 24, tw - 4, 1, skinDark);                                 // pec line
    px(27, 26, 2, 9, skinDark);                                          // centre line
    [29, 32].forEach(function (ay) { px(tx + 4, ay, tw - 8, 1, skinDark); }); // abs

    /* --- tattoo (chest) --- */
    if (look.tattoo === 'wings') {
      [0, 1].forEach(function (side) {
        for (var wRow = 0; wRow < 4; wRow++) {
          var wx = side ? 29 + wRow : 27 - (7 - wRow);
          px(wx, 23 + wRow, 7 - wRow, 1, ink);
          px(side ? wx + 6 - wRow : wx, 23 + wRow, 1, 1, gold);
        }
      });
      px(27, 24, 2, 5, ink);
    } else if (look.tattoo === 'skull') {
      outlined(24, 23, 8, 7, '#e8e2d0');
      px(25, 26, 2, 2, ink); px(29, 26, 2, 2, ink); px(27, 28, 2, 1, ink);
      px(25, 30, 6, 2, '#cfc7ae');
      [26, 28, 30].forEach(function (txp) { px(txp, 30, 1, 2, ink); });
    } else if (look.tattoo === 'koi') {
      px(22, 30, 4, 3, '#1450b4'); px(30, 24, 4, 3, '#1450b4');         // waves
      px(24, 27, 3, 3, '#ff6a00'); px(27, 25, 3, 3, '#ff6a00');
      px(29, 23, 4, 3, '#ff8c2e'); px(32, 22, 2, 2, '#ff6a00');          // body/tail
      px(24, 31, 2, 2, '#ff6a00'); px(31, 24, 1, 1, ink);                // fin/eye
      px(26, 26, 1, 1, '#ffd23e'); px(28, 24, 1, 1, '#ffd23e');
    } else if (look.tattoo === 'tribal') {
      px(tx + 1, 22, 6, 2, ink); px(tx + 1, 24, 4, 2, ink); px(tx + 2, 26, 2, 4, ink);
      px(tx + tw - 7, 22, 6, 2, ink); px(tx + tw - 5, 24, 4, 2, ink);
      px(24, 28, 8, 2, ink); px(26, 30, 4, 2, ink);
    } else if (look.tattoo === 'barbed') {
      px(tx + 2, 27, tw - 4, 1, ink);
      for (var bx = tx + 3; bx < tx + tw - 3; bx += 3) {
        px(bx, 26, 1, 3, ink); px(bx + 1, 27, 1, 1, ink);
      }
      px(26, 31, 4, 1, ink); px(27, 32, 2, 2, ink);
    }

    /* --- kit shorts --- */
    outlined(tx - 1, 36, tw + 2, 12, kit);
    px(tx - 1, 36, tw + 2, 3, kitDark);                                  // waistband
    px(tx - 1, 36, tw + 2, 1, gold);
    px(tx - 1, 39, 2, 9, kitLight); px(tx + tw - 1, 39, 2, 9, kitLight); // side stripes
    px(27, 40, 2, 8, kitDark);                                           // centre split
    px(tx - 1, 46, tw + 2, 2, kitDark);                                  // hems
    px(26, 41, 4, 2, gold);                                              // crest

    /* --- head & face --- */
    px(18, 11, 3, 5, skinDark); px(35, 11, 3, 5, skinDark);              // ears
    outlined(20, 6, 16, 14, skin);
    px(20, 16, 16, 4, skinDark);                                         // jaw shade
    px(22, 19, 12, 2, skin);                                             // chin
    px(22, 10, 4, 1, hairDark); px(30, 10, 4, 1, hairDark);              // brows
    px(23, 12, 3, 2, '#101016'); px(30, 12, 3, 2, '#101016');            // eyes
    px(23, 12, 1, 1, '#fff'); px(30, 12, 1, 1, '#fff');
    px(27, 13, 2, 3, skinDeep);                                          // nose
    px(25, 17, 6, 1, '#7a3b2e'); px(26, 18, 4, 1, '#5d2a20');            // mouth/guard
    if (look.tattoo !== 'none') px(20, 14, 2, 3, ink);                   // cheek mark

    /* --- hair (front/top) --- */
    switch (look.hairStyle) {
      case 'bald':
        px(23, 6, 6, 2, 'rgba(255,255,255,.28)');                        // scalp shine
        px(20, 8, 2, 4, skinDark); px(34, 8, 2, 4, skinDark);
        break;
      case 'slick':
        outlined(20, 3, 16, 5, hair);
        px(22, 2, 11, 2, hair); px(20, 6, 3, 7, hair);                   // swept side
        px(23, 4, 10, 1, hairLight); px(24, 6, 9, 1, hairLight);
        break;
      case 'mohawk':
        px(20, 6, 16, 2, skinDark);                                      // shaved sides
        outlined(25, 1, 6, 8, hair);
        px(26, 0, 4, 2, hair); px(25, 2, 6, 2, hairLight);
        px(27, 4, 2, 5, hairDark);
        break;
      case 'afro':
        px(18, 6, 20, 3, hair);                                          // hairline
        break;
      case 'dreads':
        outlined(19, 3, 18, 6, hair);
        [21, 25, 29, 33].forEach(function (dx) { px(dx, 4, 2, 5, hairDark); });
        break;
      case 'ponytail':
      case 'braid':
        outlined(20, 3, 16, 6, hair);
        px(20, 7, 3, 4, hair); px(33, 7, 3, 4, hair);
        px(23, 4, 9, 1, hairLight);
        break;
      case 'short':
      default:
        outlined(20, 3, 16, 6, hair);
        px(20, 7, 3, 4, hair); px(33, 7, 3, 4, hair);
        px(22, 4, 8, 1, hairLight);
        break;
    }

    /* --- arms in guard pose + gloves up (frontmost) --- */
    function arm(side) { // side: 0 left, 1 right (mirrored)
      function mx(x, w) { return side ? GRID_W - x - w : x; }
      /* upper arm angling out from the shoulder, forearm rising to the guard */
      outlined(mx(11 - build, 8), 27, 8, 5, skin);
      outlined(mx(9 - build, 6), 21, 6, 8, skin);
      px(mx(9 - build, 2), 21, 2, 8, skinDark);
      if (look.tattoo === 'tribal' || look.tattoo === 'barbed') {
        px(mx(10 - build, 6), 25, 6, 2, ink);                            // arm band
      }
      var gy = 11 + gloveBob;
      outlined(mx(4 - build, 13), gy, 13, 12, glove);                    // glove body
      px(mx(4 - build, 13), gy, 13, 3, gloveLight);                      // highlight
      px(mx(4 - build, 3), gy + 3, 3, 9, gloveDark);                     // outer shade
      px(mx(14 - build, 3), gy + 6, 3, 5, gloveDark);                    // thumb
      px(mx(7 - build, 3), gy + 4, 3, 2, 'rgba(255,255,255,.5)');        // sheen
      px(mx(5 - build, 11), gy + 12, 11, 3, '#e8e8e8');                  // wrist wrap
      px(mx(5 - build, 11), gy + 14, 11, 1, gold);
    }
    arm(0); arm(1);
  }

  var rafId = null;
  function animate(now) {
    drawFighter(now);
    rafId = window.requestAnimationFrame(animate);
  }
  function startPreview() {
    if (!ctx) return;
    readLook();
    var reduced = window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) { drawFighter(0); return; }
    if (rafId === null) rafId = window.requestAnimationFrame(animate);
  }

  /* ---------------------------------------------------------------
     Wire-up
     --------------------------------------------------------------- */
  function init() {
    document.addEventListener('click', onStepperClick);

    var division = $('#division');
    if (division) {
      division.addEventListener('change', function () {
        applyFrame(true); // clamp/reset to the new division's mid-range
        readLook();
        drawFighter(performance.now());
      });
    }

    /* Redraw the studio preview (and re-check the budget) on any form edit. */
    ['input', 'change'].forEach(function (type) {
      document.addEventListener(type, function (event) {
        if (event.target && event.target.closest &&
            event.target.closest('form')) {
          readLook();
          updatePoints();
          drawFighter(performance.now());
        }
      });
    });

    applyFrame(false);
    updatePoints();
    startPreview();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/* Pro polish: active nav, reveal, animated bars/counters, submit state */
(function(){
  var path=location.pathname;
  document.querySelectorAll('[data-nav]').forEach(function(a){
    if(a.getAttribute('data-nav')===path)a.classList.add('active');
  });
  var reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  function animateBars(root){(root||document).querySelectorAll('.bar>i[data-w]').forEach(function(el){
    requestAnimationFrame(function(){el.style.width=Math.max(0,Math.min(100,+el.dataset.w||0))+'%';});});}
  function count(el){var target=+el.dataset.count||0;if(reduced||!target){el.textContent=target;return;}
    var start=performance.now();(function tick(now){var p=Math.min(1,(now-start)/800);
      el.textContent=Math.round(target*(1-Math.pow(1-p,3)));if(p<1)requestAnimationFrame(tick);})(start);}
  if('IntersectionObserver' in window&&!reduced){
    var io=new IntersectionObserver(function(entries){entries.forEach(function(e){
      if(e.isIntersecting){e.target.classList.add('in');animateBars(e.target);
        e.target.querySelectorAll('[data-count]').forEach(count);io.unobserve(e.target);}});},{threshold:.12});
    document.querySelectorAll('.reveal').forEach(function(el){io.observe(el);});
  }else{document.querySelectorAll('.reveal').forEach(function(el){el.classList.add('in');});
    document.querySelectorAll('[data-count]').forEach(count);}
  animateBars(document);
  document.querySelectorAll('form').forEach(function(form){
    form.addEventListener('submit',function(e){
      /* Disable the tapped button only AFTER form data is built:
         disabling the submitter inside the submit handler drops its
         name/value from the submission (Deselect pick=clear, Stack
         pick=a — HOLD ON, Dec 26). Deferring one tick keeps the
         Working… state without eating the value. */
      var btn=e.submitter||form.querySelector('button[type="submit"],button:not([type="button"])');
      if(btn&&!btn.disabled){btn.dataset.label=btn.textContent;btn.textContent='Working…';
        setTimeout(function(){btn.disabled=true;},0);
        setTimeout(function(){btn.disabled=false;btn.textContent=btn.dataset.label;},6000);}
    });});
})();

/* Fight replay: timestamped feed, momentum, pixel fighter state reactions */
(function(){
  var events=window.UVC_REPLAY; if(!events||!events.length)return;
  var feed=document.getElementById('replayFeed'),clock=document.getElementById('replayClock'),
      stateEl=document.getElementById('replayState'),bar=document.getElementById('momentumBar'),
      play=document.getElementById('replayPlay'),speedEl=document.getElementById('replaySpeed'),
      me=document.getElementById('replayMe'),opp=document.getElementById('replayOpp');
  if(!feed||!play)return;
  var i=0,timer=null,speed=1,momentum=50;
  var stateClass={distance:'st-distance',pocket:'st-pocket',clinch:'st-clinch',cage:'st-clinch',
    top:'st-ground',guard:'st-ground',mount:'st-ground',back:'st-ground',scramble:'st-scramble',corner:'st-corner'};
  function render(e){
    clock.textContent='R'+e.round+' '+e.clockFmt;
    stateEl.textContent=e.state;
    if(e.side===0)momentum=Math.min(96,momentum+4);else if(e.side===1)momentum=Math.max(4,momentum-4);
    if(e.kind==='knockdown')momentum=e.side===0?Math.min(97,momentum+16):Math.max(3,momentum-16);
    bar.style.width=momentum+'%';
    [me,opp].forEach(function(el){el.className='replay-fighter '+(stateClass[e.state]||'');});
    if(e.side===0)me.classList.add('acting');if(e.side===1)opp.classList.add('acting');
    if(e.kind==='knockdown')(e.side===0?opp:me).classList.add('dropped');
    if(e.kind==='finish')(e.side===0?opp:me).classList.add('finished');
    var p=document.createElement('p');
    p.innerHTML='<b>R'+e.round+' '+e.clockFmt+'</b> ';
    p.appendChild(document.createTextNode(e.text));
    if(i===1)feed.innerHTML='';
    feed.prepend(p);
  }
  function step(){
    if(i>=events.length){pause();play.textContent='↻ Replay again';i=0;momentum=50;return;}
    render(events[i++]);
    timer=setTimeout(step,650/speed);
  }
  function pause(){if(timer)clearTimeout(timer);timer=null;play.textContent='▶ Play replay';}
  play.addEventListener('click',function(){
    if(timer){pause();return;}
    play.textContent='⏸ Pause';step();
  });
  document.getElementById('replayFaster').addEventListener('click',function(){
    speed=Math.min(4,speed*2);speedEl.textContent=speed+'x';});
  document.getElementById('replaySlower').addEventListener('click',function(){
    speed=Math.max(0.5,speed/2);speedEl.textContent=speed+'x';});
})();

setInterval(function(){fetch('/version').then(r=>r.json()).then(d=>{if(window.UVC_VERSION&&d.version!==window.UVC_VERSION)document.getElementById('update-banner').hidden=false;}).catch(()=>{var b=document.getElementById('update-banner');if(b){b.hidden=false;b.firstChild.textContent='⚠️ Site updating or offline. ';}});},30000);
