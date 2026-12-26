// 悬浮出字 · SillyTavern 前端扩展
// 屏幕上一颗简约悬浮球：生成时实时显示「每秒出多少字」；点一下打开小面板，切换连接配置 / 预设、看上一次的速度；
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
    const run = { active: false, quiet: false, start: 0, first: 0, last: 0, len: 0, stopped: false, live: 0 };
    const visibleLen = t => String(t || '').replace(/\s+/g, '').length;
    const speedNow = () => {
        if (!run.first) return 0;
        const sec = Math.max(0.25, (run.last - run.first) / 1000);
        return run.len / sec;
    };
    const fmt = (cps) => {
        const s = S();
        const v = s.unit === 'tok' ? cps / 1.6 : cps; // 中文约 1.6 字 ≈ 1 token（粗略）
        return v >= 100 ? Math.round(v) + '' : v >= 10 ? v.toFixed(0) : v.toFixed(1);
    };
    const unitTx = () => S().unit === 'tok' ? 'tok/s' : '字/s';

    function onStart(type, opts, dryRun) {
        if (dryRun) return;
        if (type === 'quiet' || (opts && opts.quiet_prompt)) { run.quiet = true; return; }
        Object.assign(run, { active: true, quiet: false, start: Date.now(), first: 0, last: 0, len: 0, stopped: false, live: 0 });
        paint();
    }
    function onToken(text) {
        if (!run.active) return;
        const n = Date.now();
        const L = visibleLen(text);
        if (!run.first && L > 0) run.first = n;
        run.last = n; run.len = run.first ? L : 0;
        if (n - run.live > 250) { run.live = n; paint(); }
    }
    function onStopped() { if (run.active) run.stopped = true; }
    function onEnded() {
        if (run.quiet) { run.quiet = false; return; }
        if (!run.active) return;
        run.active = false;
        const now = Date.now();
        // 没开流式：最后一楼整段一起到，用全程时间算
        if (!run.first) {
            try { const c = ctx().chat || []; const m = c[c.length - 1]; if (m && !m.is_user) { run.len = visibleLen(m.mes); run.first = run.start; run.last = now; } } catch (e) { }
        }
        const sec = run.first ? Math.max(0.25, (run.last - run.first) / 1000) : 0;
        const rec = { t: now, chars: run.len, sec: Math.round(sec * 10) / 10, cps: sec ? run.len / sec : 0, ttf: run.first ? Math.round((run.first - run.start) / 100) / 10 : 0, all: Math.round((now - run.start) / 100) / 10, api: curApi(), preset: curPresetName(), stopped: run.stopped };
        if (rec.chars > 0) { const s = S(); s.hist.unshift(rec); s.hist = s.hist.slice(0, 20); save(); }
        paint();
        if (rec.chars > 0 && (!run.stopped || S().nStopped)) notify(rec);
        if (panel) renderPanel();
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
        const msg = `生成完了 · ${rec.chars} 字 · ${rec.sec}s · ${fmt(rec.cps)} ${unitTx()}`;
        vibrate();
        if (s.nSnd) playSound();
        if (s.nToast) { try { toastr.info(msg, '', { timeOut: 2500, positionClass: 'toast-top-center' }); } catch (e) { } }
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
    let ball = null, panel = null;
    const IC = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19h16"/><path d="M6 15l4-9 4 9"/><path d="M7.4 12h5.2"/><path d="M17 8.5v6.5"/><path d="M15.2 10.3h3.6"/></svg>';
    function placeBall() {
        if (!ball) return;
        const s = S(), z = +s.size || 52;
        let x = s.x, y = s.y;
        if (x < 0 || y < 0) { x = vw() - z - 12; y = Math.round(vh() * 0.55); }
        x = Math.max(4, Math.min(vw() - z - 4, x)); y = Math.max(4, Math.min(vh() - z - 4, y));
        Object.assign(ball.style, { left: x + 'px', top: y + 'px', width: z + 'px', height: z + 'px', opacity: String(s.alpha) });
    }
    function paint() {
        if (!ball) return;
        const s = S(), dark = isDark(), u = img();
        ball.classList.toggle('sb-dark', dark);
        ball.classList.toggle('sb-run', run.active);
        ball.classList.toggle('sb-hasimg', !!u);
        const face = ball.querySelector('.sb-face');
        face.style.backgroundImage = u ? `url("${u}")` : '';
        const num = ball.querySelector('.sb-num'), un = ball.querySelector('.sb-unit'), ic = ball.querySelector('.sb-ic');
        let v = '';
        if (run.active) v = run.first ? fmt(speedNow()) : '···';
        else if (s.showIdle === 'last' && s.hist[0]) v = fmt(s.hist[0].cps);
        num.textContent = v; un.textContent = v && v !== '···' ? unitTx() : '';
        ball.classList.toggle('sb-hasnum', !!v);
        ic.style.display = v || u ? 'none' : '';
        ball.style.fontSize = Math.round((+s.size || 52) * 0.3) + 'px';
    }
    function mkBall() {
        if (ball || !S().on) return;
        ball = document.createElement('div');
        ball.id = 'sb-ball';
        ball.innerHTML = `<div class="sb-face"></div><div class="sb-ic">${IC}</div><div class="sb-txt"><b class="sb-num"></b><i class="sb-unit"></i></div><div class="sb-ring"></div>`;
        document.body.appendChild(ball);
        // 按下不往上传给酒馆（酒馆会把按在面板外面当成「关掉面板」）
        ['touchstart', 'mousedown'].forEach(t => ball.addEventListener(t, e => e.stopPropagation()));
        let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, down = false;
        ball.addEventListener('pointerdown', e => {
            down = true; moved = false; sx = e.clientX; sy = e.clientY;
            const r = ball.getBoundingClientRect(); ox = parseFloat(ball.style.left) || r.left; oy = parseFloat(ball.style.top) || r.top;
            try { ball.setPointerCapture(e.pointerId); } catch (x) { }
        });
        ball.addEventListener('pointermove', e => {
            if (!down) return;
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
                ball.style.left = x + 'px'; s.x = x; s.y = y; save();
                lastDrag = Date.now();
            }
        };
        ball.addEventListener('pointerup', up);
        ball.addEventListener('pointercancel', up);
        ball.addEventListener('click', e => { e.stopPropagation(); if (Date.now() - lastDrag < 300) return; togglePanel(); });
        placeBall(); paint();
    }
    let lastDrag = 0;
    function rmBall() { closePanel(); if (ball) { ball.remove(); ball = null; } }

    /* ================= 小面板 ================= */
    let panelAt = 0, tab = 'pre';
    function togglePanel() { if (panel) closePanel(); else openPanel(); }
    function openPanel() {
        closePanel();
        panel = document.createElement('div');
        panel.id = 'sb-panel';
        panel.innerHTML = '<div class="sb-mask"></div><div class="sb-card"></div>';
        document.body.appendChild(panel);
        ['touchstart', 'mousedown', 'pointerdown'].forEach(t => panel.addEventListener(t, e => e.stopPropagation()));
        panelAt = Date.now();
        panel.querySelector('.sb-mask').addEventListener('click', () => { if (Date.now() - panelAt < 500) return; closePanel(); });
        panel.addEventListener('click', onPanelClick);
        panel.addEventListener('change', onPanelChange);
        panel.addEventListener('input', onPanelInput);
        renderPanel();
        requestAnimationFrame(() => panel && panel.classList.add('in'));
    }
    function closePanel() { if (!panel) return; const p = panel; panel = null; p.classList.remove('in'); setTimeout(() => p.remove(), 450); }
    function placeCard() {
        if (!panel || !ball) return;
        const card = panel.querySelector('.sb-card');
        const W = Math.min(330, vw() - 20);
        card.style.width = W + 'px';
        const r = ball.getBoundingClientRect();
        const left = r.left + r.width / 2 < vw() / 2 ? Math.min(r.right + 8, vw() - W - 10) : Math.max(10, r.left - W - 8);
        const h = card.offsetHeight || 380;
        const top = Math.max(10, Math.min(vh() - h - 10, r.top + r.height / 2 - h / 2));
        card.style.left = (vw() < 380 ? (vw() - W) / 2 : left) + 'px';
        card.style.top = top + 'px';
    }
    function renderPanel() {
        if (!panel) return;
        const s = S(), dark = isDark();
        panel.classList.toggle('sb-dark', dark);
        const card = panel.querySelector('.sb-card');
        const last = s.hist[0];
        const avg = s.hist.length ? s.hist.slice(0, 10).reduce((a, h) => a + h.cps, 0) / Math.min(10, s.hist.length) : 0;
        const tabs = [['pre', '预设'], ['spd', '速度'], ['set', '设置']].map(([k, t]) => `<button type="button" data-tab="${k}" class="${tab === k ? 'on' : ''}">${t}</button>`).join('');
        let body = '';
        if (tab === 'pre') {
            const ps = presetSel(), pr = profSel();
            const list = (arr, kind) => arr.length ? arr.map(o => `<button type="button" class="sb-row${o.on ? ' on' : ''}" data-pick="${kind}" data-v="${esc(o.v)}"><span>${esc(o.t)}</span>${o.on ? '<em>✓</em>' : ''}</button>`).join('') : '<div class="sb-empty">没有可选的</div>';
            body = `<input type="text" class="sb-q" placeholder="搜索名字" autocomplete="off">`
                + (pr ? `<div class="sb-gh">连接配置</div><div class="sb-list" data-k="prof">${list(opts(pr), 'prof')}</div>` : '')
                + `<div class="sb-gh">预设 <small>${esc(apiName(curApi()))}</small></div><div class="sb-list" data-k="pre">${list(opts(ps), 'pre')}</div>`;
        } else if (tab === 'spd') {
            const now = run.active ? (run.first ? `${fmt(speedNow())} ${unitTx()} · 已出 ${run.len} 字` : '等第一个字…') : '没在生成';
            body = `<div class="sb-big"><b>${last ? fmt(last.cps) : '—'}</b><span>${unitTx()} · 上一次</span></div>`
                + `<div class="sb-kv"><span>现在</span><b>${now}</b></div>`
                + (last ? `<div class="sb-kv"><span>上一次</span><b>${last.chars} 字 · 出字 ${last.sec}s · 全程 ${last.all}s</b></div><div class="sb-kv"><span>等第一个字</span><b>${last.ttf}s</b></div><div class="sb-kv"><span>用的预设</span><b>${esc(last.preset || '—')}</b></div>` : '')
                + `<div class="sb-kv"><span>最近 ${Math.min(10, s.hist.length)} 次平均</span><b>${s.hist.length ? fmt(avg) + ' ' + unitTx() : '—'}</b></div>`
                + (s.hist.length ? `<div class="sb-gh">最近几次</div><div class="sb-hist">${s.hist.slice(0, 8).map(h => `<div><span>${new Date(h.t).toTimeString().slice(0, 5)}</span><span>${h.chars} 字</span><b>${fmt(h.cps)}</b></div>`).join('')}</div><button type="button" class="sb-lnk" data-act="clr">清空记录</button>` : '');
        } else {
            const sw = (k, t) => `<label class="sb-sw"><span>${t}</span><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}><i></i></label>`;
            const seg = (k, arr) => `<div class="sb-seg">${arr.map(([v, t]) => `<button type="button" data-seg="${k}" data-v="${v}" class="${String(s[k]) === String(v) ? 'on' : ''}">${t}</button>`).join('')}</div>`;
            body = `<div class="sb-gh">悬浮球</div>`
                + `<div class="sb-line"><span>图片</span><button type="button" class="sb-lnk" data-act="img">${img() ? '换一张' : '用自己的图片'}</button>${img() ? '<button type="button" class="sb-lnk" data-act="noimg">用回默认</button>' : ''}</div>`
                + `<div class="sb-line"><span>大小</span><input type="range" min="36" max="80" step="2" data-k="size" value="${s.size}"><b>${s.size}</b></div>`
                + `<div class="sb-line"><span>不透明</span><input type="range" min="0.3" max="1" step="0.02" data-k="alpha" value="${s.alpha}"><b>${Math.round(s.alpha * 100)}%</b></div>`
                + `<div class="sb-line"><span>颜色</span>${seg('look', [['auto', '跟随'], ['light', '白'], ['dark', '黑']])}</div>`
                + `<div class="sb-line"><span>单位</span>${seg('unit', [['cs', '字/秒'], ['tok', '约 token/秒']])}</div>`
                + `<div class="sb-line"><span>平时显示</span>${seg('showIdle', [['last', '上次速度'], ['icon', '只要图标']])}</div>`
                + `<div class="sb-gh">提示音（点一下就试听）</div>`
                + sw('nSnd', '生成完响一声')
                + `<div class="sb-snds">${Object.entries(SOUNDS).map(([k, v]) => `<button type="button" data-snd="${k}" class="${s.snd === k ? 'on' : ''}">${v[0]}</button>`).join('')}<button type="button" data-snd="custom" class="${s.snd === 'custom' ? 'on' : ''}">${hasSnd() ? '我的提示音' : '＋ 上传提示音'}</button></div>`
                + (hasSnd() ? `<div class="sb-line"><button type="button" class="sb-lnk" data-act="sndup">换一个提示音</button><button type="button" class="sb-lnk" data-act="sndrm">删掉我的提示音</button></div>` : '')
                + `<div class="sb-line"><span>音量</span><input type="range" min="0.05" max="1" step="0.05" data-k="vol" value="${s.vol}"><b>${Math.round(s.vol * 100)}%</b></div>`
                + `<div class="sb-gh">震动</div><div class="sb-line">${seg('vib', Object.entries(VIBS).map(([k, v]) => [k, v[0]]))}</div>`
                + `<div class="sb-gh">其他提醒（每个单独开关）</div>`
                + sw('nToast', '顶部提示条') + sw('nGlow', '球闪一下') + sw('nSys', '系统通知（要先允许）') + sw('nOnlyHidden', '只在切走的时候提醒') + sw('nStopped', '手动停止也提醒')
                + `<div class="sb-line"><button type="button" class="sb-lnk" data-act="test">试一下提醒</button><button type="button" class="sb-lnk" data-act="hide">隐藏悬浮球</button></div>`
                + `<input type="file" accept="image/*" class="sb-file" style="display:none"><input type="file" accept="audio/*" class="sb-sndfile" style="display:none">`;
        }
        card.innerHTML = `<div class="sb-hd"><div class="sb-tabs">${tabs}</div><button type="button" class="sb-x" aria-label="关闭">✕</button></div><div class="sb-bd">${body}</div>`;
        placeCard();
        const onRow = card.querySelector('.sb-row.on');
        if (onRow) { const L = onRow.closest('.sb-list'); if (L) L.scrollTop = Math.max(0, onRow.offsetTop - L.offsetTop - L.clientHeight / 2 + onRow.offsetHeight / 2); }
    }
    const apiName = a => ({ openai: '聊天补全', textgenerationwebui: '文本补全', kobold: 'KoboldAI', koboldhorde: 'AI Horde', novel: 'NovelAI' })[a] || a;
    function onPanelClick(e) {
        const t = e.target.closest('button');
        if (!t) return;
        const d = t.dataset, s = S();
        if (t.classList.contains('sb-x')) { closePanel(); return; }
        if (d.tab) { tab = d.tab; renderPanel(); return; }
        if (d.pick) {
            if (Date.now() - panelAt < 450) return; // 刚打开时手机补发的点击不算选择
            choose(d.pick === 'prof' ? profSel() : presetSel(), d.v);
            setTimeout(renderPanel, 400); setTimeout(renderPanel, 1500);
            try { toastr.success((d.pick === 'prof' ? '连接配置：' : '预设：') + t.textContent.replace('✓', '').trim(), '', { timeOut: 1500, positionClass: 'toast-top-center' }); } catch (x) { }
            return;
        }
        if (d.seg) { s[d.seg] = d.v; save(); paint(); renderPanel(); if (d.seg === 'vib') vibrate(d.v); return; }
        if (d.snd) {
            if (d.snd === 'custom' && !hasSnd()) { panel.querySelector('.sb-sndfile').click(); return; }
            s.snd = d.snd; save(); playSound(d.snd); panel.querySelectorAll('[data-snd]').forEach(b => b.classList.toggle('on', b === t)); return;
        }
        if (d.act === 'sndup') { panel.querySelector('.sb-sndfile').click(); return; }
        if (d.act === 'sndrm') { try { localStorage.removeItem(SNDK); } catch (x) { } if (s.snd === 'custom') s.snd = 'drop'; save(); renderPanel(); return; }
        if (d.act === 'clr') { s.hist = []; save(); paint(); renderPanel(); return; }
        if (d.act === 'test') { notify({ chars: 123, sec: 4.2, cps: 29.3 }); return; }
        if (d.act === 'hide') { s.on = false; save(); syncSettingsBox(); rmBall(); try { toastr.info('悬浮球已隐藏，扩展面板「悬浮出字」或魔法棒里可以再打开', '', { timeOut: 3000 }); } catch (x) { } return; }
        if (d.act === 'noimg') { try { localStorage.removeItem(IMGK); } catch (x) { } paint(); renderPanel(); return; }
        if (d.act === 'img') { panel.querySelector('.sb-file').click(); return; }
    }
    function onPanelChange(e) {
        const t = e.target, s = S();
        if (t.classList.contains('sb-file')) {
            const f = t.files && t.files[0]; if (!f) return;
            shrink(f, u => { try { localStorage.setItem(IMGK, u); } catch (x) { try { toastr.error('图片太大，存不下'); } catch (y) { } return; } paint(); renderPanel(); });
            return;
        }
        if (t.classList.contains('sb-sndfile')) {
            const f = t.files && t.files[0]; if (!f) return;
            if (f.size > 1.5 * 1024 * 1024) { try { toastr.error('提示音太大了，换一个 1.5MB 以内的短音频'); } catch (x) { } return; }
            const r = new FileReader();
            r.onload = () => { try { localStorage.setItem(SNDK, r.result); } catch (x) { try { toastr.error('存不下，换一个更短的音频'); } catch (y) { } return; } s.snd = 'custom'; save(); renderPanel(); playSound('custom'); };
            r.readAsDataURL(f);
            return;
        }
        if (t.type === 'checkbox' && t.dataset.k) {
            s[t.dataset.k] = t.checked; save();
            if (t.dataset.k === 'nSys' && t.checked && 'Notification' in window && Notification.permission === 'default') { try { Notification.requestPermission(); } catch (x) { } }
        }
    }
    function onPanelInput(e) {
        const t = e.target, s = S();
        if (t.classList.contains('sb-q')) {
            const q = t.value.trim().toLowerCase();
            panel.querySelectorAll('.sb-row').forEach(r => { r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
            return;
        }
        if (t.type === 'range' && t.dataset.k) {
            s[t.dataset.k] = +t.value; save();
            const b = t.parentNode.querySelector('b'); if (b) b.textContent = (t.dataset.k === 'alpha' || t.dataset.k === 'vol') ? Math.round(t.value * 100) + '%' : t.value;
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
        if (e.type === 'click' && Date.now() < ghostUntil && e.target.closest && e.target.closest('#sb-panel')) { e.preventDefault(); e.stopPropagation(); ghostUntil = 0; return; }
        const t = e.target && e.target.closest && e.target.closest('#sb-item');
        if (!t) return;
        e.preventDefault(); e.stopPropagation();
        if (Date.now() - itemAt < 700) return;
        itemAt = Date.now(); if (e.type === 'pointerup') ghostUntil = itemAt + 700;
        const menu = document.getElementById('extensionsMenu');
        try { if (window.jQuery) jQuery(menu).fadeOut(120); else menu.style.display = 'none'; } catch (x) { }
        const s = S(); if (!s.on) { s.on = true; save(); syncSettingsBox(); }
        mkBall(); openPanel();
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
            ['chat_id_changed', ET.SETTINGS_UPDATED, ET.PRESET_CHANGED, ET.CONNECTION_PROFILE_LOADED].filter(Boolean).forEach(ev => { try { ES.on(ev, () => { paint(); if (panel) setTimeout(renderPanel, 200); }); } catch (x) { } });
        }
        mkBall(); settingsBox(); wandItem();
        window.addEventListener('resize', () => { placeBall(); placeCard(); });
        let n = 0; const t = setInterval(() => { settingsBox(); wandItem(); if (ball && !ball.isConnected) { ball = null; mkBall(); } if (++n % 5 === 0) paint(); }, 1000);
        window.SpeedBall = { open: openPanel, close: closePanel, notify, run };
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
