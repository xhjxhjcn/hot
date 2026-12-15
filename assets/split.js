/* ============================================================
   首页双栏分屏控制（新闻联播 ⇄ 今日热榜）
   新闻联播三档，按「窄条 → 宽屏 → 左侧栏」递进切换：
     strip —— 48px 竖窄条（只露条，热榜占满）
     rail  —— 最初那版左侧一块（约 25%，夹在 360~440px）＋ 可拖动自定义宽度
     wide  —— 宽屏模式（新闻联播 72%，热榜 28% 紧凑）
   默认 wide。左侧栏顶栏按钮按 strip → wide → rail → strip 逐档切换；
   热榜右上角按钮一键收成窄条 / 从窄条展开到宽屏；点 48px 窄条也展开到宽屏。
   只做布局状态切换：不改 iframe 的 src / DOM，不重绘热榜数据。
   状态（localStorage: hot_layout_v1）：
     mode             strip | rail | wide
     ratio            rail 自定义宽度比例（默认 0.23）
     railCustom       rail 是否被拖动过（未拖动时用 CSS 的 clamp(360px, 23vw, 440px)）
     mobileTab        hot | news           （<1024px 单栏标签）
   浏览器存储不可用（隐私模式）时退化为内存状态，不影响当前会话使用。
   ============================================================ */
(function () {
    'use strict';

    const KEY = 'hot_layout_v1';
    const MIN_NEWS = 360;
    const MIN_HOT = 320;
    const SPLITTER = 16;
    const WIDE_RATIO = 0.72;
    const RAIL_RATIO = 0.23;
    const DESKTOP = '(min-width: 1024px)';
    const SWITCH_MS = 300;

    const root = document.documentElement;
    const shell = document.getElementById('homeShell');
    const rail = document.getElementById('newsRail');
    const panel = document.getElementById('newsRailPanel');
    const splitter = document.getElementById('splitter');
    const strip = document.getElementById('newsStrip');
    const collapseBtn = document.getElementById('newsCollapseBtn');
    const newsMainBtn = document.getElementById('newsMainBtn');
    const newsModeLabel = document.getElementById('newsModeLabel');
    const hotViewBtn = document.getElementById('hotViewBtn');
    const hotViewLabel = document.getElementById('hotViewLabel');
    const resetBtn = document.getElementById('resetLayoutBtn');
    const mobileResetBtn = document.getElementById('mobileResetBtn');
    const tabNews = document.getElementById('tabNews');
    const tabHot = document.getElementById('tabHot');
    if (!shell || !rail || !panel || !splitter) return;

    const DEFAULT_STATE = {
        mode: 'wide',
        ratio: RAIL_RATIO,
        railCustom: false,
        mobileTab: 'hot',
    };

    let state = loadState();
    let settleTimer = 0;
    let drag = null;
    let savedScroll = null; // 切换 / 拖动前的页面 scrollTop：期间关掉滚动锚定，结束再还原
    let stashScroll = null; // 收窄前的 scrollTop：窄条下页面更短会被夹到底部，展开时按它还原

    function normMode(m) {
        // 兼容旧键值：hot / dual / news（v1 时代的叫法）
        if (m === 'hot') return 'strip';
        if (m === 'dual') return 'rail';
        if (m === 'news') return 'wide';
        if (m === 'strip' || m === 'rail' || m === 'wide') return m;
        return null;
    }

    function loadState() {
        let raw = null;
        try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
        const s = Object.assign({}, DEFAULT_STATE);
        if (raw && typeof raw === 'object') {
            const legacyDual = raw.mode === 'dual';
            const m = normMode(raw.mode);
            if (m) s.mode = m;
            if (typeof raw.ratio === 'number' && raw.ratio > 0.05 && raw.ratio < 0.95) s.ratio = raw.ratio;
            if (typeof raw.railCustom === 'boolean') s.railCustom = raw.railCustom;
            // 旧版的「自定义分屏」就是拖动过的左侧栏，必须按自定义宽度还原
            if (legacyDual) s.railCustom = true;
            if (raw.mobileTab === 'hot' || raw.mobileTab === 'news') s.mobileTab = raw.mobileTab;
        }
        return s;
    }

    function saveState() {
        try {
            localStorage.setItem(KEY, JSON.stringify({
                mode: state.mode,
                ratio: Math.round(state.ratio * 10000) / 10000,
                railCustom: !!state.railCustom,
                mobileTab: state.mobileTab,
            }));
        } catch (e) { /* 隐私模式 / 配额满：只保留本次会话内存状态 */ }
    }

    function isDesktop() {
        return window.matchMedia ? window.matchMedia(DESKTOP).matches : window.innerWidth >= 1024;
    }

    /* 可用宽度（去掉左右内边距、分隔条） */
    function shellMetrics() {
        const cs = getComputedStyle(shell);
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const total = shell.clientWidth - padL - padR;
        const usable = Math.max(0, total - SPLITTER);
        return { left: shell.getBoundingClientRect().left + padL, usable };
    }

    function clampNewsWidth(w, usable) {
        const max = Math.max(MIN_NEWS, usable - MIN_HOT);
        return Math.max(MIN_NEWS, Math.min(w, max));
    }

    /* 展开态下左栏应有的像素宽度（与 CSS 口径一致） */
    function expandedWidth(mode) {
        const m = shellMetrics();
        if (m.usable <= 0) return MIN_NEWS;
        if (mode === 'wide') return clampNewsWidth(Math.round(m.usable * WIDE_RATIO), m.usable);
        if (mode === 'rail') {
            // 未拖动过：CSS 用 clamp(360px, 23vw, 440px)，这里按 23% 视口宽换算再夹到可用宽以内
            if (!state.railCustom) {
                // CSS 用的是 23vw（视口宽），这里保持一致
                return clampNewsWidth(Math.round(window.innerWidth * RAIL_RATIO), m.usable);
            }
            return clampNewsWidth(Math.round(m.usable * state.ratio), m.usable);
        }
        return 48;
    }

    function currentRailWidth() {
        const r = rail.getBoundingClientRect();
        return Math.round(r.width);
    }

    /* 过渡期间把 iframe 面板钉在给定宽度（见 CSS .news-rail.is-settling）：
       外框照常变，iframe 不逐帧重排 → 内部滚动位置稳定、不闪白。 */
    function holdPanel(w) {
        const width = w == null
            ? (panel.getBoundingClientRect().width || currentRailWidth())
            : w;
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
        // 从窄条展开：优先回到收窄前的位置（窄条期间用户没再滚动时才用 stashScroll）
        const target = (state.mode !== 'strip' && stashScroll !== null) ? stashScroll : savedScroll;
        if (state.mode !== 'strip') stashScroll = null;
        savedScroll = null;
        window.scrollTo(0, target);
    }

    function releasePanel(delay) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            if (drag) return;
            rail.classList.remove('is-settling');
            if (state.mode !== 'strip') rail.style.removeProperty('--news-panel-w');
            endScrollHold();
            // 动画结束再刷新 aria-valuenow / 可访问性文案（过渡中测宽度会得到中间值）
            updateControls();
        }, delay == null ? SWITCH_MS + 40 : delay);
    }

    function updateControls() {
        const stripOn = state.mode === 'strip';
        const wide = state.mode === 'wide';
        const railMode = state.mode === 'rail';

        // 折叠时 iframe 仍在原处（不销毁、不改宽），只是被 48px 窄条盖住：
        // 用 inert 把它从 Tab 序 / 点击里摘掉，避免键盘焦点跑进看不见的页面。
        // 只在桌面端折叠态才 inert —— 手机上「新闻联播」标签页是正常可见的。
        if (panel) {
            if (stripOn && isDesktop()) panel.setAttribute('inert', '');
            else panel.removeAttribute('inert');
        }

        // 窄条自身的文案
        if (strip) {
            const label = '展开新闻联播（宽屏）';
            strip.title = label;
            strip.setAttribute('aria-label', label);
        }

        // 左侧栏顶栏的「递进」按钮：strip → wide → rail → strip
        if (newsMainBtn) {
            newsMainBtn.setAttribute('aria-pressed', wide ? 'true' : 'false');
            if (stripOn) {
                newsMainBtn.title = '展开宽屏模式（新闻联播占 72%）';
                newsMainBtn.setAttribute('aria-label', '展开宽屏模式');
            } else if (wide) {
                newsMainBtn.title = '切到左侧栏（原版左侧一块）';
                newsMainBtn.setAttribute('aria-label', '切到左侧栏');
            } else {
                newsMainBtn.title = '收成窄条，热榜占满';
                newsMainBtn.setAttribute('aria-label', '收成窄条');
            }
        }
        if (newsModeLabel) {
            newsModeLabel.textContent = stripOn ? '宽屏' : wide ? '左侧栏' : '窄条';
        }

        // 右侧热榜按钮：直达窄条 / 从窄条回到上次的展开档
        if (hotViewBtn) {
            hotViewBtn.classList.toggle('is-restore', stripOn);
            hotViewBtn.setAttribute('aria-pressed', stripOn ? 'true' : 'false');
            hotViewBtn.title = stripOn ? '展开新闻联播（宽屏）' : '收成窄条，热榜占满';
            hotViewBtn.setAttribute('aria-label', stripOn ? '展开新闻联播' : '收成窄条，热榜占满');
        }
        if (hotViewLabel) {
            hotViewLabel.textContent = stripOn ? '展开新闻联播' : '收成窄条';
        }

        // 分隔条可访问性数值（左栏占可用宽度的百分比）
        const m = shellMetrics();
        const w = currentRailWidth();
        const pct = m.usable > 0 ? Math.round((w / m.usable) * 100) : 50;
        splitter.setAttribute('aria-valuenow', String(pct));
        splitter.setAttribute('aria-valuetext', '新闻联播约占 ' + pct + '%');

        const mt = state.mobileTab;
        if (tabNews) tabNews.setAttribute('aria-selected', mt === 'news' ? 'true' : 'false');
        if (tabHot) tabHot.setAttribute('aria-selected', mt === 'hot' ? 'true' : 'false');
    }

    function syncRoot() {
        root.setAttribute('data-home-mode', state.mode);
        root.setAttribute('data-mobile-tab', state.mobileTab);
        if (state.railCustom) root.setAttribute('data-rail-custom', '1');
        else root.removeAttribute('data-rail-custom');
        root.style.setProperty('--home-ratio', String(Math.round(state.ratio * 10000) / 10000));
    }

    function applyMode(next, opts) {
        opts = opts || {};
        const prev = state.mode;
        next = normMode(next) || 'wide';

        // 进窄条前记下页面滚动位置，展开到宽屏时按它还原
        if (prev !== 'strip' && next === 'strip') stashScroll = window.scrollY;

        if (prev === next && !opts.force) {
            updateControls();
            return;
        }

        // 桌面端切换先冻结面板宽度：300ms 动画只动外框，
        // iframe 不逐帧重排。收窄冻结当前宽，展开 / 换档冻结目标宽。
        if (isDesktop()) {
            if (next === 'strip') {
                holdPanel();
                releasePanel();
            } else {
                holdPanel(expandedWidth(next));
                releasePanel();
            }
        }

        state.mode = next;
        syncRoot();
        saveState();
        updateControls();
        if (opts.focus) {
            try { opts.focus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
    }

    function restoreDefault(opts) {
        opts = opts || {};
        if (isDesktop()) holdPanel(state.mode === 'strip' ? expandedWidth('wide') : undefined);
        state = Object.assign({}, DEFAULT_STATE);
        try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
        syncRoot();
        if (isDesktop()) releasePanel();
        updateControls();
        if (opts.toast && typeof window.__hotToast === 'function') {
            window.__hotToast('已恢复默认布局', false);
        } else if (opts.toast) {
            // app.js 的 toast 不对外暴露时，退化为就地提示
            const t = document.getElementById('toast');
            if (t) {
                t.textContent = '已恢复默认布局';
                t.classList.remove('err');
                t.classList.add('show');
                clearTimeout(restoreDefault._t);
                restoreDefault._t = setTimeout(() => t.classList.remove('show'), 2200);
            }
        }
    }

    /* ---------- 分隔条拖动（只在展开态生效） ---------- */
    function applyDragRatio(ratio) {
        state.ratio = Math.max(0.05, Math.min(0.95, ratio));
        state.railCustom = true;
        root.setAttribute('data-rail-custom', '1');
        root.style.setProperty('--home-ratio', String(Math.round(state.ratio * 10000) / 10000));
        // 拖动中不读布局（updateControls 会强制重排），松手后统一刷新 aria 数值
        if (!drag) updateControls();
    }

    function onPointerDown(e) {
        if (!isDesktop() || state.mode === 'strip') return;
        if (e.button != null && e.button !== 0) return;
        e.preventDefault();
        const m = shellMetrics();
        const w = currentRailWidth();
        drag = {
            pointerId: e.pointerId,
            usable: m.usable,
            startX: e.clientX,
            startRatio: m.usable > 0 ? clampNewsWidth(w, m.usable) / m.usable : RAIL_RATIO,
        };
        // 宽屏模式下开始拖动：直接切到左侧栏（自定义），从当前宽度接着拖
        if (state.mode !== 'rail') {
            rail.classList.remove('is-settling');
            clearTimeout(settleTimer);
            rail.style.removeProperty('--news-panel-w');
            state.mode = 'rail';
            state.railCustom = true;
            root.setAttribute('data-rail-custom', '1');
            root.setAttribute('data-home-mode', 'rail');
            applyDragRatio(drag.startRatio);
        }
        // 拖动期间不冻结 iframe：面板跟着列宽实时变（需求要「实时」），
        // 只关掉浏览器滚动锚定，松手后把页面滚回拖动前的位置
        beginScrollHold();
        shell.classList.add('is-resizing');
        document.documentElement.classList.add('is-splitting');
        document.body.classList.add('is-splitting');
        splitter.classList.add('is-dragging');
        try { splitter.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        saveState();
        updateControls();
    }

    let rafId = 0;
    let pendingX = 0;

    function onPointerMove(e) {
        if (!drag || e.pointerId !== drag.pointerId) return;
        pendingX = e.clientX;
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (!drag) return;
            const dx = pendingX - drag.startX;
            const raw = drag.startRatio * drag.usable + dx;
            const w = clampNewsWidth(raw, drag.usable);
            applyDragRatio(w / drag.usable);
        });
    }

    function endDrag(e) {
        if (!drag) return;
        if (e && e.pointerId != null && e.pointerId !== drag.pointerId) return;
        try { splitter.releasePointerCapture(drag.pointerId); } catch (err) { /* ignore */ }
        drag = null;
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        shell.classList.remove('is-resizing');
        document.documentElement.classList.remove('is-splitting');
        document.body.classList.remove('is-splitting');
        splitter.classList.remove('is-dragging');
        endScrollHold();
        saveState();
        updateControls();
    }

    splitter.addEventListener('pointerdown', onPointerDown);
    splitter.addEventListener('pointermove', onPointerMove);
    splitter.addEventListener('pointerup', endDrag);
    splitter.addEventListener('pointercancel', endDrag);
    window.addEventListener('blur', () => endDrag());
    splitter.addEventListener('dblclick', () => {
        if (!isDesktop() || state.mode === 'strip') return;
        state.mode = 'rail';
        state.ratio = RAIL_RATIO;
        state.railCustom = false;
        syncRoot();
        holdPanel(expandedWidth('rail'));
        releasePanel();
        saveState();
        updateControls();
    });

    // 键盘可用：左右方向键每次 2%，Shift 6%；Home/End 推到极限；切换档走 300ms 过渡
    splitter.addEventListener('keydown', (e) => {
        if (!isDesktop() || state.mode === 'strip') return;
        const cur = state.mode === 'rail' && state.railCustom
            ? state.ratio
            : expandedWidth('rail') / Math.max(1, shellMetrics().usable);
        const step = e.shiftKey ? 0.06 : 0.02;
        let r = null;
        if (e.key === 'ArrowLeft') r = cur - step;
        else if (e.key === 'ArrowRight') r = cur + step;
        else if (e.key === 'Home') r = 0.05;
        else if (e.key === 'End') r = 0.95;
        if (r == null) return;
        e.preventDefault();
        beginScrollHold();
        if (state.mode !== 'rail') {
            state.mode = 'rail';
            root.setAttribute('data-home-mode', 'rail');
        }
        applyDragRatio(r);
        releasePanel();
        saveState();
    });

    /* ---------- 三档递进 / 折叠展开 ---------- */
    if (collapseBtn) {
        collapseBtn.addEventListener('click', () => {
            // 收成窄条：iframe 留在原地（只被窄条盖住），滚动位置与状态都不丢
            applyMode('strip', { focus: strip });
        });
    }

    if (strip) {
        strip.addEventListener('click', () => {
            // 点窄条：递进到宽屏（窄条 → 宽屏 → 左侧栏 → 窄条）
            applyMode('wide', { focus: newsMainBtn || collapseBtn });
        });
    }

    if (newsMainBtn) {
        newsMainBtn.addEventListener('click', () => {
            // 递进：strip → wide → rail → strip
            const next = state.mode === 'strip' ? 'wide' : (state.mode === 'wide' ? 'rail' : 'strip');
            applyMode(next, { focus: next === 'strip' ? strip : newsMainBtn });
        });
    }

    if (hotViewBtn) {
        hotViewBtn.addEventListener('click', () => {
            // 窄条 <-> 宽屏：从窄条展开到宽屏，展开态一键收成窄条
            applyMode(state.mode === 'strip' ? 'wide' : 'strip');
        });
    }

    if (resetBtn) resetBtn.addEventListener('click', () => restoreDefault({ toast: true }));
    if (mobileResetBtn) mobileResetBtn.addEventListener('click', () => restoreDefault({ toast: true }));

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
        syncRoot();

        // 进页即为窄条：给隐藏 iframe 一个稳定冻结宽度，避免窗口缩放时白重排；
        // 展开过之后这个变量会由 holdPanel 按实测宽度接管
        if (state.mode === 'strip' && isDesktop()) {
            // 直接写冻结宽度 + settling，不走 holdPanel：进页不该「记住」当时的滚动位置
            rail.style.setProperty('--news-panel-w', expandedWidth('wide') + 'px');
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

    // 窄条期间用户主动滚动过，展开时就不再跳回收窄前的位置
    window.addEventListener('scroll', () => {
        if (state.mode !== 'strip') return;
        if (document.body.classList.contains('is-switching')) return;
        stashScroll = null;
    }, { passive: true });

    let resizeRaf = 0;
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (drag) return;
            updateControls();
            // 窄条下窗口缩放：同步隐藏 iframe 的冻结宽度（宽屏宽度），免得下次展开先闪旧宽度
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (state.mode !== 'strip' || drag || !isDesktop()) return;
                rail.style.setProperty('--news-panel-w', expandedWidth('wide') + 'px');
            }, 200);
        });
    });

    init();
})();
