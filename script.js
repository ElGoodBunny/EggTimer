(() => {
    'use strict';

    // ---------- Config ----------

    // Everything about an egg lives here; the menu is built from this list.
    const EGGS = {
        soft:      { name: 'Soft Boiled', label: 'Soft Boiled Egg', seconds: 3 * 60, icon: 'assets/egg-soft.png',      clip: 'assets/egg-soft.webp',    width: 498, height: 280, alt: 'A giant boiled egg gets tapped with chopsticks' },
        hard:      { name: 'Hard Boiled', label: 'Hard Boiled Egg', seconds: 8 * 60, icon: 'assets/egg-hard.png',      clip: 'assets/egg-hard.webp',    width: 470, height: 264, alt: 'Hands peeling a hard boiled egg' },
        fried:     { name: 'Fried',       label: 'Fried Egg',       seconds: 5 * 60, icon: 'assets/egg-fried.png',     clip: 'assets/egg-fried.webp',   width: 498, height: 280, alt: 'Two eggs sizzling in a frying pan' },
        scrambled: { name: 'Scrambled',   label: 'Scrambled Egg',   seconds: 7 * 60, icon: 'assets/egg-scrambled.png', clip: 'assets/egg-scramble.gif', width: 220, height: 120, alt: 'Scrambled eggs sliding out of a pan onto a plate' }
    };

    const SNOOZE_SECONDS = 60;
    const URGENT_MS = 10 * 1000;
    const RING_EVERY_MS = 1200;
    const RING_REPEATS = 10;
    const PROGRESS_CELLS = 16;
    const CONFETTI_PIECES = 36;
    const STORAGE_KEY = 'eggtimer.v1';
    const STALE_MS = 30 * 60 * 1000; // a timer that ended longer ago than this is forgotten
    const MAX_SECONDS = 99 * 60 + 59; // largest value mm:ss can show

    // Test hook: ?seconds=4 makes every egg take 4 seconds.
    const testSeconds = (() => {
        const n = Math.floor(Number(new URLSearchParams(location.search).get('seconds')));
        return n >= 1 ? Math.min(n, MAX_SECONDS) : null;
    })();

    const eggSeconds = (id) => testSeconds ?? EGGS[id].seconds;
    const snoozeSeconds = testSeconds ? Math.min(SNOOZE_SECONDS, testSeconds) : SNOOZE_SECONDS;

    // ---------- Elements ----------

    const $ = (id) => document.getElementById(id);
    const win = $('window');
    const windowTitle = $('window-title');
    const windowBody = $('window-body');
    const windowContent = $('window-content');
    const btnMinimize = $('btn-minimize');
    const timerScreen = $('timer-screen');
    const countdown = $('countdown');
    const digits = countdown.querySelectorAll('b');
    const progress = $('progress');
    const btnPause = $('btn-pause');
    const btnSnooze = $('btn-snooze');
    const confetti = $('confetti');
    const audio = $('ding');

    const SCREENS = {
        start: { el: $('screen-start'), heading: $('start-heading'), title: 'Egg Timer <3' },
        menu:  { el: $('screen-menu'),  heading: $('menu-heading'),  title: 'Egg Timer – Menu' },
        timer: { el: $('screen-timer'), heading: $('timer-heading'), title: 'Egg Timer – Timer' },
        done:  { el: $('screen-done'),  heading: $('done-heading'),  title: 'Egg Timer – Done' }
    };

    const PAGE_TITLE = document.title;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

    // ---------- State ----------

    let screen = 'start';
    let minimized = false;

    // null, or { egg, total, endAt, pausedLeft } with times in ms.
    // endAt is the wall-clock finish time; pausedLeft is a number only while paused.
    let timer = null;

    // null, or { count, nextAt } while the alarm is ringing.
    let ringing = null;

    const isPaused = () => timer !== null && timer.pausedLeft !== null;
    const timeLeft = () => Math.max(0, isPaused() ? timer.pausedLeft : timer.endAt - Date.now());

    // ---------- Persistence ----------

    function saveTimer() {
        try {
            if (timer) localStorage.setItem(STORAGE_KEY, JSON.stringify(timer));
            else localStorage.removeItem(STORAGE_KEY);
        } catch { /* storage blocked or full: the timer still works, it just won't survive a reload */ }
    }

    function loadTimer() {
        try {
            const t = JSON.parse(localStorage.getItem(STORAGE_KEY));
            if (!t || !Object.hasOwn(EGGS, t.egg)) return null;
            if (!Number.isFinite(t.total) || t.total <= 0 || !Number.isFinite(t.endAt)) return null;
            if (t.pausedLeft !== null && !Number.isFinite(t.pausedLeft)) return null;
            if (t.pausedLeft === null && Date.now() - t.endAt > STALE_MS) return null;
            return {
                egg: t.egg,
                total: t.total,
                // If the system clock was set back, never show more than the full time.
                endAt: Math.min(t.endAt, Date.now() + t.total),
                pausedLeft: t.pausedLeft === null ? null : Math.min(t.pausedLeft, t.total)
            };
        } catch {
            return null;
        }
    }

    // ---------- Ticker ----------

    // Browsers slow setInterval in background tabs down to as little as once a minute,
    // which would make the ding late. Timers in a worker keep their pace, so a tiny one
    // nudges tick() as well. tick() only looks at the clock, extra calls are harmless.
    const ticker = {
        interval: 0,
        worker: null,
        workerUrl: '',
        start() {
            if (this.interval) return;
            this.interval = setInterval(tick, 200);
            try {
                this.workerUrl ||= URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 500)'], { type: 'text/javascript' }));
                this.worker = new Worker(this.workerUrl);
                this.worker.onmessage = tick;
                this.worker.onerror = (e) => e.preventDefault();
            } catch { /* no worker: the interval alone does the job */ }
        },
        stop() {
            clearInterval(this.interval);
            this.interval = 0;
            this.worker?.terminate();
            this.worker = null;
        }
    };

    function tick() {
        if (timer && screen === 'timer') {
            if (!isPaused() && timeLeft() <= 0) finish();
            else renderTimer();
        }
        if (ringing && Date.now() >= ringing.nextAt) ringOnce();
    }

    // ---------- Wake lock ----------

    // Keeps the screen on, because a sleeping phone cannot ding on time.
    let wakeLock = null;

    // Wanted while a timer runs and while the alarm rings. Once the alarm has rung out
    // unanswered the screen may sleep again, otherwise a forgotten phone stays lit for hours.
    let rungOut = false;
    const wantsWakeLock = () => timer !== null && !isPaused() && !rungOut;

    // Call after every change of the timer, and when the page becomes visible again:
    // the browser drops the lock by itself when the tab is hidden.
    async function updateWakeLock() {
        try {
            if (!wantsWakeLock()) {
                const old = wakeLock;
                wakeLock = null;
                await old?.release();
                return;
            }
            if (document.hidden || (wakeLock && !wakeLock.released)) return;
            const lock = await navigator.wakeLock?.request('screen');
            // The timer may have been paused or cancelled while the request was pending.
            if (wantsWakeLock() && (!wakeLock || wakeLock.released)) wakeLock = lock;
            else await lock?.release();
        } catch { /* not allowed here: the screen may turn off, the timer still works */ }
    }

    // ---------- Sound ----------

    let audioUnlocked = false;

    function playDing() {
        try {
            audio.muted = false;
            audio.currentTime = 0;
            audio.play()?.catch(() => { /* autoplay blocked: the done screen is still there */ });
        } catch { /* no audio support */ }
    }

    // Safari only lets an element play later if play() was called on it once inside a
    // click, so do that silently on the first click anywhere.
    function unlockAudio() {
        if (audioUnlocked) return;
        if (ringing) {
            audioUnlocked = true;
            playDing();
            return;
        }
        try {
            audio.muted = true;
            audio.play()?.then(() => {
                audioUnlocked = true;
                if (!ringing) {
                    audio.pause();
                    audio.currentTime = 0;
                }
                audio.muted = false;
            }).catch(() => { audio.muted = false; });
        } catch {
            audio.muted = false;
        }
    }

    function vibrate(pattern) {
        // Chrome logs an error when this is called before the user touched the page.
        if (navigator.vibrate && navigator.userActivation?.hasBeenActive) navigator.vibrate(pattern);
    }

    function ringOnce() {
        ringing.count += 1;
        ringing.nextAt = Date.now() + RING_EVERY_MS;
        playDing();
        vibrate([200, 100, 200]);
        if (ringing.count >= RING_REPEATS) {
            ringing = null;
            ticker.stop();
            rungOut = true;
            updateWakeLock();
        }
    }

    function startRinging() {
        ringing = { count: 0, nextAt: 0 };
        ticker.start();
        ringOnce();
    }

    function stopRinging() {
        if (screen !== 'done') return;
        ringing = null;
        audio.pause();
        vibrate(0);
    }

    // ---------- Rendering ----------

    const pad = (n) => String(n).padStart(2, '0');

    function formatDuration(seconds) {
        if (seconds < 60) return `${seconds} sec`;
        if (seconds % 60 === 0) return `${seconds / 60} min`;
        return `${Math.floor(seconds / 60)}:${pad(seconds % 60)} min`;
    }

    function spokenTime(seconds) {
        const m = Math.floor(seconds / 60);
        const s = seconds % 60;
        const parts = [];
        if (m) parts.push(`${m} minute${m === 1 ? '' : 's'}`);
        if (s || !m) parts.push(`${s} second${s === 1 ? '' : 's'}`);
        return `${parts.join(' ')} left`;
    }

    function buildMenu() {
        const cards = Object.entries(EGGS).map(([id, egg], i) => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'egg-card';
            card.style.setProperty('--i', i);

            const icon = document.createElement('img');
            icon.className = 'egg-icon';
            icon.src = egg.icon;
            icon.alt = '';
            icon.width = icon.height = 56;

            const name = document.createElement('span');
            name.className = 'egg-name';
            name.textContent = egg.name;

            const time = document.createElement('span');
            time.className = 'egg-time';
            time.textContent = formatDuration(eggSeconds(id));

            card.append(icon, name, ' ', time);
            card.addEventListener('pointerenter', () => preload(egg.clip));
            card.addEventListener('focus', () => preload(egg.clip));
            card.addEventListener('click', () => startTimer(id, eggSeconds(id)));
            return card;
        });
        $('egg-menu').replaceChildren(...cards);
    }

    // Keep a reference so the browser holds on to the decoded clip.
    const preloaded = {};
    function preload(src) {
        if (preloaded[src]) return;
        preloaded[src] = new Image();
        preloaded[src].src = src;
    }

    function buildProgress() {
        $('progress-track').replaceChildren(
            ...Array.from({ length: PROGRESS_CELLS }, () => document.createElement('i'))
        );
    }

    // Static parts of the timer screen: name and clip.
    function renderEgg() {
        const egg = EGGS[timer.egg];
        SCREENS.timer.heading.textContent = egg.label;

        const clip = new Image(egg.width, egg.height);
        clip.alt = egg.alt;
        clip.addEventListener('load', () => timerScreen.classList.remove('is-loading'), { once: true });
        timerScreen.classList.add('is-loading');
        timerScreen.style.setProperty('--ratio', `${egg.width} / ${egg.height}`);
        clip.src = egg.clip;
        timerScreen.replaceChildren(clip);
    }

    function renderTimer() {
        const left = timeLeft();
        const paused = isPaused();
        const seconds = Math.ceil(left / 1000);
        const text = `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;

        text.replace(':', '').split('').forEach((d, i) => {
            if (digits[i].textContent !== d) digits[i].textContent = d;
        });
        const spoken = spokenTime(seconds);
        if (countdown.getAttribute('aria-label') !== spoken) countdown.setAttribute('aria-label', spoken);

        const done = 1 - left / timer.total;
        const filled = Math.floor(done * PROGRESS_CELLS);
        progress.style.setProperty('--done', done.toFixed(4));
        $('progress-track').childNodes.forEach((cell, i) => {
            cell.className = i < filled ? 'on' : i === filled ? 'now' : '';
        });

        SCREENS.timer.el.classList.toggle('is-paused', paused);
        SCREENS.timer.el.classList.toggle('is-urgent', !paused && left <= URGENT_MS);
        btnPause.textContent = paused ? 'Resume' : 'Pause';
        $('timer-desc').textContent = paused ? 'Taking a break…' : 'Your egg is ready in…';

        document.title = `${paused ? 'Paused ' : ''}${text} · Egg Timer`;
        windowTitle.textContent = minimized ? `${text} – ${EGGS[timer.egg].name}` : SCREENS.timer.title;
    }

    function throwConfetti() {
        const colors = ['#f07e5f', '#fffdf0', '#67452d', '#f9b233', '#6cc5c0'];
        confetti.replaceChildren(...Array.from({ length: CONFETTI_PIECES }, (_, i) => {
            const piece = document.createElement('i');
            piece.style.setProperty('--x', `${((i + Math.random()) / CONFETTI_PIECES) * 100}%`);
            piece.style.setProperty('--color', colors[i % colors.length]);
            piece.style.setProperty('--time', `${2.2 + Math.random() * 2}s`);
            piece.style.setProperty('--delay', `${Math.random() * 2}s`);
            piece.style.setProperty('--size', Math.random() < 0.4 ? '9px' : '6px');
            return piece;
        }));
    }

    // ---------- Screens and window ----------

    function show(name) {
        const from = windowContent.offsetHeight;
        screen = name;
        for (const [key, s] of Object.entries(SCREENS)) s.el.hidden = key !== name;
        windowTitle.textContent = SCREENS[name].title;
        if (name === 'timer') renderTimer();
        else document.title = name === 'done' ? 'Your egg is done! · Egg Timer' : PAGE_TITLE;

        const to = windowContent.offsetHeight;
        if (from !== to && !minimized && !reducedMotion.matches) {
            windowContent.animate({ height: [`${from}px`, `${to}px`] }, { duration: 240, easing: 'steps(8)' });
        }
        if (!minimized) SCREENS[name].heading.focus({ preventScroll: true });
    }

    function setMinimized(value) {
        minimized = value;
        win.classList.toggle('is-minimized', value);
        windowBody.inert = value;
        btnMinimize.setAttribute('aria-expanded', String(!value));
        btnMinimize.setAttribute('aria-label', value ? 'Restore window' : 'Minimize window');
        if (screen === 'timer') renderTimer();
    }

    // ---------- Timer actions ----------

    function startTimer(egg, seconds) {
        timer = { egg, total: seconds * 1000, endAt: Date.now() + seconds * 1000, pausedLeft: null };
        rungOut = false;
        saveTimer();
        renderEgg();
        ticker.start();
        updateWakeLock();
        show('timer');
    }

    function togglePause() {
        const left = timeLeft();
        if (left <= 0) return finish();
        if (isPaused()) {
            timer.endAt = Date.now() + left;
            timer.pausedLeft = null;
            ticker.start();
        } else {
            timer.pausedLeft = left;
            ticker.stop();
        }
        saveTimer();
        updateWakeLock();
        renderTimer();
    }

    // The finished timer stays saved until the alarm is dismissed,
    // so a reload on the done screen does not swallow it.
    function finish() {
        if (minimized) setMinimized(false);
        throwConfetti();
        show('done');
        startRinging();
    }

    function snooze() {
        const { egg } = timer;
        stopRinging();
        startTimer(egg, snoozeSeconds);
    }

    function leaveTimer(nextScreen) {
        stopRinging();
        ticker.stop();
        timer = null;
        saveTimer();
        updateWakeLock();
        confetti.replaceChildren();
        show(nextScreen);
    }

    function closeWindow() {
        if (minimized) setMinimized(false);
        if (screen !== 'start') leaveTimer('start');
        else if (!reducedMotion.matches) {
            // Nothing left to close: the window just shakes its head.
            win.animate({ translate: ['0', '-6px', '6px', '-6px', '6px', '0'] }, { duration: 300, easing: 'steps(10)' });
        }
    }

    // ---------- Wiring ----------

    $('btn-start').addEventListener('click', () => show('menu'));
    btnPause.addEventListener('click', togglePause);
    $('btn-cancel').addEventListener('click', () => leaveTimer('menu'));
    btnSnooze.addEventListener('click', snooze);
    $('btn-done-close').addEventListener('click', () => leaveTimer('start'));
    btnMinimize.addEventListener('click', () => setMinimized(!minimized));
    $('btn-close').addEventListener('click', closeWindow);

    document.addEventListener('click', unlockAudio, true);
    document.addEventListener('visibilitychange', () => {
        tick();
        updateWakeLock();
    });
    window.addEventListener('pageshow', tick);

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.repeat) return;
        if (minimized) setMinimized(false);
        else if (screen === 'timer') leaveTimer('menu');
        else if (screen !== 'start') leaveTimer('start');
    });

    // ---------- Start ----------

    buildMenu();
    buildProgress();
    btnSnooze.textContent = `Snooze +${formatDuration(snoozeSeconds)}`;

    timer = loadTimer();
    if (timer) {
        renderEgg();
        updateWakeLock();
        if (!isPaused() && timeLeft() <= 0) finish();
        else {
            if (!isPaused()) ticker.start();
            show('timer');
        }
    } else saveTimer(); // clears a stale or broken entry
})();
