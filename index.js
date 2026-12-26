// 悬浮出字 · SillyTavern 前端扩展
// 屏幕上一颗简约悬浮球：生成时拉长成一条，显示用了几秒、每秒出多少字、出了多少字；点一下打开整页面板，每个功能一页；
// 球可以换成自己的图片；生成完提醒（震动 / 叮一声 / 提示条 / 球闪一下，每个单独开关）。
(() => {
    const MODULE = 'speedBall';
    const IMGK = 'sb-img';           // 自己的图片存在 localStorage（太大放不进酒馆设置）
    const SNDK = 'sb-snd';           // 自己上传的提示音
    const DEF = {
        on: true,                    // 显示悬浮球
        x: -1, y: -1,                // 位置（-1 = 右边中间）
        size: 52,                    // 球大小 px
        alpha: 0.96,                 // 不透明度
        look: 'auto',                // auto 跟随白天黑夜 / light / dark
        unit: 'cs',                  // cs 字/秒 · tok 约 token/秒
        showIdle: 'last',            // 不生成时球上显示：last 上次速度 / icon 只显示图标
        pill: true,                  // 生成时展开成长条（秒数 · 速度 · 字数）
        vib: 'off',                  // 震动：off 不震 / tap 轻一下 / two 两下 / long 长一下 / beat 心跳
        snd: 'drop',                 // 提示音：见 SOUNDS；custom = 自己上传的
        vol: 0.7,                    // 音量
        nSnd: true, nToast: true, nGlow: true, nSys: false,
        nOnlyHidden: false,          // 只在切到别的 App / 别的页面时提醒
        nStopped: false,             // 手动停止也提醒
        hist: [],                    // 最近 20 次：{t, chars, sec, cps, ttf, api, preset}
    };
    const ctx = () => { try { return SillyTavern.getContext(); } catch (e) { return {}; } };
    const S = () => {
        const all = ctx().extensionSettings || (window.extension_settings ?? {});
        if (!all[MODULE] || typeof all[MODULE] !== 'object') all[MODULE] = {};
        const s = all[MODULE];
        for (const k of Object.keys(DEF)) if (s[k] === undefined) s[k] = JSON.parse(JSON.stringify(DEF[k]));
        if ('nVib' in s) delete s.nVib; // 1.0.0 的「震动」开关不要了，改成 vib（默认不震）
        return s;
    };
    const save = () => { try { ctx().saveSettingsDebounced(); } catch (e) { } };
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const img = () => { try { return localStorage.getItem(IMGK) || ''; } catch (e) { return ''; } };
    const hasSnd = () => { try { return !!localStorage.getItem(SNDK); } catch (e) { return false; } };
    const isDark = () => {
        const s = S();
        if (s.look === 'light') return false;
        if (s.look === 'dark') return true;
        // 跟随酒馆正文颜色：字是浅色 = 夜间
        const c = getComputedStyle(document.body).getPropertyValue('--SmartThemeBodyColor') || getComputedStyle(document.body).color;
        const m = /(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)/.exec(c || '');
        return m ? (+m[1] + +m[2] + +m[3]) / 3 > 150 : false;
    };
    const vw = () => document.documentElement.clientWidth || window.innerWidth;
    const vh = () => window.innerHeight || document.documentElement.clientHeight;


    /* ================= 计速 ================= */
    // start 点发送的时间；first 第一个字到的时间；last 最后一个字到的时间；len 这次新出的字数；base 继续生成时原来已有的字数
    const run = { active: false, quiet: false, start: 0, first: 0, last: 0, len: 0, base: 0, stopped: false, live: 0, doneAt: 0 };
    const visibleLen = t => String(t || '').replace(/\s+/g, '').length;
    // 出字用的秒数：正常按「第一个字 → 最后一个字」算；
    // 如果字是一大块一起到的（中转站不流式、或者一次性吐出来），就按「点发送 → 最后一个字」算，不会出现几万字/秒
    function outSec(first, last, start) {
        const a = (last - first) / 1000, b = (last - start) / 1000;
        if (a < 1 || a < b * 0.25) return Math.max(0.5, b);
        return a;
    }
    const speedNow = () => run.first ? run.len / outSec(run.first, run.last, run.start) : 0;
    const elapsed = () => ((run.active ? Date.now() : (run.last || run.start)) - run.start) / 1000;
    const fmt = (cps) => {
        const v = S().unit === 'tok' ? cps / 1.6 : cps; // 中文约 1.6 字 ≈ 1 token（粗略）
        return v >= 100 ? Math.round(v) + '' : v >= 10 ? v.toFixed(0) : v.toFixed(1);
    };
    const unitTx = () => S().unit === 'tok' ? 'tok/s' : '字/s';
    const secTx = s => s >= 60 ? `${Math.floor(s / 60)}分${String(Math.floor(s % 60)).padStart(2, '0')}秒` : `${s.toFixed(1)}秒`;

    let tick = 0;
    function onStart(type, opts, dryRun) {
        if (dryRun) return;
        if (type === 'quiet' || (opts && opts.quiet_prompt)) { run.quiet = true; return; }
        let base = 0;
        if (type === 'continue') { try { const c = ctx().chat || []; const m = c[c.length - 1]; if (m && !m.is_user) base = visibleLen(m.mes); } catch (e) { } }
        Object.assign(run, { active: true, quiet: false, start: Date.now(), first: 0, last: 0, len: 0, base, stopped: false, live: 0, doneAt: 0 });
        clearInterval(tick); tick = setInterval(paint, 100); // 没出字也每 0.1 秒走一次秒数
        paint();
    }
    function onToken(text) {
        if (!run.active) return;
        const n = Date.now();
        const L = Math.max(0, visibleLen(text) - run.base);
        if (!run.first && L > 0) run.first = n;
        if (L > 0) { run.last = n; run.len = L; }
    }
    function onStopped() { if (run.active) run.stopped = true; }
    function onEnded() {
        if (run.quiet) { run.quiet = false; return; }
        if (!run.active) return;
        run.active = false; clearInterval(tick);
        const now = Date.now();
        // 没开流式：整段一起到，用最后一楼的字数
        if (!run.first) {
            try { const c = ctx().chat || []; const m = c[c.length - 1]; if (m && !m.is_user) { run.len = Math.max(0, visibleLen(m.mes) - run.base); if (run.len) { run.first = now; run.last = now; } } } catch (e) { }
        }
        const sec = run.first ? outSec(run.first, run.last, run.start) : 0;
        const rec = { t: now, chars: run.len, sec: Math.round(sec * 10) / 10, cps: sec ? run.len / sec : 0, ttf: run.first ? Math.round((run.first - run.start) / 100) / 10 : 0, all: Math.round((now - run.start) / 100) / 10, stopped: run.stopped };
        run.last = now;
        if (rec.chars > 0) { const s = S(); s.hist.unshift(rec); s.hist = s.hist.slice(0, 30); save(); }
        run.doneAt = now; paint();
        setTimeout(paint, 4100); // 完成的那条显示 4 秒再缩回小球
        if (rec.chars > 0 && (!run.stopped || S().nStopped)) notify(rec);
        if (sheet) refreshPage();
    }

    /* ================= 提醒 ================= */
    /* 提示音：全部用代码合成，不用下载声音文件；也可以上传自己的（比如自己录的微信提示音） */
    let actx = null;
    const AC = () => { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); return actx; };
    // 一个音：频率 f、开始 d 秒、长 len 秒、形状 type、音量 g、可以滑音到 f2
    function tone(f, d, len, type, g, f2) {
        const a = AC(), t = a.currentTime + d, o = a.createOscillator(), v = a.createGain();
        o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
        if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + len * 0.6);
        const peak = Math.max(0.0002, (g || 0.25) * (+S().vol || 0.7));
        v.gain.setValueAtTime(0.0001, t); v.gain.exponentialRampToValueAtTime(peak, t + 0.012); v.gain.exponentialRampToValueAtTime(0.0001, t + len);
        o.connect(v); v.connect(a.destination); o.start(t); o.stop(t + len + 0.05);
    }
    const SOUNDS = {
        drop: ['水滴（像微信）', () => { tone(1250, 0, 0.16, 'sine', 0.32, 1900); tone(1650, 0.11, 0.22, 'sine', 0.24, 2300); }],
        dingdong: ['叮咚', () => { tone(1318.5, 0, 0.55, 'sine', 0.26); tone(1046.5, 0.2, 0.75, 'sine', 0.24); }],
        ding: ['清脆叮', () => { tone(2093, 0, 0.5, 'sine', 0.22); tone(4186, 0, 0.25, 'sine', 0.05); }],
        bubble: ['气泡', () => { tone(400, 0, 0.12, 'sine', 0.35, 1100); }],
        tri: ['三连音', () => { tone(1046.5, 0, 0.16, 'triangle', 0.22); tone(1318.5, 0.1, 0.16, 'triangle', 0.22); tone(1568, 0.2, 0.3, 'triangle', 0.22); }],
        marimba: ['木琴', () => { tone(784, 0, 0.35, 'sine', 0.3); tone(1568, 0, 0.12, 'sine', 0.08); tone(1046.5, 0.14, 0.45, 'sine', 0.28); tone(2093, 0.14, 0.12, 'sine', 0.07); }],
        bell: ['门铃', () => { tone(659.3, 0, 0.9, 'sine', 0.26); tone(523.3, 0.42, 1.1, 'sine', 0.26); }],
        soft: ['轻柔', () => { tone(880, 0, 0.7, 'sine', 0.14); tone(1108.7, 0.08, 0.7, 'sine', 0.1); }],
    };
    let snd0 = null;
    function playSound(key) {
        key = key || S().snd;
        try {
            if (key === 'custom') {
                const u = (() => { try { return localStorage.getItem(SNDK) || ''; } catch (e) { return ''; } })();
                if (!u) return;
                if (snd0) { try { snd0.pause(); } catch (e) { } }
                snd0 = new Audio(u); snd0.volume = Math.max(0, Math.min(1, +S().vol || 0.7)); snd0.play().catch(() => { });
                return;
            }
            (SOUNDS[key] || SOUNDS.drop)[1]();
        } catch (e) { }
    }
    const VIBS = { off: ['不震', null], tap: ['轻一下', [40]], two: ['两下', [50, 80, 50]], long: ['长一下', [300]], beat: ['心跳', [60, 90, 120]] };
    function vibrate(key) { const p = (VIBS[key || S().vib] || VIBS.off)[1]; if (!p) return; try { navigator.vibrate && navigator.vibrate(p); } catch (e) { } }
    // 手机浏览器要先有一次触摸才允许出声：第一次碰屏幕时把声音解锁
    const unlock = () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) { } };
    document.addEventListener('pointerdown', unlock, { once: true, capture: true });
    function notify(rec) {
        const s = S();
        if (s.nOnlyHidden && !document.hidden) { if (s.nGlow) glow(); return; }
        const msg = `用时 ${secTx(rec.all || rec.sec)} · ${rec.chars} 字 · ${fmt(rec.cps)} ${unitTx()}`;
        vibrate();
        if (s.nSnd) playSound();
        if (s.nToast) { try { toastr.info(msg, '生成完了', { timeOut: 2500, positionClass: 'toast-top-center' }); } catch (e) { } }
        if (s.nGlow) glow();
        if (s.nSys) { try { if ('Notification' in window && Notification.permission === 'granted') new Notification('酒馆', { body: msg, silent: !s.nSnd }); } catch (e) { } }
    }
    function glow() { if (!ball) return; ball.classList.remove('sb-glow'); void ball.offsetWidth; ball.classList.add('sb-glow'); setTimeout(() => ball && ball.classList.remove('sb-glow'), 1600); }

    /* ================= 连接配置 / 预设 ================= */
    const PRESET_SEL = { openai: '#settings_preset_openai', textgenerationwebui: '#settings_preset_textgenerationwebui', kobold: '#settings_preset', koboldhorde: '#settings_preset', novel: '#settings_preset_novel' };
    const curApi = () => { const m = document.getElementById('main_api'); return m ? m.value : (ctx().mainApi || ''); };
    const presetSel = () => { const k = PRESET_SEL[curApi()]; return k ? document.querySelector(k) : null; };
    const curPresetName = () => { const s = presetSel(); return s && s.selectedOptions[0] ? s.selectedOptions[0].textContent.trim() : ''; };
    const profSel = () => document.getElementById('connection_profiles');
    function opts(sel) { return sel ? [...sel.options].filter(o => !o.hidden && !o.disabled).map(o => ({ v: o.value, t: (o.textContent || o.value).trim() || '（空）', on: o.selected })) : []; }
    function choose(sel, v) {
        if (!sel || sel.value === v) return;
        sel.value = v;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
    }

    /* ================= 悬浮球 ================= */
    let ball = null, sheet = null;
    const IC = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 13l3.5-3.5"/><path d="M10 3h4"/></svg>';
    const ballSide = () => { const s = S(), z = +s.size || 52; const x = s.x < 0 ? vw() - z - 12 : s.x; return x + z / 2 < vw() / 2 ? 'L' : 'R'; };
    function placeBall() {
        if (!ball) return;
        const s = S(), z = +s.size || 52;
        let x = s.x, y = s.y;
        if (x < 0 || y < 0) { x = vw() - z - 12; y = Math.round(vh() * 0.55); }
        x = Math.max(4, Math.min(vw() - z - 4, x)); y = Math.max(4, Math.min(vh() - z - 4, y));
        const pill = ball.classList.contains('sb-pill');
        const ph = Math.min(44, Math.max(36, z - 8));
        const st = { top: (pill ? y + (z - ph) / 2 : y) + 'px', height: (pill ? ph : z) + 'px', opacity: String(s.alpha) };
        if (pill) {
            // 长条：贴哪边就从哪边往里长
            if (ballSide() === 'R') Object.assign(st, { left: 'auto', right: Math.max(4, vw() - x - z) + 'px', width: 'auto' });
            else Object.assign(st, { left: x + 'px', right: 'auto', width: 'auto' });
        } else Object.assign(st, { left: x + 'px', right: 'auto', width: z + 'px' });
        Object.assign(ball.style, st);
    }
    function paint() {
        if (!ball) return;
        const s = S(), u = img();
        const done = !run.active && run.doneAt && Date.now() - run.doneAt < 4000;
        const pill = s.pill !== false && (run.active || done);
        ball.classList.toggle('sb-dark', isDark());
        ball.classList.toggle('sb-run', run.active);
        ball.classList.toggle('sb-done', !!done);
        ball.classList.toggle('sb-hasimg', !!u);
        const wasPill = ball.classList.contains('sb-pill');
        ball.classList.toggle('sb-pill', pill);
        ball.querySelector('.sb-face').style.backgroundImage = u ? `url("${u}")` : '';
        const ic = ball.querySelector('.sb-ic'), txt = ball.querySelector('.sb-txt'), pl = ball.querySelector('.sb-pl');
        if (pill) {
            const sec = elapsed();
            let h;
            if (run.active && !run.first) h = `<span class="sb-k">等待</span><b>${secTx(sec)}</b>`;
            else {
                const sp = run.active ? speedNow() : (s.hist[0] && s.hist[0].t >= run.doneAt - 50 ? s.hist[0].cps : speedNow());
                h = `${done ? '<span class="sb-ok">✓</span>' : ''}<b>${secTx(sec)}</b><i></i><b>${fmt(sp)}</b><span class="sb-k">${unitTx()}</span><i></i><b>${run.len}</b><span class="sb-k">字</span>`;
            }
            if (pl.innerHTML !== h) pl.innerHTML = h;
            ic.style.display = 'none'; txt.style.display = 'none';
        } else {
            pl.innerHTML = '';
            let v = s.showIdle === 'last' && s.hist[0] ? fmt(s.hist[0].cps) : '';
            ball.querySelector('.sb-num').textContent = v; ball.querySelector('.sb-unit').textContent = v ? unitTx() : '';
            ball.classList.toggle('sb-hasnum', !!v);
            ic.style.display = v || u ? 'none' : ''; txt.style.display = '';
            ball.style.fontSize = Math.round((+s.size || 52) * 0.3) + 'px';
        }
        if (pill !== wasPill || pill) placeBall();
    }
    let lastDrag = 0;
    function mkBall() {
        if (ball || !S().on) return;
        ball = document.createElement('div');
        ball.id = 'sb-ball';
        ball.innerHTML = `<div class="sb-face"></div><div class="sb-ic">${IC}</div><div class="sb-txt"><b class="sb-num"></b><i class="sb-unit"></i></div><div class="sb-pl"></div><div class="sb-ring"></div>`;
        document.body.appendChild(ball);
        // 按下不往上传给酒馆（酒馆会把按在面板外面当成「关掉面板」）
        ['touchstart', 'mousedown'].forEach(t => ball.addEventListener(t, e => e.stopPropagation()));
        let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, down = false;
        ball.addEventListener('pointerdown', e => {
            down = true; moved = false; sx = e.clientX; sy = e.clientY;
            const r = ball.getBoundingClientRect(); ox = r.left; oy = r.top;
            try { ball.setPointerCapture(e.pointerId); } catch (x) { }
        });
        ball.addEventListener('pointermove', e => {
            if (!down || ball.classList.contains('sb-pill')) return; // 长条时不拖
            const dx = e.clientX - sx, dy = e.clientY - sy;
            if (!moved && Math.hypot(dx, dy) < 6) return;
            moved = true; ball.classList.add('sb-drag');
            const z = +S().size || 52;
            ball.style.left = Math.max(4, Math.min(vw() - z - 4, ox + dx)) + 'px';
            ball.style.top = Math.max(4, Math.min(vh() - z - 4, oy + dy)) + 'px';
        });
        const up = () => {
            if (!down) return; down = false; ball.classList.remove('sb-drag');
            if (moved) {
                const s = S(), z = +s.size || 52;
                let x = parseFloat(ball.style.left), y = parseFloat(ball.style.top);
                x = x + z / 2 < vw() / 2 ? 8 : vw() - z - 8; // 松手贴边
                s.x = x; s.y = y; save(); placeBall();
                lastDrag = Date.now();
            }
        };
        ball.addEventListener('pointerup', up);
        ball.addEventListener('pointercancel', up);
        ball.addEventListener('click', e => { e.stopPropagation(); if (Date.now() - lastDrag < 300) return; if (sheet) closeSheet(); else openSheet('home'); });
        placeBall(); paint();
    }
    function rmBall() { closeSheet(); if (ball) { ball.remove(); ball = null; } }

    /* ================= 整页面板（每个功能一页） ================= */
    const SVG = p => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
    const I = {
        preset: SVG('<path d="M4 6h10M4 12h16M4 18h7"/><circle cx="17" cy="6" r="2"/><circle cx="14" cy="18" r="2"/>'),
        prof: SVG('<path d="M9 7H6a4 4 0 000 8h3M15 7h3a4 4 0 010 8h-3M8 11h8"/>'),
        speed: SVG('<circle cx="12" cy="13" r="8"/><path d="M12 13l3.5-3.5M10 3h4"/>'),
        sound: SVG('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"/>'),
        vib: SVG('<rect x="8" y="3" width="8" height="18" rx="2"/><path d="M4 8v8M20 8v8"/>'),
        look: SVG('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
        back: SVG('<path d="M15 5l-7 7 7 7"/>'),
        close: SVG('<path d="M6 6l12 12M18 6L6 18"/>'),
        chev: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
    };
    const apiName = a => ({ openai: '聊天补全', textgenerationwebui: '文本补全', kobold: 'KoboldAI', koboldhorde: 'AI Horde', novel: 'NovelAI' })[a] || a;
    // 首页的功能格子。以后加新功能就在这里加一格、在 PAGES 里加一页
    const MODULES = [
        { id: 'preset', name: '预设', note: () => '点一下直接换' },
        { id: 'prof', name: '连接配置', note: () => '点一下直接换' },
        { id: 'speed', name: '出字记录', note: () => { const h = S().hist[0]; return h ? `上次 ${secTx(h.all || h.sec)}` : '还没有记录'; } },
        { id: 'sound', name: '提示音', note: () => { const s = S(); return !s.nSnd ? '已关闭' : s.snd === 'custom' ? '我的提示音' : (SOUNDS[s.snd] || SOUNDS.drop)[0]; } },
        { id: 'vib', name: '震动', note: () => (VIBS[S().vib] || VIBS.off)[0] },
        { id: 'look', name: '悬浮球', note: () => ({ auto: '跟随白天黑夜', light: '白色', dark: '黑色' })[S().look] || '' },
    ];
    const sw = (k, t, on) => `<label class="sb-cell sb-sw"><span>${t}</span><input type="checkbox" data-k="${k}" ${on ? 'checked' : ''}><i></i></label>`;
    const seg = (k, arr, cur) => `<div class="sb-seg">${arr.map(([v, t]) => `<button type="button" data-seg="${k}" data-v="${v}" class="${String(cur) === String(v) ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const PAGES = {
        home: {
            title: () => '悬浮出字',
            sub: () => { const h = S().hist[0]; return h ? `上次 ${secTx(h.all || h.sec)} · ${fmt(h.cps)} ${unitTx()} · ${h.chars} 字` : '生成一次就有记录了'; },
            body: () => `<div class="sb-h2">功能</div><div class="sb-grid">${MODULES.map(m => `<button type="button" class="sb-tile" data-go="${m.id}"><span class="sb-ti">${I[m.id] || ''}</span><b>${m.name}</b><small>${esc(m.note())}</small></button>`).join('')}</div>`,
        },
        preset: {
            title: () => '预设', sub: () => apiName(curApi()) + ' · 点一下直接换上',
            body: () => listBody(opts(presetSel()), 'pre'),
        },
        prof: {
            title: () => '连接配置', sub: () => '点一下直接换上',
            body: () => profSel() ? listBody(opts(profSel()), 'prof') : '<div class="sb-card"><div class="sb-cell sb-empty">这个酒馆没有连接配置</div></div>',
        },
        speed: {
            title: () => '出字记录', sub: () => { const s = S(); return s.hist.length ? `最近 ${s.hist.length} 次` : '还没有记录'; },
            body: () => {
                const s = S(), h = s.hist[0];
                if (!h) return '<div class="sb-card"><div class="sb-cell sb-empty">生成一次就会记下用了多少秒</div></div>';
                const n = Math.min(10, s.hist.length), avg = s.hist.slice(0, n).reduce((a, x) => a + x.cps, 0) / n, avgT = s.hist.slice(0, n).reduce((a, x) => a + (x.all || x.sec), 0) / n;
                return `<div class="sb-card sb-hero"><small>上一次 · ${new Date(h.t).toTimeString().slice(0, 5)}${h.stopped ? ' · 手动停止' : ''}</small><b>${secTx(h.all || h.sec)}</b>
<div class="sb-stats"><div><b>${fmt(h.cps)}</b><small>${unitTx()}</small></div><div><b>${h.chars}</b><small>字</small></div><div><b>${secTx(h.ttf || 0)}</b><small>等第一个字</small></div><div><b>${secTx(h.sec)}</b><small>出字用时</small></div></div></div>
<div class="sb-h3">最近 ${n} 次平均</div><div class="sb-card"><div class="sb-cell"><span>平均用时</span><em>${secTx(avgT)}</em></div><div class="sb-cell"><span>平均速度</span><em>${fmt(avg)} ${unitTx()}</em></div></div>
<div class="sb-h3">全部记录</div><div class="sb-card">${s.hist.map(x => `<div class="sb-cell sb-hrow"><span>${new Date(x.t).toTimeString().slice(0, 5)}</span><b>${secTx(x.all || x.sec)}</b><em>${x.chars} 字 · ${fmt(x.cps)} ${unitTx()}</em></div>`).join('')}</div>
<button type="button" class="sb-btn sb-red" data-act="clr">清空记录</button>`;
            },
        },
        sound: {
            title: () => '提示音', sub: () => '生成完响一声 · 点一下就试听',
            body: () => {
                const s = S();
                return `<div class="sb-card">${sw('nSnd', '生成完响一声', s.nSnd)}</div>
<div class="sb-h3">声音</div><div class="sb-snds">${Object.entries(SOUNDS).map(([k, v]) => `<button type="button" data-snd="${k}" class="${s.snd === k ? 'on' : ''}">${v[0]}</button>`).join('')}<button type="button" data-snd="custom" class="${s.snd === 'custom' ? 'on' : ''}">${hasSnd() ? '我的提示音' : '＋ 上传'}</button></div>
${hasSnd() ? `<div class="sb-card"><button type="button" class="sb-cell sb-lk" data-act="sndup"><span>换一个我的提示音</span></button><button type="button" class="sb-cell sb-lk sb-red" data-act="sndrm"><span>删掉我的提示音</span></button></div>` : ''}
<div class="sb-h3">音量</div><div class="sb-card"><div class="sb-cell"><input type="range" min="0.05" max="1" step="0.05" data-k="vol" value="${s.vol}"><em class="sb-rv">${Math.round(s.vol * 100)}%</em></div></div>
<div class="sb-h3">其他提醒</div><div class="sb-card">${sw('nToast', '顶部提示条', s.nToast)}${sw('nGlow', '悬浮球闪一下', s.nGlow)}${sw('nSys', '系统通知（要先允许）', s.nSys)}${sw('nOnlyHidden', '只在切到别的 App 时提醒', s.nOnlyHidden)}${sw('nStopped', '手动停止也提醒', s.nStopped)}</div>
<button type="button" class="sb-btn" data-act="test">试一下提醒</button><input type="file" accept="audio/*" class="sb-sndfile" style="display:none">`;
            },
        },
        vib: {
            title: () => '震动', sub: () => '生成完震一下 · 点一下就试',
            body: () => `<div class="sb-card">${Object.entries(VIBS).map(([k, v]) => `<button type="button" class="sb-cell sb-pick${S().vib === k ? ' on' : ''}" data-vib="${k}"><span>${v[0]}</span><em>✓</em></button>`).join('')}</div><div class="sb-foot">有些手机或浏览器不支持网页震动。</div>`,
        },
        look: {
            title: () => '悬浮球', sub: () => '样子、大小、显示什么',
            body: () => {
                const s = S();
                return `<div class="sb-card"><button type="button" class="sb-cell sb-lk" data-act="img"><span>${img() ? '换一张图片' : '用自己的图片'}</span>${I.chev}</button>${img() ? '<button type="button" class="sb-cell sb-lk sb-red" data-act="noimg"><span>用回默认</span></button>' : ''}</div>
<div class="sb-h3">大小</div><div class="sb-card"><div class="sb-cell"><input type="range" min="36" max="80" step="2" data-k="size" value="${s.size}"><em class="sb-rv">${s.size}</em></div></div>
<div class="sb-h3">不透明</div><div class="sb-card"><div class="sb-cell"><input type="range" min="0.3" max="1" step="0.02" data-k="alpha" value="${s.alpha}"><em class="sb-rv">${Math.round(s.alpha * 100)}%</em></div></div>
<div class="sb-h3">颜色</div>${seg('look', [['auto', '跟随'], ['light', '白'], ['dark', '黑']], s.look)}
<div class="sb-h3">速度单位</div>${seg('unit', [['cs', '字/秒'], ['tok', '约 token/秒']], s.unit)}
<div class="sb-h3">平时球上显示</div>${seg('showIdle', [['last', '上次速度'], ['icon', '只要图标']], s.showIdle)}
<div class="sb-h3">生成时</div><div class="sb-card">${sw('pill', '展开成长条，显示秒数、速度、字数', s.pill !== false)}</div>
<button type="button" class="sb-btn" data-act="reset">悬浮球回到右边中间</button><button type="button" class="sb-btn sb-red" data-act="hide">隐藏悬浮球</button>
<input type="file" accept="image/*" class="sb-file" style="display:none">`;
            },
        },
    };
    function listBody(arr, kind) {
        if (!arr.length) return '<div class="sb-card"><div class="sb-cell sb-empty">没有可选的</div></div>';
        return `<div class="sb-search">${SVG('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>')}<input type="text" class="sb-q" placeholder="搜索名字" autocomplete="off"></div>
<div class="sb-card">${arr.map(o => `<button type="button" class="sb-cell sb-pick${o.on ? ' on' : ''}" data-pick="${kind}" data-v="${esc(o.v)}"><span>${esc(o.t)}</span><em>✓</em></button>`).join('')}</div>`;
    }

    let stack = ['home'], openedAt = 0;
    function openSheet(page) {
        if (sheet) { go(page); return; }
        stack = page && page !== 'home' ? ['home', page] : ['home'];
        sheet = document.createElement('div');
        sheet.id = 'sb-sheet';
        sheet.innerHTML = `<div class="sb-mask"></div><div class="sb-pane"><div class="sb-top"><div class="sb-grab"></div><button type="button" class="sb-rb sb-back" aria-label="返回">${I.back}</button><span class="sb-sp"></span><button type="button" class="sb-rb sb-close" aria-label="关闭">${I.close}</button></div><div class="sb-scroll"><div class="sb-page"></div></div></div>`;
        document.body.appendChild(sheet);
        ['touchstart', 'mousedown', 'pointerdown'].forEach(t => sheet.addEventListener(t, e => e.stopPropagation()));
        openedAt = Date.now();
        sheet.querySelector('.sb-mask').addEventListener('click', () => { if (Date.now() - openedAt < 500) return; closeSheet(); });
        sheet.addEventListener('click', onClick);
        sheet.addEventListener('change', onChange);
        sheet.addEventListener('input', onInput);
        grabToClose();
        renderPage();
        requestAnimationFrame(() => requestAnimationFrame(() => sheet && sheet.classList.add('in')));
    }
    function closeSheet() { if (!sheet) return; const p = sheet; sheet = null; p.classList.remove('in'); setTimeout(() => p.remove(), 380); }
    function go(page) { if (page === 'home') stack = ['home']; else if (stack[stack.length - 1] !== page) stack.push(page); renderPage('fwd'); }
    function back() { if (stack.length > 1) { stack.pop(); renderPage('back'); } else closeSheet(); }
    function renderPage(dir) {
        if (!sheet) return;
        const id = stack[stack.length - 1], P = PAGES[id] || PAGES.home;
        sheet.classList.toggle('sb-dark', isDark());
        sheet.classList.toggle('sb-sub', stack.length > 1);
        const pg = sheet.querySelector('.sb-page');
        pg.innerHTML = `<h1 class="sb-h1">${esc(P.title())}</h1><div class="sb-subt">${esc(P.sub())}</div>${P.body()}`;
        pg.dataset.page = id;
        sheet.querySelector('.sb-scroll').scrollTop = 0;
        if (dir) { pg.classList.remove('sb-fwd', 'sb-bk'); void pg.offsetWidth; pg.classList.add(dir === 'back' ? 'sb-bk' : 'sb-fwd'); }
        const on = pg.querySelector('.sb-pick.on[data-pick]');
        if (on) { const sc = sheet.querySelector('.sb-scroll'); sc.scrollTop = Math.max(0, on.offsetTop - sc.clientHeight / 2); }
    }
    // 只刷新当前页的内容，滚动位置不变（不会点一下就跳走）
    function refreshPage() {
        if (!sheet) return;
        const sc = sheet.querySelector('.sb-scroll'), top = sc.scrollTop, id = stack[stack.length - 1];
        if (id === 'preset' || id === 'prof') return; // 列表页不打断搜索
        const P = PAGES[id] || PAGES.home, pg = sheet.querySelector('.sb-page');
        pg.innerHTML = `<h1 class="sb-h1">${esc(P.title())}</h1><div class="sb-subt">${esc(P.sub())}</div>${P.body()}`;
        sc.scrollTop = top;
    }
    function grabToClose() {
        const top = sheet.querySelector('.sb-top'), pane = sheet.querySelector('.sb-pane');
        let y0 = 0, dy = 0, on = false;
        top.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; on = true; y0 = e.clientY; dy = 0; pane.style.transition = 'none'; try { top.setPointerCapture(e.pointerId); } catch (x) { } });
        top.addEventListener('pointermove', e => { if (!on) return; dy = Math.max(0, e.clientY - y0); pane.style.transform = `translateY(${dy}px)`; });
        const end = () => { if (!on) return; on = false; pane.style.transition = ''; pane.style.transform = ''; if (dy > 90) closeSheet(); };
        top.addEventListener('pointerup', end); top.addEventListener('pointercancel', end);
    }
    function onClick(e) {
        const t = e.target.closest('button');
        if (!t || !sheet) return;
        const d = t.dataset, s = S();
        if (Date.now() - openedAt < 450) return; // 刚打开时手机补发的那一下点击不算
        if (t.classList.contains('sb-close')) { closeSheet(); return; }
        if (t.classList.contains('sb-back')) { back(); return; }
        if (d.go) { go(d.go); return; }
        if (d.pick) {
            const sel = d.pick === 'prof' ? profSel() : presetSel();
            choose(sel, d.v);
            const name = t.querySelector('span').textContent;
            try { toastr.success(name, d.pick === 'prof' ? '已换连接配置' : '已换预设', { timeOut: 1500, positionClass: 'toast-top-center' }); } catch (x) { }
            closeSheet(); // 选了就直接用，不再停在列表上
            return;
        }
        if (d.seg) {
            s[d.seg] = d.v; save();
            t.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === t));
            if (d.seg === 'look') sheet.classList.toggle('sb-dark', isDark());
            paint(); return;
        }
        if (d.vib) { s.vib = d.vib; save(); vibrate(d.vib); t.parentNode.querySelectorAll('[data-vib]').forEach(b => b.classList.toggle('on', b === t)); return; }
        if (d.snd) {
            if (d.snd === 'custom' && !hasSnd()) { sheet.querySelector('.sb-sndfile').click(); return; }
            s.snd = d.snd; save(); playSound(d.snd);
            sheet.querySelectorAll('[data-snd]').forEach(b => b.classList.toggle('on', b === t)); return;
        }
        if (d.act === 'clr') { s.hist = []; save(); paint(); refreshPage(); return; }
        if (d.act === 'test') { notify({ chars: 186, sec: 8.1, all: 9.4, cps: 23 }); return; }
        if (d.act === 'reset') { s.x = -1; s.y = -1; save(); placeBall(); return; }
        if (d.act === 'hide') { s.on = false; save(); syncSettingsBox(); rmBall(); try { toastr.info('悬浮球已隐藏，魔法棒里的「悬浮出字」可以再打开', '', { timeOut: 3000 }); } catch (x) { } return; }
        if (d.act === 'noimg') { try { localStorage.removeItem(IMGK); } catch (x) { } paint(); refreshPage(); return; }
        if (d.act === 'img') { sheet.querySelector('.sb-file').click(); return; }
        if (d.act === 'sndup') { sheet.querySelector('.sb-sndfile').click(); return; }
        if (d.act === 'sndrm') { try { localStorage.removeItem(SNDK); } catch (x) { } if (s.snd === 'custom') s.snd = 'drop'; save(); refreshPage(); return; }
    }
    function onChange(e) {
        const t = e.target, s = S();
        if (t.classList.contains('sb-file')) {
            const f = t.files && t.files[0]; if (!f) return;
            shrink(f, u => { try { localStorage.setItem(IMGK, u); } catch (x) { try { toastr.error('图片太大，存不下'); } catch (y) { } return; } paint(); refreshPage(); });
            return;
        }
        if (t.classList.contains('sb-sndfile')) {
            const f = t.files && t.files[0]; if (!f) return;
            if (f.size > 1.5 * 1024 * 1024) { try { toastr.error('提示音太大了，换一个 1.5MB 以内的短音频'); } catch (x) { } return; }
            const r = new FileReader();
            r.onload = () => { try { localStorage.setItem(SNDK, r.result); } catch (x) { try { toastr.error('存不下，换一个更短的音频'); } catch (y) { } return; } s.snd = 'custom'; save(); refreshPage(); playSound('custom'); };
            r.readAsDataURL(f);
            return;
        }
        if (t.type === 'checkbox' && t.dataset.k) {
            s[t.dataset.k] = t.checked; save(); paint();
            if (t.dataset.k === 'nSys' && t.checked && 'Notification' in window && Notification.permission === 'default') { try { Notification.requestPermission(); } catch (x) { } }
        }
    }
    function onInput(e) {
        const t = e.target, s = S();
        if (t.classList.contains('sb-q')) {
            const q = t.value.trim().toLowerCase();
            sheet.querySelectorAll('.sb-pick[data-pick]').forEach(r => { r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
            return;
        }
        if (t.type === 'range' && t.dataset.k) {
            s[t.dataset.k] = +t.value; save();
            const b = t.parentNode.querySelector('.sb-rv'); if (b) b.textContent = (t.dataset.k === 'alpha' || t.dataset.k === 'vol') ? Math.round(t.value * 100) + '%' : t.value;
            placeBall(); paint();
        }
    }
    // 图片缩到 160px 存起来
    function shrink(file, cb) {
        const r = new FileReader();
        r.onload = () => {
            const im = new Image();
            im.onload = () => {
                const z = 160, c = document.createElement('canvas'); c.width = z; c.height = z;
                const k = Math.max(z / im.width, z / im.height), w = im.width * k, h = im.height * k;
                c.getContext('2d').drawImage(im, (z - w) / 2, (z - h) / 2, w, h);
                cb(c.toDataURL('image/png'));
            };
            im.src = r.result;
        };
        r.readAsDataURL(file);
    }

    /* ================= 扩展面板开关 + 魔法棒入口 ================= */
    function syncSettingsBox() { const cb = document.getElementById('sb-on'); if (cb) cb.checked = !!S().on; }
    function settingsBox() {
        if (document.getElementById('sb-settings')) return;
        const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings'); if (!host) return;
        const el = document.createElement('div'); el.id = 'sb-settings';
        el.innerHTML = `<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>悬浮出字</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
<div class="inline-drawer-content"><label class="checkbox_label"><input type="checkbox" id="sb-on"><span>显示悬浮球（生成时显示每秒出多少字，点开切预设）</span></label>
<div class="menu_button" id="sb-reset" style="width:auto;display:inline-block">悬浮球回到右边中间</div></div></div>`;
        host.appendChild(el);
        syncSettingsBox();
        el.querySelector('#sb-on').addEventListener('change', e => { S().on = e.target.checked; save(); if (S().on) mkBall(); else rmBall(); });
        el.querySelector('#sb-reset').addEventListener('click', () => { const s = S(); s.x = -1; s.y = -1; save(); if (!ball) { s.on = true; save(); syncSettingsBox(); mkBall(); } placeBall(); });
    }
    function wandItem() {
        const menu = document.getElementById('extensionsMenu');
        if (!menu || document.getElementById('sb-item')) return;
        const it = document.createElement('div');
        it.id = 'sb-item'; it.className = 'list-group-item flex-container flexGap5 interactable'; it.tabIndex = 0;
        it.innerHTML = '<div class="fa-fw fa-solid fa-gauge-high extensionsMenuExtensionButton"></div><span>悬浮出字</span>';
        menu.appendChild(it);
    }
    // 魔法棒那条：在最外层接住（别的插件拦截菜单点击也不影响）；打开后补发的那一下点击吞掉
    let itemAt = 0, ghostUntil = 0;
    function onItem(e) {
        if (e.type === 'click' && Date.now() < ghostUntil && e.target.closest && e.target.closest('#sb-sheet')) { e.preventDefault(); e.stopPropagation(); ghostUntil = 0; return; }
        const t = e.target && e.target.closest && e.target.closest('#sb-item');
        if (!t) return;
        e.preventDefault(); e.stopPropagation();
        if (Date.now() - itemAt < 700) return;
        itemAt = Date.now(); if (e.type === 'pointerup') ghostUntil = itemAt + 700;
        const menu = document.getElementById('extensionsMenu');
        try { if (window.jQuery) jQuery(menu).fadeOut(120); else menu.style.display = 'none'; } catch (x) { }
        const s = S(); if (!s.on) { s.on = true; save(); syncSettingsBox(); }
        mkBall(); openSheet('home');
    }
    window.addEventListener('pointerup', onItem, true);
    window.addEventListener('click', onItem, true);

    /* ================= 启动 ================= */
    function init() {
        S();
        const c = ctx(), ES = c.eventSource, ET = c.eventTypes || c.event_types || {};
        if (ES) {
            ES.on(ET.GENERATION_STARTED || 'generation_started', onStart);
            ES.on(ET.STREAM_TOKEN_RECEIVED || 'stream_token_received', onToken);
            ES.on(ET.GENERATION_STOPPED || 'generation_stopped', onStopped);
            ES.on(ET.GENERATION_ENDED || 'generation_ended', onEnded);
            ['chat_id_changed', ET.SETTINGS_UPDATED, ET.PRESET_CHANGED, ET.CONNECTION_PROFILE_LOADED].filter(Boolean).forEach(ev => { try { ES.on(ev, () => { paint(); if (sheet) setTimeout(refreshPage, 200); }); } catch (x) { } });
        }
        mkBall(); settingsBox(); wandItem();
        window.addEventListener('resize', () => { placeBall(); });
        let n = 0; const t = setInterval(() => { settingsBox(); wandItem(); if (ball && !ball.isConnected) { ball = null; mkBall(); } if (++n % 5 === 0) paint(); }, 1000);
        window.SpeedBall = { open: openSheet, close: closeSheet, notify, run };
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
