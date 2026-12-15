/* ============================================================
   首页双栏分屏控制（新闻联播 ⇄ 今日热榜）
   只做布局状态切换：不改动 iframe 的 src / DOM，不重绘热榜数据。
   状态（localStorage: hot_layout_v1）：
     mode             news | dual | hot     （默认 news）
     lastExpandedMode news | dual            （窄条展开时回到哪种展开态）
     ratio            dual 下左栏占可用宽度的比例（默认 0.5，最小宽度由 CSS clamp 兜底）
     mobileTab        hot | news             （<1024px 单栏标签）
   浏览器存储不可用（隐私模式）时退化为内存状态，不影响当前会话使用。
   ============================================================ */
(function () {
    'use strict';

    const KEY = 'hot_layout_v1';
    const MIN_NEWS = 360;
    const MIN_HOT = 320;
    const SPLITTER = 16;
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
    const hotViewBtn = document.getElementById('hotViewBtn');
    const hotViewLabel = document.getElementById('hotViewLabel');
    const resetBtn = document.getElementById('resetLayoutBtn');
    const mobileResetBtn = document.getElementById('mobileResetBtn');
    const tabNews = document.getElementById('tabNews');
    const tabHot = document.getElementById('tabHot');
    if (!shell || !rail || !panel || !splitter) return;

    const DEFAULT_STATE = {
        mode: 'news',
        lastExpandedMode: 'news',
        ratio: 0.5,
        mobileTab: 'hot',
    };

    let state = loadState();
    let settleTimer = 0;
    let drag = null;
    let savedScroll = null; // 切换 / 拖动前的页面 scrollTop：期间关掉滚动锚定，结束再还原
    let stashScroll = null; // 折叠前的 scrollTop：热榜主视图页面更短会被夹到底部，展开时按它还原

    function loadState() {
        let raw = null;
        try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
        const s = Object.assign({}, DEFAULT_STATE);
        if (raw && typeof raw === 'object') {
            if (raw.mode === 'news' || raw.mode === 'dual' || raw.mode === 'hot') s.mode = raw.mode;
            if (raw.lastExpandedMode === 'news' || raw.lastExpandedMode === 'dual') {
                s.lastExpandedMode = raw.lastExpandedMode;
            } else if (s.mode !== 'hot') {
                s.lastExpandedMode = s.mode;
            }
            if (typeof raw.ratio === 'number' && raw.ratio > 0.05 && raw.ratio < 0.95) s.ratio = raw.ratio;
            if (raw.mobileTab === 'hot' || raw.mobileTab === 'news') s.mobileTab = raw.mobileTab;
        }
        if (s.mode !== 'hot' && s.lastExpandedMode !== s.mode) s.lastExpandedMode = s.mode;
        return s;
    }

    function saveState() {
        try {
            localStorage.setItem(KEY, JSON.stringify({
                mode: state.mode,
                lastExpandedMode: state.lastExpandedMode,
                ratio: Math.round(state.ratio * 10000) / 10000,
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

    /* 展开态下左栏应有的像素宽度（与 CSS clamp 同口径） */
    function expandedWidth(mode) {
        const m = shellMetrics();
        if (m.usable <= 0) return MIN_NEWS;
        const ratio = mode === 'news' ? 0.72 : state.ratio;
        return clampNewsWidth(Math.round(m.usable * ratio), m.usable);
    }

    function currentRailWidth() {
        const r = rail.getBoundingClientRect();
        return Math.round(r.width);
    }

    /* 过渡 / 拖动期间把 iframe 面板钉在当前宽度（见 CSS .is-settling）：
       外框照常变，iframe 不逐帧重排 → 内部滚动位置稳定、不闪白。
       折叠态结束后继续保留冻结宽度（iframe 藏在窄条后面），展开态则恢复 100%。 */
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
        // 从折叠态展开：优先回到折叠前的位置（折叠期间用户没再滚动时才用 stashScroll）
        const target = (state.mode !== 'hot' && stashScroll !== null) ? stashScroll : savedScroll;
        if (state.mode !== 'hot') stashScroll = null;
        savedScroll = null;
        window.scrollTo(0, target);
    }

    function releasePanel(delay) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            if (drag) return;
            rail.classList.remove('is-settling');
            if (state.mode !== 'hot') rail.style.removeProperty('--news-panel-w');
            endScrollHold();
            // 动画结束再刷新 aria-valuenow / 可访问性文案（过渡中测宽度会得到中间值）
            updateControls();
        }, delay == null ? SWITCH_MS + 40 : delay);
    }

    function updateControls() {
        const hot = state.mode === 'hot';
        const news = state.mode === 'news';

        // 折叠时 iframe 仍在原处（不销毁、不改宽），只是被窄条盖住：
        // 用 inert 把它从 Tab 序 / 点击里摘掉，避免键盘焦点跑进看不见的页面。
        // 只在桌面端折叠态才 inert —— 手机上「新闻联播」标签页是正常可见的。
        if (panel) {
            if (hot && isDesktop()) panel.setAttribute('inert', '');
            else panel.removeAttribute('inert');
        }

        if (hotViewBtn) {
            hotViewBtn.classList.toggle('is-restore', hot);
            hotViewBtn.setAttribute('aria-pressed', hot ? 'true' : 'false');
            hotViewBtn.title = hot ? '恢复双栏（展开新闻联播）' : '展开热榜主视图（收起新闻联播）';
            hotViewBtn.setAttribute('aria-label', hot ? '恢复双栏' : '展开热榜主视图');
        }
        if (hotViewLabel) hotViewLabel.textContent = hot ? '恢复双栏' : '热榜主视图';
        if (newsMainBtn) {
            newsMainBtn.setAttribute('aria-pressed', news ? 'true' : 'false');
            newsMainBtn.title = news ? '当前为新闻联播主视图' : '切到新闻联播主视图（默认）';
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

    function applyMode(next, opts) {
        opts = opts || {};
        const prev = state.mode;
        if (next !== 'news' && next !== 'dual' && next !== 'hot') next = 'news';

        // 折叠前记住展开态，供点击窄条时还原
        if (prev !== 'hot' && next === 'hot') {
            state.lastExpandedMode = prev;
            stashScroll = window.scrollY;
        }

        if (prev === next && !opts.force) {
            updateControls();
            return;
        }

        // 桌面端任何模式切换都先冻结面板宽度：300ms 动画只动外框，
        // iframe 不逐帧重排（折叠 / 展开 / 主视图互切都不会丢滚动位置或闪白）。
        // 从折叠态展开时，冻结成「目标宽度」而不是旧的冻结值（窗口缩放后旧值可能已过期）。
        if (isDesktop()) {
            if (next === 'hot') {
                // 折叠：iframe 冻结在当前宽度（收窄会让对方页面重排一整遍，还可能丢掉滚动位置）
                holdPanel();
                releasePanel();
            } else {
                // 展开 / 切主视图：冻结成目标宽度，动画只裁剪外框，结束时 iframe 刚好等于最终宽度
                holdPanel(expandedWidth(next));
                releasePanel();
            }
        }

        state.mode = next;
        root.setAttribute('data-home-mode', next);
        root.style.setProperty('--home-ratio', String(Math.round(state.ratio * 10000) / 10000));

        // 折叠后保留冻结宽度；展开时由上面的 holdPanel 换成目标宽度
        saveState();
        updateControls();
        if (opts.focus) {
            try { opts.focus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
    }

    function restoreDefault(opts) {
        opts = opts || {};
        if (isDesktop()) holdPanel(state.mode === 'hot' ? expandedWidth('news') : undefined);
        state = Object.assign({}, DEFAULT_STATE);
        try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
        root.setAttribute('data-home-mode', 'news');
        root.setAttribute('data-mobile-tab', 'hot');
        root.style.setProperty('--home-ratio', '0.5');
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

    /* ---------- 分隔条拖动 ---------- */
    function applyDragRatio(ratio) {
        state.ratio = Math.max(0.05, Math.min(0.95, ratio));
        root.style.setProperty('--home-ratio', String(Math.round(state.ratio * 10000) / 10000));
        // 拖动中不读布局（updateControls 会强制重排），松手后统一刷新 aria 数值
        if (!drag) updateControls();
    }

    function onPointerDown(e) {
        if (!isDesktop() || state.mode === 'hot') return;
        if (e.button != null && e.button !== 0) return;
        e.preventDefault();
        const m = shellMetrics();
        const w = currentRailWidth();
        drag = {
            pointerId: e.pointerId,
            usable: m.usable,
            left: m.left,
            startX: e.clientX,
            startRatio: m.usable > 0 ? clampNewsWidth(w, m.usable) / m.usable : 0.5,
        };
        // 在新闻联播主视图（72%）上开始拖动：直接进入自定义分屏，从当前宽度接着拖
        if (state.mode !== 'dual') {
            rail.classList.remove('is-settling');
            clearTimeout(settleTimer);
            rail.style.removeProperty('--news-panel-w');
            state.lastExpandedMode = 'dual';
            state.mode = 'dual';
            root.setAttribute('data-home-mode', 'dual');
            applyDragRatio(drag.startRatio);
            saveState();
            updateControls();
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
            // 以拖动起点为基准计算新宽度，夹逼两条最小宽度后换算比例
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
        if (!isDesktop() || state.mode === 'hot') return;
        state.mode = 'dual';
        state.lastExpandedMode = 'dual';
        state.ratio = 0.5;
        root.setAttribute('data-home-mode', 'dual');
        root.style.setProperty('--home-ratio', '0.5');
        holdPanel(expandedWidth('dual'));
        releasePanel();
        saveState();
        updateControls();
    });

    // 键盘可用：左右方向键每次 2%，Shift 为 6%；Home/End 推到极限
    splitter.addEventListener('keydown', (e) => {
        if (!isDesktop() || state.mode === 'hot') return;
        const step = e.shiftKey ? 0.06 : 0.02;
        let r = null;
        if (e.key === 'ArrowLeft') r = state.ratio - step;
        else if (e.key === 'ArrowRight') r = state.ratio + step;
        else if (e.key === 'Home') r = 0.05;
        else if (e.key === 'End') r = 0.95;
        if (r == null) return;
        e.preventDefault();
        // 键盘步进与拖动一视同仁：不冻结 iframe，宽度实时跟手（自动 transition 300ms），
        // 只锁滚动锚定，过渡结束后刷新 aria 数值
        beginScrollHold();
        if (state.mode !== 'dual') {
            state.mode = 'dual';
            state.lastExpandedMode = 'dual';
            root.setAttribute('data-home-mode', 'dual');
        }
        applyDragRatio(r);
        releasePanel();
        saveState();
    });

    /* ---------- 折叠 / 展开 ---------- */
    if (collapseBtn) {
        collapseBtn.addEventListener('click', () => {
            // 折叠到热榜主视图：iframe 留在原地（只被窄条盖住），滚动位置与状态都不丢
            applyMode('hot', { focus: strip });
        });
    }

    if (strip) {
        strip.addEventListener('click', () => {
            // 窄条点击展开：回到折叠前的展开态（新闻主视图或上次的自定义分屏比例）
            const target = state.lastExpandedMode === 'dual' ? 'dual' : 'news';
            applyMode(target, { focus: collapseBtn || newsMainBtn });
        });
    }

    if (newsMainBtn) {
        newsMainBtn.addEventListener('click', () => {
            if (state.mode === 'news') return;
            if (state.mode === 'dual') state.lastExpandedMode = 'news';
            applyMode('news', { focus: newsMainBtn });
        });
    }

    if (hotViewBtn) {
        hotViewBtn.addEventListener('click', () => {
            if (state.mode === 'hot') {
                // 恢复双栏：回到折叠前的展开态（通常是双栏/自定义比例）
                const target = state.lastExpandedMode === 'news' ? 'news' : 'dual';
                applyMode(target);
            } else {
                if (state.mode !== 'hot') state.lastExpandedMode = state.mode;
                applyMode('hot');
            }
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
        root.setAttribute('data-home-mode', state.mode);
        root.setAttribute('data-mobile-tab', state.mobileTab);
        root.style.setProperty('--home-ratio', String(Math.round(state.ratio * 10000) / 10000));

        // 进页即为折叠态：给隐藏 iframe 一个稳定冻结宽度，避免窗口缩放时白重排；
        // 展开过之后这个变量会由 holdPanel 按实测宽度接管
        if (state.mode === 'hot' && isDesktop()) {
            const m = shellMetrics();
            // 直接写冻结宽度 + settling，不走 holdPanel：进页不该「记住」当时的滚动位置
            rail.style.setProperty('--news-panel-w', clampNewsWidth(Math.round(m.usable * 0.72), m.usable) + 'px');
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

    // 折叠态下用户主动滚动过，展开时就不再跳回折叠前的位置
    window.addEventListener('scroll', () => {
        if (state.mode !== 'hot') return;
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
            // 折叠态下窗口缩放：同步隐藏 iframe 的冻结宽度，免得下次展开时先闪一下旧宽度
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (state.mode !== 'hot' || drag || !isDesktop()) return;
                rail.style.setProperty('--news-panel-w', expandedWidth(state.lastExpandedMode) + 'px');
            }, 200);
        });
    });

    init();
})();
