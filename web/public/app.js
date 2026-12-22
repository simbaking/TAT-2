// API base URL
const API_URL = '';

/**
 * Write to element.innerHTML while preserving the window scroll position.
 * - Skips the write entirely when content hasn't changed (no-op on same data).
 * - When content does change, saves scrollX/scrollY before the DOM rebuild
 *   and restores them synchronously after. Because JS is single-threaded the
 *   browser cannot repaint in between, so the scroll lock is invisible to the
 *   user even when game state updates mid-poll.
 */
function setHTML(el, html) {
    if (!el || el._lastHtml === html) return; // nothing changed – skip
    const sx = window.scrollX;
    const sy = window.scrollY;
    el.innerHTML = html;
    el._lastHtml = html;
    window.scrollTo(sx, sy); // restore before browser gets a chance to repaint
}

// DOM elements
const registerForm = document.getElementById('register-form');
const defaultRegisterBtn = document.getElementById('default-register-btn');
const startForm = document.getElementById('start-form');
const gameForm = document.getElementById('game-form');
const createOfferForm = document.getElementById('create-offer-form');
const playerNameInput = document.getElementById('player-name');
const isComputerCheckbox = document.getElementById('is-computer');
const computerLevelSelect = document.getElementById('computer-level');

// Active games duration updater
setInterval(() => {
    document.querySelectorAll('.active-game-duration').forEach(el => {
        let duration = parseInt(el.getAttribute('data-duration') || '0', 10);
        // We increment it visually, actual sync happens when server updates the data attribute
        const totalSeconds = duration;
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        el.textContent = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
        el.setAttribute('data-duration', duration + 1);
    });
}, 1000);

const durationHoursInput = document.getElementById('duration-hours');
const durationMinutesInput = document.getElementById('duration-minutes');
const gamePlayer1Select = document.getElementById('game-player1');
const gamePlayer2Select = document.getElementById('game-player2');
// const offerPlayerSelect = document.getElementById('offer-player'); // Removed
const offerTargetsSelect = document.getElementById('offer-targets');
const leaderboard = document.getElementById('leaderboard');
const openOffersDiv = document.getElementById('open-offers');
const statusBadge = document.getElementById('tournament-status');
const timerDisplay = document.getElementById('timer');
const resetBtn = document.getElementById('reset-btn');
const messageDiv = document.getElementById('message');

let statusInterval = null;
let currentPlayers = [];
let latestStatusData = { isRunning: false, remainingTime: 0, startTime: null, durationLimit: 0, players: [], offers: [], config: { mode: 'survival' } };
let latestActiveGamesCount = 0;
let wasTournamentRunning = false; // Track tournament state for end detection
let celebrationShown = false; // Prevent multiple celebrations
let openedGames = new Set(JSON.parse(sessionStorage.getItem('openedGames') || '[]')); // Track games already auto-opened for this player

// Local Storage Keys
const STORAGE_KEY = 'chess_tournament_player_name';
const BROWSER_ID_KEY = 'chess_browser_id';
const TOURNAMENT_SETUP_KEY = 'tat2_saved_tournament_setup';
const VARIANT_LABELS = {
    standard: 'Standard',
    freestyle: 'Chess 960',
    kungfu: 'Kung Fu',
    crazyhouse: 'Crazyhouse',
    kingofthehill: 'King of the Hill',
    atomic: 'Atomic',
    secret: 'Secret Chess',
    fogofwar: 'Fog of War',
    '4player': '4-Player Cross',
    '3player_hex': '3-Player Hex',
    '2player_hex': '2-Player Hex',
    '6x6': '6×6 Board',
    '6x6_same_bishop': '6×6 Same Bishops',
    '4x4': '4×4 Board',
    '4x4_pawn_center': '4×4 Pawn Center'
};
const VARIANT_QUICK_INFO = {
    standard: { label: '♔ Standard Chess', summary: 'Classic 8×8 turn-based chess with standard setup and clocks.' },
    freestyle: { label: '♟️ Freestyle (Chess 960)', summary: 'Randomized mirrored back-rank setup (ID 0–959 or random). Castle King onto Rook or c/g.' },
    kungfu: { label: '⚡ Kung Fu Chess', summary: 'Real-time play with no turns or clocks. Moved pieces enter a cooldown (default 10s). Capture the King to win.' },
    crazyhouse: { label: '🏠 Crazyhouse', summary: 'Captured pieces enter your Drop Reserve to place on empty squares on your turn.' },
    kingofthehill: { label: '⛰️ King of the Hill', summary: 'Win by checkmate or moving your King onto d4, d5, e4, or e5.' },
    atomic: { label: '💥 Atomic Chess', summary: 'Captures trigger a 3×3 blast destroying adjacent non-pawns. Kings cannot capture.' },
    secret: { label: '🕵️ Secret Chess', summary: 'Hidden pawn roles (1+ required). Secret Queens/Kings reveal on non-pawn moves; extra Kings freeze when mated; Queen Elizabeths promote to extra Kings.' },
    fogofwar: { label: '🌫️ Fog of War', summary: 'Limited vision — you only see squares your pieces occupy or can legally move to.' },
    '4player': { label: '👥 4-Player (Cross)', summary: '14×14 cross-shaped free-for-all chess for 4 players (Red, Blue, Yellow, Green).' },
    '3player_hex': { label: '⬡ 3-Player Hex', summary: 'Three-way hexagonal chess lobby (3/3 players required).' },
    '2player_hex': { label: '⬡ 2-Player Hex', summary: 'Head-to-head hexagonal chess on a 91-cell hex board.' },
    '6x6': { label: '⬛ 6×6 Board', summary: 'Compact 6×6 board with optional same-color bishops.' },
    '6x6_same_bishop': { label: '⬛ 6×6 (Same Bishops)', summary: '6×6 setup where White and Black bishops share the same square color.' },
    '4x4': { label: '⬛ 4×4 Board', summary: 'Ultra-fast 4×4 board with optional pawn center.' },
    '4x4_pawn_center': { label: '⬛ 4×4 (Pawn Center)', summary: '4×4 micro-board starting with 4 pawns on b2, c2, b3, c3.' }
};
let myPlayerName = localStorage.getItem(STORAGE_KEY);
let lastSyncedServerConfigKey = null;
let userEditedTournamentConfig = false;
let restoreBannerDismissed = false;

function loadSavedTournamentSetup() {
    try {
        const raw = localStorage.getItem(TOURNAMENT_SETUP_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
        return null;
    }
}

function saveTournamentSetup(partial) {
    try {
        const existing = loadSavedTournamentSetup() || {};
        const merged = Object.assign({}, existing, partial, { savedAt: Date.now() });
        localStorage.setItem(TOURNAMENT_SETUP_KEY, JSON.stringify(merged));
    } catch (e) {
        console.warn('Could not save tournament setup:', e);
    }
}

function collectTournamentFormConfig() {
    const modeEl = document.getElementById('tournament-mode');
    const mode = modeEl ? (modeEl.value || 'survival') : 'survival';
    const hours = durationHoursInput ? (parseInt(durationHoursInput.value, 10) || 0) : 0;
    const minutes = durationMinutesInput ? (parseInt(durationMinutesInput.value, 10) || 0) : 0;
    const allowVariantsEl = document.getElementById('allow-variants');
    const allowVariants = allowVariantsEl ? allowVariantsEl.checked : true;
    const allowedVariants = ['standard'];
    if (allowVariants) {
        document.querySelectorAll('input[name="start-geometry"]:checked').forEach(cb => allowedVariants.push(cb.value));
        document.querySelectorAll('input[name="start-variants"]:checked').forEach(cb => allowedVariants.push(cb.value));
    }
    return { mode, hours, minutes, allowVariants, allowedVariants };
}

function applyTournamentFormConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    const modeEl = document.getElementById('tournament-mode');
    if (modeEl && (cfg.mode === 'legacy' || cfg.mode === 'survival')) {
        modeEl.value = cfg.mode;
    }
    if (durationHoursInput && cfg.hours !== undefined && cfg.hours !== null && Number.isFinite(Number(cfg.hours))) {
        durationHoursInput.value = String(Math.max(0, Math.min(24, Math.floor(Number(cfg.hours)))));
    }
    if (durationMinutesInput && cfg.minutes !== undefined && cfg.minutes !== null && Number.isFinite(Number(cfg.minutes))) {
        durationMinutesInput.value = String(Math.max(0, Math.min(59, Math.floor(Number(cfg.minutes)))));
    }
    const allowVariantsEl = document.getElementById('allow-variants');
    const variantPanelEl = document.getElementById('variant-selection');
    if (cfg.allowVariants !== undefined && allowVariantsEl) {
        allowVariantsEl.checked = Boolean(cfg.allowVariants);
        if (variantPanelEl) {
            variantPanelEl.classList.toggle('hidden-panel', !allowVariantsEl.checked);
        }
    }
    if (Array.isArray(cfg.allowedVariants)) {
        document.querySelectorAll('input[name="start-geometry"], input[name="start-variants"]').forEach(cb => {
            cb.checked = cfg.allowedVariants.includes(cb.value);
        });
    }
}

function updateOfferVariantDesc() {
    const descEl = document.getElementById('offer-variant-desc');
    if (!descEl) return;
    const geometry = document.querySelector('input[name="geometry"]:checked')?.value || 'standard';
    const checkedVariants = Array.from(document.querySelectorAll('input[name="variants"]:checked')).map(cb => cb.value);
    const activeKeys = [];
    if (geometry !== 'standard') {
        activeKeys.push(geometry);
        if (geometry === '6x6' && document.getElementById('offer-6x6-same-bishop')?.checked) {
            activeKeys.push('6x6_same_bishop');
        }
        if (geometry === '4x4' && document.getElementById('offer-4x4-pawn-center')?.checked) {
            activeKeys.push('4x4_pawn_center');
        }
    }
    checkedVariants.forEach(v => {
        if (!activeKeys.includes(v)) activeKeys.push(v);
    });
    if (activeKeys.length === 0) activeKeys.push('standard');
    const primaryKey = Object.prototype.hasOwnProperty.call(VARIANT_QUICK_INFO, activeKeys[0]) ? activeKeys[0] : 'standard';
    const parts = activeKeys.map(k => {
        const info = VARIANT_QUICK_INFO[k] || VARIANT_QUICK_INFO.standard;
        return `<strong>${info.label}:</strong> ${info.summary}`;
    });
    descEl.innerHTML = `<span class="offer-variant-desc-text">${parts.join(' • ')}</span> <button type="button" class="variant-guide-link" onclick="scrollToGeneralInfo('${primaryKey}')">Full rules ↓</button>`;
}

function restoreSavedFormSetup() {
    const saved = loadSavedTournamentSetup();
    if (saved) {
        applyTournamentFormConfig(saved);

        if (saved.offerTimeControl && offerTimeControl) {
            const hasOption = Array.from(offerTimeControl.options).some(opt => opt.value === String(saved.offerTimeControl));
            if (hasOption) offerTimeControl.value = String(saved.offerTimeControl);
        }
        if (saved.offerIncrement !== undefined && saved.offerIncrement !== null && offerIncrement) {
            offerIncrement.value = String(saved.offerIncrement);
        }
        if (saved.offerGeometry) {
            const radio = document.querySelector(`input[name="geometry"][value="${CSS.escape(String(saved.offerGeometry))}"]`);
            if (radio) radio.checked = true;
        }
        if (Array.isArray(saved.offerVariants)) {
            offerVariantCheckboxes.forEach(cb => {
                cb.checked = saved.offerVariants.includes(cb.value);
            });
        }
        if (saved.offerStartPos !== undefined && offerStartPosInput) {
            offerStartPosInput.value = String(saved.offerStartPos);
        }
        if (saved.offerCooldown !== undefined && offerCooldownInput) {
            offerCooldownInput.value = String(saved.offerCooldown);
        }
        const sameBishopEl = document.getElementById('offer-6x6-same-bishop');
        if (sameBishopEl && saved.offer6x6SameBishop !== undefined) sameBishopEl.checked = Boolean(saved.offer6x6SameBishop);
        const pawnCenterEl = document.getElementById('offer-4x4-pawn-center');
        if (pawnCenterEl && saved.offer4x4PawnCenter !== undefined) pawnCenterEl.checked = Boolean(saved.offer4x4PawnCenter);
        if (saved.offerSecretOptions) {
            const qEl = document.getElementById('offer-secret-queens');
            const kEl = document.getElementById('offer-secret-kings');
            const eEl = document.getElementById('offer-secret-elizabeths');
            if (qEl && saved.offerSecretOptions.queens !== undefined) qEl.value = String(saved.offerSecretOptions.queens);
            if (kEl && saved.offerSecretOptions.kings !== undefined) kEl.value = String(saved.offerSecretOptions.kings);
            if (eEl && saved.offerSecretOptions.elizabeths !== undefined) eEl.value = String(saved.offerSecretOptions.elizabeths);
        }

        const isLoggedIn = Boolean(typeof authToken !== 'undefined' && authToken && typeof authUsername !== 'undefined' && authUsername);
        if (!isLoggedIn && playerNameInput && !isComputerCheckbox.checked && !playerNameInput.value) {
            const draftName = (saved.playerNameDraft || saved.lastHumanPlayer || '').trim();
            if (draftName) playerNameInput.value = draftName;
        }
    }
    if (typeof handleVariantUIChange === 'function') handleVariantUIChange();
}

function formatDurationSummary(hours, minutes) {
    const h = parseInt(hours, 10) || 0;
    const m = parseInt(minutes, 10) || 0;
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    if (m > 0) return `${m}m`;
    return '0m';
}

function getSavedCandidatePlayers(data) {
    const saved = loadSavedTournamentSetup();
    const candidates = [];
    const seen = new Set();

    const addCandidate = (entry) => {
        if (!entry || !entry.name) return;
        const name = String(entry.name).trim();
        if (!name) return;
        const key = name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({
            name,
            isComputer: Boolean(entry.isComputer),
            level: entry.isComputer ? entry.level : null
        });
    };

    if (data && Array.isArray(data.lastRoster)) {
        data.lastRoster.forEach(addCandidate);
    }

    if (saved) {
        const isLoggedIn = Boolean(typeof authToken !== 'undefined' && authToken && typeof authUsername !== 'undefined' && authUsername);
        const humanName = (isLoggedIn ? authUsername : (saved.lastHumanPlayer || '')).trim();
        if (humanName) {
            addCandidate({ name: humanName, isComputer: false, level: null });
        }
        if (Array.isArray(saved.lastComputerPlayers)) {
            saved.lastComputerPlayers.forEach(bot => {
                if (bot && bot.name) {
                    addCandidate({ name: bot.name, isComputer: true, level: bot.level });
                }
            });
        }
    }

    return candidates;
}

function updateFinishedTournamentBanner(data) {
    const banner = document.getElementById('finished-tournament-banner');
    const summaryEl = document.getElementById('finished-tournament-summary');
    if (!banner || !summaryEl) return;

    const isFinished = Boolean(
        data &&
        !data.isRunning &&
        data.startTime &&
        data.durationLimit > 0 &&
        Array.isArray(data.players) &&
        data.players.length >= 2
    );

    if (!isFinished) {
        banner.style.display = 'none';
        return;
    }

    summaryEl.textContent = `All ${data.players.length} players are still registered — start a rematch or add time without recreating anyone.`;
    banner.style.display = 'flex';
}

function updateExtendControls(data) {
    const controls = document.getElementById('extend-time-controls');
    if (!controls) return;

    const hasEnoughPlayers = Boolean(data && Array.isArray(data.players) && data.players.length >= 2);
    const isRunningOrFinished = Boolean(data && (data.isRunning || (data.startTime && data.durationLimit > 0)));
    controls.style.display = (hasEnoughPlayers && isRunningOrFinished) ? 'flex' : 'none';
}

function updateRestoreSetupBanner(data) {
    const banner = document.getElementById('restore-setup-banner');
    const summaryEl = document.getElementById('restore-setup-summary');
    if (!banner || !summaryEl) return;

    const players = (data && Array.isArray(data.players)) ? data.players : [];
    const isFinishedWithPlayers = Boolean(data && !data.isRunning && data.startTime && data.durationLimit > 0 && players.length >= 2);
    if ((data && data.isRunning) || isFinishedWithPlayers || restoreBannerDismissed) {
        banner.style.display = 'none';
        return;
    }

    const candidates = getSavedCandidatePlayers(data);
    if (candidates.length === 0) {
        banner.style.display = 'none';
        return;
    }

    const existingNames = new Set(players.map(p => (p.name || '').toLowerCase()));
    const missing = candidates.filter(c => !existingNames.has(c.name.toLowerCase()));
    if (missing.length === 0) {
        banner.style.display = 'none';
        return;
    }

    const saved = loadSavedTournamentSetup();
    const parts = [];
    const previewNames = missing.slice(0, 4).map(m => m.name).join(', ');
    const moreText = missing.length > 4 ? ` +${missing.length - 4} more` : '';
    parts.push(`Restores ${missing.length} player${missing.length === 1 ? '' : 's'}: ${previewNames}${moreText}`);

    const cfg = (data && data.lastConfig) ? data.lastConfig : null;
    const modeLabel = (cfg && cfg.mode) || (saved && saved.mode) || 'survival';
    parts.push(`Mode: ${modeLabel === 'legacy' ? 'Legacy' : 'Survival'}`);
    if (cfg && cfg.durationLimit > 0) {
        const totalMinutes = Math.max(1, Math.round(cfg.durationLimit / 60000));
        parts.push(`Duration: ${formatDurationSummary(Math.floor(totalMinutes / 60), totalMinutes % 60)}`);
    } else if (saved && (saved.hours !== undefined || saved.minutes !== undefined)) {
        parts.push(`Duration: ${formatDurationSummary(saved.hours, saved.minutes)}`);
    }

    summaryEl.textContent = parts.join(' • ');
    banner.style.display = 'flex';
}

async function restorePreviousTournamentSetup() {
    const btn = document.getElementById('restore-setup-btn');
    const saved = loadSavedTournamentSetup();
    const serverHasRoster = Boolean(latestStatusData && Array.isArray(latestStatusData.lastRoster) && latestStatusData.lastRoster.length > 0);
    if (!saved && !serverHasRoster) return;

    const originalText = btn ? btn.textContent : 'Restore Previous Setup';
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Restoring...';
    }

    try {
        if (saved) applyTournamentFormConfig(saved);

        let restoredCount = 0;
        let lastError = null;
        const isLoggedIn = Boolean(typeof authToken !== 'undefined' && authToken && typeof authUsername !== 'undefined' && authUsername);

        if (serverHasRoster) {
            const res = await fetch(`${API_URL}/api/restore-roster`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            });
            const data = await res.json();
            if (res.ok) {
                restoredCount += Number(data.restoredCount) || 0;
                if (data.config && data.config.durationLimit > 0) {
                    const totalMinutes = Math.max(1, Math.round(data.config.durationLimit / 60000));
                    const restoredCfg = {
                        mode: data.config.mode || 'survival',
                        hours: Math.floor(totalMinutes / 60),
                        minutes: totalMinutes % 60,
                        allowVariants: Boolean(data.config.allowVariants),
                        allowedVariants: Array.isArray(data.config.allowedVariants) ? data.config.allowedVariants : ['standard']
                    };
                    applyTournamentFormConfig(restoredCfg);
                    saveTournamentSetup(restoredCfg);
                }
            } else {
                lastError = data.error || 'Could not restore server roster';
            }
        }

        let livePlayers = [];
        try {
            const statusRes = await fetch(`${API_URL}/api/status`);
            if (statusRes.ok) {
                const statusData = await statusRes.json();
                livePlayers = Array.isArray(statusData.players) ? statusData.players : [];
            }
        } catch (err) {
            livePlayers = currentPlayers || [];
        }
        const liveNames = new Set(livePlayers.map(p => (p.name || '').toLowerCase()));

        if (saved) {
            const humanToRestore = isLoggedIn ? authUsername : (saved.lastHumanPlayer || '').trim();
            if (humanToRestore && !liveNames.has(humanToRestore.toLowerCase())) {
                const headers = { 'Content-Type': 'application/json' };
                if (isLoggedIn) headers['Authorization'] = `Bearer ${authToken}`;
                const res = await fetch(`${API_URL}/api/register`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ name: humanToRestore, isComputer: false, level: null, browserId: myBrowserId })
                });
                const data = await res.json();
                if (res.ok) {
                    const finalName = data.name || humanToRestore;
                    localStorage.setItem(STORAGE_KEY, finalName);
                    myPlayerName = finalName;
                    liveNames.add(finalName.toLowerCase());
                    restoredCount++;
                } else if (data.existingPlayer) {
                    localStorage.setItem(STORAGE_KEY, data.existingPlayer);
                    myPlayerName = data.existingPlayer;
                    liveNames.add(data.existingPlayer.toLowerCase());
                } else if (!lastError) {
                    lastError = data.error || 'Could not restore player';
                }
            }

            const bots = Array.isArray(saved.lastComputerPlayers) ? saved.lastComputerPlayers : [];
            for (const bot of bots) {
                if (!bot || !bot.name || liveNames.has(bot.name.toLowerCase())) continue;
                const res = await fetch(`${API_URL}/api/register`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: bot.name, isComputer: true, level: bot.level, browserId: null })
                });
                const data = await res.json();
                if (res.ok || (res.status === 400 && data.alreadyRegistered)) {
                    liveNames.add(bot.name.toLowerCase());
                    if (res.ok) restoredCount++;
                } else if (!lastError) {
                    lastError = data.error || `Could not restore ${bot.name}`;
                }
            }
        }

        const expectedHuman = (isLoggedIn ? authUsername : (saved && saved.lastHumanPlayer ? saved.lastHumanPlayer : '')).trim();
        if (expectedHuman && liveNames.has(expectedHuman.toLowerCase())) {
            const matched = livePlayers.find(p => p.name && p.name.toLowerCase() === expectedHuman.toLowerCase());
            const finalName = matched ? matched.name : expectedHuman;
            localStorage.setItem(STORAGE_KEY, finalName);
            myPlayerName = finalName;
        }

        restoreBannerDismissed = true;
        await updateStatus();
        if (restoredCount > 0) {
            showMessage(`Restored ${restoredCount} player${restoredCount === 1 ? '' : 's'}! Click "Start Tournament" when ready.`, 'success');
        } else if (lastError) {
            showMessage(escapeHtml(lastError), 'error');
        } else {
            showMessage('All saved players are already registered.', 'success');
        }
    } catch (error) {
        console.error('Error restoring tournament setup:', error);
        showMessage('Error restoring previous setup', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }
}

async function rematchSamePlayers() {
    const cfg = collectTournamentFormConfig();
    let durationMinutes = (cfg.hours * 60) + cfg.minutes;
    let allowVariants = cfg.allowVariants;
    let allowedVariants = cfg.allowedVariants;
    let mode = cfg.mode || 'survival';

    if (durationMinutes <= 0) {
        const serverCfg = latestStatusData && latestStatusData.config;
        if (serverCfg && serverCfg.durationLimit > 0) {
            durationMinutes = Math.max(1, Math.round(serverCfg.durationLimit / 60000));
            allowVariants = Boolean(serverCfg.allowVariants);
            allowedVariants = Array.isArray(serverCfg.allowedVariants) ? serverCfg.allowedVariants : allowedVariants;
            mode = serverCfg.mode || mode;
        } else {
            durationMinutes = 30;
        }
    }

    try {
        const response = await fetch(`${API_URL}/api/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ durationMinutes, mode, allowVariants, allowedVariants })
        });
        const data = await response.json();
        if (response.ok) {
            celebrationShown = false;
            userEditedTournamentConfig = false;
            openedGames.clear();
            sessionStorage.setItem('openedGames', '[]');
            closeCelebration();
            showMessage(`Rematch started (${durationMinutes}m, ${mode}) with the same players!`, 'success');
            await updateStatus();
        } else {
            showMessage(escapeHtml(data.error || 'Could not start rematch'), 'error');
        }
    } catch (error) {
        console.error('Error starting rematch:', error);
        showMessage('Error starting rematch', 'error');
    }
}

async function extendTournamentTime(addMinutes) {
    const mins = Number(addMinutes);
    if (!Number.isFinite(mins) || mins <= 0) return;

    try {
        const response = await fetch(`${API_URL}/api/extend`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addMinutes: mins })
        });
        const data = await response.json();
        if (response.ok) {
            celebrationShown = false;
            closeCelebration();
            showMessage(escapeHtml(data.message || `Added +${mins}m`), 'success');
            await updateStatus();
        } else {
            showMessage(escapeHtml(data.error || 'Could not extend tournament time'), 'error');
        }
    } catch (error) {
        console.error('Error extending tournament time:', error);
        showMessage('Error extending tournament time', 'error');
    }
}

// Generate or retrieve persistent browser ID
function getBrowserId() {
    let browserId = localStorage.getItem(BROWSER_ID_KEY);
    if (!browserId) {
        // Generate a UUID
        browserId = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            const r = Math.random() * 16 | 0;
            const v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
        localStorage.setItem(BROWSER_ID_KEY, browserId);
    }
    return browserId;
}
const myBrowserId = getBrowserId();

// Enable/disable computer level selector
isComputerCheckbox.addEventListener('change', () => {
    computerLevelSelect.disabled = !isComputerCheckbox.checked;
    if (typeof updateAuthUI === 'function') {
        updateAuthUI();
    }
    if (typeof tutorialActive !== 'undefined' && tutorialActive) {
        syncGuidedTutorialState();
    }
});

// Calculate Elo (mirrors ComputerPlayer.js)
function getElo(level) {
    if (level === -1) return 200;  // Random moves
    if (level === -0.5) return 300;
    if (level === 0) return 400;   // Simple minimax
    if (level === 0.5) return 600;
    return 800 + (Math.max(1, Math.min(25, level)) - 1) * 120;
}

// Populate computer levels
function populateComputerLevels() {
    computerLevelSelect.innerHTML = '';

    // Add Level -1 (Random)
    const randomOption = document.createElement('option');
    randomOption.value = -1;
    randomOption.textContent = 'Level -1 (200) - Random';
    computerLevelSelect.appendChild(randomOption);

    const minusHalfOption = document.createElement('option');
    minusHalfOption.value = -0.5;
    minusHalfOption.textContent = 'Level -0.5 (300) - Two Move';
    computerLevelSelect.appendChild(minusHalfOption);

    const zeroOption = document.createElement('option');
    zeroOption.value = 0;
    zeroOption.textContent = 'Level 0 (400) - Pseudo Random';
    computerLevelSelect.appendChild(zeroOption);

    const halfOption = document.createElement('option');
    halfOption.value = 0.5;
    halfOption.textContent = 'Level 0.5 (600) - Two Move Stockfish';
    computerLevelSelect.appendChild(halfOption);

    // Add Levels 1-25
    for (let i = 1; i <= 25; i++) {
        const elo = getElo(i);
        const option = document.createElement('option');
        option.value = i;

        let label = `Level ${i} (${Math.round(elo)}) - Stockfish`;

        option.textContent = label;
        if (i === 10) option.selected = true;
        computerLevelSelect.appendChild(option);
    }
}

populateComputerLevels();

// Show message
let messageTimeout = null;
function showMessage(text, type = 'success') {
    messageDiv.innerHTML = text;
    messageDiv.className = `message ${type} show`;
    if (messageTimeout) clearTimeout(messageTimeout);
    messageTimeout = setTimeout(() => {
        messageDiv.classList.remove('show');
    }, 5000);
}

const registerFeedback = document.getElementById('register-feedback');
const authFeedback = document.getElementById('auth-feedback');

function showInlineFeedback(el, text, type = 'error') {
    if (!el) return;
    el.textContent = text;
    el.className = `inline-feedback ${type} show`;
}

function clearInlineFeedback(el) {
    if (!el) return;
    el.textContent = '';
    el.className = 'inline-feedback';
}

if (playerNameInput) {
    playerNameInput.addEventListener('input', () => {
        clearInlineFeedback(registerFeedback);
        if (!isComputerCheckbox.checked && !playerNameInput.readOnly) {
            saveTournamentSetup({ playerNameDraft: playerNameInput.value.trim() });
        }
    });
}
const authUsernameInputEl = document.getElementById('auth-username');
const authPasswordInputEl = document.getElementById('auth-password');
if (authUsernameInputEl) authUsernameInputEl.addEventListener('input', () => clearInlineFeedback(authFeedback));
if (authPasswordInputEl) authPasswordInputEl.addEventListener('input', () => clearInlineFeedback(authFeedback));

// BroadcastChannel for cross-tab communication
const gameChannel = new BroadcastChannel('chess_games');

// Listen for game tab close notifications
gameChannel.onmessage = (event) => {
    if (event.data.type === 'GAME_CLOSED') {
        console.log(`Game ${event.data.gameId} closed. Returning focus to tournament tab.`);
        openedGames.delete(event.data.gameId);
        sessionStorage.setItem('openedGames', JSON.stringify([...openedGames]));
        window.focus();
    }
};

// Open game window (now navigates in the same tab)
function openGameWindow(url, gameId) {
    if (gameId) {
        openedGames.add(gameId);
        sessionStorage.setItem('openedGames', JSON.stringify([...openedGames]));
    }
    if (typeof tutorialActive !== 'undefined' && tutorialActive) {
        endGuidedTutorial(true);
    }
    window.location.href = url;
    return window;
}

// Toggle variant selection panel based on Allow Variants checkbox
const allowVariantsCheckbox = document.getElementById('allow-variants');
const variantSelectionPanel = document.getElementById('variant-selection');
if (allowVariantsCheckbox && variantSelectionPanel) {
    allowVariantsCheckbox.addEventListener('change', () => {
        variantSelectionPanel.classList.toggle('hidden-panel', !allowVariantsCheckbox.checked);
    });
}

// Format time
function formatTime(totalMs) {
    const safeMs = Math.max(0, totalMs || 0);
    const hours = Math.floor(safeMs / 3600000);
    const minutes = Math.floor((safeMs % 3600000) / 60000);
    const seconds = Math.floor((safeMs % 60000) / 1000);

    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

function formatScore(totalMs) {
    const hours = Math.floor(totalMs / 3600000);
    const minutes = Math.floor((totalMs % 3600000) / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);

    const parts = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0 || hours > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);

    return parts.join(' ');
}

// Helper to format player name with (You)
function formatPlayerName(name) {
    return (name && myPlayerName && name.toLowerCase() === myPlayerName.toLowerCase()) ? `${name} (You)` : name;
}

// Fetch and update status
async function updateStatus() {
    try {
        const response = await fetch(`${API_URL}/api/status`);
        const data = await response.json();

        // Check if my player still exists on server (e.g. after server restart)
        if (myPlayerName) {
            const me = data.players.find(p => p.name.toLowerCase() === myPlayerName.toLowerCase());
            if (!me) {
                // Server forgot us, clear local storage so we can re-register
                console.log('Local player not found on server, clearing local storage');
                localStorage.removeItem(STORAGE_KEY);
                myPlayerName = null;
            }
        }
        if (!myPlayerName && typeof authUsername !== 'undefined' && authUsername) {
            const me = data.players.find(p => p.name.toLowerCase() === authUsername.toLowerCase());
            if (me) {
                myPlayerName = me.name;
                localStorage.setItem(STORAGE_KEY, myPlayerName);
            }
        }

        // Update status badge
        if (data.isRunning) {
            statusBadge.textContent = 'Running';
            statusBadge.classList.remove('status-badge');
            statusBadge.classList.add('status-badge', 'running');
            statusBadge.style.backgroundColor = ''; // Reset inline style
            let displayTime = data.remainingTime;
            if (data.config && data.config.mode === 'survival' && myPlayerName) {
                const me = data.players.find(p => p.name.toLowerCase() === myPlayerName.toLowerCase());
                if (me) displayTime = me.timeLeft;
            }
            timerDisplay.textContent = formatTime(displayTime);
            wasTournamentRunning = true;
            celebrationShown = false;

            // Change Start button to Update button
            const startBtn = document.querySelector('#start-form button[type="submit"]');
            if (startBtn) {
                if (startBtn.textContent !== 'Update Tournament') {
                    startBtn.textContent = 'Update Tournament';
                    startBtn.classList.remove('btn-success');
                    startBtn.classList.add('btn-primary');
                }
            }
        } else {
            // Check if tournament is Finished or just Not Started
            if (data.startTime && data.durationLimit > 0) {
                statusBadge.textContent = 'Finished';
                statusBadge.className = 'status-badge';
                statusBadge.style.backgroundColor = '#f97316'; // Orange
                timerDisplay.textContent = '00:00';
            } else {
                statusBadge.textContent = 'Not Started';
                statusBadge.classList.remove('running');
                statusBadge.style.backgroundColor = ''; // Reset
                timerDisplay.textContent = '';
            }

            // Reset Start Button
            const startBtn = document.querySelector('#start-form button[type="submit"]');
            if (startBtn) {
                startBtn.textContent = 'Start Tournament';
                startBtn.classList.add('btn-success');
                startBtn.classList.remove('btn-primary');
            }

            // Detect tournament end transition
            if (wasTournamentRunning && !celebrationShown && data.players.length >= 2) {
                console.log('[Tournament End] Showing celebration!');
                celebrationShown = true;
                wasTournamentRunning = false;
                showCelebration(data.players, data.config ? data.config.mode : 'legacy');
                if (typeof refreshAllTimeLeaderboard === 'function') {
                    setTimeout(refreshAllTimeLeaderboard, 1200);
                }
            }
        }

        // Sync server tournament config into form inputs (works for both Running and Finished tournaments)
        if (data.config && data.config.durationLimit > 0) {
            const configKey = `${data.config.mode || 'survival'}|${data.config.durationLimit}|${data.config.allowVariants}|${(data.config.allowedVariants || []).join(',')}`;
            if (configKey !== lastSyncedServerConfigKey || (!userEditedTournamentConfig && lastSyncedServerConfigKey === null)) {
                const totalMinutes = Math.max(1, Math.round(data.config.durationLimit / 60000));
                const syncedCfg = {
                    mode: data.config.mode || 'survival',
                    hours: Math.floor(totalMinutes / 60),
                    minutes: totalMinutes % 60,
                    allowVariants: Boolean(data.config.allowVariants),
                    allowedVariants: Array.isArray(data.config.allowedVariants) ? data.config.allowedVariants : ['standard']
                };
                applyTournamentFormConfig(syncedCfg);
                saveTournamentSetup(syncedCfg);
                lastSyncedServerConfigKey = configKey;
                userEditedTournamentConfig = false;
            }
        }

        // Snapshot active roster locally so setup can be restored after a cold-start or reset
        if (Array.isArray(data.players) && data.players.length > 0) {
            const cpuSnapshot = data.players
                .filter(p => p.isComputer)
                .map(p => ({ name: p.name, level: p.level }));
            const humanEntry = myPlayerName
                ? data.players.find(p => p.name && p.name.toLowerCase() === myPlayerName.toLowerCase() && !p.isComputer)
                : null;
            const snapshot = { lastComputerPlayers: cpuSnapshot };
            if (humanEntry) snapshot.lastHumanPlayer = humanEntry.name;
            saveTournamentSetup(snapshot);
        }

        updateFinishedTournamentBanner(data);
        updateExtendControls(data);
        updateRestoreSetupBanner(data);

        // Update leaderboard
        if (data.players.length === 0) {
            setHTML(leaderboard, '<p class="empty-state">No players registered yet</p>');
        } else {
            const isSurvival = data.config && data.config.mode === 'survival';
            let sortedPlayers = [...data.players];
            
            if (isSurvival) {
                sortedPlayers.sort((a, b) => {
                    if (a.eliminated && !b.eliminated) return 1;
                    if (!a.eliminated && b.eliminated) return -1;
                    if (a.eliminated && b.eliminated && a.eliminationPosition && b.eliminationPosition) {
                        return a.eliminationPosition - b.eliminationPosition;
                    }
                    return b.timeLeft - a.timeLeft;
                });
            } else {
                sortedPlayers.sort((a, b) => b.score - a.score);
            }

            setHTML(leaderboard, sortedPlayers.map((player, index) => {
                const pos = index + 1;
                const getOrdinal = (n) => {
                    const s = ["th", "st", "nd", "rd"];
                    const v = n % 100;
                    return n + (s[(v - 20) % 10] || s[v] || s[0]);
                };
                const ordinal = getOrdinal(pos);
                const medal = index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : '';
                const playerType = player.isComputer ? `🤖 Level ${player.level} (${Math.round(player.elo || 0)})` : `👤 (${Math.round(player.elo || 0)})`;
                const displayName = formatPlayerName(player.name);
                const highlightClass = (player.name && myPlayerName && player.name.toLowerCase() === myPlayerName.toLowerCase()) ? 'highlight-me' : '';
                
                let scoreText = '';
                let styleStr = '';
                if (isSurvival) {
                    if (player.eliminated) {
                        scoreText = player.eliminationPosition ? `Eliminated (#${player.eliminationPosition})` : 'Eliminated';
                        styleStr = 'text-decoration: line-through; opacity: 0.6;';
                    } else {
                        scoreText = formatTime(player.timeLeft);
                    }
                } else {
                    scoreText = formatScore(player.score);
                }

                return `
                    <div class="player-item ${highlightClass}" style="${styleStr}">
                        <span>${ordinal} ${medal} ${displayName} ${playerType}</span>
                        <span class="player-score">${scoreText}</span>
                    </div>
                `;
            }).join(''));
        }

        // Store players for dropdown updates
        console.log('[updateStatus] Players from server:', data.players.length, data.players.map(p => p.name));
        currentPlayers = data.players;
        latestStatusData = data;
        updatePlayerDropdowns(data.players);

        // Update active games list
        updateActiveGames();

        // Update open offers
        updateOpenOffers(data.offers || []);

        if (typeof updateGettingStartedChecklist === 'function') {
            updateGettingStartedChecklist();
        }
        if (typeof tutorialActive !== 'undefined' && tutorialActive) {
            syncGuidedTutorialState();
        }

    } catch (error) {
        console.error('Error updating status:', error);
    }
}

// Update player dropdowns
function updatePlayerDropdowns(players) {
    console.log('[updatePlayerDropdowns] Called with', players.length, 'players:', players.map(p => p.name));
    const player1Current = gamePlayer1Select.value;
    const player2Current = gamePlayer2Select.value;
    // const offerPlayerCurrent = offerPlayerSelect.value; // Removed

    // Preserve selected targets
    const currentTargets = Array.from(offerTargetsSelect.selectedOptions).map(opt => opt.value);

    // Helper to create options
    const createOptions = (select, currentValue, isMulti = false) => {
        if (select.getAttribute('id') === 'offer-targets') {
            select.innerHTML = '<option value="Any">Any / Open to All</option>';
        } else {
            select.innerHTML = `<option value="">${select.getAttribute('data-placeholder') || 'Select Player'}</option>`;
        }

        players.forEach(player => {
            const playerType = player.isComputer ? ` 🤖 L${player.level} (${Math.round(player.elo)})` : '';
            const option = document.createElement('option');
            option.value = player.name;
            option.textContent = formatPlayerName(player.name) + playerType;
            select.appendChild(option);
        });

        if (isMulti) {
            // Restore selection
            if (currentTargets.length > 0) {
                Array.from(select.options).forEach(opt => {
                    if (currentTargets.includes(opt.value)) opt.selected = true;
                });
            } else {
                // Default to Any if nothing selected previously (or first load)
                select.options[0].selected = true;
            }
        } else {
            if (currentValue) select.value = currentValue;
        }
    };

    // Only update if not focused to avoid interrupting user (except targets which might need refresh)
    // OR if the dropdown is effectively empty (only default option)
    const isDefault = (select) => select.options.length <= 1;

    if (document.activeElement !== gamePlayer1Select || isDefault(gamePlayer1Select)) {
        gamePlayer1Select.setAttribute('data-placeholder', 'Select Player 1 (White)');
        createOptions(gamePlayer1Select, player1Current);
    }
    if (document.activeElement !== gamePlayer2Select || isDefault(gamePlayer2Select)) {
        gamePlayer2Select.setAttribute('data-placeholder', 'Select Player 2 (Black)');
        createOptions(gamePlayer2Select, player2Current);
    }
    // offerPlayerSelect removed from DOM, no need to update

    // Always update targets list to include new players, but try to preserve selection
    // Note: This might be annoying if user is actively selecting. 
    // Ideally we check focus, but for now let's update it.
    if (document.activeElement !== offerTargetsSelect) {
        createOptions(offerTargetsSelect, null, true);
    }
}

// Update open offers list
function updateOpenOffers(offers) {
    if (offers.length === 0) {
        setHTML(openOffersDiv, '<p class="empty-state">No active offers</p>');
        return;
    }

    const newHtml = offers.map(offer => {
        const timeText = `${offer.timeControl}m${offer.increment ? '+' + offer.increment + 's' : ''}`;

        let targetText = 'Any';
        if (offer.targets && offer.targets.length > 0 && !offer.targets.includes('Any')) {
            targetText = offer.targets.map(t => formatPlayerName(t)).join(', ');
        }

        const playerDisplay = formatPlayerName(offer.creator);
        const eloDisplay = offer.elo ? `(${Math.round(offer.elo)})` : '';

        // Variant badge
        const variantBadge = getVariantBadge(offer.variant);

        // Determine if we can accept
        let actionHtml = '';
        if (!myPlayerName) {
            actionHtml = '<small style="color: var(--text-muted);">Register to accept</small>';
        } else if (offer.acceptedBy && offer.acceptedBy.includes(myPlayerName)) {
            actionHtml = '<small style="color: var(--text-muted);">You accepted</small>';
        } else {
            // Check targets
            const isTargeted = !offer.targets ||
                offer.targets.length === 0 ||
                offer.targets.includes('Any') ||
                offer.targets.includes(myPlayerName);

            if (isTargeted) {
                actionHtml = `<button class="btn btn-success" style="padding: 5px 10px; font-size: 0.9rem;" 
                        onclick="acceptOffer(${offer.id})">Accept as ${myPlayerName}</button>`;
            } else {
                actionHtml = '<small style="color: var(--text-muted);">Not targeted</small>';
            }
        }

        const acceptedText = offer.requiredPlayers > 2 ? `<br><small style="color: #ff9800; font-weight: bold;">${offer.acceptedBy ? offer.acceptedBy.length : 1}/${offer.requiredPlayers} Accepted</small>` : '';

        return `
            <div class="player-item" style="flex-wrap: wrap; gap: 10px;">
                <div style="flex: 1;">
                    <strong>${playerDisplay} ${eloDisplay}</strong> wants to play 
                    <span class="score">${timeText}</span>
                    ${variantBadge}
                    ${acceptedText}
                    <br><small style="color: var(--text-muted);">Target: ${targetText}</small>
                </div>
                <div style="display: flex; gap: 5px; align-items: center;">
                    ${actionHtml}
                </div>
            </div>
        `;
    }).join('');
    setHTML(openOffersDiv, newHtml);
}

// Get variant badge HTML
function getVariantBadge(variantString) {
    if (!variantString || variantString === 'standard') {
        return '';
    }

    const badges = {
        'freestyle': { text: '♟️ 960', color: '#3b82f6' },
        'kungfu': { text: '⚡ Kung Fu', color: '#ff4500' },
        'crazyhouse': { text: '🏠 Crazy', color: '#9333ea' },
        'kingofthehill': { text: '⛰️ KOTH', color: '#22c55e' },
        'atomic': { text: '💥 Atomic', color: '#dc2626' },
        '4player': { text: '👥 4-Player', color: '#eab308' },
        '3player_hex': { text: '⬡ 3-Hex', color: '#f59e0b' },
        '2player_hex': { text: '⬡ 2-Hex', color: '#f59e0b' },
        '6x6': { text: '⬛ 6x6', color: '#14b8a6' },
        '4x4': { text: '⬛ 4x4', color: '#0ea5e9' },
        'secret': { text: '🕵️ Secret', color: '#8b5cf6' },
        'fogofwar': { text: '🌫️ Fog', color: '#64748b' }
    };

    const variants = variantString.split(',');
    return variants.map(variant => {
        if (variant === 'standard') return '';
        const badge = badges[variant] || { text: variant, color: '#666' };
        return `<span class="variant-badge" style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem; font-weight: 600; background: ${badge.color}; color: white; margin-left: 5px;">${badge.text}</span>`;
    }).join('');
}

// Accept offer handler (global scope for onclick)
window.acceptOffer = async (offerId) => {
    const playerName = myPlayerName;

    if (!playerName) {
        showMessage('Please register first', 'error');
        return;
    }
    // const playerName = select.value; // REMOVED duplicate declaration

    if (!playerName) {
        showMessage('Please select a player to accept as', 'error');
        return;
    }

    try {
        const response = await fetch(`${API_URL}/api/offers/accept`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ offerId, player2: playerName })
        });

        const data = await response.json();

        if (response.ok) {
            // Open game for acceptor (only if gameId is valid)
            if (data.gameId) {
                openedGames.add(data.gameId);
                sessionStorage.setItem('openedGames', JSON.stringify([...openedGames]));
                openGameWindow(`game.html?gameId=${data.gameId}&player=${encodeURIComponent(playerName)}`, data.gameId);
                showMessage(`Game started! Tab opened for ${playerName}`, 'success');
            } else if (data.gameStarted === false) {
                showMessage(data.message || 'Joined lobby, waiting for other players...', 'success');
            } else {
                showMessage('Game created but no ID returned', 'error');
            }
            updateStatus();
        } else {
            showMessage(data.error, 'error');
        }
    } catch (error) {
        showMessage('Error accepting offer', 'error');
    }
};

// Update active games list
async function updateActiveGames() {
    try {
        const response = await fetch(`${API_URL}/api/games`);
        const data = await response.json();
        const activeGamesDiv = document.getElementById('active-games');
        latestActiveGamesCount = Array.isArray(data.games) ? data.games.length : 0;

        // Auto-open game tab for human players when their game starts
        if (myPlayerName) {
            for (const game of data.games) {
                const myLower = myPlayerName.toLowerCase();
                let isMyHumanGame = false;
                if (game.players && game.players.length > 0) {
                    isMyHumanGame = game.players.some(p =>
                        p.name && p.name.toLowerCase() === myLower &&
                        (!game.playerTypes || game.playerTypes[p.color] !== 'computer')
                    );
                } else {
                    isMyHumanGame =
                        (game.player1 && game.player1.toLowerCase() === myLower && game.playerTypes?.white !== 'computer') ||
                        (game.player2 && game.player2.toLowerCase() === myLower && game.playerTypes?.black !== 'computer');
                }

                if (isMyHumanGame && !game.isGameOver && !openedGames.has(game.gameId)) {
                    // New game involving this player - open it in a new tab
                    console.log(`Auto-opening game ${game.gameId} for player ${myPlayerName}`);
                    openedGames.add(game.gameId);
                    sessionStorage.setItem('openedGames', JSON.stringify([...openedGames]));
                    openGameWindow(`game.html?gameId=${game.gameId}&player=${encodeURIComponent(myPlayerName)}`, game.gameId);
                }
            }
        }

        if (data.games.length === 0) {
            setHTML(activeGamesDiv, '<p class="empty-state">No games in progress</p>');
        } else {
            const newHtml = data.games.map(game => {
                const statusIcon = game.isGameOver ? '✓' : '⏱️';
                const statusText = game.isGameOver
                    ? (game.winner ? `Winner: ${formatPlayerName(game.winner)}` : 'Draw')
                    : `${formatPlayerName(game.currentPlayer || 'Setup')}'s turn`;

                const timeControlText = game.timeControl
                    ? `(${game.timeControl}m${game.increment ? '+' + game.increment + 's' : ''})`
                    : '';

                // Determine if logged-in player is an active human participant in this game
                const myLower = (myPlayerName || '').toLowerCase();
                let isMyHumanGame = false;
                if (myLower) {
                    if (game.players && game.players.length > 0) {
                        isMyHumanGame = game.players.some(p =>
                            p.name && p.name.toLowerCase() === myLower &&
                            (!game.playerTypes || game.playerTypes[p.color] !== 'computer')
                        );
                    } else {
                        isMyHumanGame =
                            (game.player1 && game.player1.toLowerCase() === myLower && game.playerTypes?.white !== 'computer') ||
                            (game.player2 && game.player2.toLowerCase() === myLower && game.playerTypes?.black !== 'computer');
                    }
                }

                // Format player names (supports 2, 3, and 4 player games)
                let playersDisplayHtml = '';
                if (game.players && game.players.length > 2) {
                    playersDisplayHtml = game.players.map(p => {
                        const eloVal = game.playerElos && game.playerElos[p.name] ? ` (${Math.round(game.playerElos[p.name])})` : '';
                        const isTurn = game.currentPlayer === p.name && !game.isGameOver;
                        const styleAttr = isTurn ? 'style="font-weight: bold; color: var(--primary);"' : '';
                        return `<span ${styleAttr}>${formatPlayerName(p.name)}${eloVal}</span>`;
                    }).join(' vs ');
                } else {
                    const p1Display = formatPlayerName(game.player1) + (game.player1Elo ? ` (${Math.round(game.player1Elo)})` : '');
                    const p2Display = formatPlayerName(game.player2) + (game.player2Elo ? ` (${Math.round(game.player2Elo)})` : '');
                    const p1Class = game.currentPlayer === game.player1 && !game.isGameOver ? 'style="font-weight: bold; color: var(--primary);"' : '';
                    const p2Class = game.currentPlayer === game.player2 && !game.isGameOver ? 'style="font-weight: bold; color: var(--primary);"' : '';
                    playersDisplayHtml = `<span ${p1Class}>${p1Display}</span> vs <span ${p2Class}>${p2Display}</span>`;
                }

                // Variant badge for active games
                const variantBadge = getVariantBadge(game.variant);

                const targetUrl = isMyHumanGame && !game.isGameOver
                    ? `game.html?gameId=${game.gameId}&player=${encodeURIComponent(myPlayerName)}`
                    : `game.html?gameId=${game.gameId}&spectate=1`;
                const actionLabel = isMyHumanGame && !game.isGameOver ? '▶️ Play' : '👁️ Watch';
                const moveCountBadge = typeof game.moveCount === 'number' ? `<small style="color: var(--text-muted); margin-left: 0.4rem;">• ${game.moveCount} ply</small>` : '';

                return `
                    <div class="player-item" style="flex-direction: column; align-items: flex-start; gap: 0.5rem;">
                        <div style="display: flex; justify-content: space-between; width: 100%; align-items: center; gap: 0.75rem; flex-wrap: wrap;">
                            <span>
                                ${statusIcon} ${playersDisplayHtml}
                                <small style="color: var(--text-muted); margin-left: 0.5rem;">${timeControlText}</small>
                                ${variantBadge}
                                ${moveCountBadge}
                            </span>
                            <span class="score" style="display: flex; align-items: center; gap: 0.6rem;">
                                <small style="color: var(--text-muted);">${statusText}</small>
                                <button type="button" class="btn ${isMyHumanGame && !game.isGameOver ? 'btn-primary' : 'btn-secondary'}" style="padding: 4px 10px; font-size: 0.85rem;" onclick="openGameWindow('${targetUrl}', '${game.gameId}'); return false;">
                                    ${actionLabel}
                                </button>
                            </span>
                        </div>
                        <div style="font-size: 0.9rem; color: var(--text-muted); width: 100%; display: flex; justify-content: space-between;">
                            <span>Duration: <span class="active-game-duration" id="game-duration-${game.gameId}"></span></span>
                            <span>${data.mode === 'survival' 
                                ? `${formatPlayerName(game.player1)}: ${formatTime(game.player1TimeLeft)} | ${formatPlayerName(game.player2)}: ${formatTime(game.player2TimeLeft)}`
                                : `Tournament Time: ${formatTime(game.tournamentTimeRemaining)}`
                            }</span>
                        </div>
                    </div>
                `;
            }).join('');
            setHTML(activeGamesDiv, newHtml);

            // Update durations directly on DOM elements without triggering setHTML rebuilds
            data.games.forEach(game => {
                const el = document.getElementById(`game-duration-${game.gameId}`);
                if (el) {
                    const durationSeconds = Math.max(0, Math.floor((game.duration || 0) / 1000));
                    el.setAttribute('data-duration', durationSeconds);
                    const minutes = Math.floor(durationSeconds / 60);
                    const seconds = durationSeconds % 60;
                    const text = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
                    if (el.textContent !== text) {
                        el.textContent = text;
                    }
                }
            });
        }
        if (typeof updateGettingStartedChecklist === 'function') {
            updateGettingStartedChecklist();
        }
        if (typeof tutorialActive !== 'undefined' && tutorialActive) {
            syncGuidedTutorialState();
        }
    } catch (error) {
        console.error('Error updating active games:', error);
    }
}

// Register player
registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearInlineFeedback(registerFeedback);
    const name = playerNameInput.value.trim();
    const isComputer = isComputerCheckbox.checked;
    const level = isComputer ? parseFloat(computerLevelSelect.value) : null;

    if (!isComputer && myPlayerName && !(typeof authUsername !== 'undefined' && authUsername && myPlayerName.toLowerCase() === authUsername.toLowerCase())) {
        const msg = `You are already registered as ${myPlayerName}. Only one human player per device is allowed.`;
        showMessage(`You are already registered as <strong>${escapeHtml(myPlayerName)}</strong>. Only one human player per device is allowed.`, 'error');
        showInlineFeedback(registerFeedback, msg, 'error');
        return;
    }

    try {
        const headers = { 'Content-Type': 'application/json' };
        if (typeof authToken !== 'undefined' && authToken) {
            headers['Authorization'] = `Bearer ${authToken}`;
        }
        
        const response = await fetch(`${API_URL}/api/register`, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ name, isComputer, level, browserId: myBrowserId })
        });

        const data = await response.json();

        if (response.ok) {
            const playerType = isComputer ? ` (Computer Level ${level})` : '';
            const okMsg = `${data.message}${playerType}`;
            showMessage(escapeHtml(okMsg), 'success');
            showInlineFeedback(registerFeedback, okMsg, 'success');

            // Save to local storage if human
            if (!isComputer) {
                const finalName = data.name || name;
                localStorage.setItem(STORAGE_KEY, finalName);
                myPlayerName = finalName;
                if (typeof advanceTutorialFromKey === 'function') {
                    advanceTutorialFromKey('register_self', 'add_opponents', `✅ Registered as ${finalName}! Moving to Step 3...`, 700);
                }
            }

            playerNameInput.value = '';
            isComputerCheckbox.checked = false;
            computerLevelSelect.disabled = true;
            if (typeof updateAuthUI === 'function') updateAuthUI();
            await updateStatus();
            if (isComputer && currentPlayers.length >= 2 && typeof advanceTutorialFromKey === 'function') {
                advanceTutorialFromKey('add_opponents', 'modes_and_start', `✅ ${currentPlayers.length} players ready! Moving to Step 4...`, 800);
            }
        } else {
            const errMsg = data.error || 'Error registering player';
            showMessage(escapeHtml(errMsg), 'error');
            showInlineFeedback(registerFeedback, errMsg, 'error');

            if (data.existingPlayer) {
                console.log(`Server says we're already registered as ${data.existingPlayer}, restoring localStorage`);
                localStorage.setItem(STORAGE_KEY, data.existingPlayer);
                myPlayerName = data.existingPlayer;
            }
        }
    } catch (error) {
        showMessage('Error registering player', 'error');
        showInlineFeedback(registerFeedback, 'Error registering player', 'error');
    }
});

// Default register: six lowest CPU levels (-1 to 2, including -0.5 and 0.5)
const DEFAULT_CPU_LEVELS = [-1, -0.5, 0, 0.5, 1, 2];

if (defaultRegisterBtn) {
    defaultRegisterBtn.addEventListener('click', async () => {
        const originalText = defaultRegisterBtn.textContent;
        defaultRegisterBtn.disabled = true;
        defaultRegisterBtn.textContent = 'Registering...';

        let registeredCount = 0;
        let skippedCount = 0;
        const errors = [];

        try {
            for (const level of DEFAULT_CPU_LEVELS) {
                const name = `cpu ${level}`;
                try {
                    const response = await fetch(`${API_URL}/api/register`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ name, isComputer: true, level, browserId: null })
                    });

                    const data = await response.json();

                    if (response.ok) {
                        registeredCount++;
                    } else if (response.status === 400 && (data.alreadyRegistered || data.error === 'Player already exists')) {
                        skippedCount++;
                    } else {
                        errors.push(`${name}: ${data.error || 'Failed to register'}`);
                    }
                } catch (error) {
                    errors.push(`${name}: Network error`);
                }
            }

            if (registeredCount > 0) {
                const summaryParts = [
                    `Registered ${registeredCount} default CPU player${registeredCount === 1 ? '' : 's'}`
                ];
                if (skippedCount > 0) {
                    summaryParts.push(`${skippedCount} already registered`);
                }
                if (errors.length > 0) {
                    summaryParts.push(`${errors.length} failed`);
                }
                const summaryMsg = summaryParts.length > 1
                    ? `${summaryParts[0]} (${summaryParts.slice(1).join(', ')})`
                    : `${summaryParts[0]} (cpu -1 to cpu 2)`;
                const summaryType = errors.length > 0 ? 'error' : 'success';
                showMessage(escapeHtml(summaryMsg), summaryType);
                showInlineFeedback(registerFeedback, summaryMsg, summaryType);
                await updateStatus();
                if (currentPlayers.length >= 2 && typeof advanceTutorialFromKey === 'function') {
                    advanceTutorialFromKey('add_opponents', 'modes_and_start', `✅ ${currentPlayers.length} players ready! Moving to Step 4...`, 800);
                }
            } else if (skippedCount === DEFAULT_CPU_LEVELS.length) {
                const msg = 'All 6 default CPU players are already registered';
                showMessage(msg, 'error');
                showInlineFeedback(registerFeedback, msg, 'error');
                await updateStatus();
                if (currentPlayers.length >= 2 && typeof advanceTutorialFromKey === 'function') {
                    advanceTutorialFromKey('add_opponents', 'modes_and_start', `✅ ${currentPlayers.length} players ready! Moving to Step 4...`, 800);
                }
            } else {
                const msg = errors[0] || 'Error registering default CPU players';
                showMessage(escapeHtml(msg), 'error');
                showInlineFeedback(registerFeedback, msg, 'error');
            }
        } finally {
            defaultRegisterBtn.disabled = false;
            defaultRegisterBtn.textContent = originalText;
        }
    });
}

// Start tournament
if (startForm) {
    console.log('Start form found, attaching event listener');
    startForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        console.log('Start tournament form submitted');
        const hours = parseInt(durationHoursInput.value) || 0;
        const minutes = parseInt(durationMinutesInput.value) || 0;
        const durationMinutes = (hours * 60) + minutes;
        console.log(`Duration: ${hours}h ${minutes}m = ${durationMinutes} total minutes`);

        if (durationMinutes <= 0) {
            showMessage('Please enter a valid duration', 'error');
            return;
        }

        const mode = document.getElementById('tournament-mode').value || 'survival';
        const allowVariants = document.getElementById('allow-variants').checked;

        // Collect specific allowed variants
        const allowedVariants = ['standard']; // Standard is always allowed
        let secretOptions = null;
        if (allowVariants) {
            const geometries = Array.from(document.querySelectorAll('input[name="start-geometry"]:checked')).map(cb => cb.value);
            const normalVariants = Array.from(document.querySelectorAll('input[name="start-variants"]:checked')).map(cb => cb.value);
            allowedVariants.push(...geometries);
            allowedVariants.push(...normalVariants);


        }

        const isUpdating = Boolean(latestStatusData && latestStatusData.isRunning);
        try {
            console.log(`Sending start request: ${durationMinutes} minutes, mode: ${mode}, update: ${isUpdating}, allowedVariants: ${allowedVariants}`);
            const response = await fetch(`${API_URL}/api/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    durationMinutes,
                    hours,
                    minutes,
                    mode,
                    allowVariants,
                    allowedVariants,
                    secretOptions,
                    update: isUpdating
                })
            });
            const data = await response.json();
            console.log('Start tournament response:', data);

            if (response.ok) {
                userEditedTournamentConfig = false;
                saveTournamentSetup({ mode, hours, minutes, allowVariants, allowedVariants });
                if (!data.updated) {
                    closeCelebration();
                    celebrationShown = false;
                    wasTournamentRunning = true;
                    openedGames.clear();
                    sessionStorage.setItem('openedGames', '[]');
                }
                showMessage(data.message, 'success');
                await updateStatus();
                if (!isUpdating && typeof advanceTutorialFromKey === 'function') {
                    advanceTutorialFromKey('modes_and_start', 'create_offers', '🎉 Tournament started! Moving to Step 5...', 700);
                }
            } else {
                showMessage(data.error, 'error');
            }
        } catch (error) {
            console.error('Error starting tournament:', error);
            showMessage('Error starting tournament', 'error');
        }
    });
} else {
    console.error('Start form not found!');
}

// Toggle Freestyle position ID input and Kung Fu cooldown input visibility
const offerGeometryRadios = document.querySelectorAll('input[name="geometry"]');
const offerVariantCheckboxes = document.querySelectorAll('input[name="variants"]');
const offerStartPosInput = document.getElementById('offer-start-pos');
const offerCooldownInput = document.getElementById('offer-cooldown');
const offerTimeControl = document.getElementById('offer-time-control');
const offerIncrement = document.getElementById('offer-increment');
const geomOptions6x6 = document.getElementById('geom-options-6x6');
const geomOptions4x4 = document.getElementById('geom-options-4x4');

const handleVariantUIChange = () => {
    let hasKungFu = false;
    let hasFreestyle = false;
    let hasSecret = false;

    offerVariantCheckboxes.forEach(cb => {
        if (cb.checked && cb.value === 'kungfu') hasKungFu = true;
        if (cb.checked && cb.value === 'freestyle') hasFreestyle = true;
        if (cb.checked && cb.value === 'secret') hasSecret = true;
    });

    const geometry = document.querySelector('input[name="geometry"]:checked')?.value || 'standard';
    if (geomOptions6x6) geomOptions6x6.style.display = geometry === '6x6' ? 'block' : 'none';
    if (geomOptions4x4) geomOptions4x4.style.display = geometry === '4x4' ? 'block' : 'none';

    if (offerStartPosInput) offerStartPosInput.style.display = hasFreestyle ? 'block' : 'none';
    if (offerCooldownInput) offerCooldownInput.style.display = hasKungFu ? 'block' : 'none';
    
    if (offerTimeControl) {
        offerTimeControl.disabled = hasKungFu;
        offerTimeControl.style.opacity = hasKungFu ? '0.5' : '1';
    }
    if (offerIncrement) {
        offerIncrement.disabled = hasKungFu;
        offerIncrement.style.opacity = hasKungFu ? '0.5' : '1';
    }

    const offerSecretOptions = document.getElementById('offer-secret-options');
    if (offerSecretOptions) offerSecretOptions.style.display = hasSecret ? 'flex' : 'none';
    updateOfferVariantDesc();
};

offerVariantCheckboxes.forEach(cb => cb.addEventListener('change', () => {
    handleVariantUIChange();
    saveTournamentSetup({ offerVariants: Array.from(document.querySelectorAll('input[name="variants"]:checked')).map(x => x.value) });
}));
offerGeometryRadios.forEach(radio => radio.addEventListener('change', () => {
    handleVariantUIChange();
    saveTournamentSetup({ offerGeometry: document.querySelector('input[name="geometry"]:checked')?.value || 'standard' });
}));
const offer6x6SameBishopCb = document.getElementById('offer-6x6-same-bishop');
if (offer6x6SameBishopCb) offer6x6SameBishopCb.addEventListener('change', updateOfferVariantDesc);
const offer4x4PawnCenterCb = document.getElementById('offer-4x4-pawn-center');
if (offer4x4PawnCenterCb) offer4x4PawnCenterCb.addEventListener('change', updateOfferVariantDesc);

function handleTournamentConfigEdit() {
    userEditedTournamentConfig = true;
    saveTournamentSetup(collectTournamentFormConfig());
}
const tournamentModeEl = document.getElementById('tournament-mode');
if (tournamentModeEl) tournamentModeEl.addEventListener('change', handleTournamentConfigEdit);
if (durationHoursInput) {
    durationHoursInput.addEventListener('input', handleTournamentConfigEdit);
    durationHoursInput.addEventListener('change', handleTournamentConfigEdit);
}
if (durationMinutesInput) {
    durationMinutesInput.addEventListener('input', handleTournamentConfigEdit);
    durationMinutesInput.addEventListener('change', handleTournamentConfigEdit);
}
if (allowVariantsCheckbox) allowVariantsCheckbox.addEventListener('change', handleTournamentConfigEdit);
document.querySelectorAll('input[name="start-geometry"], input[name="start-variants"]').forEach(cb => {
    cb.addEventListener('change', handleTournamentConfigEdit);
});

if (offerTimeControl) offerTimeControl.addEventListener('change', () => saveTournamentSetup({ offerTimeControl: offerTimeControl.value }));
if (offerIncrement) {
    offerIncrement.addEventListener('input', () => saveTournamentSetup({ offerIncrement: offerIncrement.value }));
    offerIncrement.addEventListener('change', () => saveTournamentSetup({ offerIncrement: offerIncrement.value }));
}
if (offerStartPosInput) offerStartPosInput.addEventListener('input', () => saveTournamentSetup({ offerStartPos: offerStartPosInput.value }));
if (offerCooldownInput) {
    offerCooldownInput.addEventListener('input', () => saveTournamentSetup({ offerCooldown: offerCooldownInput.value }));
    offerCooldownInput.addEventListener('change', () => saveTournamentSetup({ offerCooldown: offerCooldownInput.value }));
}
const offer6x6El = document.getElementById('offer-6x6-same-bishop');
if (offer6x6El) offer6x6El.addEventListener('change', () => saveTournamentSetup({ offer6x6SameBishop: offer6x6El.checked }));
const offer4x4El = document.getElementById('offer-4x4-pawn-center');
if (offer4x4El) offer4x4El.addEventListener('change', () => saveTournamentSetup({ offer4x4PawnCenter: offer4x4El.checked }));
['offer-secret-queens', 'offer-secret-kings', 'offer-secret-elizabeths'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
        el.addEventListener('change', () => {
            saveTournamentSetup({
                offerSecretOptions: {
                    queens: parseInt(document.getElementById('offer-secret-queens')?.value || '0', 10) || 0,
                    kings: parseInt(document.getElementById('offer-secret-kings')?.value || '0', 10) || 0,
                    elizabeths: parseInt(document.getElementById('offer-secret-elizabeths')?.value || '0', 10) || 0
                }
            });
        });
    }
});

const restoreSetupBtn = document.getElementById('restore-setup-btn');
if (restoreSetupBtn) restoreSetupBtn.addEventListener('click', restorePreviousTournamentSetup);
const rematchBtn = document.getElementById('rematch-btn');
if (rematchBtn) rematchBtn.addEventListener('click', rematchSamePlayers);
const continue15mBtn = document.getElementById('continue-15m-btn');
if (continue15mBtn) continue15mBtn.addEventListener('click', () => extendTournamentTime(15));
const celebrationRematchBtn = document.getElementById('celebration-rematch-btn');
if (celebrationRematchBtn) celebrationRematchBtn.addEventListener('click', rematchSamePlayers);
const celebrationExtendBtn = document.getElementById('celebration-extend-btn');
if (celebrationExtendBtn) celebrationExtendBtn.addEventListener('click', () => extendTournamentTime(15));
document.querySelectorAll('.extend-time-btn[data-extend-minutes]').forEach(btn => {
    btn.addEventListener('click', () => extendTournamentTime(btn.getAttribute('data-extend-minutes')));
});
const dismissRestoreSetupBtn = document.getElementById('dismiss-restore-setup-btn');
if (dismissRestoreSetupBtn) {
    dismissRestoreSetupBtn.addEventListener('click', () => {
        restoreBannerDismissed = true;
        saveTournamentSetup({ lastHumanPlayer: null, lastComputerPlayers: [] });
        const banner = document.getElementById('restore-setup-banner');
        if (banner) banner.style.display = 'none';
    });
}



// Create Game Offer
createOfferForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const player1 = myPlayerName; // Use local player name
    const timeControl = document.getElementById('offer-time-control').value;
    const increment = document.getElementById('offer-increment').value;
    const geometry = document.querySelector('input[name="geometry"]:checked')?.value || 'standard';
    const checkedVariants = Array.from(document.querySelectorAll('input[name="variants"]:checked')).map(cb => cb.value);
    
    let variants = [];
    if (geometry !== 'standard') variants.push(geometry);
    
    // Add sub-options
    if (geometry === '6x6' && document.getElementById('offer-6x6-same-bishop')?.checked) {
        variants.push('6x6_same_bishop');
    }
    if (geometry === '4x4' && document.getElementById('offer-4x4-pawn-center')?.checked) {
        variants.push('4x4_pawn_center');
    }

    variants = variants.concat(checkedVariants);
    
    let variant = variants.length > 0 ? variants.join(',') : 'standard';

    let startPos = 'random';
    let cooldown = 10; // Default 10 seconds

    if (checkedVariants.includes('freestyle') && offerStartPosInput) {
        const val = offerStartPosInput.value.trim();
        if (val && val.toLowerCase() !== 'random') {
            startPos = val;
        }
    }

    if (checkedVariants.includes('kungfu') && offerCooldownInput) {
        cooldown = parseInt(offerCooldownInput.value) || 10;
    }

    // Get selected targets
    const selectedOptions = Array.from(offerTargetsSelect.selectedOptions);
    let targets = selectedOptions.map(opt => opt.value);

    // If "Any" is selected, or nothing is selected, treat as Any
    if (targets.includes('Any') || targets.length === 0) {
        targets = ['Any'];
    }

    if (!player1) {
        showMessage('Please register first', 'error');
        return;
    }

    let secretOptions = null;
    if (checkedVariants.includes('secret')) {
        const queens = parseInt(document.getElementById('offer-secret-queens').value) || 0;
        const kings = parseInt(document.getElementById('offer-secret-kings').value) || 0;
        const elizabeths = parseInt(document.getElementById('offer-secret-elizabeths').value) || 0;

        if (queens + kings + elizabeths === 0) {
            showMessage('You must configure at least 1 secret piece when playing Secret Chess.', 'error');
            return;
        }
        secretOptions = { queens, kings, elizabeths };
    }

    try {
        const response = await fetch(`${API_URL}/api/offers/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                player1,
                timeControl,
                increment,
                targets,
                variant,
                startPos,
                cooldown,
                secretOptions
            })
        });

        const data = await response.json();

        if (response.ok) {
            if (data.gameStarted && data.gameId) {
                // Only open tab if game actually started with valid ID
                openGameWindow(`game.html?gameId=${data.gameId}&player=${encodeURIComponent(player1)}`, data.gameId);
                showMessage(data.message, 'success');
            } else if (!data.gameStarted) {
                showMessage('Offer posted! Waiting for opponent...', 'success');
                if (typeof advanceTutorialFromKey === 'function') {
                    advanceTutorialFromKey('create_offers', 'open_offers', '📢 Offer posted! Moving to Step 6 (Open Offers)...', 700);
                }
            } else {
                showMessage('Offer created', 'success');
            }
            updateStatus();
        } else {
            showMessage(data.error, 'error');
        }
    } catch (error) {
        showMessage('Error creating offer', 'error');
    }
});

// Start game (Direct)
if (gameForm) {
    gameForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const player1Name = document.getElementById('player1-name').value;
        const player2Name = document.getElementById('player2-name').value;
        const timeControl = document.getElementById('time-control').value;
        const increment = document.getElementById('increment').value;
        const isFreestyle = document.getElementById('freestyle-mode').checked;

        if (player1Name === player2Name) {
            showMessage('Players must be different', 'error');
            return;
        }

        try {
            const response = await fetch(`${API_URL}/api/game/start`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    player1: player1Name,
                    player2: player2Name,
                    timeControl: parseInt(timeControl),
                    increment: parseInt(increment),
                    variant: isFreestyle ? 'freestyle' : 'standard'
                })
            });

            const data = await response.json();

            if (response.ok && data.gameId) {
                openGameWindow(`game.html?gameId=${data.gameId}&player=${player1Name}`, data.gameId);
                const p2Link = `game.html?gameId=${data.gameId}&player=${player2Name}`;
                showMessage(`Game started! Player 1 tab opened. <a href="${p2Link}" target="_blank">Open Player 2 View</a>`, 'success');
            } else if (response.ok) {
                showMessage('Game created but no ID returned', 'error');
            } else {
                showMessage(data.error, 'error');
            }
        } catch (error) {
            showMessage('Error starting game', 'error');
        }
    });
}

// Initialize only after the page has fully loaded
// This prevents the browser from thinking the page is still loading (tab spinner)
window.addEventListener('load', () => {
    updateStatus();
    if (!statusInterval) {
        statusInterval = setInterval(updateStatus, 1000);
    }
});

// Immediately sync live tournament state when returning via browser Back button (including bfcache)
window.addEventListener('pageshow', () => {
    myPlayerName = localStorage.getItem(STORAGE_KEY);
    updateStatus();
    if (!statusInterval) {
        statusInterval = setInterval(updateStatus, 1000);
    }
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        updateStatus();
    }
});

// Reset tournament handler
if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
        // Confirmation dialog to prevent accidental resets
        if (!confirm('Reset tournament? This will clear all games, reset scores, AND remove all registered players.')) {
            return;
        }

        try {
            const response = await fetch(`${API_URL}/api/reset`, {
                method: 'POST'
            });
            const data = await response.json();

            if (response.ok) {
                lastSyncedServerConfigKey = null;
                userEditedTournamentConfig = false;
                restoreBannerDismissed = false;
                showMessage('Tournament reset. Click "Restore Previous Setup" anytime to bring back your players.', 'success');

                // Update status immediately
                updateStatus();
            } else {
                showMessage(data.error || 'Failed to reset tournament', 'error');
            }
        } catch (error) {
            console.error('Error resetting tournament:', error);
            showMessage('Error resetting tournament', 'error');
        }
    });
}

// Clear Scores button handler
const clearScoresBtn = document.getElementById('clear-scores-btn');
if (clearScoresBtn) {
    clearScoresBtn.addEventListener('click', async () => {
        if (!confirm('Clear all scores to zero? This will keep players registered and the tournament running.')) {
            return;
        }

        try {
            const response = await fetch(`${API_URL}/api/clear-scores`, {
                method: 'POST'
            });
            const data = await response.json();

            if (response.ok) {
                showMessage('Scores cleared! Players are still registered.', 'success');
                updateStatus();
            } else {
                showMessage(data.error || 'Failed to clear scores', 'error');
            }
        } catch (error) {
            console.error('Error clearing scores:', error);
            showMessage('Error clearing scores', 'error');
        }
    });
}

// ==================== Tournament End Celebration ====================

// DOM elements for celebration
const celebrationModal = document.getElementById('celebration-modal');
const celebrationResults = document.getElementById('celebration-results');
const celebrationClose = document.getElementById('celebration-close');
const confettiContainer = document.getElementById('confetti-container');

// Show celebration modal with results
function showCelebration(players, mode = 'legacy') {
    if (typeof tutorialActive !== 'undefined' && tutorialActive) {
        endGuidedTutorial(true);
    }
    if (!celebrationModal || !celebrationResults) {
        console.error('Celebration modal elements not found');
        return;
    }

    // Sort players appropriately for survival vs legacy mode
    const sortedPlayers = [...players].sort((a, b) => {
        if (mode === 'survival') {
            if (a.eliminated && !b.eliminated) return 1;
            if (!a.eliminated && b.eliminated) return -1;
            if (a.eliminated && b.eliminated && a.eliminationPosition && b.eliminationPosition) {
                return a.eliminationPosition - b.eliminationPosition;
            }
            return (b.timeLeft || 0) - (a.timeLeft || 0);
        }
        return b.score - a.score;
    });

    if (sortedPlayers.length < 2) {
        console.log('Not enough players for celebration');
        return;
    }

    // Build result cards HTML
    let resultsHtml = '';

    // Top 3 players
    const medals = ['🥇', '🥈', '🥉'];
    const positions = ['1st Place - Champion!', '2nd Place - Runner Up', '3rd Place - Bronze'];
    const classes = ['gold', 'silver', 'bronze'];

    for (let i = 0; i < Math.min(3, sortedPlayers.length); i++) {
        const player = sortedPlayers[i];
        const playerType = player.isComputer ? '🤖' : '👤';
        resultsHtml += `
            <div class="result-card ${classes[i]}">
                <span class="result-medal">${medals[i]}</span>
                <div class="result-info">
                    <div class="result-name">${playerType} ${formatPlayerName(player.name)}</div>
                    <div class="result-position">${positions[i]}</div>
                </div>
                <span class="result-score">${formatScore(player.score)}</span>
            </div>
        `;
    }

    // Last place player (only if more than 3 players)
    if (sortedPlayers.length > 3) {
        const lastPlayer = sortedPlayers[sortedPlayers.length - 1];
        const playerType = lastPlayer.isComputer ? '🤖' : '👤';
        resultsHtml += `
            <div class="result-card last-place">
                <span class="result-medal">😢</span>
                <div class="result-info">
                    <div class="result-name">${playerType} ${formatPlayerName(lastPlayer.name)}</div>
                    <div class="result-position">Last Place - Better luck next time!</div>
                </div>
                <span class="result-score">${formatScore(lastPlayer.score)}</span>
            </div>
        `;
    }

    celebrationResults.innerHTML = resultsHtml;

    // Show modal
    celebrationModal.style.display = 'flex';
    setTimeout(() => {
        celebrationModal.classList.add('show');
    }, 10);

    // Create confetti
    createConfetti();
}

// Create confetti particles
function createConfetti() {
    if (!confettiContainer) return;

    confettiContainer.innerHTML = '';

    const colors = ['gold', 'orange', 'blue', 'green', 'pink', 'purple'];
    const shapes = ['square', 'circle', 'rect'];
    const particleCount = 100;

    for (let i = 0; i < particleCount; i++) {
        const confetti = document.createElement('div');
        confetti.className = `confetti ${colors[Math.floor(Math.random() * colors.length)]} ${shapes[Math.floor(Math.random() * shapes.length)]}`;

        // Random position and animation delay
        confetti.style.left = `${Math.random() * 100}%`;
        confetti.style.animationDelay = `${Math.random() * 2}s`;
        confetti.style.animationDuration = `${3 + Math.random() * 2}s`;

        confettiContainer.appendChild(confetti);
    }

    // Clear confetti after animation
    setTimeout(() => {
        confettiContainer.innerHTML = '';
    }, 6000);
}

// Close celebration modal
function closeCelebration() {
    if (!celebrationModal) return;

    celebrationModal.classList.remove('show');
    setTimeout(() => {
        celebrationModal.style.display = 'none';
    }, 500);
}

// Close button handler
if (celebrationClose) {
    celebrationClose.addEventListener('click', closeCelebration);
}

// Also close on backdrop click
if (celebrationModal) {
    celebrationModal.addEventListener('click', (e) => {
        if (e.target === celebrationModal) {
            closeCelebration();
        }
    });
}

// ================= Auth & Permanent Leaderboard Logic =================
let authToken = localStorage.getItem('authToken');
let authUsername = localStorage.getItem('authUsername');
let authElo = localStorage.getItem('authElo');
if (authElo === 'null' || authElo === 'undefined') authElo = null;
let authStats = null;
try {
    const rawStats = localStorage.getItem('authStats');
    if (rawStats) authStats = JSON.parse(rawStats);
} catch (e) {
    authStats = null;
}

let cachedAllTimeLeaderboard = [];

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatTournamentDuration(totalMs) {
    if (!totalMs || totalMs <= 0 || !Number.isFinite(totalMs)) return '-';
    if (totalMs < 60000) {
        return `${Math.max(1, Math.round(totalMs / 1000))}s`;
    }
    const totalMinutes = Math.round(totalMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
    if (hours > 0) return `${hours}h`;
    return `${minutes}m`;
}

function updateAuthUI() {
    const loginContainer = document.getElementById('login-form-container');
    const loggedInContainer = document.getElementById('logged-in-container');
    if (!loginContainer || !loggedInContainer) return;

    if (authToken && authUsername) {
        loginContainer.style.display = 'none';
        loggedInContainer.style.display = 'block';
        document.getElementById('logged-in-username').textContent = authUsername;
        const displayElo = authStats && typeof authStats.elo === 'number'
            ? Math.round(authStats.elo)
            : Math.round(Number(authElo) || 400);
        document.getElementById('logged-in-elo').textContent = displayElo;

        const twinsEl = document.getElementById('logged-in-twins');
        const ttimeEl = document.getElementById('logged-in-ttime');
        const wldEl = document.getElementById('logged-in-wld');
        const avgPosEl = document.getElementById('logged-in-avgpos');
        const wPosEl = document.getElementById('logged-in-wpos');
        if (twinsEl) {
            const tw = authStats ? (authStats.tournamentWins || 0) : 0;
            const tp = authStats ? (authStats.tournamentsPlayed || 0) : 0;
            twinsEl.textContent = `${tw} / ${tp}`;
        }
        if (ttimeEl) {
            ttimeEl.textContent = formatTournamentDuration(authStats ? authStats.totalTournamentTimeMs : 0);
        }
        if (wldEl) {
            const w = authStats ? (authStats.gamesWon || 0) : 0;
            const l = authStats ? (authStats.gamesLost || 0) : 0;
            const d = authStats ? (authStats.gamesDrawn || 0) : 0;
            wldEl.textContent = `${w}-${l}-${d}`;
        }
        if (avgPosEl) {
            avgPosEl.textContent = (authStats && authStats.avgEndingPosition !== null && authStats.avgEndingPosition !== undefined)
                ? authStats.avgEndingPosition.toFixed(1)
                : '-';
        }
        if (wPosEl) {
            wPosEl.textContent = (authStats && authStats.avgWeightedPosition !== null && authStats.avgWeightedPosition !== undefined)
                ? authStats.avgWeightedPosition.toFixed(1)
                : '-';
        }

        document.getElementById('account-btn').textContent = `👤 ${authUsername} (${displayElo})`;

        // Update registration form if not computer
        if (!isComputerCheckbox.checked) {
            playerNameInput.value = authUsername;
            playerNameInput.readOnly = true;
        } else {
            playerNameInput.value = '';
            playerNameInput.readOnly = false;
        }
    } else {
        loginContainer.style.display = 'block';
        loggedInContainer.style.display = 'none';
        document.getElementById('account-btn').textContent = 'Account 👤';

        playerNameInput.readOnly = false;
    }
}

function saveAuthSession(data) {
    authToken = data.token;
    authUsername = data.username;
    authElo = data.elo;
    authStats = data.stats || null;
    localStorage.setItem('authToken', authToken);
    localStorage.setItem('authUsername', authUsername);
    localStorage.setItem('authElo', authElo);
    if (authStats) {
        localStorage.setItem('authStats', JSON.stringify(authStats));
    }
    updateAuthUI();
}

function clearAuthSession() {
    authToken = null;
    authUsername = null;
    authElo = null;
    authStats = null;
    localStorage.removeItem('authToken');
    localStorage.removeItem('authUsername');
    localStorage.removeItem('authElo');
    localStorage.removeItem('authStats');
    playerNameInput.value = '';
    updateAuthUI();
}

async function syncCurrentAccount() {
    if (!authToken) return;
    try {
        const res = await fetch(`${API_URL}/api/me`, {
            headers: { 'Authorization': `Bearer ${authToken}` }
        });
        if (res.status === 401) {
            clearAuthSession();
            return;
        }
        if (res.ok) {
            const data = await res.json();
            if (data && data.success) {
                authUsername = data.username;
                authElo = data.elo;
                authStats = data.stats || authStats;
                localStorage.setItem('authUsername', authUsername);
                localStorage.setItem('authElo', authElo);
                if (authStats) localStorage.setItem('authStats', JSON.stringify(authStats));
                updateAuthUI();
            }
        }
    } catch (err) {
        console.error('Error syncing account:', err);
    }
}

async function handleSignup() {
    clearInlineFeedback(authFeedback);
    const usernameInput = document.getElementById('auth-username');
    const passwordInput = document.getElementById('auth-password');
    const username = usernameInput.value;
    const password = passwordInput.value;

    try {
        const res = await fetch(`${API_URL}/api/signup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, browserId: getBrowserId() })
        });
        const data = await res.json();
        if (data.success) {
            clearInlineFeedback(authFeedback);
            saveAuthSession(data);
            usernameInput.value = '';
            passwordInput.value = '';
            const menu = document.getElementById('account-menu');
            if (menu) menu.classList.remove('show');
            showMessage(`Account "${escapeHtml(data.username)}" created! Shared across TAT & TAT 2.`, 'success');
            refreshAllTimeLeaderboard();
            if (typeof tutorialActive !== 'undefined' && tutorialActive) syncGuidedTutorialState();
        } else {
            const errMsg = data.error || 'Signup failed';
            showMessage(escapeHtml(errMsg), 'error');
            showInlineFeedback(authFeedback, errMsg, 'error');
        }
    } catch (e) {
        console.error(e);
        showMessage('Error connecting to server', 'error');
        showInlineFeedback(authFeedback, 'Error connecting to server', 'error');
    }
}

async function handleLogin() {
    clearInlineFeedback(authFeedback);
    const usernameInput = document.getElementById('auth-username');
    const passwordInput = document.getElementById('auth-password');
    const username = usernameInput.value;
    const password = passwordInput.value;

    try {
        const browserId = getBrowserId();
        const res = await fetch(`${API_URL}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, browserId })
        });
        const data = await res.json();
        if (data.success) {
            clearInlineFeedback(authFeedback);
            saveAuthSession(data);
            usernameInput.value = '';
            passwordInput.value = '';
            const menu = document.getElementById('account-menu');
            if (menu) menu.classList.remove('show');
            showMessage(`Welcome back, ${escapeHtml(data.username)}!`, 'success');
            refreshAllTimeLeaderboard();
            updateStatus();
            if (typeof tutorialActive !== 'undefined' && tutorialActive) syncGuidedTutorialState();
        } else {
            const errMsg = data.error || 'Login failed';
            showMessage(escapeHtml(errMsg), 'error');
            showInlineFeedback(authFeedback, errMsg, 'error');
        }
    } catch (e) {
        console.error(e);
        showMessage('Error connecting to server', 'error');
        showInlineFeedback(authFeedback, 'Error connecting to server', 'error');
    }
}

async function handleLogout() {
    if (authToken) {
        try {
            await fetch(`${API_URL}/api/logout`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${authToken}` }
            });
        } catch (e) {
            console.error('Logout error:', e);
        }
    }
    if (myPlayerName && authUsername && myPlayerName.toLowerCase() === authUsername.toLowerCase()) {
        localStorage.removeItem(STORAGE_KEY);
        myPlayerName = null;
    }
    clearAuthSession();
    const menu = document.getElementById('account-menu');
    if (menu) menu.classList.remove('show');
    showMessage('Logged out', 'success');
    refreshAllTimeLeaderboard();
    updateStatus();
}

function sortLeaderboardEntries(entries, sortBy = 'elo') {
    const copy = [...entries];
    copy.sort((a, b) => {
        if (sortBy === 'tournamentWins') {
            if ((b.tournamentWins || 0) !== (a.tournamentWins || 0)) return (b.tournamentWins || 0) - (a.tournamentWins || 0);
            if ((b.tournamentsPlayed || 0) !== (a.tournamentsPlayed || 0)) return (b.tournamentsPlayed || 0) - (a.tournamentsPlayed || 0);
        } else if (sortBy === 'tournamentTime') {
            if ((b.totalTournamentTimeMs || 0) !== (a.totalTournamentTimeMs || 0)) return (b.totalTournamentTimeMs || 0) - (a.totalTournamentTimeMs || 0);
        } else if (sortBy === 'gamesWon') {
            if ((b.gamesWon || 0) !== (a.gamesWon || 0)) return (b.gamesWon || 0) - (a.gamesWon || 0);
        } else if (sortBy === 'avgPos') {
            const aHas = a.avgEndingPosition !== null && a.avgEndingPosition !== undefined;
            const bHas = b.avgEndingPosition !== null && b.avgEndingPosition !== undefined;
            if (aHas && !bHas) return -1;
            if (!aHas && bHas) return 1;
            if (aHas && bHas && a.avgEndingPosition !== b.avgEndingPosition) {
                return a.avgEndingPosition - b.avgEndingPosition;
            }
        } else if (sortBy === 'avgWeightedPos') {
            const aHas = a.avgWeightedPosition !== null && a.avgWeightedPosition !== undefined;
            const bHas = b.avgWeightedPosition !== null && b.avgWeightedPosition !== undefined;
            if (aHas && !bHas) return -1;
            if (!aHas && bHas) return 1;
            if (aHas && bHas && a.avgWeightedPosition !== b.avgWeightedPosition) {
                return a.avgWeightedPosition - b.avgWeightedPosition;
            }
        }
        if ((b.elo || 0) !== (a.elo || 0)) return (b.elo || 0) - (a.elo || 0);
        if ((b.tournamentWins || 0) !== (a.tournamentWins || 0)) return (b.tournamentWins || 0) - (a.tournamentWins || 0);
        if ((b.gamesWon || 0) !== (a.gamesWon || 0)) return (b.gamesWon || 0) - (a.gamesWon || 0);
        return String(a.username || '').localeCompare(String(b.username || ''));
    });
    return copy;
}

function buildLeaderboardTableHTML(entries) {
    if (!entries || entries.length === 0) {
        return '<p class="empty-state">No accounts registered yet — click Account 👤 to create one!</p>';
    }

    let html = '<table class="alltime-table"><thead><tr>' +
        '<th>#</th>' +
        '<th>Player</th>' +
        '<th class="num">Elo</th>' +
        '<th class="num" title="1st Place Wins / Tournaments Played">🏆 Wins</th>' +
        '<th class="num" title="Total Time in Tournaments">⏱️ Time</th>' +
        '<th class="num" title="Games Won - Lost - Drawn">W-L-D</th>' +
        '<th class="num" title="Average Tournament Ending Position">Avg Pos</th>' +
        '<th class="num" title="Duration-Weighted Average Tournament Ending Position">Wtd Pos</th>' +
        '</tr></thead><tbody>';

    entries.forEach((user, index) => {
        const medal = index === 0 ? '🥇 ' : index === 1 ? '🥈 ' : index === 2 ? '🥉 ' : '';
        const isMe = authUsername && user.username && user.username.toLowerCase() === authUsername.toLowerCase();
        const rowClass = isMe ? ' class="alltime-row-me"' : '';
        const youTag = isMe ? ' <span class="you-pill">You</span>' : '';
        const tWins = user.tournamentWins || 0;
        const tPlayed = user.tournamentsPlayed || 0;
        const tTimeText = formatTournamentDuration(user.totalTournamentTimeMs);
        const w = user.gamesWon || 0;
        const l = user.gamesLost || 0;
        const d = user.gamesDrawn || 0;
        const avgPosText = (user.avgEndingPosition !== null && user.avgEndingPosition !== undefined)
            ? user.avgEndingPosition.toFixed(1)
            : '-';
        const wPosText = (user.avgWeightedPosition !== null && user.avgWeightedPosition !== undefined)
            ? user.avgWeightedPosition.toFixed(1)
            : '-';

        html += `<tr${rowClass}>` +
            `<td class="rank-cell">${medal}#${index + 1}</td>` +
            `<td class="user-cell">${escapeHtml(user.username)}${youTag}</td>` +
            `<td class="num elo-cell">${Math.round(user.elo || 400)}</td>` +
            `<td class="num">${tWins} <span class="muted-sub">/ ${tPlayed}</span></td>` +
            `<td class="num">${tTimeText}</td>` +
            `<td class="num">${w}-${l}-${d}</td>` +
            `<td class="num">${avgPosText}</td>` +
            `<td class="num">${wPosText}</td>` +
            `</tr>`;
    });

    html += '</tbody></table>';
    return html;
}

function renderAllTimeLeaderboardCard() {
    const cardContainer = document.getElementById('alltime-leaderboard');
    if (!cardContainer) return;
    const sortSelect = document.getElementById('alltime-sort');
    const sortBy = sortSelect ? sortSelect.value : 'elo';
    const sorted = sortLeaderboardEntries(cachedAllTimeLeaderboard, sortBy);
    setHTML(cardContainer, buildLeaderboardTableHTML(sorted));
}

function renderAllTimeLeaderboardModal() {
    const modalList = document.getElementById('leaderboard-list');
    if (!modalList) return;
    const modalSortSelect = document.getElementById('alltime-modal-sort');
    const cardSortSelect = document.getElementById('alltime-sort');
    const sortBy = modalSortSelect ? modalSortSelect.value : (cardSortSelect ? cardSortSelect.value : 'elo');
    const sorted = sortLeaderboardEntries(cachedAllTimeLeaderboard, sortBy);
    setHTML(modalList, buildLeaderboardTableHTML(sorted));
}

async function refreshAllTimeLeaderboard() {
    try {
        const res = await fetch(`${API_URL}/api/leaderboard`);
        if (!res.ok) return;
        const data = await res.json();
        if (!Array.isArray(data)) return;

        cachedAllTimeLeaderboard = data;

        if (authUsername) {
            const me = data.find(u => u.username && u.username.toLowerCase() === authUsername.toLowerCase());
            if (me) {
                authElo = me.elo;
                authStats = me;
                localStorage.setItem('authElo', authElo);
                localStorage.setItem('authStats', JSON.stringify(authStats));
                updateAuthUI();
            }
        }

        renderAllTimeLeaderboardCard();

        const modal = document.getElementById('leaderboard-modal');
        if (modal && modal.style.display === 'flex') {
            renderAllTimeLeaderboardModal();
        }
    } catch (e) {
        console.error('Error refreshing permanent leaderboard:', e);
    }
}

async function openLeaderboard() {
    const modal = document.getElementById('leaderboard-modal');
    const list = document.getElementById('leaderboard-list');
    list.innerHTML = 'Loading...';
    modal.style.display = 'flex';

    await refreshAllTimeLeaderboard();
    renderAllTimeLeaderboardModal();
}

function closeLeaderboard() {
    document.getElementById('leaderboard-modal').style.display = 'none';
}

const allTimeSortSelect = document.getElementById('alltime-sort');
if (allTimeSortSelect) {
    allTimeSortSelect.addEventListener('change', renderAllTimeLeaderboardCard);
}
const allTimeModalSortSelect = document.getElementById('alltime-modal-sort');
if (allTimeModalSortSelect) {
    allTimeModalSortSelect.addEventListener('change', renderAllTimeLeaderboardModal);
}

// Call updateAuthUI, restore setup, sync session, and start permanent leaderboard polling
updateAuthUI();
restoreSavedFormSetup();
syncCurrentAccount();
refreshAllTimeLeaderboard();
setInterval(refreshAllTimeLeaderboard, 10000);

// ================= Getting Started Guide & Interactive Guided Tutorial =================

const GS_HIDDEN_KEY = 'tat2_getting_started_hidden';
const TUTORIAL_DONE_KEY = 'tat2_tutorial_completed';
const GENERAL_INFO_COLLAPSED_KEY = 'tat2_general_info_collapsed';

let tutorialActive = false;
let tutorialStepIndex = 0;
let tutorialAutoAdvanceTimer = null;
let tutorialRafId = null;
let tutorialPostScrollTimer = null;
let tutorialStatusOverride = null;

function isHumanRegistered() {
    if (!myPlayerName) return false;
    return currentPlayers.some(p => p.name && p.name.toLowerCase() === myPlayerName.toLowerCase());
}

function initGettingStartedVisibility() {
    const card = document.getElementById('getting-started-card');
    const restoreWrap = document.getElementById('gs-restore-wrap');
    if (!card || !restoreWrap) return;
    const isHidden = localStorage.getItem(GS_HIDDEN_KEY) === 'true';
    card.style.display = isHidden ? 'none' : '';
    restoreWrap.style.display = isHidden ? 'flex' : 'none';
}

window.dismissGettingStarted = () => {
    const card = document.getElementById('getting-started-card');
    const restoreWrap = document.getElementById('gs-restore-wrap');
    if (card) card.style.display = 'none';
    if (restoreWrap) restoreWrap.style.display = 'flex';
    localStorage.setItem(GS_HIDDEN_KEY, 'true');
};

window.restoreGettingStarted = () => {
    const card = document.getElementById('getting-started-card');
    const restoreWrap = document.getElementById('gs-restore-wrap');
    if (card) card.style.display = '';
    if (restoreWrap) restoreWrap.style.display = 'none';
    localStorage.setItem(GS_HIDDEN_KEY, 'false');
    updateGettingStartedChecklist();
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

window.focusDashboardSection = (cardId, inputSelector) => {
    const card = document.getElementById(cardId);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('tutorial-pulse-focus');
    setTimeout(() => {
        if (!tutorialActive || !card.classList.contains('tutorial-spotlight')) {
            card.classList.remove('tutorial-pulse-focus');
        }
    }, 1600);
    if (inputSelector) {
        const target = card.querySelector(inputSelector);
        if (target && !target.disabled && !target.readOnly) {
            setTimeout(() => {
                try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
            }, 350);
        }
    }
};

window.openHowToModal = () => {
    const modal = document.getElementById('howto-modal');
    if (modal) modal.style.display = 'flex';
};

window.closeHowToModal = () => {
    const modal = document.getElementById('howto-modal');
    if (modal) modal.style.display = 'none';
};

function setElementTextIfChanged(id, text) {
    const el = document.getElementById(id);
    if (el && el.textContent !== text) el.textContent = text;
}

function updateGettingStartedChecklist() {
    const step1Done = isHumanRegistered();
    const step2Done = currentPlayers.length >= 2;
    const isRunning = Boolean(latestStatusData && latestStatusData.isRunning);
    const isFinished = !isRunning && Boolean(latestStatusData && latestStatusData.startTime && latestStatusData.durationLimit > 0);
    const offersCount = (latestStatusData && Array.isArray(latestStatusData.offers)) ? latestStatusData.offers.length : 0;
    const step3Done = isRunning;
    const step4Done = isRunning && (latestActiveGamesCount > 0 || offersCount > 0);

    setElementTextIfChanged('gs-status-1', step1Done ? `✓ ${myPlayerName}` : 'To Do');
    setElementTextIfChanged('gs-status-2', step2Done ? `✓ ${currentPlayers.length} Players` : `${currentPlayers.length} / 2 Players`);
    setElementTextIfChanged('gs-status-3', step3Done ? '✓ Running' : (isFinished ? 'Finished' : 'Not Started'));
    setElementTextIfChanged(
        'gs-status-4',
        step4Done
            ? (latestActiveGamesCount > 0 ? `✓ ${latestActiveGamesCount} Active` : `✓ ${offersCount} Offer${offersCount === 1 ? '' : 's'}`)
            : 'Waiting'
    );

    const states = [step1Done, step2Done, step3Done, step4Done];
    const firstIncomplete = states.findIndex(done => !done);
    states.forEach((done, idx) => {
        const stepEl = document.getElementById(`gs-step-${idx + 1}`);
        if (!stepEl) return;
        stepEl.classList.toggle('done', done);
        stepEl.classList.toggle('current', !done && idx === firstIncomplete);
    });
}

function clearTutorialAutoAdvance() {
    if (tutorialAutoAdvanceTimer) {
        clearTimeout(tutorialAutoAdvanceTimer);
        tutorialAutoAdvanceTimer = null;
    }
    tutorialStatusOverride = null;
}

function setTutorialStatusOverride(text, cssClass = 'status-ready') {
    tutorialStatusOverride = { text, cssClass };
    const statusEl = document.getElementById('tutorial-live-status');
    if (statusEl) {
        statusEl.textContent = text;
        statusEl.className = `tutorial-live-status ${cssClass}`;
    }
}

function scheduleTutorialAutoAdvance(expectedFromStep, nextStep, delayMs = 700) {
    if (tutorialAutoAdvanceTimer) clearTimeout(tutorialAutoAdvanceTimer);
    tutorialAutoAdvanceTimer = setTimeout(() => {
        tutorialAutoAdvanceTimer = null;
        tutorialStatusOverride = null;
        if (tutorialActive && tutorialStepIndex === expectedFromStep) {
            goToTutorialStep(nextStep);
        }
    }, delayMs);
}

function clearTutorialHighlights() {
    document.querySelectorAll('.tutorial-spotlight').forEach(el => el.classList.remove('tutorial-spotlight'));
    document.querySelectorAll('.tutorial-pulse-focus').forEach(el => el.classList.remove('tutorial-pulse-focus'));
}

function findTutorialStepIndex(stepKey) {
    return getTutorialSteps().findIndex(s => s.key === stepKey);
}

function getCurrentTutorialStepKey() {
    const steps = getTutorialSteps();
    const step = steps[tutorialStepIndex];
    return step ? step.key : null;
}

function advanceTutorialFromKey(expectedKey, nextKey, statusText, delayMs = 700) {
    if (typeof tutorialActive === 'undefined' || !tutorialActive) return;
    if (getCurrentTutorialStepKey() !== expectedKey) return;
    const nextIdx = findTutorialStepIndex(nextKey);
    if (nextIdx < 0) return;
    setTutorialStatusOverride(statusText, 'status-ready');
    scheduleTutorialAutoAdvance(tutorialStepIndex, nextIdx, delayMs);
}

function isBannerVisible(id) {
    const el = document.getElementById(id);
    return Boolean(el && el.style.display !== 'none' && el.offsetParent !== null);
}

function getTutorialSteps() {
    const humanReg = isHumanRegistered();
    const playerCount = currentPlayers.length;
    const isRunning = Boolean(latestStatusData && latestStatusData.isRunning);
    const offers = (latestStatusData && Array.isArray(latestStatusData.offers)) ? latestStatusData.offers : [];

    const acceptableOffers = offers.filter(o => {
        if (!humanReg) return false;
        const alreadyAccepted = Array.isArray(o.acceptedBy)
            ? o.acceptedBy.includes(myPlayerName)
            : (o.creator === myPlayerName || o.player === myPlayerName);
        if (alreadyAccepted) return false;
        return !o.targets || o.targets.length === 0 || o.targets.includes('Any') || o.targets.includes(myPlayerName);
    });
    const myPostedOffer = humanReg
        ? offers.find(o => o.creator === myPlayerName || o.player === myPlayerName || (Array.isArray(o.acceptedBy) && o.acceptedBy.includes(myPlayerName)))
        : null;

    const startSpotlights = ['start-card'];
    if (isBannerVisible('finished-tournament-banner')) startSpotlights.push('finished-tournament-banner');
    if (isBannerVisible('restore-setup-banner')) startSpotlights.push('restore-setup-banner');

    return [
        {
            key: 'overview_bar',
            title: 'Top Bar, Theme Toggle & Shared Accounts',
            spotlightIds: ['top-bar-card'],
            wideTopCoach: false,
            focusSelectors: ['#theme-toggle-btn', '#account-btn', '#alltime-nav-btn'],
            bodyHtml: `
                <ul>
                    <li><strong>🌓 Theme:</strong> Switch between Brutalist Light &amp; Dark themes anytime.</li>
                    <li><strong>Account 👤:</strong> Sign Up or Log In with a permanent account shared across <strong>TAT &amp; TAT 2</strong> (tracks Elo, W-L-D, 🏆 Wins, Tourney Time, Avg Pos &amp; Avg Wtd Pos) — or play as a guest (1 human per browser/device).</li>
                    <li><strong>Quick Controls:</strong> <strong>All-Time Leaderboard 🏆</strong>, <strong>How to Play 📖</strong>, <strong>General Info ℹ️</strong>, <strong>Report Issue</strong>, <strong>Clear Scores</strong> (keeps players), and <strong>Reset Tournament</strong> (saves your roster for 1-click restore).</li>
                </ul>
            `,
            status: (authToken && authUsername)
                ? { text: `✅ Logged in as ${authUsername} — permanent stats active! Click Next Step →`, cls: 'status-ready' }
                : { text: '💡 Playing as Guest — log in via Account 👤 above, or click Next Step →', cls: 'status-waiting' },
            nextLabel: 'Next: Register Player →',
            nextDisabled: false,
            isComplete: true
        },
        {
            key: 'register_self',
            title: 'Register Yourself (Human Player)',
            spotlightIds: ['register-card'],
            focusSelectors: humanReg ? [] : (isComputerCheckbox && isComputerCheckbox.checked ? ['#is-computer'] : ['#player-name', '#register-form button[type="submit"]']),
            bodyHtml: `
                <ul>
                    <li>Enter your name in <strong>Player Name</strong> (auto-filled when logged into an account).</li>
                    <li>Keep <strong>Computer Player</strong> unchecked for yourself — <strong>1 human per browser/device</strong>, and refreshing auto-resyncs your registration.</li>
                    <li>Click <strong>Register</strong> to join, or skip if running an all-bot tournament.</li>
                </ul>
            `,
            status: humanReg
                ? { text: `✅ Registered as ${myPlayerName}! Click Next Step → to add opponents.`, cls: 'status-ready' }
                : (isComputerCheckbox && isComputerCheckbox.checked
                    ? { text: '⚠️ Uncheck "Computer Player" first to register yourself as a human!', cls: 'status-warn' }
                    : { text: '👉 Type your name in Player Name and click Register.', cls: 'status-waiting' }),
            nextLabel: humanReg ? 'Next: Add Opponents →' : 'Skip (Bots Only) →',
            nextDisabled: false,
            isComplete: humanReg
        },
        {
            key: 'add_opponents',
            title: 'Add AI Bots & Opponents (2P, 3P & 4P)',
            spotlightIds: ['register-card'],
            focusSelectors: playerCount < 2 ? ['#default-register-btn', '.computer-player-row'] : [],
            bodyHtml: `
                <p>Minimums: <strong>2+ players</strong> for 2P (<code>Standard</code>, <code>2-Hex</code>, <code>6×6</code>, <code>4×4</code>), <strong>3+</strong> for <strong>3-Player Hex</strong>, and <strong>4+</strong> for <strong>4-Player (Cross)</strong>.</p>
                <ol>
                    <li><strong>Default Register:</strong> 1-click pack of 6 starter bots (<code>cpu -1</code>, <code>-0.5</code>, <code>0</code>, <code>0.5</code>, <code>1</code>, <code>2</code>).</li>
                    <li><strong>Custom AI Bot:</strong> Check <strong>Computer Player</strong>, choose Level <code>-1</code> (200 Elo Random) to Level <code>25</code> (3680 Elo Stockfish/Fairy-Stockfish), name it, and click <strong>Register</strong>.</li>
                    <li><strong>Friends:</strong> Have friends open this URL on their own devices and register — watch the live roster list update below.</li>
                </ol>
            `,
            status: (() => {
                if (playerCount < 2) {
                    return { text: `⏳ ${playerCount} / 2 minimum players registered — add at least ${2 - playerCount} more!`, cls: 'status-waiting' };
                }
                const ready2p = '2P ✅';
                const ready3p = playerCount >= 3 ? '3P Hex ✅' : `3P Hex (${playerCount}/3)`;
                const ready4p = playerCount >= 4 ? '4P Cross ✅' : `4P Cross (${playerCount}/4)`;
                return { text: `✅ ${playerCount} players ready — ${ready2p} · ${ready3p} · ${ready4p}.`, cls: 'status-ready' };
            })(),
            nextLabel: 'Next: Modes & Start →',
            nextDisabled: playerCount < 2,
            isComplete: playerCount >= 2
        },
        {
            key: 'modes_and_start',
            title: 'Tournament Modes, Geometries/Variants & Time Controls',
            spotlightIds: startSpotlights,
            focusSelectors: isRunning ? [] : ['#tournament-mode', '#duration-minutes', '#start-form button[type="submit"]'],
            bodyHtml: `
                <ul>
                    <li><strong>Survival vs. Legacy:</strong> <strong>Survival</strong> gives each player a personal clock (win games to earn <code>1.5×–3×</code> survival time; <code>00:00</code> eliminates until 1 survivor wins). <strong>Legacy</strong> uses one shared countdown (<code>3×/4.5×/6×</code> win points; unfinished clocked games go to higher game clock, Kung Fu draws).</li>
                    <li><strong>Geometries &amp; Variants:</strong> Toggle <strong>Allow Variants</strong> to pick from all <strong>7 Board Geometries</strong> &amp; <strong>7 Normal Variants</strong> (click any <strong>ℹ️</strong> chip to read rules).</li>
                    <li><strong>Live Updates, Extensions &amp; Rematches:</strong> Edit settings mid-tournament with <strong>Update Tournament</strong> or add time (<code>+5m</code> / <code>+15m</code> / <code>+30m</code>). After finishing or resetting, use <strong>🔄 Rematch (Same Players)</strong>, <strong>⏱️ Continue (+15m)</strong>, or <strong>Restore Previous Setup</strong>.</li>
                </ul>
            `,
            status: isRunning
                ? { text: `🎉 Tournament is LIVE (${formatTime(latestStatusData.remainingTime)} left)! Click Next Step →`, cls: 'status-ready' }
                : { text: '👉 Choose your mode, duration & allowed variants, then click Start Tournament.', cls: 'status-waiting' },
            nextLabel: 'Next: Custom Offers →',
            nextDisabled: !isRunning,
            isComplete: isRunning
        },
        {
            key: 'create_offers',
            title: 'Create Custom Game Offers & Stack Variants',
            spotlightIds: ['create-offer-card'],
            wideTopCoach: true,
            focusSelectors: ['#offer-time-control', '#create-offer-form button[type="submit"]'],
            bodyHtml: `
                <div class="tutorial-grid-3">
                    <div class="tutorial-option-card">
                        <strong class="option-heading">⏱️ Clocks &amp; Targets</strong>
                        Choose <code>1m–90m</code>, multi-stage <strong>Classical</strong> or <strong>USCF</strong>, and per-move <strong>Increment (sec)</strong> (<code>30m+</code> enables move confirmation). Use <strong>Target Players</strong> (<code>Any</code> or <code>Cmd/Ctrl</code>-click rivals).
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">⬛ Geometry + Combos</strong>
                        Pick 1 <strong>Board Geometry</strong> (<code>Standard 8×8</code>, <code>4P Cross</code>, <code>3-Hex</code>, <code>2-Hex</code>, <code>6×6</code> + <em>Same color bishops</em>, <code>4×4</code> + <em>Fill center with pawns</em>) and stack <strong>multiple Normal Variants</strong>!
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">⚙️ Variant Settings</strong>
                        <strong>Freestyle</strong> <code>Pos ID (0–959)</code>, <strong>Kung Fu</strong> <code>Cooldown (1–60s)</code>, <strong>Secret Chess</strong> (set <strong>at least 1</strong> Secret Queen, King, or Queen Elizabeth!), plus <strong>Crazyhouse</strong>, <strong>KOTH</strong>, <strong>Atomic</strong> &amp; <strong>Fog of War</strong>. Live rule preview appears below.
                    </div>
                </div>
            `,
            status: (() => {
                if (myPostedOffer) return { text: '✅ Your offer is posted! Click Next Step → to inspect Open Offers & Lobbies.', cls: 'status-ready' };
                if (latestActiveGamesCount > 0) return { text: `✅ ${latestActiveGamesCount} active game${latestActiveGamesCount === 1 ? '' : 's'} running — click Next Step → for Open Offers & Lobbies.`, cls: 'status-ready' };
                return { text: '💡 Configure a custom match and click Post Offer (or click Next Step → to explore Open Offers).', cls: 'status-waiting' };
            })(),
            nextLabel: 'Next: Open Offers & Lobbies →',
            nextDisabled: false,
            isComplete: Boolean(myPostedOffer) || latestActiveGamesCount > 0
        },
        {
            key: 'open_offers',
            title: 'Open Offers, 10s Human Priority & 3P/4P Lobbies',
            spotlightIds: ['open-offers-card', 'create-offer-card'],
            wideTopCoach: true,
            focusSelectors: acceptableOffers.length > 0 ? ['#open-offers .btn-success'] : ['#create-offer-form button[type="submit"]'],
            bodyHtml: `
                <div class="tutorial-dual-options">
                    <div class="tutorial-option-card">
                        <strong class="option-heading">📢 10s Human Priority &amp; 1v1 Offers</strong>
                        Humans get a <strong>10-second priority head start</strong> on new offers before AI bots can accept! Click <strong>Accept as &lt;Name&gt;</strong> on any 2P offer to jump straight onto the board.
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">👥 3-Player (3/3) &amp; 4-Player (4/4) Lobbies</strong>
                        Multi-player offers show a live lobby roster (<code>1/3</code>, <code>2/4</code>...) as humans &amp; bots join, automatically launching everyone's board once full. Posting a new 1v1 offer replaces your old one.
                    </div>
                </div>
            `,
            status: (() => {
                if (myPostedOffer) return { text: '⏳ Your offer is live! Waiting for opponent(s) to join (or click Next Step → for board controls).', cls: 'status-ready' };
                if (acceptableOffers.length > 0) return { text: `✅ ${acceptableOffers.length} open offer${acceptableOffers.length === 1 ? '' : 's'} ready to accept on the right!`, cls: 'status-ready' };
                if (isRunning) return { text: '💡 Post an offer on the left or wait a moment for bot offers to appear on the right.', cls: 'status-waiting' };
                return { text: '👉 Start the tournament first to unlock Open Offers.', cls: 'status-waiting' };
            })(),
            nextLabel: 'Next: Board & Spectating →',
            nextDisabled: false,
            isComplete: isRunning && (latestActiveGamesCount > 0 || offers.length > 0)
        },
        {
            key: 'board_and_spectate',
            title: 'In-Game Board Tools, Variant Mechanics & Spectating',
            spotlightIds: ['active-games-card'],
            wideTopCoach: true,
            focusSelectors: ['#active-games a', '#active-games button'],
            bodyHtml: `
                <div class="tutorial-grid-3">
                    <div class="tutorial-option-card">
                        <strong class="option-heading">👁️ Live Games &amp; Spectating</strong>
                        Rejoin your active match anytime, or click <strong>👁️ Watch</strong> to spectate read-only — moves, draw &amp; resign stay locked; unrevealed <strong>Secret Chess</strong> roles stay masked, and <strong>Fog of War</strong> masks non-visible squares from active players.
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">♟️ Board Controls (game.html)</strong>
                        <strong>Variant Rule Banner</strong>, <strong>Live Engine Eval Bar</strong>, drag-or-click moves (click King onto Rook to castle), <strong>Move History</strong> (<code>⏮ ◀ ▶ ⏭</code> &amp; arrow keys), <code>&lt; 3m</code> Time Scramble alert, Flip Board, Offer Draw, Resign &amp; Report Issue.
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">⚡ Variant Actions In-Game</strong>
                        <strong>Secret Chess</strong> setup card (or <strong>🎲 Auto-Assign &amp; Start</strong>), <strong>Crazyhouse</strong> <code>🏠 Drop</code> pocket reserves, <strong>Kung Fu</strong> real-time cooldown bars, <strong>KOTH</strong> green hill squares, and <strong>3P/4P</strong> turn &amp; elimination sidebar.
                    </div>
                </div>
            `,
            status: latestActiveGamesCount > 0
                ? { text: `✅ ${latestActiveGamesCount} game${latestActiveGamesCount === 1 ? '' : 's'} live below — click to play or 👁️ Watch!`, cls: 'status-ready' }
                : { text: '💡 Games in progress appear right here once an offer is accepted or a lobby fills.', cls: 'status-waiting' },
            nextLabel: 'Next: Scoring & Full Guide →',
            nextDisabled: false,
            isComplete: true
        },
        {
            key: 'standings_and_guide',
            title: 'Scoring Multipliers, All-Time Leaderboard & Full Guide',
            spotlightIds: ['standings-card', 'alltime-leaderboard-card', 'general-info-card'],
            wideTopCoach: true,
            focusSelectors: ['#alltime-sort'],
            bodyHtml: `
                <div class="tutorial-grid-3">
                    <div class="tutorial-option-card">
                        <strong class="option-heading">🏆 Scoring &amp; Multipliers</strong>
                        Legacy wins earn <code>3×</code> duration (<code>4.5×</code> 3P, <code>6×</code> 4P) &amp; draws <code>1×</code>; Survival wins add <code>1.5×–3×</code> time — scaled by <strong>Underdog ELO</strong> (up to <code>1.40×</code>), <strong>Top-Opponent</strong> (<code>1.24×</code>), <strong>Game Length</strong> (<code>1.50×</code>) &amp; <strong>Variant Bonus</strong> (<code>1.20×</code>).
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">👑 Shared All-Time Leaderboard</strong>
                        Permanent stats across <strong>TAT &amp; TAT 2</strong> — sort right here (or from the top bar) by <strong>Elo</strong>, <strong>Tourney Wins</strong>, <strong>Tourney Time</strong>, <strong>Game Wins</strong>, <strong>Avg Finish</strong>, or <strong>Avg Wtd Pos</strong>.
                    </div>
                    <div class="tutorial-option-card">
                        <strong class="option-heading">ℹ️ General Info &amp; 13 Cards</strong>
                        Scroll down through the expanded guide below anytime for full rules on Survival, Legacy, and every Board Geometry &amp; Chess Variant in Chess TAT 2!
                    </div>
                </div>
            `,
            status: { text: "🚀 You've toured everything in Chess TAT 2 — good luck & have fun!", cls: 'status-ready' },
            nextLabel: '🎉 Finish Tutorial',
            nextDisabled: false,
            isComplete: true
        }
    ];
}

function renderTutorialDots(steps) {
    const dotsEl = document.getElementById('tutorial-step-dots');
    if (!dotsEl) return;
    dotsEl.innerHTML = steps.map((step, idx) => {
        const classes = ['tutorial-dot'];
        if (idx === tutorialStepIndex) classes.push('active');
        else if (step.isComplete) classes.push('done');
        return `<button type="button" class="${classes.join(' ')}" role="tab" aria-selected="${idx === tutorialStepIndex}" aria-label="Go to step ${idx + 1}: ${escapeHtml(step.title)}" onclick="goToTutorialStep(${idx})"></button>`;
    }).join('');
}

function renderTutorialHelperRow() {
    const helperRow = document.getElementById('tutorial-helper-row');
    if (!helperRow) return;
    const buttons = [];
    const currentKey = getCurrentTutorialStepKey();
    if (currentKey === 'overview_bar' || currentKey === 'register_self') {
        if (latestStatusData && latestStatusData.isRunning) {
            const openIdx = findTutorialStepIndex('open_offers');
            if (openIdx >= 0) {
                buttons.push(`<button type="button" class="tutorial-helper-link" onclick="goToTutorialStep(${openIdx})">Jump to Step ${openIdx + 1} (Open Offers) →</button>`);
            }
        } else if (isHumanRegistered() && currentPlayers.length >= 2) {
            const startIdx = findTutorialStepIndex('modes_and_start');
            if (startIdx >= 0) {
                buttons.push(`<button type="button" class="tutorial-helper-link" onclick="goToTutorialStep(${startIdx})">Jump to Step ${startIdx + 1} (Start Tournament) →</button>`);
            }
        } else if (currentKey === 'overview_bar') {
            const regIdx = findTutorialStepIndex('register_self');
            if (regIdx >= 0) {
                buttons.push(`<button type="button" class="tutorial-helper-link" onclick="goToTutorialStep(${regIdx})">Jump to Step ${regIdx + 1} (Register) →</button>`);
            }
        }
        if (currentPlayers.length > 0 || (latestStatusData && latestStatusData.isRunning)) {
            buttons.push(`<button type="button" class="tutorial-helper-link" onclick="if(resetBtn) resetBtn.click()">Want a blank slate? Reset Tournament</button>`);
        }
    }
    const html = buttons.join('');
    if (helperRow._lastHtml !== html) {
        helperRow.innerHTML = html;
        helperRow._lastHtml = html;
    }
}

function positionTutorialCoach() {
    if (!tutorialActive) return;
    const coachEl = document.getElementById('tutorial-coach');
    if (!coachEl || coachEl.style.display === 'none') return;

    const spotlights = Array.from(document.querySelectorAll('.card.tutorial-spotlight')).filter(el => el.offsetParent !== null);
    const step = getTutorialSteps()[tutorialStepIndex];

    if (window.innerWidth < 900 || spotlights.length === 0) {
        coachEl.classList.remove('coach-wide-top');
        document.body.classList.remove('tutorial-active-top');
        coachEl.classList.add('docked-mobile');
        document.body.classList.add('tutorial-active-docked');
        coachEl.style.left = '';
        coachEl.style.top = '';
        return;
    }

    if (step && step.wideTopCoach) {
        coachEl.classList.remove('docked-mobile');
        document.body.classList.remove('tutorial-active-docked');
        coachEl.classList.add('coach-wide-top');
        document.body.classList.add('tutorial-active-top');
        coachEl.style.left = '';
        coachEl.style.top = '';
        return;
    }

    coachEl.classList.remove('docked-mobile', 'coach-wide-top');
    document.body.classList.remove('tutorial-active-docked', 'tutorial-active-top');

    const target = spotlights.reduce((acc, el) => {
        const r = el.getBoundingClientRect();
        return {
            top: Math.min(acc.top, r.top),
            left: Math.min(acc.left, r.left),
            right: Math.max(acc.right, r.right),
            bottom: Math.max(acc.bottom, r.bottom)
        };
    }, { top: Infinity, left: Infinity, right: -Infinity, bottom: -Infinity });

    const coachRect = coachEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 20;
    const margin = 16;
    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

    let placed = null;
    if (target.right + gap + coachRect.width <= vw - margin) {
        placed = { left: target.right + gap, top: clamp(target.top, margin, Math.max(margin, vh - coachRect.height - margin)) };
    } else if (target.left - gap - coachRect.width >= margin) {
        placed = { left: target.left - gap - coachRect.width, top: clamp(target.top, margin, Math.max(margin, vh - coachRect.height - margin)) };
    } else if (target.top - gap - coachRect.height >= margin) {
        placed = { left: clamp(target.left, margin, Math.max(margin, vw - coachRect.width - margin)), top: target.top - gap - coachRect.height };
    } else if (target.bottom + gap + coachRect.height <= vh - margin) {
        placed = { left: clamp(target.left, margin, Math.max(margin, vw - coachRect.width - margin)), top: target.bottom + gap };
    }

    if (placed) {
        coachEl.style.left = `${Math.round(placed.left)}px`;
        coachEl.style.top = `${Math.round(placed.top)}px`;
    } else {
        coachEl.classList.add('docked-mobile');
        document.body.classList.add('tutorial-active-docked');
        coachEl.style.left = '';
        coachEl.style.top = '';
    }
}

function scheduleTutorialPosition() {
    if (!tutorialActive || tutorialRafId) return;
    tutorialRafId = requestAnimationFrame(() => {
        tutorialRafId = null;
        positionTutorialCoach();
    });
}

function applyTutorialVisuals(step, shouldScroll = false) {
    clearTutorialHighlights();
    const firstCard = step.spotlightIds.map(id => document.getElementById(id)).find(Boolean);
    step.spotlightIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('tutorial-spotlight');
    });
    (step.focusSelectors || []).forEach(sel => {
        const el = document.querySelector(sel);
        if (el) el.classList.add('tutorial-pulse-focus');
    });
    if (shouldScroll && firstCard) {
        if (window.innerWidth < 900) {
            const r = firstCard.getBoundingClientRect();
            window.scrollTo({ top: Math.max(0, window.scrollY + r.top - 20), behavior: 'smooth' });
        } else if (step.wideTopCoach) {
            const coachEl = document.getElementById('tutorial-coach');
            const coachBottom = coachEl ? coachEl.getBoundingClientRect().bottom : 220;
            const r = firstCard.getBoundingClientRect();
            window.scrollTo({ top: Math.max(0, window.scrollY + r.top - (coachBottom + 22)), behavior: 'smooth' });
        } else {
            firstCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (tutorialPostScrollTimer) clearTimeout(tutorialPostScrollTimer);
        tutorialPostScrollTimer = setTimeout(() => {
            tutorialPostScrollTimer = null;
            positionTutorialCoach();
        }, 350);
    }
}

function syncGuidedTutorialState(options = {}) {
    if (!tutorialActive) return;
    const steps = getTutorialSteps();
    const step = steps[tutorialStepIndex];
    if (!step) return;

    setElementTextIfChanged('tutorial-step-badge', `Step ${tutorialStepIndex + 1} of ${steps.length}`);
    setElementTextIfChanged('tutorial-step-title', step.title);

    const bodyEl = document.getElementById('tutorial-step-body');
    if (bodyEl && bodyEl._lastHtml !== step.bodyHtml) {
        bodyEl.innerHTML = step.bodyHtml;
        bodyEl._lastHtml = step.bodyHtml;
    }

    const statusEl = document.getElementById('tutorial-live-status');
    if (statusEl && !tutorialStatusOverride) {
        if (statusEl.textContent !== step.status.text) statusEl.textContent = step.status.text;
        const desiredClass = `tutorial-live-status ${step.status.cls}`;
        if (statusEl.className !== desiredClass) statusEl.className = desiredClass;
    }

    renderTutorialDots(steps);
    renderTutorialHelperRow();

    const prevBtn = document.getElementById('tutorial-prev-btn');
    const nextBtn = document.getElementById('tutorial-next-btn');
    if (prevBtn) prevBtn.disabled = tutorialStepIndex === 0;
    if (nextBtn) {
        nextBtn.textContent = step.nextLabel;
        nextBtn.disabled = Boolean(step.nextDisabled);
    }

    if (options.shouldScroll && step.key === 'standings_and_guide' && typeof setGeneralInfoCollapsed === 'function') {
        setGeneralInfoCollapsed(false);
    }
    positionTutorialCoach();
    applyTutorialVisuals(step, Boolean(options.shouldScroll));
    positionTutorialCoach();
}

window.goToTutorialStep = (index) => {
    clearTutorialAutoAdvance();
    const total = getTutorialSteps().length;
    tutorialStepIndex = Math.max(0, Math.min(total - 1, index));
    syncGuidedTutorialState({ shouldScroll: true });
};

window.startGuidedTutorial = (startIndex = 0) => {
    clearTutorialAutoAdvance();
    tutorialActive = true;
    tutorialStepIndex = Math.max(0, Math.min(getTutorialSteps().length - 1, startIndex));

    const backdrop = document.getElementById('tutorial-backdrop');
    const coach = document.getElementById('tutorial-coach');
    if (backdrop) backdrop.style.display = 'block';
    if (coach) coach.style.display = 'flex';
    document.body.classList.add('tutorial-active');

    window.addEventListener('scroll', scheduleTutorialPosition, { passive: true });
    window.addEventListener('resize', scheduleTutorialPosition, { passive: true });
    syncGuidedTutorialState({ shouldScroll: true });
};

window.nextTutorialStep = () => {
    clearTutorialAutoAdvance();
    const total = getTutorialSteps().length;
    if (tutorialStepIndex >= total - 1) {
        endGuidedTutorial(true);
        showMessage('🎉 Tutorial complete! Have fun in Chess TAT 2!', 'success');
        return;
    }
    goToTutorialStep(tutorialStepIndex + 1);
};

window.prevTutorialStep = () => {
    clearTutorialAutoAdvance();
    if (tutorialStepIndex > 0) goToTutorialStep(tutorialStepIndex - 1);
};

window.endGuidedTutorial = (markCompleted = false) => {
    clearTutorialAutoAdvance();
    if (tutorialPostScrollTimer) { clearTimeout(tutorialPostScrollTimer); tutorialPostScrollTimer = null; }
    if (tutorialRafId) { cancelAnimationFrame(tutorialRafId); tutorialRafId = null; }
    tutorialActive = false;
    clearTutorialHighlights();

    const backdrop = document.getElementById('tutorial-backdrop');
    const coach = document.getElementById('tutorial-coach');
    if (backdrop) backdrop.style.display = 'none';
    if (coach) {
        coach.style.display = 'none';
        coach.classList.remove('docked-mobile', 'coach-wide-top');
    }
    document.body.classList.remove('tutorial-active-docked', 'tutorial-active-top', 'tutorial-active');
    window.removeEventListener('scroll', scheduleTutorialPosition);
    window.removeEventListener('resize', scheduleTutorialPosition);

    if (markCompleted) localStorage.setItem(TUTORIAL_DONE_KEY, 'true');
};

document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const howtoModal = document.getElementById('howto-modal');
    const lbModal = document.getElementById('leaderboard-modal');
    if (howtoModal && howtoModal.style.display === 'flex') closeHowToModal();
    else if (lbModal && lbModal.style.display === 'flex') closeLeaderboard();
    else if (celebrationModal && celebrationModal.classList.contains('show')) closeCelebration();
    else if (tutorialActive) endGuidedTutorial(false);
});

function setGeneralInfoCollapsed(collapsed) {
    const body = document.getElementById('general-info-body');
    const toggleBtn = document.getElementById('general-info-toggle-btn');
    if (body) body.classList.toggle('collapsed', collapsed);
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        toggleBtn.textContent = collapsed ? 'Expand ▼' : 'Collapse ▲';
    }
    try { localStorage.setItem(GENERAL_INFO_COLLAPSED_KEY, collapsed ? 'true' : 'false'); } catch (e) {}
}

function initGeneralInfoState() {
    let collapsed = false;
    try { collapsed = localStorage.getItem(GENERAL_INFO_COLLAPSED_KEY) === 'true'; } catch (e) {}
    setGeneralInfoCollapsed(collapsed);
}

window.toggleGeneralInfo = () => {
    const body = document.getElementById('general-info-body');
    const isCollapsed = body ? body.classList.contains('collapsed') : false;
    setGeneralInfoCollapsed(!isCollapsed);
};

window.scrollToGeneralInfo = (targetKey) => {
    const section = document.getElementById('general-info-card');
    if (!section) return;
    setGeneralInfoCollapsed(false);

    const aliasMap = {
        '6x6_same_bishop': '6x6',
        '4x4_pawn_center': '4x4'
    };
    const resolvedKey = targetKey ? (aliasMap[targetKey] || targetKey) : '';
    const targetEl = resolvedKey
        ? (document.getElementById(`variant-info-${resolvedKey}`) || document.getElementById(resolvedKey))
        : null;

    if (targetEl) {
        const isSectionHead = targetEl.classList.contains('general-info-subhead');
        targetEl.scrollIntoView({ behavior: 'smooth', block: isSectionHead ? 'start' : 'center' });
        if (!isSectionHead) {
            targetEl.classList.remove('variant-card-highlight');
            void targetEl.offsetWidth;
            targetEl.classList.add('variant-card-highlight');
            setTimeout(() => targetEl.classList.remove('variant-card-highlight'), 1800);
        }
    } else {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        section.classList.remove('tutorial-pulse-focus');
        void section.offsetWidth;
        section.classList.add('tutorial-pulse-focus');
        setTimeout(() => {
            if (!tutorialActive || !section.classList.contains('tutorial-spotlight')) {
                section.classList.remove('tutorial-pulse-focus');
            }
        }, 1800);
    }
};

initGettingStartedVisibility();
initGeneralInfoState();
updateOfferVariantDesc();
updateGettingStartedChecklist();

// Theme Toggle Logic
function initTheme() {
    const savedTheme = localStorage.getItem('theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    
    if (savedTheme === 'dark' || (!savedTheme && prefersDark)) {
        document.documentElement.setAttribute('data-theme', 'dark');
    }
    
    const themeBtn = document.getElementById('theme-toggle-btn');
    if (themeBtn) {
        // Remove old listeners to avoid duplicates if initTheme is called twice
        const newBtn = themeBtn.cloneNode(true);
        themeBtn.parentNode.replaceChild(newBtn, themeBtn);
        
        newBtn.addEventListener('click', () => {
            const currentTheme = document.documentElement.getAttribute('data-theme');
            const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
            
            if (newTheme === 'dark') {
                document.documentElement.setAttribute('data-theme', 'dark');
                localStorage.setItem('theme', 'dark');
            } else {
                document.documentElement.removeAttribute('data-theme');
                localStorage.setItem('theme', 'light');
            }
        });
    }
}

// Ensure it runs once the DOM is ready, and also now in case it's already loaded
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTheme);
} else {
    initTheme();
}

function initSecretCheckboxes() {
    const offerSecretCheckbox = document.getElementById('offer-secret-checkbox');
    const offerSecretOptions = document.getElementById('offer-secret-options');
    if (offerSecretCheckbox && offerSecretOptions) {
        offerSecretCheckbox.addEventListener('change', (e) => {
            offerSecretOptions.style.display = e.target.checked ? 'flex' : 'none';
        });
        offerSecretOptions.style.display = offerSecretCheckbox.checked ? 'flex' : 'none';
    }
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSecretCheckboxes);
} else {
    initSecretCheckboxes();
}
