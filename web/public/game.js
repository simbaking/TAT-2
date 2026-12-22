// Get game ID from URL
const urlParams = new URLSearchParams(window.location.search);
const gameId = urlParams.get('gameId') || urlParams.get('id');
const forceSpectate = urlParams.get('spectate') === '1';
let savedPlayerName = '';
try {
    savedPlayerName = localStorage.getItem('chess_tournament_player_name') || '';
} catch (e) {
    savedPlayerName = '';
}
const currentPlayerName = forceSpectate
    ? "Spectator"
    : (urlParams.get('player') || savedPlayerName || "Spectator");

const missingGameId = !gameId;
if (missingGameId) {
    console.error('Missing gameId, redirecting to index');
    window.location.href = '/';
}

// DOM elements
const chessboard = document.getElementById('chessboard');
const whitePlayerName = document.getElementById('white-player-name');
const blackPlayerName = document.getElementById('black-player-name');
const whiteTimer = document.getElementById('white-timer');
const blackTimer = document.getElementById('black-timer');
const turnIndicator = document.getElementById('turn-indicator');
const resignBtn = document.getElementById('resign-btn');
const drawBtn = document.getElementById('draw-btn');
const gameOverCard = document.getElementById('game-over-card');
const gameResult = document.getElementById('game-result');
const returnBtn = document.getElementById('return-btn');
const flipBtn = document.getElementById('flip-btn');
const messageDiv = document.getElementById('message');
const drawOfferCard = document.getElementById('draw-offer-card');
const drawOfferText = document.getElementById('draw-offer-text');
const acceptDrawBtn = document.getElementById('accept-draw-btn');
const declineDrawBtn = document.getElementById('decline-draw-btn');

let gameState = null;
let selectedSquare = null;
let validMoves = []; // Store valid moves for selected piece
let updateInterval = null;
let timerInterval = null;
let lastTickTime = Date.now();
let isFlipped = false;
let hasAutoFlipped = false;
let pendingMove = null;
let selectedDropPiece = null;
let previousBoardState = null; // For diffing - only update changed squares
let boardInitialized = false; // Track if board DOM has been built
let gameEnded = false; // Track if game over is being handled
let stagedSecrets = []; // Local Secret Chess pawn assignments before confirming

// Determine the active human viewer's color, or null if spectating
function getMyPlayerColor() {
    if (forceSpectate || !gameState) return null;
    if (gameState.isSpectator === true) return null;
    if (gameState.viewerColor) return gameState.viewerColor;
    if (!currentPlayerName || currentPlayerName === 'Spectator') return null;

    const myLower = currentPlayerName.toLowerCase();
    if (Array.isArray(gameState.players) && gameState.players.length > 0) {
        const match = gameState.players.find(p =>
            p.name && p.name.toLowerCase() === myLower &&
            (!gameState.playerTypes || gameState.playerTypes[p.color] !== 'computer')
        );
        return match ? match.color : null;
    }
    if (gameState.player1 && gameState.player1.toLowerCase() === myLower && gameState.whitePlayerType !== 'computer') {
        return 'white';
    }
    if (gameState.player2 && gameState.player2.toLowerCase() === myLower && gameState.blackPlayerType !== 'computer') {
        return 'black';
    }
    return null;
}

window.isSpectatorMode = function () {
    return !getMyPlayerColor();
};

function isMyPiece(piece) {
    const myColor = getMyPlayerColor();
    if (!myColor || !piece || piece === 'invalid') return false;
    const pColor = piece.color || (piece.isWhite ? 'white' : 'black');
    return pColor === myColor;
}

window.canInteractWithPiece = function (piece) {
    if (!gameState || gameState.isGameOver || window.isSpectatorMode()) return false;
    if (typeof isViewingHistory === 'function' && isViewingHistory()) return false;
    if (gameState.secretSetupPhase) {
        return !gameState.setupComplete && isMyPiece(piece) && piece.type === 'pawn';
    }
    return isMyPiece(piece);
};

window.getStagedSecretAt = function (x, y) {
    if (!gameState || !gameState.secretSetupPhase || gameState.setupComplete) return null;
    return stagedSecrets.find(s => s.x === x && s.y === y) || null;
};

function shouldPromptPromotion(piece, endX, endY) {
    if (!piece || piece === 'invalid' || piece.type !== 'pawn' || !gameState || !gameState.board) return false;
    const variantStr = String(gameState.variant || '');
    if (variantStr.includes('hex')) return false; // Hex auto-promotes server-side or on custom border
    const boardWidth = gameState.board.length || 8;
    const boardHeight = (gameState.board[0] && gameState.board[0].length) || 8;
    const color = piece.color || (piece.isWhite ? 'white' : 'black');
    if (color === 'white' || color === 'blue') return endY === 0;
    if (color === 'black' || color === 'red') return endY === boardHeight - 1;
    if (color === 'yellow') return endX === boardWidth - 1;
    if (color === 'green') return endX === 0;
    return false;
}

async function submitSecretSetup(autoAssign = false) {
    if (!gameState || window.isSpectatorMode()) return;
    let secretsPayload = stagedSecrets.slice();

    if (autoAssign) {
        secretsPayload = [];
        const opts = gameState.secretOptions || { queens: 1, kings: 1, elizabeths: 0 };
        const myPawns = [];
        const cols = gameState.board.length || 8;
        const rows = (gameState.board[0] && gameState.board[0].length) || 8;
        for (let x = 0; x < cols; x++) {
            for (let y = 0; y < rows; y++) {
                const p = gameState.board[x] && gameState.board[x][y];
                if (p && p !== 'invalid' && isMyPiece(p) && p.type === 'pawn') {
                    myPawns.push({ x, y });
                }
            }
        }
        // Shuffle pawns
        for (let i = myPawns.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [myPawns[i], myPawns[j]] = [myPawns[j], myPawns[i]];
        }
        const roles = [];
        for (let i = 0; i < (opts.queens || 0); i++) roles.push('queen');
        for (let i = 0; i < (opts.kings || 0); i++) roles.push('king');
        for (let i = 0; i < (opts.elizabeths || 0); i++) roles.push('queen_elizabeth');
        for (let i = 0; i < Math.min(roles.length, myPawns.length); i++) {
            secretsPayload.push({ x: myPawns[i].x, y: myPawns[i].y, type: roles[i] });
        }
        stagedSecrets = secretsPayload;
    }

    try {
        const res = await fetch(`/api/game/${gameId}/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                player: currentPlayerName,
                action: { type: 'secret_setup', secrets: secretsPayload }
            })
        });
        const data = await res.json();
        if (data.success) {
            stagedSecrets = [];
            showMessage('Secret pieces locked in!', 'success');
            await updateGameState();
        } else {
            showMessage(data.message || 'Secret setup failed', 'error');
        }
    } catch (err) {
        showMessage('Error sending secret setup', 'error');
    }
}

// History navigation state
let historyViewIndex = -1; // -1 means viewing current position, 0+ means viewing move at that index
let boardHistory = []; // Array of board states for each move

// BroadcastChannel for notifying tournament tab when game closes
const gameChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('chess_games') : { postMessage() {} };

// Notify tournament tab when this tab is closed (manually or otherwise)
window.addEventListener('beforeunload', () => {
    gameChannel.postMessage({ type: 'GAME_CLOSED', gameId: gameId });
});

// Touch drag state for mobile
let touchDragState = null; // { startX, startY, pieceEl, ghostEl }

// Helper to prevent rapid layout thrashing from innerHTML assignments
function safeUpdateHtml(el, newHtml) {
    if (!el) return;
    if (el._lastHtml !== newHtml) {
        el.innerHTML = newHtml;
        el._lastHtml = newHtml;
    }
}

// Get variant badge HTML (supports comma-separated multi-variants and all TAT 2 geometries)
function getVariantBadge(variantString) {
    if (!variantString || variantString === 'standard') {
        return '';
    }

    const badges = {
        'freestyle': { text: '♟️ 960', color: '#3b82f6' },
        'kungfu': { text: '⚡ Kung Fu', color: '#ff4500' },
        'crazyhouse': { text: '🏠 Crazy', color: '#9333ea' },
        'kingofthehill': { text: '⛰️ King of the Hill', color: '#22c55e' },
        'atomic': { text: '💥 Atomic', color: '#dc2626' },
        'secret': { text: '🕵️ Secret', color: '#8b5cf6' },
        'fogofwar': { text: '🌫️ Fog', color: '#64748b' },
        '4player': { text: '👥 4-Player', color: '#eab308' },
        '3player_hex': { text: '⬡ 3-Hex', color: '#f59e0b' },
        '2player_hex': { text: '⬡ 2-Hex', color: '#d97706' },
        '6x6': { text: '⬛ 6x6', color: '#14b8a6' },
        '6x6_same_bishop': { text: '⬛ 6x6 (Same B)', color: '#14b8a6' },
        '4x4': { text: '⬛ 4x4', color: '#0ea5e9' },
        '4x4_pawn_center': { text: '⬛ 4x4 (Pawns)', color: '#0ea5e9' }
    };

    return String(variantString).split(',').map(v => v.trim()).filter(Boolean).map(v => {
        if (v === 'standard') return '';
        const badge = badges[v] || { text: v, color: '#666' };
        return `<span class="variant-badge" style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem; font-weight: 600; background: ${badge.color}; color: white; margin-left: 5px;">${badge.text}</span>`;
    }).join('');
}

function gameUsesClocks(state = gameState) {
    if (!state) return true;
    return state.usesClocks !== undefined
        ? Boolean(state.usesClocks)
        : !String(state.variant || '').includes('kungfu');
}

// Promotion dialog handling
const promotionDialog = document.getElementById('promotion-dialog');
document.querySelectorAll('.promo-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const piece = btn.dataset.piece;
        if (pendingMove) {
            makeMove(pendingMove.startX, pendingMove.startY, pendingMove.endX, pendingMove.endY, piece);
            pendingMove = null;
            promotionDialog.classList.remove('show');
        }
    });
});

// Show message
function showMessage(text, type = 'success') {
    messageDiv.textContent = text;
    messageDiv.className = `message ${type} show`;
    setTimeout(() => {
        messageDiv.classList.remove('show');
    }, 3000);
}

let isFetchingState = false;
let pendingStateRefresh = false;

// Fetch game state
async function updateGameState() {
    if (isFetchingState) {
        pendingStateRefresh = true;
        return;
    }
    isFetchingState = true;
    const controller = new AbortController();
    const fetchTimeoutId = setTimeout(() => controller.abort(), 5000);
    try {
        const spectateParam = forceSpectate ? '&spectate=1' : '';
        const response = await fetch(`/api/game/${gameId}?player=${encodeURIComponent(currentPlayerName)}${spectateParam}`, {
            signal: controller.signal
        });
        if (!response.ok) {
            console.error('[GAME] Failed to fetch game state:', response.status);
            // Game was likely terminated server-side (tournament ended)
            // Treat this as game over: close tab and return to tournament
            if (!gameEnded) {
                gameEnded = true;
                clearInterval(updateInterval);
                clearInterval(timerInterval);
                timerInterval = null;
                showMessage('Game ended - returning to tournament', 'info');

                // Notify tournament tab and close
                gameChannel.postMessage({ type: 'GAME_CLOSED', gameId: gameId });
                setTimeout(() => {
                    // window.close() often fails if script didn't open window
                    window.location.href = '/';
                }, 1500);
            }
            return;
        }

        gameState = await response.json();
        lastTickTime = Date.now();

        // Debug: Log variant and board setup
        console.log('[GAME] Variant:', gameState.variant, 'StartPosId:', gameState.startPosId);
        if (gameState.board && gameState.board[0] && gameState.board[0][7]) {
            const whiteRank = [];
            for (let x = 0; x < 8; x++) {
                whiteRank.push(gameState.board[x][7]?.type || 'empty');
            }
            console.log('[GAME] White back rank (y=7):', whiteRank.join(', '));
        }

        // Track move count to detect new moves
        const previousMoveCount = window.lastMoveCount || 0;
        const currentMoveCount = gameState.moveHistory ? gameState.moveHistory.length : 0;
        if (currentMoveCount > previousMoveCount) {
            console.log(`New move detected! Move count: ${previousMoveCount} -> ${currentMoveCount}`);
            console.log(`Current turn: ${gameState.currentPlayer}`);
        }
        window.lastMoveCount = currentMoveCount;

        // Auto-flip board if playing as Black
        if (!hasAutoFlipped && gameState) {
            const myColor = getMyPlayerColor();
            if (myColor === 'black') {
                isFlipped = true;
                updateBoardOrientation();
            }
            hasAutoFlipped = true;
        }

        // Adjust polling for Kung Fu Chess
        if (String(gameState.variant || '').includes('kungfu') && (!window.fastPollingEnabled)) {
            console.log('Kung Fu Chess detected: Switching to fast polling (100ms)');
            clearInterval(updateInterval);
            updateInterval = setInterval(updateGameState, 100);
            window.fastPollingEnabled = true;
        }

        // Only restart the client-side timer when the active side changes.
        // Restarting every poll causes a stutter/flicker in the timer display.
        if (!gameUsesClocks(gameState)) {
            if (timerInterval) {
                clearInterval(timerInterval);
                timerInterval = null;
            }
            window._lastActiveSide = null;
        } else {
            const newActiveSide = gameState.currentColor || (gameState.isWhiteTurn ? 'white' : 'black');
            if (newActiveSide !== window._lastActiveSide || !timerInterval) {
                window._lastActiveSide = newActiveSide;
                startClientTimer();
            }
        }

        renderGame();

        // Fetch tournament status for timer
        updateTournamentTimer();
    } catch (error) {
        console.error('Error fetching game state:', error);
        // Don't stop polling - just log the error and continue
        // The next poll will try again
    } finally {
        clearTimeout(fetchTimeoutId);
        isFetchingState = false;
        if (pendingStateRefresh && !gameEnded) {
            pendingStateRefresh = false;
            updateGameState();
        }
    }
}

// Render the game
function renderGame() {
    const spectator = window.isSpectatorMode();
    const myColor = getMyPlayerColor();

    // Spectator UI banner & action button lockdown
    const spectatorBanner = document.getElementById('spectator-banner');
    if (spectatorBanner) {
        spectatorBanner.style.display = spectator ? 'block' : 'none';
    }
    if (resignBtn) resignBtn.style.display = (spectator || gameState.isGameOver) ? 'none' : '';
    if (drawBtn) drawBtn.style.display = (spectator || gameState.isGameOver) ? 'none' : '';
    const mDraw = document.getElementById('mobile-draw-btn');
    const mResign = document.getElementById('mobile-resign-btn');
    if (mDraw) mDraw.style.display = (spectator || gameState.isGameOver) ? 'none' : '';
    if (mResign) mResign.style.display = (spectator || gameState.isGameOver) ? 'none' : '';

    // Secret Chess Setup Card UI
    const secretCard = document.getElementById('secret-setup-card');
    const secretStatus = document.getElementById('secret-setup-status');
    const secretAutoBtn = document.getElementById('secret-auto-btn');
    const secretConfirmBtn = document.getElementById('secret-confirm-btn');
    if (secretCard) {
        if (secretAutoBtn && !secretAutoBtn._wired) {
            secretAutoBtn._wired = true;
            secretAutoBtn.addEventListener('click', () => submitSecretSetup(true));
        }
        if (secretConfirmBtn && !secretConfirmBtn._wired) {
            secretConfirmBtn._wired = true;
            secretConfirmBtn.addEventListener('click', () => submitSecretSetup(false));
        }

        if (gameState.secretSetupPhase && !gameState.isGameOver && !spectator) {
            secretCard.style.display = 'block';
            if (gameState.setupComplete) {
                if (secretStatus) secretStatus.textContent = '✓ Your secret pieces are locked in! Waiting for opponent(s) to finish setup...';
                if (secretAutoBtn) secretAutoBtn.style.display = 'none';
                if (secretConfirmBtn) secretConfirmBtn.style.display = 'none';
            } else {
                const opts = gameState.secretOptions || { queens: 1, kings: 1, elizabeths: 0 };
                const qCount = stagedSecrets.filter(s => s.type === 'queen').length;
                const kCount = stagedSecrets.filter(s => s.type === 'king').length;
                const eCount = stagedSecrets.filter(s => s.type === 'queen_elizabeth').length;
                const parts = [];
                if (opts.queens) parts.push(`Queens: ${qCount}/${opts.queens}`);
                if (opts.kings) parts.push(`Kings: ${kCount}/${opts.kings}`);
                if (opts.elizabeths) parts.push(`Elizabeths: ${eCount}/${opts.elizabeths}`);
                if (secretStatus) {
                    secretStatus.textContent = `Click your pawns on the board to cycle secret roles (${parts.join(', ')}), then Confirm — or click Auto-Assign.`;
                }
                if (secretAutoBtn) secretAutoBtn.style.display = '';
                if (secretConfirmBtn) secretConfirmBtn.style.display = '';
            }
        } else {
            secretCard.style.display = 'none';
        }
    }

    const isKungFu = String(gameState.variant || '').includes('kungfu');
    const isMultiPlayer = Array.isArray(gameState.players) && gameState.players.length > 2;
    const multiListEl = document.getElementById('multiplayer-list');
    const whitePlayerDiv = document.querySelector('.player.white-player');
    const blackPlayerDiv = document.querySelector('.player.black-player');

    if (isMultiPlayer && multiListEl) {
        multiListEl.style.display = 'flex';
        if (whitePlayerDiv) whitePlayerDiv.style.display = 'none';
        if (blackPlayerDiv) blackPlayerDiv.style.display = 'none';

        const eliminated = gameState.eliminatedColors || [];
        const colorSwatches = {
            white: '#f8fafc',
            black: '#334155',
            red: '#ef4444',
            blue: '#3b82f6',
            yellow: '#eab308',
            green: '#22c55e'
        };
        const mpHtml = gameState.players.map(p => {
            const isElim = eliminated.includes(p.color);
            const isActive = !isKungFu && !gameState.isGameOver && gameState.currentColor === p.color;
            const isYou = !spectator && myColor === p.color ? ' (You)' : '';
            const eloVal = gameState.playerElos && gameState.playerElos[p.name] ? ` (${Math.round(gameState.playerElos[p.name])})` : '';
            const timeLeft = (gameState.timeRemaining && gameState.timeRemaining[p.color] !== undefined)
                ? gameState.timeRemaining[p.color]
                : 600000;
            const borderStyle = isActive ? 'border: 2px solid var(--primary);' : 'border: 1px solid rgba(255,255,255,0.1);';
            const opacityStyle = isElim ? 'opacity: 0.45; text-decoration: line-through;' : '';
            return `
                <div class="player" style="padding: 0.5rem; border-radius: 6px; ${borderStyle} ${opacityStyle}">
                    <div class="player-details" style="display: flex; justify-content: space-between; align-items: center;">
                        <span>
                            <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${colorSwatches[p.color] || '#888'};margin-right:6px;border:1px solid #fff;"></span>
                            <strong>${p.name}</strong>${eloVal}${isYou}
                        </span>
                        ${isKungFu ? '' : `<span class="timer-display"><span id="mp-timer-${p.color}">${formatTimeMs(timeLeft)}</span></span>`}
                    </div>
                </div>
            `;
        }).join('');
        safeUpdateHtml(multiListEl, mpHtml);
        if (!isKungFu) {
            gameState.players.forEach(p => {
                const el = document.getElementById(`mp-timer-${p.color}`);
                if (el && gameState.timeRemaining && gameState.timeRemaining[p.color] !== undefined) {
                    updateTimerDisplay(el, gameState.timeRemaining[p.color]);
                }
            });
        }
    } else {
        if (multiListEl) multiListEl.style.display = 'none';
        if (whitePlayerDiv) whitePlayerDiv.style.display = '';
        if (blackPlayerDiv) blackPlayerDiv.style.display = '';

        // Update player names
        const p1You = (!spectator && myColor === 'white') ? ' (You)' : '';
        const p2You = (!spectator && myColor === 'black') ? ' (You)' : '';

        whitePlayerName.textContent = (gameState.player1 || 'Player 1') + (gameState.player1Elo ? ` (${Math.round(gameState.player1Elo)})` : '') + p1You;
        blackPlayerName.textContent = (gameState.player2 || 'Player 2') + (gameState.player2Elo ? ` (${Math.round(gameState.player2Elo)})` : '') + p2You;
    }

    // Update variant badge (only when variant actually changes to avoid reflow)
    const variantBadgeEl = document.getElementById('game-variant-badge');
    if (variantBadgeEl) {
        const newBadge = getVariantBadge(gameState.variant);
        safeUpdateHtml(variantBadgeEl, newBadge);
    }

    // Update variant rule banner above the board
    const variantBannerEl = document.getElementById('variant-rule-banner');
    if (variantBannerEl) {
        variantBannerEl.classList.remove('koth', 'freestyle', 'kungfu', 'crazyhouse', 'atomic', 'secret', 'fogofwar', 'geometry', 'visible');
        const variantKeys = String(gameState.variant || '').split(',').map(v => v.trim()).filter(Boolean);
        let bannerClass = '';
        const bannerParts = [];

        if (variantKeys.includes('kingofthehill')) {
            bannerClass = bannerClass || 'koth';
            bannerParts.push(`<span class="koth-swatch" aria-hidden="true"></span><span><strong>⛰️ King of the Hill:</strong> The 4 green center squares (<code>d4</code>, <code>d5</code>, <code>e4</code>, <code>e5</code>) are the hill — move your King onto any green square (or checkmate) to win!</span>`);
        }
        if (variantKeys.includes('freestyle')) {
            bannerClass = bannerClass || 'freestyle';
            bannerParts.push(`<span><strong>♟️ Freestyle (Chess 960):</strong> Randomized mirrored back rank. Castle by moving your King onto your Rook (or <code>c</code>/<code>g</code>).</span>`);
        }
        if (variantKeys.includes('kungfu')) {
            const cdSec = Math.round((gameState.cooldownMs || 10000) / 1000);
            bannerClass = bannerClass || 'kungfu';
            bannerParts.push(`<span><strong>⚡ Kung Fu Chess:</strong> Real-time play with no turns or clocks! Moved pieces enter a <code>${cdSec}s</code> cooldown. Capture the opponent's King to win.</span>`);
        }
        if (variantKeys.includes('crazyhouse')) {
            bannerClass = bannerClass || 'crazyhouse';
            bannerParts.push(`<span><strong>🏠 Crazyhouse:</strong> Captured pieces join your <strong>Drop Reserve</strong> (🏠 Drop) — drop them onto empty squares on your turn (no pawns on 1st/8th rank).</span>`);
        }
        if (variantKeys.includes('atomic')) {
            bannerClass = bannerClass || 'atomic';
            bannerParts.push(`<span><strong>💥 Atomic Chess:</strong> Captures trigger a <code>3×3</code> blast destroying the capturer, captured piece, and adjacent non-pawns (pawns survive). Kings cannot capture.</span>`);
        }
        if (variantKeys.includes('secret')) {
            bannerClass = bannerClass || 'secret';
            bannerParts.push(`<span><strong>🕵️ Secret Chess:</strong> Pawns conceal hidden roles assigned during setup. Secret identities stay masked from opponents and spectators until revealed.</span>`);
        }
        if (variantKeys.includes('fogofwar')) {
            bannerClass = bannerClass || 'fogofwar';
            bannerParts.push(`<span><strong>🌫️ Fog of War:</strong> Only squares your pieces occupy or attack are visible. Enemy pieces hidden in fog stay concealed until revealed.</span>`);
        }
        if (variantKeys.includes('4player')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>👥 4-Player Cross:</strong> Red, Blue, Yellow &amp; Green play clockwise on a 14×14 cross board. Last survivor wins!</span>`);
        } else if (variantKeys.includes('3player_hex')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>⬡ 3-Player Hex:</strong> Three-way hexagonal chess. Pieces move along hex files &amp; diagonals; last survivor wins!</span>`);
        } else if (variantKeys.includes('2player_hex')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>⬡ 2-Player Hex:</strong> Head-to-head hexagonal chess on a 91-cell hex board with three bishop colors.</span>`);
        } else if (variantKeys.includes('6x6_same_bishop')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>⬛ 6×6 (Same Bishops):</strong> Compact 6×6 chess where both bishops start on the same square color.</span>`);
        } else if (variantKeys.includes('6x6')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>⬛ 6×6 Board:</strong> Compact tactical chess on a 6×6 board.</span>`);
        } else if (variantKeys.includes('4x4_pawn_center')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>⬛ 4×4 (Pawn Center):</strong> Miniature 4×4 chess with center ranks filled with pawns.</span>`);
        } else if (variantKeys.includes('4x4')) {
            bannerClass = bannerClass || 'geometry';
            bannerParts.push(`<span><strong>⬛ 4×4 Board:</strong> Ultra-fast miniature chess on a 4×4 board.</span>`);
        }

        const bannerHtml = bannerParts.join(' &nbsp;•&nbsp; ');
        safeUpdateHtml(variantBannerEl, bannerHtml);
        if (bannerClass) {
            variantBannerEl.classList.add(bannerClass, 'visible');
        }
    }

    const usesClocks = gameUsesClocks(gameState);
    if (gameState.secretSetupPhase && !gameState.isGameOver) {
        turnIndicator.textContent = spectator
            ? '🔒 Secret Setup Phase — Players Assigning Pieces...'
            : (gameState.setupComplete ? '🔒 Waiting for Opponent Setup...' : '🔒 Secret Setup Phase — Assign Your Pawns!');
        turnIndicator.classList.remove('time-scramble');
    } else if (!usesClocks) {
        // Hide timer displays for clockless variants (Kung Fu)
        document.querySelectorAll('.timer-display, .timer-mobile').forEach(el => el.style.display = 'none');
        turnIndicator.textContent = '⚡ Kung Fu Chess - Move Anytime!';
        turnIndicator.classList.remove('time-scramble');
    } else {
        // Show timers for clocked variants
        document.querySelectorAll('.timer-display, .timer-mobile').forEach(el => el.style.display = '');
        // Update turn indicator
        const activeColor = gameState.currentColor || (gameState.isWhiteTurn ? 'white' : 'black');
        const activeTimeMs = (gameState.timeRemaining && gameState.timeRemaining[activeColor] !== undefined)
            ? gameState.timeRemaining[activeColor]
            : (gameState.isWhiteTurn ? gameState.whiteTimeRemaining : gameState.blackTimeRemaining);
        const isTimeScramble = activeTimeMs < 180000; // < 3 minutes
        if (isTimeScramble) {
            turnIndicator.textContent = `⚠️ ${gameState.currentPlayer}'s Turn – Time Scramble!`;
            turnIndicator.classList.add('time-scramble');
        } else {
            turnIndicator.textContent = `${gameState.currentPlayer}'s Turn`;
            turnIndicator.classList.remove('time-scramble');
        }
    }

    // Highlight active player (not for clockless variants since both can move)
    if (!isMultiPlayer) {
        document.querySelectorAll('.player').forEach(p => {
            p.classList.remove('active');
            p.classList.remove('time-scramble');
        });
        if (usesClocks) {
            const activeTimeMs = gameState.isWhiteTurn ? gameState.whiteTimeRemaining : gameState.blackTimeRemaining;
            const isTimeScramble = activeTimeMs < 180000;
            if (gameState.isWhiteTurn) {
                const whitePlayerEl = document.querySelector('.white-player');
                if (whitePlayerEl) {
                    whitePlayerEl.classList.add('active');
                    if (isTimeScramble) whitePlayerEl.classList.add('time-scramble');
                }
            } else {
                const blackPlayerEl = document.querySelector('.black-player');
                if (blackPlayerEl) {
                    blackPlayerEl.classList.add('active');
                    if (isTimeScramble) blackPlayerEl.classList.add('time-scramble');
                }
            }
        }

        // Update desktop and mobile timers (hiding both for clockless variants)
        syncClockDisplays();
    }

    renderEvalBar();

    // Render board (with diffing to prevent flicker)
    // Skip if viewing history - don't overwrite the historical view
    if (!boardInitialized) {
        initBoard();
        boardInitialized = true;
    }

    // Only update board display if we're viewing the live position
    if (typeof isViewingHistory !== 'function' || !isViewingHistory()) {
        updateBoard();
    }

    // Render captured pieces and material advantage
    renderMaterial();

    // Render Crazyhouse pockets
    renderPockets();

    // Check if game is over (only trigger once)
    if (gameState.isGameOver && !gameEnded) {
        handleGameOver();
    }

    // Update last updated time (game-timer is hidden; skip fontSize to avoid reflow)
    const gameTimerEl = document.getElementById('game-timer');
    if (gameTimerEl && gameTimerEl.style.display !== 'none') {
        const now = new Date();
        gameTimerEl.textContent = `Last update: ${now.toLocaleTimeString()}`;
    }

    if (gameState.drawOfferedBy && !gameState.isGameOver && !spectator && myColor && myColor !== gameState.drawOfferedBy) {
        const offererObj = Array.isArray(gameState.players)
            ? gameState.players.find(p => p.color === gameState.drawOfferedBy)
            : null;
        const offeredBy = offererObj
            ? offererObj.name
            : (gameState.drawOfferedBy === 'white' ? gameState.player1 : gameState.player2);

        drawOfferCard.style.display = 'block';
        drawOfferText.textContent = `${offeredBy} has offered a draw.`;
    } else {
        drawOfferCard.style.display = 'none';
    }

    // Update navigation UI (always keep button states current)
    if (typeof updateNavigationUI === 'function') {
        updateNavigationUI();
    }
}

function renderEvalBar() {
    const fillEl = document.getElementById('eval-bar-fill');
    const textEl = document.getElementById('eval-bar-text');
    if (!fillEl || !textEl || !gameState) return;

    // gameState.evaluation is in centipawns (positive = white advantage).
    const evalVal = gameState.evaluation ?? 0;

    let percentage = 50;
    const SCALE = 600;
    const clamped = Math.max(-SCALE, Math.min(SCALE, evalVal));

    if (evalVal >= 9000) {
        percentage = 98;
    } else if (evalVal <= -9000) {
        percentage = 2;
    } else {
        percentage = 50 + (clamped / SCALE) * 48; // ±48% so never fully hidden
    }

    // Round to avoid triggering sub-pixel repaints on every frame
    percentage = Math.round(percentage * 10) / 10;

    const newHeight = `${percentage}%`;
    if (fillEl.style.height !== newHeight) {
        fillEl.style.height = newHeight;
    }

    // Text always displays absolute engine eval (White advantage = positive)
    let text;

    if (evalVal >= 9000) {
        text = evalVal >= 30000 ? 'M#' : 'M' + (10000 - evalVal);
    } else if (evalVal <= -9000) {
        text = evalVal <= -30000 ? '-M#' : '-M' + (10000 + evalVal);
    } else {
        const pawns = Math.abs(evalVal / 100).toFixed(2);
        if (evalVal > 0) text = '+' + pawns;
        else if (evalVal < 0) text = '−' + pawns;
        else text = '0.00';
    }

    if (textEl.textContent !== text) {
        textEl.textContent = text;
    }
}

// Convert board state array to FEN
// Initialize the board DOM once (called only on first render)
function initBoard() {
    console.log('[BOARD] initBoard called');

    if (typeof updateBoardCanvas === 'function') {
        updateBoardCanvas();
        return;
    }

    chessboard.innerHTML = '';

    const boardWidth = gameState.board.length;
    const boardHeight = gameState.board[0].length;
    
    chessboard.style.setProperty('--board-cols', boardWidth);
    chessboard.style.setProperty('--board-rows', boardHeight);

    const startY = isFlipped ? boardHeight - 1 : 0;
    const endY = isFlipped ? -1 : boardHeight;
    const stepY = isFlipped ? -1 : 1;

    const startX = isFlipped ? boardWidth - 1 : 0;
    const endX = isFlipped ? -1 : boardWidth;
    const stepX = isFlipped ? -1 : 1;

    for (let y = startY; y !== endY; y += stepY) {
        for (let x = startX; x !== endX; x += stepX) {
            const square = document.createElement('div');
            square.className = 'square';
            square.className += (x + y) % 2 === 0 ? ' light' : ' dark';
            square.dataset.x = x;
            square.dataset.y = y;
            square.id = `square-${x}-${y}`;

            // Event listeners (permanent, don't need to recreate)
            square.addEventListener('click', () => handleSquareClick(x, y));

            // Touch support for mobile - position-based detection
            // Touch activates drag, release on same square = click-to-move, different square = move

            square.addEventListener('touchstart', (e) => {
                e.preventDefault();
                if (!gameState || gameState.isGameOver || window.isSpectatorMode()) return;

                if (gameState.secretSetupPhase && !gameState.setupComplete) {
                    handleSquareClick(x, y);
                    return;
                }

                // Check if there's a piece to potentially drag
                const piece = gameState.board[x] && gameState.board[x][y];

                if (piece && piece !== 'invalid' && isMyPiece(piece)) {
                    // Start drag mode immediately
                    touchDragState = {
                        startX: x,
                        startY: y,
                        pieceEl: square.querySelector('.piece'),
                        ghostEl: null
                    };

                    // Show valid moves immediately
                    selectedSquare = { x, y };
                    highlightSquare(x, y);
                    fetchValidMoves(x, y);

                    // Dim the piece to show it's being moved
                    if (touchDragState.pieceEl) {
                        touchDragState.pieceEl.style.opacity = '0.5';
                    }
                } else if (selectedSquare) {
                    // Tapped on empty square or opponent piece - try to move
                    const isValidMove = validMoves.some(m => m.x === x && m.y === y);
                    if (isValidMove) {
                        const startX = selectedSquare.x;
                        const startY = selectedSquare.y;
                        const movingPiece = gameState.board[startX] && gameState.board[startX][startY];
                        clearSelection();
                        if (shouldPromptPromotion(movingPiece, x, y)) {
                            pendingMove = { startX, startY, endX: x, endY: y };
                            promotionDialog.classList.add('show');
                            return;
                        }
                        makeMove(startX, startY, x, y);
                    } else {
                        clearSelection();
                    }
                }
            }, { passive: false });

            square.addEventListener('touchmove', (e) => {
                e.preventDefault();
                if (!touchDragState || !touchDragState.pieceEl) return;

                const touch = e.touches[0];

                // Create ghost piece if not exists
                if (!touchDragState.ghostEl) {
                    const ghost = touchDragState.pieceEl.cloneNode(true);
                    ghost.style.position = 'fixed';
                    ghost.style.width = '60px';
                    ghost.style.height = '60px';
                    ghost.style.pointerEvents = 'none';
                    ghost.style.zIndex = '9999';
                    ghost.style.opacity = '0.8';
                    ghost.style.transform = 'translate(-50%, -50%)';
                    document.body.appendChild(ghost);
                    touchDragState.ghostEl = ghost;
                }

                // Move ghost to touch position
                touchDragState.ghostEl.style.left = touch.clientX + 'px';
                touchDragState.ghostEl.style.top = touch.clientY + 'px';

                // Highlight square under finger
                highlightSquareUnderTouch(touch.clientX, touch.clientY);
            }, { passive: false });

            square.addEventListener('touchend', (e) => {
                e.preventDefault();

                // Clear drag-over highlights
                document.querySelectorAll('.square.drag-over').forEach(sq => {
                    sq.classList.remove('drag-over');
                });

                if (touchDragState) {
                    // Clean up ghost
                    if (touchDragState.ghostEl) {
                        touchDragState.ghostEl.remove();
                    }
                    if (touchDragState.pieceEl) {
                        touchDragState.pieceEl.style.opacity = '1';
                    }

                    // Find where finger was released
                    if (e.changedTouches.length > 0) {
                        const touch = e.changedTouches[0];
                        const targetSquare = getSquareAtPosition(touch.clientX, touch.clientY);

                        if (targetSquare) {
                            const targetX = parseInt(targetSquare.dataset.x);
                            const targetY = parseInt(targetSquare.dataset.y);

                            // Released on same square = keep selection (click-to-move mode)
                            if (targetX === touchDragState.startX && targetY === touchDragState.startY) {
                                // Piece stays selected, valid moves are shown
                                // User can tap another square to complete the move
                            } else {
                                // Released on different square = try to move
                                const isValidMove = validMoves.some(m => m.x === targetX && m.y === targetY);
                                if (isValidMove) {
                                    const startX = touchDragState.startX;
                                    const startY = touchDragState.startY;
                                    const movingPiece = gameState.board[startX] && gameState.board[startX][startY];
                                    clearSelection();
                                    if (shouldPromptPromotion(movingPiece, targetX, targetY)) {
                                        pendingMove = { startX, startY, endX: targetX, endY: targetY };
                                        promotionDialog.classList.add('show');
                                    } else {
                                        makeMove(startX, startY, targetX, targetY);
                                    }
                                } else {
                                    clearSelection();
                                }
                            }
                        } else {
                            clearSelection();
                        }
                    }

                    touchDragState = null;
                }
            }, { passive: false });

            square.addEventListener('dragover', handleDragOver);
            square.addEventListener('dragenter', handleDragEnter);
            square.addEventListener('dragleave', handleDragLeave);
            square.addEventListener('dragend', handleDragEnd);
            square.addEventListener('drop', (e) => handleDrop(e, x, y));

            chessboard.appendChild(square);
        }
    }

    // Initialize previous state
    previousBoardState = {
        board: null,
        lastMoveHash: null,
        validMovesHash: null,
        cooldowns: null,
        isFlipped: isFlipped
    };

    updateBoardOrientation();
}

// Update board by diffing - only update squares that changed
function updateBoard(forceRefresh = false) {
    if (!gameState || !gameState.board) return;

    if (typeof updateBoardCanvas === 'function') {
        updateBoardCanvas();
        return;
    }

    // Force full refresh if requested (e.g., returning from history view)
    if (forceRefresh) {
        previousBoardState = null;
    }

    // Check if board orientation changed - if so, rearrange squares
    if (previousBoardState && previousBoardState.isFlipped !== isFlipped) {
        reorderSquaresForFlip();
        previousBoardState.isFlipped = isFlipped;
    }

    // Get last move for highlighting
    let lastMove = null;
    if (gameState.moveHistory && gameState.moveHistory.length > 0) {
        lastMove = gameState.moveHistory[gameState.moveHistory.length - 1];
    }
    const lastMoveHash = lastMove ? `${lastMove.startX},${lastMove.startY},${lastMove.endX},${lastMove.endY}` : null;
    const validMovesHash = validMoves.map(m => `${m.x},${m.y}`).join(';');

    const boardWidth = gameState.board.length;
    const boardHeight = gameState.board[0].length;

    // Iterate through all squares and update only what changed
    for (let y = 0; y < boardHeight; y++) {
        for (let x = 0; x < boardWidth; x++) {
            const square = document.getElementById(`square-${x}-${y}`);
            if (!square) continue;

            const piece = gameState.board[x][y];
            const prevPiece = previousBoardState?.board?.[x]?.[y];

            // Check if piece changed
            const pieceChanged = JSON.stringify(piece) !== JSON.stringify(prevPiece);

            // Check if this square is part of last move (for highlighting)
            const isLastMoveSquare = lastMove && (
                (x === lastMove.startX && y === lastMove.startY) ||
                (x === lastMove.endX && y === lastMove.endY)
            );

            // Check if this square has a valid move indicator
            const hasValidMove = validMoves.some(m => m.x === x && m.y === y);

            // Update piece if changed
            if (pieceChanged) {
                const existingPieces = square.querySelectorAll('.piece');

                if (piece) {
                    const color = piece.isWhite ? 'white' : 'black';
                    const src = `pieces/${color}-${piece.type}.png`;
                    const alt = `${color} ${piece.type}`;

                    if (existingPieces.length > 0) {
                        // Recycle the first existing piece element
                        const pieceImg = existingPieces[0];
                        if (pieceImg.src !== src) pieceImg.src = src;
                        if (pieceImg.alt !== alt) pieceImg.alt = alt;
                        
                        // Remove any accidental duplicates
                        for (let i = 1; i < existingPieces.length; i++) {
                            existingPieces[i].remove();
                        }
                    } else {
                        // Create a new piece element
                        const pieceImg = document.createElement('img');
                        pieceImg.className = 'piece';
                        pieceImg.src = src;
                        pieceImg.alt = alt;
                        pieceImg.draggable = true;
                        pieceImg.addEventListener('dragstart', (e) => handleDragStart(e, x, y));
                        square.appendChild(pieceImg);
                    }
                    square.classList.add('has-piece');
                } else {
                    // Square became empty, remove all piece images
                    existingPieces.forEach(p => p.remove());
                    square.classList.remove('has-piece');
                }
            }

            // Update last-move highlight - only change if needed
            const hasLastMove = square.classList.contains('last-move');
            if (isLastMoveSquare && !hasLastMove) {
                square.classList.add('last-move');
            } else if (!isLastMoveSquare && hasLastMove) {
                square.classList.remove('last-move');
            }

            // Preserve selected square highlight - only change if needed
            const isSelectedSquare = selectedSquare && selectedSquare.x === x && selectedSquare.y === y;
            const hasSelected = square.classList.contains('selected');
            if (isSelectedSquare && !hasSelected) {
                square.classList.add('selected');
            } else if (!isSelectedSquare && hasSelected) {
                square.classList.remove('selected');
            }

            // Update valid move indicators - only change if needed
            const existingMarker = square.querySelector('.valid-move-marker');
            const hasValidMoveClass = square.classList.contains('valid-move');

            if (hasValidMove) {
                if (!hasValidMoveClass) {
                    square.classList.add('valid-move');
                }
                if (!existingMarker) {
                    const marker = document.createElement('div');
                    marker.className = 'valid-move-marker';
                    square.appendChild(marker);
                }
            } else {
                if (hasValidMoveClass) {
                    square.classList.remove('valid-move');
                }
                if (existingMarker) existingMarker.remove();
                // Also remove old class if present
                const oldIndicator = square.querySelector('.valid-move-indicator');
                if (oldIndicator) oldIndicator.remove();
            }

            // King of the Hill: Highlight center squares
            if (String(gameState.variant || '').includes('kingofthehill')) {
                if ((x === 3 || x === 4) && (y === 3 || y === 4)) {
                    square.classList.add('koth-center');
                    square.title = 'King of the Hill center square (d4, d5, e4, e5) — move your King here to win!';
                }
            }

            // Update cooldown visualization (Kung Fu Chess)
            if (gameState.cooldowns) {
                const key = `${x},${y}`;
                const cooldownEnd = gameState.cooldowns[key];
                if (cooldownEnd > Date.now()) {
                    if (!square.classList.contains('cooldown')) {
                        square.classList.add('cooldown');
                    }
                    const remainingMs = cooldownEnd - Date.now();
                    const totalMs = gameState.cooldownMs || 10000;
                    const progressPercent = Math.min(100, (remainingMs / totalMs) * 100);
                    
                    let progressEl = square.querySelector('.cooldown-progress');
                    if (!progressEl) {
                        progressEl = document.createElement('div');
                        progressEl.className = 'cooldown-progress';
                        square.appendChild(progressEl);
                    }
                    progressEl.style.height = `${progressPercent}%`;
                } else {
                    square.classList.remove('cooldown');
                    const existingCooldown = square.querySelector('.cooldown-progress');
                    if (existingCooldown) existingCooldown.remove();
                }
            } else {
                square.classList.remove('cooldown');
                const existingCooldown = square.querySelector('.cooldown-progress');
                if (existingCooldown) existingCooldown.remove();
            }
        }
    }

    // Store current state for next diff
    previousBoardState = {
        board: JSON.parse(JSON.stringify(gameState.board)),
        lastMoveHash: lastMoveHash,
        validMovesHash: validMovesHash,
        cooldowns: gameState.cooldowns ? { ...gameState.cooldowns } : null,
        isFlipped: isFlipped
    };
}

// Reorder squares in DOM when board is flipped
function reorderSquaresForFlip() {
    const squares = Array.from(chessboard.children);
    chessboard.innerHTML = '';

    if (isFlipped) {
        // Reverse order for flipped board
        squares.reverse();
    }

    // Re-append in correct order
    const startY = isFlipped ? 7 : 0;
    const endY = isFlipped ? -1 : 8;
    const stepY = isFlipped ? -1 : 1;
    const startX = isFlipped ? 7 : 0;
    const endX = isFlipped ? -1 : 8;
    const stepX = isFlipped ? -1 : 1;

    for (let y = startY; y !== endY; y += stepY) {
        for (let x = startX; x !== endX; x += stepX) {
            const squareId = `square-${x}-${y}`;
            const square = squares.find(el => el.id === squareId);
            if (square) {
                chessboard.appendChild(square);
            }
        }
    }
}

// Render the chess board (legacy - kept for compatibility but not used in normal flow)
function renderBoard() {
    chessboard.innerHTML = '';

    // Highlight last move
    let lastMove = null;
    if (gameState.moveHistory && gameState.moveHistory.length > 0) {
        lastMove = gameState.moveHistory[gameState.moveHistory.length - 1];
    }

    const startY = isFlipped ? 7 : 0;
    const endY = isFlipped ? -1 : 8;
    const stepY = isFlipped ? -1 : 1;

    const startX = isFlipped ? 7 : 0;
    const endX = isFlipped ? -1 : 8;
    const stepX = isFlipped ? -1 : 1;

    for (let y = startY; y !== endY; y += stepY) {
        for (let x = startX; x !== endX; x += stepX) {
            const square = document.createElement('div');
            square.className = 'square';
            square.className += (x + y) % 2 === 0 ? ' light' : ' dark';
            square.dataset.x = x;
            square.dataset.y = y;

            // Highlight last move
            if (lastMove) {
                if ((x === lastMove.startX && y === lastMove.startY) ||
                    (x === lastMove.endX && y === lastMove.endY)) {
                    square.classList.add('last-move');
                }
            }

            // King of the Hill: Highlight center "hill" squares
            if (String(gameState.variant || '').includes('kingofthehill')) {
                if ((x === 3 || x === 4) && (y === 3 || y === 4)) {
                    square.classList.add('koth-center');
                    square.title = 'King of the Hill center square (d4, d5, e4, e5) — move your King here to win!';
                }
            }

            const piece = gameState.board[x][y];
            if (piece) {
                const pieceImg = document.createElement('img');
                pieceImg.className = 'piece';
                const color = piece.isWhite ? 'white' : 'black';
                pieceImg.src = `pieces/${color}-${piece.type}.png`;
                pieceImg.alt = `${color} ${piece.type}`;

                // Make piece draggable
                pieceImg.draggable = true;
                pieceImg.addEventListener('dragstart', (e) => handleDragStart(e, x, y));

                square.appendChild(pieceImg);
                square.classList.add('has-piece');
            }

            // Cooldown visualization with progress bar
            if (gameState.cooldowns) {
                const key = `${x},${y}`;
                const cooldownEnd = gameState.cooldowns[key];
                if (cooldownEnd > Date.now()) {
                    square.classList.add('cooldown');

                    // Calculate progress percentage
                    const remainingMs = cooldownEnd - Date.now();
                    const totalMs = gameState.cooldownMs || 10000;
                    const progressPercent = Math.min(100, (remainingMs / totalMs) * 100);

                    // Create progress overlay (fills from bottom, shrinks as cooldown completes)
                    const progressEl = document.createElement('div');
                    progressEl.className = 'cooldown-progress';
                    progressEl.style.height = `${progressPercent}%`;
                    square.appendChild(progressEl);
                }
            }

            square.addEventListener('click', () => handleSquareClick(x, y));

            // Drag and Drop
            square.addEventListener('dragover', handleDragOver);
            square.addEventListener('dragenter', handleDragEnter);
            square.addEventListener('dragleave', handleDragLeave);
            square.addEventListener('dragend', handleDragEnd);
            square.addEventListener('drop', (e) => handleDrop(e, x, y));

            // Valid Move Indicator
            if (validMoves.some(m => m.x === x && m.y === y)) {
                const indicator = document.createElement('div');
                indicator.className = 'valid-move-indicator';
                square.appendChild(indicator);
            }

            chessboard.appendChild(square);
        }
    }
}

// Handle square click
async function handleSquareClick(x, y) {
    if (!gameState || gameState.isGameOver || window.isSpectatorMode()) return;

    // If viewing history, return to current position before allowing interaction
    if (isViewingHistory()) {
        navigateToEnd();
        return;
    }

    // Secret setup phase intercept (interactive staging without locking after 1 piece)
    if (gameState.secretSetupPhase) {
        if (gameState.setupComplete) {
            showMessage('Waiting for opponent(s) to finish secret setup...', 'info');
            return;
        }
        const piece = gameState.board[x] && gameState.board[x][y];
        if (piece && piece !== 'invalid' && isMyPiece(piece) && piece.type === 'pawn') {
            const opts = gameState.secretOptions || { queens: 1, kings: 1, elizabeths: 0 };
            const existingIdx = stagedSecrets.findIndex(s => s.x === x && s.y === y);
            const currentType = existingIdx >= 0 ? stagedSecrets[existingIdx].type : null;
            if (existingIdx >= 0) stagedSecrets.splice(existingIdx, 1);

            const qUsed = stagedSecrets.filter(s => s.type === 'queen').length;
            const kUsed = stagedSecrets.filter(s => s.type === 'king').length;
            const eUsed = stagedSecrets.filter(s => s.type === 'queen_elizabeth').length;

            const order = ['queen', 'king', 'queen_elizabeth', null];
            const startIdx = currentType ? order.indexOf(currentType) + 1 : 0;
            let nextType = null;
            for (let i = startIdx; i < order.length; i++) {
                const candidate = order[i];
                if (candidate === 'queen' && qUsed < (opts.queens || 0)) { nextType = 'queen'; break; }
                if (candidate === 'king' && kUsed < (opts.kings || 0)) { nextType = 'king'; break; }
                if (candidate === 'queen_elizabeth' && eUsed < (opts.elizabeths || 0)) { nextType = 'queen_elizabeth'; break; }
            }

            if (nextType) {
                stagedSecrets.push({ x, y, type: nextType });
            }
            renderGame();
            if (typeof updateBoardCanvas === 'function') updateBoardCanvas();
        } else if (piece && piece !== 'invalid') {
            showMessage('Click one of your own pawns to assign a secret role.', 'info');
        }
        return;
    }

    // Crazyhouse: If a pocket piece is selected, drop it
    if (selectedDropPiece && String(gameState.variant || '').includes('crazyhouse')) {
        const piece = gameState.board[x] && gameState.board[x][y];
        if (!piece) {
            // Empty square - drop the piece
            await dropPiece(x, y);
            selectedDropPiece = null;
            renderPockets();
            return;
        } else {
            // Square has a piece - cancel drop mode
            selectedDropPiece = null;
            renderPockets();
            // Continue to normal click handling
        }
    }

    const piece = gameState.board[x] && gameState.board[x][y];
    if (piece === 'invalid') return;

    // If no piece selected yet: SELECT
    if (selectedSquare === null) {
        if (!piece) return;
        if (!isMyPiece(piece)) return;

        // Kung Fu Cooldown Check
        if (String(gameState.variant || '').includes('kungfu') && gameState.cooldowns) {
            const key = `${x},${y}`;
            if (gameState.cooldowns[key] > Date.now()) {
                showMessage('Piece is recharging!', 'warning');
                return;
            }
        }

        // Select it
        selectedSquare = { x, y };
        highlightSquare(x, y);
        fetchValidMoves(x, y);
        return;
    }

    // If piece already selected: MOVE or DESELECT
    else {
        // 1. Clicked same square: Deselect
        if (selectedSquare.x === x && selectedSquare.y === y) {
            clearSelection();
            return;
        }

        // 2. Clicked valid move: EXECUTE
        let isValidMove = validMoves.some(m => m.x === x && m.y === y);
        let moveX = x;
        let moveY = y;

        // Check if this is a click-on-rook-to-castle attempt
        if (piece && isMyPiece(piece) && piece.type === 'rook') {
            const selectedPiece = gameState.board[selectedSquare.x] && gameState.board[selectedSquare.x][selectedSquare.y];
            if (selectedPiece && selectedPiece.type === 'king') {
                // Determine castling direction
                const isKingside = x > selectedSquare.x;
                const targetX = isKingside ? 6 : 2;
                
                // If the castling destination is a valid move, allow it
                if (validMoves.some(m => m.x === targetX && m.y === y)) {
                    isValidMove = true;
                    moveX = targetX;
                    moveY = y;
                }
            }
        }

        // Switch selection to own piece, UNLESS it's a valid castling move via clicking the rook
        if (piece && isMyPiece(piece) && !isValidMove) {
            selectedSquare = { x, y };
            highlightSquare(x, y);
            fetchValidMoves(x, y);
            return;
        }

        // Only proceed if VALID
        if (isValidMove) {
            const startX = selectedSquare.x;
            const startY = selectedSquare.y;
            const movingPiece = gameState.board[startX] && gameState.board[startX][startY];

            if (shouldPromptPromotion(movingPiece, moveX, moveY)) {
                pendingMove = { startX, startY, endX: moveX, endY: moveY };
                clearSelection();
                promotionDialog.classList.add('show');
                return;
            }

            const initialMinutes = gameState.timeControl || 10;
            const needsConfirmation = initialMinutes > 30 && !gameState.isGameOver;

            if (needsConfirmation) {
                // Show confirmation modal
                pendingMove = { startX, startY, endX: moveX, endY: moveY };

                // Convert coords to algebraic for display
                const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
                const boardHeight = (gameState.board[0] && gameState.board[0].length) || 8;
                const target = `${files[moveX] || moveX}${boardHeight - moveY}`;

                document.getElementById('confirm-move-target').textContent = target;
                document.getElementById('confirmation-modal').classList.add('show');
                return;
            }

            // Move immediately
            clearSelection();
            await makeMove(startX, startY, moveX, moveY);
        } else {
            // Invalid move click -> Deselect
            clearSelection();
        }
    }
}

// Highlight selected square (visual only - does NOT clear state)
function highlightSquare(x, y) {
    if (typeof updateBoardCanvas === 'function') {
        updateBoardCanvas();
        return;
    }

    // Remove selected class from all squares (visual only)
    document.querySelectorAll('.square.selected').forEach(sq => {
        sq.classList.remove('selected');
    });

    const square = document.querySelector(`[data-x="${x}"][data-y="${y}"]`);
    if (square) {
        square.classList.add('selected');
    }
}

// Clear selection
function clearSelection() {
    selectedSquare = null;
    selectedDropPiece = null;
    validMoves = []; // Clear valid moves

    if (typeof updateBoardCanvas === 'function') {
        updateBoardCanvas();
    }

    // Clear visual styles for selection only (not last-move - that's handled by updateBoard)
    document.querySelectorAll('.square.selected').forEach(sq => {
        sq.classList.remove('selected');
    });
    document.querySelectorAll('.valid-move-marker').forEach(m => m.remove());
    document.querySelectorAll('.square.valid-move').forEach(sq => {
        sq.classList.remove('valid-move');
    });

    renderPockets();
}

// Fetch valid moves from server
async function fetchValidMoves(x, y, skipFullRender = false) {
    if (!gameId) return;

    try {
        const response = await fetch(`/api/game/${gameId}/valid-moves?x=${x}&y=${y}`);
        const data = await response.json();

        if (data.success && data.moves) {
            validMoves = data.moves;
            if (skipFullRender) {
                updateMoveIndicators();
            } else {
                updateBoard(); // Show indicators via diffing update
            }
        }
    } catch (err) {
        console.error('Error fetching valid moves:', err);
    }
}

// Update valid move indicators without full re-render (for drag support)
function updateMoveIndicators() {
    // Remove existing markers and classes
    document.querySelectorAll('.valid-move-marker, .valid-move-indicator').forEach(el => el.remove());
    document.querySelectorAll('.square.valid-move').forEach(sq => sq.classList.remove('valid-move'));

    // Add new ones
    validMoves.forEach(move => {
        const square = document.querySelector(`.square[data-x="${move.x}"][data-y="${move.y}"]`);
        if (square) {
            square.classList.add('valid-move');
            const marker = document.createElement('div');
            marker.className = 'valid-move-marker';
            square.appendChild(marker);
        }
    });
}

// Get square element at screen position (for touch drag)
function getSquareAtPosition(clientX, clientY) {
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const el of elements) {
        if (el.classList.contains('square')) {
            return el;
        }
    }
    return null;
}

// Highlight square under touch during drag
function highlightSquareUnderTouch(clientX, clientY) {
    // Remove drag-over class from all squares
    document.querySelectorAll('.square.drag-over').forEach(sq => {
        sq.classList.remove('drag-over');
    });

    // Add to square under finger
    const square = getSquareAtPosition(clientX, clientY);
    if (square) {
        // Only highlight if it's a valid move target
        const x = parseInt(square.dataset.x);
        const y = parseInt(square.dataset.y);
        if (validMoves.some(m => m.x === x && m.y === y)) {
            square.classList.add('drag-over');
        }
    }
}

// Drag and Drop Handlers
function handleDragStart(e, x, y) {
    if (!gameState || gameState.isGameOver || window.isSpectatorMode()) {
        e.preventDefault();
        return;
    }

    // If viewing history, return to current position
    if (isViewingHistory()) {
        e.preventDefault();
        navigateToEnd();
        return;
    }

    const piece = gameState.board[x] && gameState.board[x][y];
    if (!piece || piece === 'invalid' || !isMyPiece(piece)) {
        e.preventDefault();
        return;
    }

    // Kung Fu: Check cooldown instead of turn
    if (String(gameState.variant || '').includes('kungfu')) {
        if (gameState.cooldowns) {
            const key = `${x},${y}`;
            if (gameState.cooldowns[key] > Date.now()) {
                e.preventDefault();
                return; // Piece on cooldown
            }
        }
    } else {
        const activeColor = gameState.currentColor || (gameState.isWhiteTurn ? 'white' : 'black');
        const currentPlayerType = (gameState.playerTypes && gameState.playerTypes[activeColor]) ||
            (gameState.isWhiteTurn ? gameState.whitePlayerType : gameState.blackPlayerType);
        if (currentPlayerType === 'computer' || getMyPlayerColor() !== activeColor) {
            e.preventDefault();
            return;
        }
    }

    e.dataTransfer.setData('text/plain', JSON.stringify({ x, y }));
    e.dataTransfer.effectAllowed = 'move';

    // Add dragging classes
    const square = document.getElementById(`square-${x}-${y}`);
    if (square) square.classList.add('dragging');
    document.body.classList.add('is-dragging');

    // Fetch valid moves and show dots, BUT do not re-render (skipFullRender=true)
    fetchValidMoves(x, y, true);
}

function handleDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
}

function handleDragEnter(e) {
    e.preventDefault();
    const square = e.target.closest('.square');
    if (square) {
        square.classList.add('drag-over');
    }
}

function handleDragLeave(e) {
    const square = e.target.closest('.square');
    if (square) {
        square.classList.remove('drag-over');
    }
}

function handleDragEnd(e) {
    // Clean up all drag states
    document.querySelectorAll('.square').forEach(sq => {
        sq.classList.remove('dragging', 'drag-over');
    });
    document.body.classList.remove('is-dragging');
}

async function handleDrop(e, x, y) {
    e.preventDefault();
    if (!gameState || gameState.isGameOver || window.isSpectatorMode()) return;

    // Clean up drag states
    document.querySelectorAll('.square').forEach(sq => {
        sq.classList.remove('dragging', 'drag-over');
    });
    document.body.classList.remove('is-dragging');

    const data = e.dataTransfer.getData('text/plain');
    if (!data) return;

    const start = JSON.parse(data);
    if (start.x === x && start.y === y) return;

    // Check for promotion on drop
    const movingPiece = gameState.board[start.x] && gameState.board[start.x][start.y];
    if (shouldPromptPromotion(movingPiece, x, y)) {
        pendingMove = { startX: start.x, startY: start.y, endX: x, endY: y };
        promotionDialog.classList.add('show');

        // Clean up drag visual states
        document.querySelectorAll('.square').forEach(sq => {
            sq.classList.remove('dragging', 'drag-over');
        });
        clearSelection();
        return;
    }

    clearSelection();
    await makeMove(start.x, start.y, x, y);
}

// Make a move
async function makeMove(startX, startY, endX, endY, promotionPiece = 'queen') {
    if (window.isSpectatorMode()) return;
    try {
        const response = await fetch(`/api/game/${gameId}/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                startX,
                startY,
                endX,
                endY,
                player: currentPlayerName,
                promotionPiece
            })
        });

        const result = await response.json();

        if (result.success) {
            await updateGameState();
            if (result.gameOver) {
                handleGameOver();
            }
        } else {
            showMessage(result.message || 'Invalid move', 'error');
        }
    } catch (error) {
        showMessage('Error making move', 'error');
    }
}

// Handle game over
async function handleGameOver() {
    gameEnded = true; // Prevent 404 redirect during close countdown
    clearInterval(updateInterval);
    clearInterval(timerInterval);
    gameOverCard.style.display = 'block';

    if (gameState.winner) {
        gameResult.textContent = `${gameState.winner} wins!`;
    } else {
        gameResult.textContent = 'Draw!';
    }

    // Fetch updated scores
    try {
        const response = await fetch('/api/status');
        const data = await response.json();

        const p1 = data.players.find(p => p.name === gameState.player1);
        const p2 = data.players.find(p => p.name === gameState.player2);

        if (p1 && p2) {
            const p1Score = (p1.score / 1000).toFixed(2);
            const p2Score = (p2.score / 1000).toFixed(2);

            const scoreDiv = document.createElement('div');
            scoreDiv.className = 'final-scores';
            scoreDiv.innerHTML = `
                <p>Updated Scores:</p>
                <p>${p1.name}: ${p1Score}s</p>
                <p>${p2.name}: ${p2Score}s</p>
            `;
            gameResult.appendChild(scoreDiv);
        }
    } catch (error) {
        console.error('Error fetching updated scores:', error);
    }

    // Show celebration modal
    showCelebration();
}

// Show celebration modal
function showCelebration() {
    console.log("Triggering showCelebration");
    const modal = document.getElementById('celebration-modal');
    const title = document.getElementById('celebration-title');
    const details = document.getElementById('celebration-details');
    const closeBtn = document.getElementById('celebration-close-btn');

    if (!modal || !title || !details) {
        console.error("Missing celebration elements:", { modal, title, details });
        return;
    }

    // Set Header based on termination reason
    const myColor = getMyPlayerColor();
    const isPlayer = !window.isSpectatorMode();
    if (gameState.winner) {
        const viewerNameLower = (currentPlayerName || '').toLowerCase();
        const winnerLower = gameState.winner.toLowerCase();
        const viewerWon = isPlayer && winnerLower === viewerNameLower;
        const loserName = gameState.winner === gameState.player1 ? (gameState.player2 || 'Opponent') : (gameState.player1 || 'Opponent');

        if (isPlayer) {
            // Player view
            switch (gameState.termination) {
                case 'checkmate':
                    title.textContent = viewerWon ? 'Checkmate! You Win!' : 'Checkmate! You Lose!';
                    break;
                case 'resignation':
                    title.textContent = viewerWon ? 'Opponent Resigned!' : 'You Resigned';
                    break;
                case 'timeout':
                    title.textContent = viewerWon ? 'Opponent Timed Out!' : 'Time Out! You Lose!';
                    break;
                case 'tournament_timeout':
                    title.textContent = viewerWon ? 'Tournament Time Up! You Win!' : 'Tournament Time Up! You Lose!';
                    break;
                case 'survival_elimination':
                    title.textContent = viewerWon ? 'Opponent Eliminated! You Win!' : 'Eliminated! You Lose!';
                    break;
                case 'atomic_explosion':
                case 'king_capture':
                    title.textContent = viewerWon ? 'King Destroyed! You Win!' : 'King Destroyed! You Lose!';
                    break;
                case 'koth':
                    title.textContent = viewerWon ? 'King of the Hill! You Win!' : 'Opponent Reached the Hill!';
                    break;
                default:
                    title.textContent = viewerWon ? 'Victory!' : `${gameState.winner} Wins!`;
            }
        } else {
            // Spectator view
            switch (gameState.termination) {
                case 'checkmate':
                    title.textContent = `Checkmate! ${gameState.winner} Wins!`;
                    break;
                case 'resignation':
                    title.textContent = `${loserName} Resigned!`;
                    break;
                case 'timeout':
                    title.textContent = `${loserName} Timed Out!`;
                    break;
                case 'tournament_timeout':
                    title.textContent = `Tournament Time Up! ${gameState.winner} Wins!`;
                    break;
                case 'survival_elimination':
                    title.textContent = `${loserName} Eliminated! ${gameState.winner} Wins!`;
                    break;
                case 'atomic_explosion':
                case 'king_capture':
                    title.textContent = `King Destroyed! ${gameState.winner} Wins!`;
                    break;
                case 'koth':
                    title.textContent = `${gameState.winner} Reached the Hill!`;
                    break;
                default:
                    title.textContent = `${gameState.winner} Wins!`;
            }
        }
    } else {
        // No winner = draw
        switch (gameState.termination) {
            case 'stalemate':
                title.textContent = 'Stalemate!';
                break;
            case 'draw_agreement':
                title.textContent = 'Draw Agreed';
                break;
            case 'tournament_timeout':
                title.textContent = 'Tournament Time Up — Draw!';
                break;
            default:
                title.textContent = 'Game Drawn';
        }
    }

    title.className = 'celebration-title'; // Ensure animation class

    // Guard against duplicate countdown/confetti timers or elements
    if (window._celebrationCountdownInterval) {
        clearInterval(window._celebrationCountdownInterval);
        window._celebrationCountdownInterval = null;
    }
    if (window._celebrationConfettiInterval) {
        clearInterval(window._celebrationConfettiInterval);
        window._celebrationConfettiInterval = null;
    }
    const existingCountdown = document.getElementById('close-countdown');
    if (existingCountdown) existingCountdown.remove();

    // Auto-close after 20 seconds (gives players plenty of time to review results)
    const AUTO_CLOSE_SECONDS = 20;
    let closeCountdown = AUTO_CLOSE_SECONDS;

    // Create countdown display element
    const countdownEl = document.createElement('div');
    countdownEl.id = 'close-countdown';
    countdownEl.className = 'close-countdown';
    countdownEl.style.cssText = 'text-align: center; margin-top: 15px; font-size: 0.9rem; color: #888;';
    countdownEl.textContent = `Returning to tournament in ${closeCountdown}s...`;

    // Insert after celebration-details
    details.parentNode.insertBefore(countdownEl, details.nextSibling);

    // Countdown timer
    const countdownInterval = setInterval(() => {
        closeCountdown--;
        if (closeCountdown <= 0) {
            clearInterval(countdownInterval);
            window._celebrationCountdownInterval = null;
            if (window._celebrationConfettiInterval) {
                clearInterval(window._celebrationConfettiInterval);
                window._celebrationConfettiInterval = null;
            }
            gameChannel.postMessage({ type: 'GAME_CLOSED', gameId: gameId });
            window.location.href = '/';
        } else {
            countdownEl.textContent = `Returning to tournament in ${closeCountdown}s...`;
            if (closeCountdown <= 5) {
                countdownEl.style.color = '#ff6b6b';
            }
        }
    }, 1000);
    window._celebrationCountdownInterval = countdownInterval;

    // Prepare player data for ranking (supports 2, 3, and 4 player games)
    let ranked = [];
    if (Array.isArray(gameState.players) && gameState.players.length > 0) {
        const allEntries = gameState.players.map(p => ({
            name: p.name,
            isMe: isPlayer && myColor === p.color,
            time: (gameState.timeRemaining && gameState.timeRemaining[p.color] !== undefined)
                ? gameState.timeRemaining[p.color]
                : (p.color === 'white' ? gameState.whiteTimeRemaining : gameState.blackTimeRemaining),
            color: p.color
        }));
        if (gameState.winner) {
            ranked = [
                ...allEntries.filter(e => e.name === gameState.winner),
                ...allEntries.filter(e => e.name !== gameState.winner)
            ];
        } else {
            ranked = allEntries;
        }
    } else {
        const p1 = {
            name: gameState.player1,
            isMe: isPlayer && myColor === 'white',
            time: gameState.whiteTimeRemaining,
            color: 'White'
        };
        const p2 = {
            name: gameState.player2,
            isMe: isPlayer && myColor === 'black',
            time: gameState.blackTimeRemaining,
            color: 'Black'
        };
        ranked = (gameState.winner && gameState.winner === p2.name) ? [p2, p1] : [p1, p2];
    }

    // Generate Cards
    const usesClocks = gameUsesClocks(gameState);
    let html = '';
    ranked.forEach((entry, idx) => {
        const cardClass = idx === 0 ? 'gold' : (idx === 1 ? 'silver' : 'bronze');
        const medal = !gameState.winner ? '🤝' : (idx === 0 ? '🥇' : (idx === 1 ? '🥈' : '🥉'));
        const posLabel = !gameState.winner ? 'Draw' : (idx === 0 ? 'Winner' : `Place #${idx + 1}`);
        const timeText = usesClocks ? `${formatTimeMsObj(entry.time || 0)} left` : 'Real-time';
        html += `
            <div class="result-card ${cardClass}">
                <span class="result-medal">${medal}</span>
                <div class="result-info">
                    <div class="result-name">${formatPlayerName(entry.name)}</div>
                    <div class="result-position">${posLabel}</div>
                </div>
                <span class="result-score">${timeText}</span>
            </div>
        `;
    });

    // 3. Stats Footer
    const moveCount = Math.ceil((gameState.moveHistory ? gameState.moveHistory.length : 0) / 2);
    const duration = formatTime(gameState.duration || 0);

    html += `
        <div class="result-card bronze">
            <span class="result-medal">📊</span>
            <div class="result-info">
                <div class="result-name">Game Stats</div>
                <div class="result-position">${moveCount} moves • ${duration} duration</div>
            </div>
        </div>
    `;

    details.innerHTML = html;

    // Show with animation (requires display:flex then class add)
    modal.style.display = 'flex';
    // Small delay to allow browser to register display:flex before adding opacity class
    setTimeout(() => {
        modal.classList.add('show');
    }, 50);

    // Trigger confetti
    createConfetti();

    // Periodic confetti blasts
    const confettiInterval = setInterval(createConfetti, 3000);
    window._celebrationConfettiInterval = confettiInterval;

    // Setup close button
    closeBtn.onclick = () => {
        clearInterval(confettiInterval);
        clearInterval(countdownInterval);
        window._celebrationConfettiInterval = null;
        window._celebrationCountdownInterval = null;
        gameChannel.postMessage({ type: 'GAME_CLOSED', gameId: gameId });
        if (window.opener) {
            window.close();
        } else {
            window.location.href = '/';
        }
    };
}

// Helper: Format milliseconds to mm:ss string
function formatTimeMsObj(ms) {
    if (ms < 0) ms = 0;
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes}m ${seconds}s`;
}

// Helper: Format player name
function formatPlayerName(name) {
    if (!window.isSpectatorMode() && name && name.toLowerCase() === currentPlayerName.toLowerCase()) {
        return `${name} (You)`;
    }
    return name;
}

// Helper: Format milliseconds to mm:ss
function formatTimeMs(ms) {
    if (ms < 0) ms = 0;
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

// Helper: Format duration (seconds/minutes)
function formatTime(ms) {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
}

// Create confetti animation
function createConfetti() {
    const container = document.getElementById('confetti-container');
    if (!container) return;

    container.innerHTML = '';
    const colors = ['gold', 'orange', 'blue', 'green', 'pink', 'purple'];
    const shapes = ['square', 'circle', 'rect'];

    for (let i = 0; i < 150; i++) {
        const confetti = document.createElement('div');
        const color = colors[Math.floor(Math.random() * colors.length)];
        const shape = shapes[Math.floor(Math.random() * shapes.length)];

        confetti.className = `confetti ${color} ${shape}`;
        confetti.style.left = Math.random() * 100 + '%';

        // Randomize duration for more natural feel (matches tournament)
        const duration = 3 + Math.random() * 2;
        confetti.style.animationDuration = `${duration}s`;

        confetti.style.animationDelay = Math.random() * 2 + 's';
        confetti.style.opacity = Math.random();

        container.appendChild(confetti);
    }
}

// Resign
resignBtn.addEventListener('click', async () => {
    if (window.isSpectatorMode()) return;
    if (!confirm('Are you sure you want to resign?')) return;

    try {
        const response = await fetch(`/api/game/${gameId}/resign`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ player: currentPlayerName })
        });

        const result = await response.json();
        if (result.success) {
            await updateGameState();
            handleGameOver();
        } else {
            showMessage(result.message || 'Error resigning', 'error');
        }
    } catch (error) {
        showMessage('Error resigning', 'error');
    }
});

// Offer draw
drawBtn.addEventListener('click', async () => {
    if (window.isSpectatorMode()) return;
    if (!confirm('Offer a draw?')) return;

    try {
        const response = await fetch(`/api/game/${gameId}/offer-draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ player: currentPlayerName })
        });

        const result = await response.json();
        if (result.success) {
            showMessage('Draw offered', 'success');
            await updateGameState();
        } else {
            showMessage(result.error || result.message || 'Error offering draw', 'error');
        }
    } catch (error) {
        showMessage('Error offering draw', 'error');
    }
});

// Accept draw
acceptDrawBtn.addEventListener('click', async () => {
    if (window.isSpectatorMode()) return;
    try {
        const response = await fetch(`/api/game/${gameId}/accept-draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ player: currentPlayerName })
        });

        const result = await response.json();
        if (result.success) {
            await updateGameState();
            handleGameOver();
        } else {
            showMessage(result.error || result.message || 'Error accepting draw', 'error');
        }
    } catch (error) {
        showMessage('Error accepting draw', 'error');
    }
});

// Decline draw
declineDrawBtn.addEventListener('click', async () => {
    if (window.isSpectatorMode()) return;
    try {
        const response = await fetch(`/api/game/${gameId}/decline-draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ player: currentPlayerName })
        });

        const result = await response.json();
        if (result.success) {
            showMessage('Draw declined', 'success');
            await updateGameState();
        } else {
            showMessage(result.error || result.message || 'Error declining draw', 'error');
        }
    } catch (error) {
        showMessage('Error declining draw', 'error');
    }
});

// Return to tournament
returnBtn.addEventListener('click', () => {
    window.location.href = '/';
});

const actionsReturnBtn = document.getElementById('actions-return-btn');
if (actionsReturnBtn) {
    actionsReturnBtn.addEventListener('click', () => {
        window.location.href = '/';
    });
}

// Flip board logic
function updateBoardOrientation() {
    const evalBarContainer = document.getElementById('eval-bar-container');
    if (evalBarContainer) {
        if (isFlipped) {
            evalBarContainer.classList.add('flipped');
        } else {
            evalBarContainer.classList.remove('flipped');
        }
    }

    const gameInfoDiv = document.querySelector('.info-card .game-info');
    const blackPlayerDiv = document.querySelector('.player.black-player');
    const whitePlayerDiv = document.querySelector('.player.white-player');
    const gameStatusDiv = document.querySelector('.game-status');

    if (gameInfoDiv && blackPlayerDiv && whitePlayerDiv && gameStatusDiv) {
        gameInfoDiv.style.display = 'flex';
        gameInfoDiv.style.flexDirection = 'column';
        if (isFlipped) {
            // Flipped: White on top, Black on bottom
            whitePlayerDiv.style.order = 1;
            gameStatusDiv.style.order = 2;
            blackPlayerDiv.style.order = 3;
        } else {
            // Normal: Black on top, White on bottom
            blackPlayerDiv.style.order = 1;
            gameStatusDiv.style.order = 2;
            whitePlayerDiv.style.order = 3;
        }
    }

    // Also flip mobile player bars if present
    const boardArea = document.querySelector('.board-area');
    const opponentBar = document.querySelector('.mobile-player-bar.opponent-bar');
    const playerBar = document.querySelector('.mobile-player-bar.player-bar');
    const mobileTournamentTime = document.querySelector('.mobile-tournament-time');
    const boardContainer = document.querySelector('.board-container');
    const moveNavigation = document.querySelector('.move-navigation');

    if (boardArea && opponentBar && playerBar && mobileTournamentTime && boardContainer && moveNavigation) {
        boardArea.style.display = 'flex';
        boardArea.style.flexDirection = 'column';
        // Keep fixed visual layout: opponentBar on top, playerBar on bottom.
        // updateMobilePlayerBars() assigns White/Black contents based on isFlipped.
        opponentBar.style.order = 1;
        mobileTournamentTime.style.order = 2;
        boardContainer.style.order = 3;
        moveNavigation.style.order = 4;
        playerBar.style.order = 5;
    }
}

flipBtn.addEventListener('click', () => {
    isFlipped = !isFlipped;
    reorderSquaresForFlip();
    updateBoard();
    updateBoardOrientation();
    updateMobilePlayerBars();
});

// Update timer display with abbreviated format (h, m, s, ms)
function updateTimerDisplay(element, ms) {
    if (!element) return;
    const totalMs = Math.max(0, Math.floor(Number(ms) || 0));
    const hours = Math.floor(totalMs / 3600000);
    const minutes = Math.floor((totalMs % 3600000) / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);
    const milliseconds = totalMs % 1000;

    const parts = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0 || hours > 0) parts.push(`${minutes.toString().padStart(2, '0')}m`);
    parts.push(`${seconds.toString().padStart(2, '0')}s`);
    parts.push(`${milliseconds.toString().padStart(3, '0')}ms`);

    element.textContent = parts.join(' ');

    if (totalMs < 30000) {
        element.style.color = '#ff4444';
    } else {
        element.style.color = '';
    }
}

// Keep 2-player desktop and mobile clock displays, visibility, and time-scramble highlights in sync
function syncClockDisplays() {
    if (!gameState) return;
    const isMultiPlayer = Array.isArray(gameState.players) && gameState.players.length > 2;
    if (isMultiPlayer) return;

    const usesClocks = gameUsesClocks(gameState);
    const whiteEl = document.querySelector('.white-player');
    const blackEl = document.querySelector('.black-player');
    const playerBar = document.querySelector('.player-bar');
    const opponentBar = document.querySelector('.opponent-bar');

    if (!usesClocks) {
        document.querySelectorAll('.timer-display, .timer-mobile').forEach(el => {
            el.style.display = 'none';
        });
        if (whiteEl) whiteEl.classList.remove('time-scramble');
        if (blackEl) blackEl.classList.remove('time-scramble');
        if (turnIndicator) turnIndicator.classList.remove('time-scramble');
        if (playerBar) playerBar.classList.remove('time-scramble');
        if (opponentBar) opponentBar.classList.remove('time-scramble');
        return;
    }

    document.querySelectorAll('.timer-display, .timer-mobile').forEach(el => {
        el.style.display = '';
    });

    // Desktop timers
    updateTimerDisplay(whiteTimer, gameState.whiteTimeRemaining);
    updateTimerDisplay(blackTimer, gameState.blackTimeRemaining);

    // Mobile timers follow board orientation: bottom bar = White when !isFlipped, Black when isFlipped
    const showWhiteOnBottom = !isFlipped;
    const mobilePlayerTimer = document.getElementById('mobile-player-timer');
    const mobileOpponentTimer = document.getElementById('mobile-opponent-timer');
    if (showWhiteOnBottom) {
        updateTimerDisplay(mobilePlayerTimer, gameState.whiteTimeRemaining);
        updateTimerDisplay(mobileOpponentTimer, gameState.blackTimeRemaining);
    } else {
        updateTimerDisplay(mobilePlayerTimer, gameState.blackTimeRemaining);
        updateTimerDisplay(mobileOpponentTimer, gameState.whiteTimeRemaining);
    }

    // Keep time-scramble classes in sync across desktop and mobile
    const activeTimeMs = gameState.isWhiteTurn ? gameState.whiteTimeRemaining : gameState.blackTimeRemaining;
    const isScramble = activeTimeMs < 180000;

    if (whiteEl) whiteEl.classList.toggle('time-scramble', gameState.isWhiteTurn && isScramble);
    if (blackEl) blackEl.classList.toggle('time-scramble', !gameState.isWhiteTurn && isScramble);
    if (turnIndicator) turnIndicator.classList.toggle('time-scramble', isScramble);

    const isBottomSideActive = showWhiteOnBottom ? gameState.isWhiteTurn : !gameState.isWhiteTurn;
    if (playerBar) playerBar.classList.toggle('time-scramble', isBottomSideActive && isScramble);
    if (opponentBar) opponentBar.classList.toggle('time-scramble', !isBottomSideActive && isScramble);
}

// Client-side timer for smooth updates
function startClientTimer() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = null;

    if (!gameState || gameState.isGameOver || gameState.secretSetupPhase || !gameUsesClocks(gameState)) {
        return;
    }

    lastTickTime = Date.now();

    timerInterval = setInterval(() => {
        if (!gameState || gameState.isGameOver || gameState.secretSetupPhase || !gameUsesClocks(gameState)) {
            return;
        }

        const now = Date.now();
        const delta = now - lastTickTime;
        lastTickTime = now;

        const activeColor = gameState.currentColor || (gameState.isWhiteTurn ? 'white' : 'black');
        const isMultiPlayer = Array.isArray(gameState.players) && gameState.players.length > 2;

        if (isMultiPlayer && gameState.timeRemaining && gameState.timeRemaining[activeColor] !== undefined) {
            gameState.timeRemaining[activeColor] = Math.max(0, gameState.timeRemaining[activeColor] - delta);
            const mpEl = document.getElementById(`mp-timer-${activeColor}`);
            if (mpEl) updateTimerDisplay(mpEl, gameState.timeRemaining[activeColor]);
            const isScramble = gameState.timeRemaining[activeColor] < 180000;
            if (turnIndicator) turnIndicator.classList.toggle('time-scramble', isScramble);
            return;
        }

        if (gameState.isWhiteTurn) {
            gameState.whiteTimeRemaining = Math.max(0, gameState.whiteTimeRemaining - delta);
        } else {
            gameState.blackTimeRemaining = Math.max(0, gameState.blackTimeRemaining - delta);
        }

        syncClockDisplays();
    }, 100);
}

// Update tournament timer
function updateTournamentTimer() {
    if (!gameState) return;

    const tournamentTimerEl = document.getElementById('tournament-timer');
    const mobileTournamentTimerEl = document.getElementById('mobile-tournament-timer');

    if (!tournamentTimerEl && !mobileTournamentTimerEl) return;

    let timeText = 'Not Running';
    let color = 'var(--text-muted)';

    const isRunning = gameState.tournamentIsRunning;
    const remainingTime = gameState.tournamentTimeRemaining || 0;

    if (isRunning && remainingTime > 0) {
        timeText = formatTimeMs(remainingTime);
        color = remainingTime < 60000 ? '#ff4444' : 'var(--gold)';
    } else if (isRunning) {
        timeText = 'Ending...';
        color = '#ff4444';
    }

    if (tournamentTimerEl) {
        tournamentTimerEl.textContent = timeText;
        tournamentTimerEl.style.color = color;
    }
    if (mobileTournamentTimerEl) {
        mobileTournamentTimerEl.textContent = timeText;
        mobileTournamentTimerEl.style.color = color;
    }
}

// Initialize once the page has fully loaded (or immediately if already loaded)
let pollingInitialized = false;
function initGamePolling() {
    if (missingGameId || pollingInitialized) return;
    pollingInitialized = true;
    updateGameState();
    updateInterval = setInterval(updateGameState, 1000);
}

if (document.readyState === 'complete') {
    initGamePolling();
} else {
    window.addEventListener('load', initGamePolling);
}

// Material values for pieces
const MATERIAL_VALUES = {
    'pawn': 1,
    'knight': 3,
    'bishop': 3,
    'rook': 5,
    'queen': 9,
    'king': 0
};

// Helper function to get piece image HTML
function getPieceImgHtml(type, isWhite, size = 20) {
    const color = isWhite ? 'white' : 'black';
    return `<img src="pieces/${color}-${type}.png" alt="${color} ${type}" class="captured-piece-img" style="width: ${size}px; height: ${size}px;">`;
}

// Calculate material difference
function calculateMaterialDifference() {
    if (!gameState || !gameState.capturedByWhite || !gameState.capturedByBlack) return 0;

    const whiteMaterial = gameState.capturedByWhite.reduce((sum, p) => sum + MATERIAL_VALUES[p.type], 0);
    const blackMaterial = gameState.capturedByBlack.reduce((sum, p) => sum + MATERIAL_VALUES[p.type], 0);

    // Advantage > 0: White is ahead
    // Advantage < 0: Black is ahead
    return whiteMaterial - blackMaterial;
}

// Render captured pieces and material advantage
function renderMaterial() {
    if (!gameState.capturedByWhite || !gameState.capturedByBlack) return;

    const whiteCapturedDiv = document.getElementById('white-captured');
    const blackCapturedDiv = document.getElementById('black-captured');
    const materialAdvDiv = document.getElementById('material-advantage');

    // Only write innerHTML when captured pieces actually changed (prevents layout reflow / scroll jump)
    const newWhiteHtml = gameState.capturedByWhite
        .map(p => getPieceImgHtml(p.type, false, 18))
        .join('');
    safeUpdateHtml(whiteCapturedDiv, newWhiteHtml);

    const newBlackHtml = gameState.capturedByBlack
        .map(p => getPieceImgHtml(p.type, true, 18))
        .join('');
    safeUpdateHtml(blackCapturedDiv, newBlackHtml);

    // Calculate material advantage
    const advantage = calculateMaterialDifference();

    // Display material advantage
    let newAdvHtml;
    if (advantage > 0) {
        newAdvHtml = `<span style="color: var(--primary);">White +${advantage}</span>`;
    } else if (advantage < 0) {
        newAdvHtml = `<span style="color: var(--accent);">Black +${Math.abs(advantage)}</span>`;
    } else {
        newAdvHtml = '<span style="color: var(--text-muted);">Equal</span>';
    }
    safeUpdateHtml(materialAdvDiv, newAdvHtml);
}

// Render Crazyhouse pocket pieces
function renderPockets() {
    const isCrazyhouse = String(gameState.variant || '').includes('crazyhouse');
    const whitePocketDiv = document.getElementById('white-pocket');
    const blackPocketDiv = document.getElementById('black-pocket');
    const whitePiecesSpan = document.getElementById('white-pocket-pieces');
    const blackPiecesSpan = document.getElementById('black-pocket-pieces');

    if (!isCrazyhouse || !whitePocketDiv || !blackPocketDiv) {
        if (whitePocketDiv && whitePocketDiv.style.display !== 'none') whitePocketDiv.style.display = 'none';
        if (blackPocketDiv && blackPocketDiv.style.display !== 'none') blackPocketDiv.style.display = 'none';
        return;
    }

    // Show pocket areas
    if (whitePocketDiv.style.display !== 'flex') whitePocketDiv.style.display = 'flex';
    if (blackPocketDiv.style.display !== 'flex') blackPocketDiv.style.display = 'flex';

    // Render white's pocket pieces (only when changed)
    const whiteReserve = gameState.whiteReserve || [];
    const newWhitePocket = whiteReserve.length === 0
        ? '<span style="color: var(--text-muted);">empty</span>'
        : whiteReserve.map((type, idx) =>
            `<span class="pocket-piece ${selectedDropPiece?.color === 'white' && selectedDropPiece?.type === type ? 'selected' : ''}" 
                   data-type="${type}" data-color="white" 
                   onclick="selectDropPiece('${type}', 'white')">${getPieceImgHtml(type, true, 24)}</span>`
        ).join('');
    safeUpdateHtml(whitePiecesSpan, newWhitePocket);

    // Render black's pocket pieces (only when changed)
    const blackReserve = gameState.blackReserve || [];
    const newBlackPocket = blackReserve.length === 0
        ? '<span style="color: var(--text-muted);">empty</span>'
        : blackReserve.map((type, idx) =>
            `<span class="pocket-piece ${selectedDropPiece?.color === 'black' && selectedDropPiece?.type === type ? 'selected' : ''}" 
                   data-type="${type}" data-color="black" 
                   onclick="selectDropPiece('${type}', 'black')">${getPieceImgHtml(type, false, 24)}</span>`
        ).join('');
    safeUpdateHtml(blackPiecesSpan, newBlackPocket);
}

// Select a piece from pocket for dropping
function selectDropPiece(type, color) {
    if (window.isSpectatorMode()) return;
    const myColor = getMyPlayerColor();
    const activeColor = gameState.currentColor || (gameState.isWhiteTurn ? 'white' : 'black');

    if (myColor !== color) {
        console.log('Not your piece to drop');
        return;
    }
    if (!String(gameState.variant || '').includes('kungfu') && activeColor !== myColor) {
        console.log('Not your turn');
        return;
    }

    // Toggle selection
    if (selectedDropPiece?.type === type && selectedDropPiece?.color === color) {
        selectedDropPiece = null;
        selectedSquare = null;
    } else {
        selectedDropPiece = { type, color };
        selectedSquare = null; // Clear any board selection
    }

    renderPockets();
    updateBoard(); // Update to show drop targets
}

// Drop a piece from pocket onto the board
async function dropPiece(x, y) {
    if (!selectedDropPiece || window.isSpectatorMode()) return;

    const response = await fetch(`/api/game/${gameId}/drop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            pieceType: selectedDropPiece.type,
            x,
            y,
            player: currentPlayerName
        })
    });

    const result = await response.json();
    if (result.success) {
        selectedDropPiece = null;
        updateGameState();
    } else {
        console.error('Drop failed:', result.message);
        showMessage(result.message || 'Drop failed', 'error');
    }
}

// Update mobile player bars with game data
function updateMobilePlayerBars() {
    if (!gameState) return;

    // Get mobile elements
    const mobileOpponentName = document.getElementById('mobile-opponent-name');
    const mobileOpponentElo = document.getElementById('mobile-opponent-elo');
    const mobileOpponentTimer = document.getElementById('mobile-opponent-timer');
    const mobileOpponentCaptured = document.getElementById('mobile-opponent-captured');
    const mobileOpponentColor = document.getElementById('mobile-opponent-color');
    const mobileOpponentMaterial = document.getElementById('mobile-opponent-material');
    const mobilePlayerName = document.getElementById('mobile-player-name');
    const mobilePlayerElo = document.getElementById('mobile-player-elo');
    const mobilePlayerTimer = document.getElementById('mobile-player-timer');
    const mobilePlayerCaptured = document.getElementById('mobile-player-captured');
    const mobilePlayerColor = document.getElementById('mobile-player-color');
    const mobilePlayerMaterial = document.getElementById('mobile-player-material');
    const mobileVariantBadge = document.getElementById('mobile-variant-badge');
    const mobileTournamentTimer = document.getElementById('mobile-tournament-timer');
    const mobileMaterialAdvantage = document.getElementById('mobile-material-advantage');

    if (!mobileOpponentName) return; // Mobile elements don't exist

    // Bottom bar matches board bottom: White when !isFlipped, Black when isFlipped
    const myColor = getMyPlayerColor();
    const spectator = window.isSpectatorMode();
    const p1You = (!spectator && myColor === 'white') ? ' (You)' : '';
    const p2You = (!spectator && myColor === 'black') ? ' (You)' : '';
    const showWhiteOnBottom = !isFlipped;
    const usesClocks = gameUsesClocks(gameState);
    const playerBar = document.querySelector('.player-bar');
    const opponentBar = document.querySelector('.opponent-bar');
    const playerAvatar = document.querySelector('.player-bar .player-avatar');
    const opponentAvatar = document.querySelector('.opponent-bar .player-avatar');

    // Calculate material difference
    const materialDiff = calculateMaterialDifference();

    // Update central material advantage display
    if (mobileMaterialAdvantage) {
        if (materialDiff > 0) {
            mobileMaterialAdvantage.textContent = `White +${materialDiff}`;
            mobileMaterialAdvantage.className = 'material-advantage white-ahead';
        } else if (materialDiff < 0) {
            mobileMaterialAdvantage.textContent = `Black +${Math.abs(materialDiff)}`;
            mobileMaterialAdvantage.className = 'material-advantage black-ahead';
        } else {
            mobileMaterialAdvantage.textContent = 'Equal';
            mobileMaterialAdvantage.className = 'material-advantage equal';
        }
    }

    if (showWhiteOnBottom) {
        // White on bottom (player bar), Black on top (opponent bar)
        mobilePlayerName.textContent = (gameState.player1 || 'Player 1') + p1You;
        mobilePlayerElo.textContent = gameState.player1Elo ? `(${Math.round(gameState.player1Elo)})` : '';
        if (mobilePlayerColor) mobilePlayerColor.textContent = '(White)';
        if (playerAvatar) {
            playerAvatar.src = 'pieces/white-pawn.png';
            playerAvatar.alt = 'White pawn';
        }

        mobileOpponentName.textContent = (gameState.player2 || 'Player 2') + p2You;
        mobileOpponentElo.textContent = gameState.player2Elo ? `(${Math.round(gameState.player2Elo)})` : '';
        if (mobileOpponentColor) mobileOpponentColor.textContent = '(Black)';
        if (opponentAvatar) {
            opponentAvatar.src = 'pieces/black-pawn.png';
            opponentAvatar.alt = 'Black pawn';
        }

        // Material advantage
        if (mobilePlayerMaterial && mobileOpponentMaterial) {
            if (materialDiff > 0) {
                mobilePlayerMaterial.textContent = `+${materialDiff}`;
                mobilePlayerMaterial.className = 'material-mobile ahead';
                mobileOpponentMaterial.textContent = '';
                mobileOpponentMaterial.className = 'material-mobile';
            } else if (materialDiff < 0) {
                mobileOpponentMaterial.textContent = `+${Math.abs(materialDiff)}`;
                mobileOpponentMaterial.className = 'material-mobile ahead';
                mobilePlayerMaterial.textContent = '';
                mobilePlayerMaterial.className = 'material-mobile';
            } else {
                mobilePlayerMaterial.textContent = '';
                mobileOpponentMaterial.textContent = '';
                mobilePlayerMaterial.className = 'material-mobile';
                mobileOpponentMaterial.className = 'material-mobile';
            }
        }

        // Captured pieces - White's captures shown on White's bar (captured black pieces)
        if (mobilePlayerCaptured && gameState.capturedByWhite) {
            const newHtml = gameState.capturedByWhite
                .map(p => getPieceImgHtml(p.type, false, 16))
                .join('');
            safeUpdateHtml(mobilePlayerCaptured, newHtml);
        }
        if (mobileOpponentCaptured && gameState.capturedByBlack) {
            const newHtml = gameState.capturedByBlack
                .map(p => getPieceImgHtml(p.type, true, 16))
                .join('');
            safeUpdateHtml(mobileOpponentCaptured, newHtml);
        }
    } else {
        // Black on bottom (player bar), White on top (opponent bar)
        mobilePlayerName.textContent = (gameState.player2 || 'Player 2') + p2You;
        mobilePlayerElo.textContent = gameState.player2Elo ? `(${Math.round(gameState.player2Elo)})` : '';
        if (mobilePlayerColor) mobilePlayerColor.textContent = '(Black)';
        if (playerAvatar) {
            playerAvatar.src = 'pieces/black-pawn.png';
            playerAvatar.alt = 'Black pawn';
        }

        mobileOpponentName.textContent = (gameState.player1 || 'Player 1') + p1You;
        mobileOpponentElo.textContent = gameState.player1Elo ? `(${Math.round(gameState.player1Elo)})` : '';
        if (mobileOpponentColor) mobileOpponentColor.textContent = '(White)';
        if (opponentAvatar) {
            opponentAvatar.src = 'pieces/white-pawn.png';
            opponentAvatar.alt = 'White pawn';
        }

        // Material advantage
        if (mobilePlayerMaterial && mobileOpponentMaterial) {
            if (materialDiff < 0) {
                mobilePlayerMaterial.textContent = `+${Math.abs(materialDiff)}`;
                mobilePlayerMaterial.className = 'material-mobile ahead';
                mobileOpponentMaterial.textContent = '';
                mobileOpponentMaterial.className = 'material-mobile';
            } else if (materialDiff > 0) {
                mobileOpponentMaterial.textContent = `+${materialDiff}`;
                mobileOpponentMaterial.className = 'material-mobile ahead';
                mobilePlayerMaterial.textContent = '';
                mobilePlayerMaterial.className = 'material-mobile';
            } else {
                mobilePlayerMaterial.textContent = '';
                mobileOpponentMaterial.textContent = '';
                mobilePlayerMaterial.className = 'material-mobile';
                mobileOpponentMaterial.className = 'material-mobile';
            }
        }

        // Captured pieces - Black's captures shown on Black's bar (captured white pieces)
        if (mobilePlayerCaptured && gameState.capturedByBlack) {
            const newHtml = gameState.capturedByBlack
                .map(p => getPieceImgHtml(p.type, true, 16))
                .join('');
            safeUpdateHtml(mobilePlayerCaptured, newHtml);
        }
        if (mobileOpponentCaptured && gameState.capturedByWhite) {
            const newHtml = gameState.capturedByWhite
                .map(p => getPieceImgHtml(p.type, false, 16))
                .join('');
            safeUpdateHtml(mobileOpponentCaptured, newHtml);
        }
    }

    // Active player highlight
    if (!usesClocks) {
        if (playerBar) {
            playerBar.classList.remove('active');
            playerBar.classList.remove('time-scramble');
        }
        if (opponentBar) {
            opponentBar.classList.remove('active');
            opponentBar.classList.remove('time-scramble');
        }
    } else {
        const isBottomSideActive = showWhiteOnBottom ? gameState.isWhiteTurn : !gameState.isWhiteTurn;
        if (playerBar) playerBar.classList.toggle('active', isBottomSideActive);
        if (opponentBar) opponentBar.classList.toggle('active', !isBottomSideActive);
    }

    // Sync timer text, visibility, and time-scramble highlights
    syncClockDisplays();

    // Update variant badge (supports comma-separated multi-variants and all TAT 2 geometries)
    if (mobileVariantBadge && gameState.variant && gameState.variant !== 'standard') {
        const variants = {
            'freestyle': '960',
            'kungfu': '⚡KF',
            'crazyhouse': '🏠',
            'kingofthehill': '⛰️ KOTH',
            'atomic': '💥 Atomic',
            'secret': '🕵️',
            'fogofwar': '🌫️',
            '4player': '4P',
            '3player_hex': '3-Hex',
            '2player_hex': '2-Hex',
            '6x6': '6×6',
            '6x6_same_bishop': '6×6B',
            '4x4': '4×4',
            '4x4_pawn_center': '4×4P'
        };
        const labels = String(gameState.variant)
            .split(',')
            .map(v => v.trim())
            .filter(v => v && v !== 'standard')
            .map(v => variants[v] || v);
        mobileVariantBadge.textContent = labels.join(' + ');
        mobileVariantBadge.style.display = labels.length > 0 ? 'inline' : 'none';
    } else if (mobileVariantBadge) {
        mobileVariantBadge.style.display = 'none';
    }
}

// Call updateMobilePlayerBars in renderGame
const originalRenderGame = renderGame;
renderGame = function () {
    originalRenderGame();
    updateMobilePlayerBars();
};

// Mobile button event handlers
const mobileFlipBtn = document.getElementById('mobile-flip-btn');
const mobileDrawBtn = document.getElementById('mobile-draw-btn');
const mobileResignBtn = document.getElementById('mobile-resign-btn');

if (mobileFlipBtn) {
    mobileFlipBtn.addEventListener('click', () => {
        isFlipped = !isFlipped;
        reorderSquaresForFlip();
        updateBoard();
        updateBoardOrientation();
        updateMobilePlayerBars();
    });
}

if (mobileDrawBtn) {
    mobileDrawBtn.addEventListener('click', () => {
        drawBtn.click(); // Trigger the existing draw button
    });
}

if (mobileResignBtn) {
    mobileResignBtn.addEventListener('click', () => {
        resignBtn.click(); // Trigger the existing resign button
    });
}

// Confirmation Modal Handlers
const confirmMoveBtn = document.getElementById('confirm-move-btn');
const cancelMoveBtn = document.getElementById('cancel-move-btn');
const confirmationModal = document.getElementById('confirmation-modal');

if (confirmMoveBtn) {
    confirmMoveBtn.addEventListener('click', async () => {
        if (pendingMove) {
            await makeMove(pendingMove.startX, pendingMove.startY, pendingMove.endX, pendingMove.endY);
            pendingMove = null;
            confirmationModal.classList.remove('show');
            clearSelection();
        }
    });
}

if (cancelMoveBtn) {
    cancelMoveBtn.addEventListener('click', () => {
        pendingMove = null;
        confirmationModal.classList.remove('show');
    });
}

// ==================== Move History Navigation ====================

const navStartBtn = document.getElementById('nav-start');
const navBackBtn = document.getElementById('nav-back');
const navForwardBtn = document.getElementById('nav-forward');
const navEndBtn = document.getElementById('nav-end');
const moveCounterEl = document.getElementById('move-counter');
const moveNavigation = document.querySelector('.move-navigation');

// Check if we're viewing history (not the current position)
function isViewingHistory() {
    return historyViewIndex >= 0;
}

// Update the move counter display and button states
function updateNavigationUI() {
    const totalMoves = gameState?.moveHistory?.length || 0;
    const currentView = historyViewIndex < 0 ? totalMoves : historyViewIndex;

    console.log(`[NAV] updateNavigationUI: historyViewIndex=${historyViewIndex}, totalMoves=${totalMoves}, currentView=${currentView}`);

    if (moveCounterEl) {
        moveCounterEl.textContent = `${currentView}/${totalMoves}`;
    }

    // Update button states
    // Back/Start are disabled at position 0 (starting position)
    if (navStartBtn) navStartBtn.disabled = currentView === 0;
    if (navBackBtn) navBackBtn.disabled = currentView === 0;
    // Forward/End are disabled when at live position (historyViewIndex < 0)
    if (navForwardBtn) navForwardBtn.disabled = historyViewIndex < 0;
    if (navEndBtn) navEndBtn.disabled = historyViewIndex < 0;

    // Visual indicator for history mode
    if (moveNavigation) {
        moveNavigation.classList.toggle('viewing-history', isViewingHistory());
    }
    if (chessboard) {
        chessboard.classList.toggle('viewing-history', isViewingHistory());
    }
}

// Render a specific board state from history
function renderHistoricalBoard(moveIndex) {
    if (!gameState || !gameState.moveHistory) return;

    console.log(`[NAV] renderHistoricalBoard(${moveIndex}), totalMoves: ${gameState.moveHistory.length}`);

    // Build the board state at a specific move index
    // moveIndex = 0 means starting position (no moves applied)
    // moveIndex = N means board after moves 0..N-1 have been applied
    const board = buildBoardAtMove(moveIndex);
    if (!board) return;

    // Get the move for highlighting - this is the move that was just made to reach this position
    let lastMove = null;
    if (moveIndex > 0 && gameState.moveHistory[moveIndex - 1]) {
        lastMove = gameState.moveHistory[moveIndex - 1];
        console.log(`[NAV] Highlighting move ${moveIndex - 1}:`, lastMove);
    } else {
        console.log(`[NAV] No move to highlight (starting position)`);
    }

    if (typeof updateBoardCanvas === 'function') {
        updateBoardCanvas(board, lastMove);
        return;
    }

    // Render the historical board (legacy DOM)
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            const square = document.getElementById(`square-${x}-${y}`);
            if (!square) continue;

            // Clear existing piece
            const existingPiece = square.querySelector('.piece');
            if (existingPiece) existingPiece.remove();

            // Remove valid move indicators
            const existingIndicator = square.querySelector('.valid-move-indicator');
            if (existingIndicator) existingIndicator.remove();

            // Update last-move highlight
            const isLastMoveSquare = lastMove && (
                (x === lastMove.startX && y === lastMove.startY) ||
                (x === lastMove.endX && y === lastMove.endY)
            );
            square.classList.toggle('last-move', isLastMoveSquare);

            // Add piece if present
            const piece = board[x][y];
            if (piece) {
                const pieceImg = document.createElement('img');
                pieceImg.className = 'piece';
                const color = piece.isWhite ? 'white' : 'black';
                pieceImg.src = `pieces/${color}-${piece.type}.png`;
                pieceImg.alt = `${color} ${piece.type}`;
                pieceImg.draggable = false; // Disable dragging in history mode
                square.appendChild(pieceImg);
                square.classList.add('has-piece');
            } else {
                square.classList.remove('has-piece');
            }
        }
    }
}

// Build the board state at a specific move index (0 = starting position)
function buildBoardAtMove(moveIndex) {
    if (!gameState) return null;
    const vStr = String(gameState.variant || '');
    if (vStr.includes('4player') || vStr.includes('6x6') || vStr.includes('4x4') || vStr.includes('hex') || vStr.includes('fogofwar')) {
        return gameState.board;
    }

    // Start with the initial board setup - use variant and startPosId for Chess960
    const board = createInitialBoard(gameState.variant, gameState.startPosId);

    // Apply moves up to (but not including) moveIndex
    for (let i = 0; i < moveIndex && i < gameState.moveHistory.length; i++) {
        const move = gameState.moveHistory[i];
        applyMoveToBoard(board, move);
    }

    return board;
}

// Get Chess960 position from ID (Scharnagl's method)
function get960Position(id) {
    const pieceArr = new Array(8).fill(null);

    // 1. Place Bishops
    const lightSquares = [1, 3, 5, 7];
    const darkSquares = [0, 2, 4, 6];

    const r1 = id % 4;
    const q1 = Math.floor(id / 4);

    const r2 = q1 % 4;
    const q2 = Math.floor(q1 / 4);

    pieceArr[lightSquares[r1]] = 'bishop';
    pieceArr[darkSquares[r2]] = 'bishop';

    // 2. Place Queen
    const r3 = q2 % 6;
    const q3 = Math.floor(q2 / 6);

    let empty = pieceArr.map((p, i) => p === null ? i : -1).filter(i => i !== -1);
    pieceArr[empty[r3]] = 'queen';

    // 3. Place Knights (10 combinations for 2 knights in 5 slots)
    const knightConfigs = [
        [0, 1], [0, 2], [0, 3], [0, 4],
        [1, 2], [1, 3], [1, 4],
        [2, 3], [2, 4],
        [3, 4]
    ];

    const kConfig = knightConfigs[q3];
    empty = pieceArr.map((p, i) => p === null ? i : -1).filter(i => i !== -1);

    pieceArr[empty[kConfig[0]]] = 'knight';
    pieceArr[empty[kConfig[1]]] = 'knight';

    // 4. Place Rooks and King (remaining 3 slots: Rook, King, Rook)
    empty = pieceArr.map((p, i) => p === null ? i : -1).filter(i => i !== -1);
    pieceArr[empty[0]] = 'rook';
    pieceArr[empty[1]] = 'king';
    pieceArr[empty[2]] = 'rook';

    return pieceArr;
}

// Create an initial chess board (supports standard and Chess960 positions)
function createInitialBoard(variant, startPosId) {
    const board = Array(8).fill(null).map(() => Array(8).fill(null));

    // Setup pawns (same for all variants)
    for (let x = 0; x < 8; x++) {
        board[x][1] = { type: 'pawn', isWhite: false };
        board[x][6] = { type: 'pawn', isWhite: true };
    }

    // Setup back rows
    let backRow;
    if (String(variant || '').includes('freestyle') && startPosId !== undefined && startPosId !== null) {
        // Chess960: Use the position ID to get the correct piece arrangement
        backRow = get960Position(startPosId);
    } else {
        // Standard chess position
        backRow = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
    }

    for (let x = 0; x < 8; x++) {
        board[x][0] = { type: backRow[x], isWhite: false };
        board[x][7] = { type: backRow[x], isWhite: true };
    }

    return board;
}


// Apply a single move to a board state
function applyMoveToBoard(board, move) {
    // Handle Crazyhouse drop moves
    if (move.drop) {
        const isWhite = move.player && gameState ?
            (move.player.toLowerCase() === gameState.player1?.toLowerCase()) : true;
        board[move.x][move.y] = { type: move.pieceType, isWhite };
        return;
    }

    if (move.castling) {
        // Handle castling (supports Chess960 via rookStartX)
        const rank = move.startY;
        const isKingside = move.castling === 'kingside';

        // Use rookStartX from move history if available (Chess960), fall back to standard
        const rookFromX = move.rookStartX !== undefined ? move.rookStartX : (isKingside ? 7 : 0);
        const rookToX = isKingside ? 5 : 3;

        // Get pieces before clearing
        const king = board[move.startX][rank];
        const rook = board[rookFromX][rank];

        // Clear both starting squares first (handles cases where king/rook overlap destinations)
        board[move.startX][rank] = null;
        board[rookFromX][rank] = null;

        // Place pieces at destinations
        board[move.endX][rank] = king;
        board[rookToX][rank] = rook;
    } else if (move.enPassant) {
        // Handle en passant
        const piece = board[move.startX][move.startY];
        board[move.startX][move.startY] = null;
        board[move.endX][move.endY] = piece;
        // Remove captured pawn (same file as destination, same rank as start)
        board[move.endX][move.startY] = null;
    } else if (move.atomic) {
        // Handle atomic moves (captures cause explosions)
        const piece = board[move.startX][move.startY];
        const targetPiece = board[move.endX][move.endY];
        board[move.startX][move.startY] = null;

        if (targetPiece) {
            // Capture occurred — explosion!
            // Remove the capturing piece (it explodes too)
            board[move.endX][move.endY] = null;

            // Remove all adjacent non-pawn pieces
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = move.endX + dx;
                    const ny = move.endY + dy;
                    if (nx >= 0 && nx < 8 && ny >= 0 && ny < 8) {
                        const adj = board[nx][ny];
                        if (adj && adj.type !== 'pawn') {
                            board[nx][ny] = null;
                        }
                    }
                }
            }
        } else {
            // Non-capture atomic move — just move the piece normally
            board[move.endX][move.endY] = piece;
        }
    } else {
        // Normal move
        const piece = board[move.startX][move.startY];
        board[move.startX][move.startY] = null;
        board[move.endX][move.endY] = piece;

        // Handle promotion
        if (piece && piece.type === 'pawn') {
            if ((piece.isWhite && move.endY === 0) || (!piece.isWhite && move.endY === 7)) {
                piece.type = move.promotionPiece || 'queen';
            }
        }
    }
}

// Navigate to start (position 0 = before any moves)
function navigateToStart() {
    console.log('[NAV] navigateToStart called');
    if (!gameState?.moveHistory?.length) {
        console.log('[NAV] No move history, returning');
        return;
    }
    historyViewIndex = 0;
    console.log(`[NAV] Set historyViewIndex to 0, calling renderHistoricalBoard(0)`);
    renderHistoricalBoard(0);
    updateNavigationUI();
    clearSelection();
}

// Navigate back one move
function navigateBack() {
    console.log('[NAV] navigateBack called');
    if (!gameState?.moveHistory?.length) {
        console.log('[NAV] No move history, returning');
        return;
    }

    const totalMoves = gameState.moveHistory.length;
    console.log(`[NAV] Current historyViewIndex=${historyViewIndex}, totalMoves=${totalMoves}`);

    let targetIndex;

    if (historyViewIndex === -1) {
        // Currently at live position (all moves applied)
        // Going back means showing state after totalMoves-1 moves
        targetIndex = totalMoves - 1;
        console.log(`[NAV] At live, going back to position ${targetIndex}`);
    } else if (historyViewIndex > 0) {
        // Already in history, go back one more
        targetIndex = historyViewIndex - 1;
        console.log(`[NAV] In history, going back from ${historyViewIndex} to ${targetIndex}`);
    } else {
        // Already at position 0, can't go back further
        console.log('[NAV] Already at position 0, cannot go back');
        return;
    }

    historyViewIndex = targetIndex;
    console.log(`[NAV] Rendering historical board at position ${historyViewIndex}`);
    renderHistoricalBoard(historyViewIndex);
    updateNavigationUI();
    clearSelection();
}

// Navigate forward one move  
function navigateForward() {
    console.log('[NAV] navigateForward called');
    if (!gameState?.moveHistory?.length) {
        console.log('[NAV] No move history, returning');
        return;
    }

    if (historyViewIndex === -1) {
        console.log('[NAV] Already at live position, cannot go forward');
        return;
    }

    const totalMoves = gameState.moveHistory.length;
    console.log(`[NAV] Current historyViewIndex=${historyViewIndex}, totalMoves=${totalMoves}`);

    const targetIndex = historyViewIndex + 1;
    console.log(`[NAV] Target index after increment: ${targetIndex}`);

    if (targetIndex >= totalMoves) {
        // Reached the live position
        console.log('[NAV] Reached live position, setting historyViewIndex=-1 and calling updateBoard');
        historyViewIndex = -1;
        updateBoard(true); // Force refresh to ensure board is restored correctly
    } else {
        // Still in history
        console.log(`[NAV] Moving forward to position ${targetIndex}`);
        historyViewIndex = targetIndex;
        renderHistoricalBoard(historyViewIndex);
    }

    updateNavigationUI();
    clearSelection();
}

// Navigate to end (live position)
function navigateToEnd() {
    console.log('[NAV] navigateToEnd called');
    if (historyViewIndex === -1) {
        console.log('[NAV] Already at live position');
        return;
    }

    console.log('[NAV] Returning to live position');
    historyViewIndex = -1;
    updateBoard(true); // Force refresh to ensure board is restored correctly
    updateNavigationUI();
    clearSelection();
}

// Event listeners for navigation buttons
if (navStartBtn) navStartBtn.addEventListener('click', navigateToStart);
if (navBackBtn) navBackBtn.addEventListener('click', navigateBack);
if (navForwardBtn) navForwardBtn.addEventListener('click', navigateForward);
if (navEndBtn) navEndBtn.addEventListener('click', navigateToEnd);

// Keyboard navigation
document.addEventListener('keydown', (e) => {
    // Only handle arrow keys if not typing in an input
    if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') return;

    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigateBack();
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigateForward();
    } else if (e.key === 'Home') {
        e.preventDefault();
        navigateToStart();
    } else if (e.key === 'End') {
        e.preventDefault();
        navigateToEnd();
    }
});

// Initial navigation UI update
setTimeout(() => {
    updateNavigationUI();
}, 1000);
