/* ============================================================
   首页双栏分屏控制（新闻联播 ⇄ 今日热榜）
   新闻联播三档，名字就是数字，1 最窄、3 最宽：
     1 —— 48px 竖条（只露条，热榜占满）
     2 —— 左侧一块（约 25%，夹在 360~440px），热榜完整密度（进站默认档）
     3 —— 宽屏模式（新闻联播 72%，热榜 28% 紧凑）
   新闻联播块顶栏里两个箭头：← 收窄一档、→ 放大一档；到 1 档隐藏 ←，到 3 档隐藏 →。
   点击左侧竖条 = 放大一档（1 → 2）。
   只做布局状态切换：不改 iframe 的 src / DOM，不重绘热榜数据。
   状态（localStorage: hot_layout_v1）：
     mode       1 | 2 | 3（也接受旧值 strip/rail/wide、hot/dual/news）
     mobileTab  hot | news（<1024px 单栏标签）
   浏览器存储不可用（隐私模式）时退化为内存状态，不影响当前会话使用。
   ============================================================ */
(function () {
    'use strict';

    const KEY = 'hot_layout_v1';
    const MIN_NEWS = 360;
    const MIN_HOT = 320;
    const SPLITTER = 16;
    const SWITCH_MS = 300;
    const LEVELS = ['1', '2', '3'];
    const WIDE_RATIO = 0.72;
    const RAIL_RATIO = 0.23;
    const DEFAULT_MODE = '2';

    const root = document.documentElement;
    const shell = document.getElementById('homeShell');
    const rail = document.getElementById('newsRail');
    const panel = document.getElementById('newsRailPanel');
    const splitter = document.getElementById('splitter');
    const strip = document.getElementById('newsStrip');
    const narrowBtn = document.getElementById('modeStepBtn');
    const widenBtn = document.getElementById('modeWidenBtn');
    const resetBtn = document.getElementById('resetLayoutBtn');
    const tabNews = document.getElementById('tabNews');
    const tabHot = document.getElementById('tabHot');
    if (!shell || !rail || !panel || !splitter) return;

    const DEFAULT_STATE = { mode: DEFAULT_MODE, mobileTab: 'hot' };

    let state = loadState();
    let settleTimer = 0;
    let savedScroll = null; // 切换前的页面 scrollTop：期间关掉滚动锚定，结束再还原
    let stashScroll = null; // 进第 1 档前的 scrollTop：热榜占满时页面更短会被夹到底部，展开时按它还原

    /* 旧值迁移：strip/hot → 1，rail/dual → 2，wide/news → 3；数字档直接认 */
    function normMode(m) {
        if (m === 'strip' || m === 'hot' || m === 1) return '1';
        if (m === 'rail' || m === 'dual' || m === 2) return '2';
        if (m === 'wide' || m === 'news' || m === 3) return '3';
        if (m === '1' || m === '2' || m === '3') return m;
        return null;
    }

    function loadState() {
        let raw = null;
        try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
        const s = Object.assign({}, DEFAULT_STATE);
        if (raw && typeof raw === 'object') {
            const m = normMode(raw.mode);
            if (m) s.mode = m;
            if (raw.mobileTab === 'hot' || raw.mobileTab === 'news') s.mobileTab = raw.mobileTab;
        }
        return s;
    }

    function saveState() {
        try {
            localStorage.setItem(KEY, JSON.stringify({ mode: state.mode, mobileTab: state.mobileTab }));
        } catch (e) { /* 隐私模式 / 配额满：只保留本次会话内存状态 */ }
    }

    function isDesktop() {
        return window.matchMedia ? window.matchMedia('(min-width: 1024px)').matches : window.innerWidth >= 1024;
    }

    /* 可用宽度（去掉左右内边距、分隔条） */
    function shellMetrics() {
        const cs = getComputedStyle(shell);
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const total = shell.clientWidth - padL - padR;
        return { usable: Math.max(0, total - SPLITTER) };
    }

    function clampNewsWidth(w, usable) {
        const max = Math.max(MIN_NEWS, usable - MIN_HOT);
        return Math.max(MIN_NEWS, Math.min(w, max));
    }

    /* 各档左栏应有的像素宽度（与 CSS 口径一致） */
    function widthFor(mode) {
        const m = shellMetrics();
        if (m.usable <= 0) return MIN_NEWS;
        if (mode === '3') return clampNewsWidth(Math.round(m.usable * WIDE_RATIO), m.usable);
        if (mode === '2') return clampNewsWidth(Math.round(window.innerWidth * RAIL_RATIO), m.usable);
        return 48;
    }

    function currentRailWidth() {
        return Math.round(rail.getBoundingClientRect().width);
    }

    /* 过渡期间把 iframe 面板钉在给定宽度（见 CSS .news-rail.is-settling）：
       外框照常变，iframe 不逐帧重排 → 内部滚动位置稳定、不闪白。 */
    function holdPanel(w) {
        const width = w == null ? (panel.getBoundingClientRect().width || currentRailWidth()) : w;
        rail.style.setProperty('--news-panel-w', Math.round(width) + 'px');
        rail.classList.add('is-settling');
        clearTimeout(settleTimer);
        beginScrollHold();
    }

    function beginScrollHold() {
        if (savedScroll === null) savedScroll = window.scrollY;
        document.documentElement.classList.add('is-switching');
        document.body.classList.add('is-switching');
    }

    function endScrollHold() {
        document.documentElement.classList.remove('is-switching');
        document.body.classList.remove('is-switching');
        if (savedScroll === null) return;
        // 进第 1 档前记过位置：展开时优先回那里（第 1 档期间用户没再滚动时才用）
        const target = (state.mode !== '1' && stashScroll !== null) ? stashScroll : savedScroll;
        if (state.mode !== '1') stashScroll = null;
        savedScroll = null;
        window.scrollTo(0, target);
    }

    function releasePanel(delay) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            rail.classList.remove('is-settling');
            if (state.mode !== '1') rail.style.removeProperty('--news-panel-w');
            endScrollHold();
            // 动画结束再刷新 aria / 可访问性文案（过渡中测宽度会得到中间值）
            updateControls();
        }, delay == null ? SWITCH_MS + 40 : delay);
    }

    function updateControls() {
        const level = state.mode;
        const narrowest = level === '1';
        const widest = level === '3';

        // 第 1 档 iframe 仍在原处（不销毁、不改宽），只是被 48px 竖条盖住：
        // 用 inert 把它从 Tab 序 / 点击里摘掉，避免键盘焦点跑进看不见的页面。
        // 只在桌面端第 1 档才 inert —— 手机上「新闻联播」标签页是正常可见的。
        if (panel) {
            if (narrowest && isDesktop()) panel.setAttribute('inert', '');
            else panel.removeAttribute('inert');
        }

        if (strip) {
            strip.title = '放大一档（→ 2）';
            strip.setAttribute('aria-label', '展开新闻联播，放大一档');
        }

        // 两个箭头：到 1 档隐藏 ←、到 3 档隐藏 →（CSS 按 data-dir 隐藏）；
        // disabled 同步置上，键盘也点不动
        if (narrowBtn) {
            narrowBtn.disabled = narrowest;
            narrowBtn.title = narrowest ? '已是最窄档（1）' : '收窄一档（→ ' + (Number(level) - 1) + '）';
            narrowBtn.setAttribute('aria-label', narrowBtn.title);
        }
        if (widenBtn) {
            widenBtn.disabled = widest;
            widenBtn.title = widest ? '已是最宽档（3）' : '放大一档（→ ' + (Number(level) + 1) + '）';
            widenBtn.setAttribute('aria-label', widenBtn.title);
        }

        // 分隔条只作视觉分隔线（档位固定，不做自定义拖动宽度）
        const m = shellMetrics();
        const pct = m.usable > 0 ? Math.round((currentRailWidth() / m.usable) * 100) : 50;
        splitter.setAttribute('aria-valuenow', String(pct));
        splitter.setAttribute('aria-valuetext', '新闻联播约占 ' + pct + '%（当前第 ' + level + ' 档）');

        const mt = state.mobileTab;
        if (tabNews) tabNews.setAttribute('aria-selected', mt === 'news' ? 'true' : 'false');
        if (tabHot) tabHot.setAttribute('aria-selected', mt === 'hot' ? 'true' : 'false');
    }

    function applyMode(next, opts) {
        opts = opts || {};
        next = normMode(next) || DEFAULT_MODE;
        if (next === state.mode) {
            updateControls();
            return;
        }
        const prev = state.mode;
        if (prev !== '1' && next === '1') stashScroll = window.scrollY;

        // 桌面端切换先冻结面板宽度：300ms 动画只动外框，iframe 不逐帧重排。
        // 收窄冻结当前宽，放大 / 换档冻结目标宽。
        if (isDesktop()) {
            if (next === '1') holdPanel();
            else holdPanel(widthFor(next));
            releasePanel();
        }

        state.mode = next;
        root.setAttribute('data-home-mode', next);
        saveState();
        updateControls();
        if (opts.focus) {
            try { opts.focus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
    }

    function step(delta, focusEl) {
        const i = LEVELS.indexOf(state.mode);
        const ni = Math.max(0, Math.min(LEVELS.length - 1, i + delta));
        if (ni === i) return;
        applyMode(LEVELS[ni], { focus: focusEl });
    }

    function restoreDefault(opts) {
        opts = opts || {};
        if (isDesktop()) holdPanel(state.mode === '1' ? widthFor(DEFAULT_MODE) : undefined);
        state = Object.assign({}, DEFAULT_STATE);
        try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
        root.setAttribute('data-home-mode', DEFAULT_MODE);
        root.setAttribute('data-mobile-tab', state.mobileTab);
        if (isDesktop()) releasePanel();
        updateControls();
        if (opts.toast) {
            const t = document.getElementById('toast');
            if (t) {
                t.textContent = '已恢复默认布局（第 2 档）';
                t.classList.remove('err');
                t.classList.add('show');
                clearTimeout(restoreDefault._t);
                restoreDefault._t = setTimeout(() => t.classList.remove('show'), 2200);
            }
        }
    }

    /* ---------- 箭头 / 竖条 ---------- */
    if (narrowBtn) narrowBtn.addEventListener('click', () => step(-1, narrowBtn));
    if (widenBtn) widenBtn.addEventListener('click', () => step(1, widenBtn));

    if (strip) {
        strip.addEventListener('click', () => {
            // 第 1 档点竖条 = 放大到第 2 档（默认档）
            applyMode('2', { focus: strip });
        });
    }

    if (resetBtn) resetBtn.addEventListener('click', () => restoreDefault({ toast: true }));

    /* ---------- 移动端标签 ---------- */
    function setMobileTab(tab) {
        if (tab !== 'news' && tab !== 'hot') return;
        state.mobileTab = tab;
        root.setAttribute('data-mobile-tab', tab);
        saveState();
        updateControls();
    }
    if (tabNews) tabNews.addEventListener('click', () => setMobileTab('news'));
    if (tabHot) tabHot.addEventListener('click', () => setMobileTab('hot'));

    /* ---------- 初始化 ---------- */
    function init() {
        root.setAttribute('data-home-mode', state.mode);
        root.setAttribute('data-mobile-tab', state.mobileTab);

        // 进页即为第 1 档：给隐藏 iframe 一个稳定冻结宽度（第 2 档），避免窗口缩放时白重排
        if (state.mode === '1' && isDesktop()) {
            rail.style.setProperty('--news-panel-w', widthFor('2') + 'px');
            rail.classList.add('is-settling');
            clearTimeout(settleTimer);
            settleTimer = setTimeout(() => {
                rail.classList.remove('is-settling');
                updateControls();
            }, SWITCH_MS + 40);
        }

        updateControls();
        if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
            document.fonts.ready.then(updateControls).catch(() => {});
        }
    }

    // 第 1 档期间用户主动滚动过，展开时就不再跳回进第 1 档前的位置
    window.addEventListener('scroll', () => {
        if (state.mode !== '1') return;
        if (document.body.classList.contains('is-switching')) return;
        stashScroll = null;
    }, { passive: true });

    let resizeRaf = 0;
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            updateControls();
            // 第 1 档下窗口缩放：同步隐藏 iframe 的冻结宽度（第 2 档宽度），免得下次展开先闪旧宽度
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (state.mode !== '1' || !isDesktop()) return;
                rail.style.setProperty('--news-panel-w', widthFor('2') + 'px');
            }, 200);
        });
    });

    init();
})();
