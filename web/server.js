require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const { MongoClient } = require('mongodb');
const AccountStore = require('./lib/AccountStore');

let dbClient;
let db;
let tournamentStateCollection;
let issuesCollection;
const mongoUri = process.env.MONGODB_URI;

async function connectDB() {
    if (!mongoUri) {
        console.error('[DB] No MONGODB_URI found.');
        return false;
    }
    try {
        dbClient = new MongoClient(mongoUri);
        await dbClient.connect();
        db = dbClient.db('chessDB');
        tournamentStateCollection = db.collection('tournament_state');
        issuesCollection = db.collection('issues_tat');
        console.log('[DB] Connected to MongoDB');
        return true;
    } catch (err) {
        console.error('[DB] Failed to connect to MongoDB', err);
        return false;
    }
}

const express = require('express');
const nodemailer = require('nodemailer');
const path = require('path');
const Tournament = require('./lib/Tournament');
const { ChessGame } = require('./lib/ChessGame');
const ComputerPlayer = require('./lib/ComputerPlayer');
const TournamentAI = require('./lib/TournamentAI');
const GlobalAnalyzer = require('./lib/GlobalAnalyzer');

function getRequiredPlayersForVariant(variant) {
    if (!variant) return 2;
    const v = variant.toLowerCase();
    if (v.includes('4player') || v.includes('four') || v === 'bughouse') return 4;
    if (v.includes('3player') || v.includes('three')) return 3;
    return 2;
}

// Global error handlers - prevent crashes from unhandled errors
process.on('uncaughtException', (err) => {
    console.error('[FATAL] Uncaught Exception:', err);
    console.error(err.stack);
    // Save state before potential crash
    try { if (typeof saveState === 'function') saveState(); } catch (e) { /* ignore */ }
    // Don't exit - try to keep running
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('[FATAL] Unhandled Promise Rejection:', reason);
    // Don't exit - try to keep running
});

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());

// Store issues in memory as a foolproof fallback
const globalIssues = [];

// Issue Reporting Endpoint
app.post('/api/report-issue', async (req, res) => {
    const { issue } = req.body;
    if (!issue) return res.status(400).json({ error: 'Issue text is required' });

    const issueDoc = {
        action: 'report',
        id: Date.now(),
        date: new Date().toISOString(),
        issue: issue,
        sheet: 'tat'
    };

    if (typeof issuesCollection !== 'undefined' && issuesCollection) {
        issuesCollection.insertOne(issueDoc).catch(e => console.error('Error saving issue to DB', e));
    } else {
        if (typeof globalIssues !== 'undefined') globalIssues.push(`[${new Date().toISOString()}] ${issue}`);
    }

    const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
    if (webhookUrl) {
        fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(issueDoc)
        }).catch(err => console.error('Error sending issue to Google Sheets webhook:', err));
    } else {
        console.warn('GOOGLE_SHEETS_WEBHOOK_URL is not set. Issue not saved to Google Sheets.');
    }

    try {
        const transporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 587,
            secure: false, // upgrade later with STARTTLS
            requireTLS: true,
            auth: {
                user: 'changfourafrica@gmail.com',
                pass: process.env.EMAIL_PASSWORD || 'zbenvnfttszofycj'
            },
            connectionTimeout: 10000, // 10 seconds timeout instead of 60s
            greetingTimeout: 10000,
            socketTimeout: 10000
        });

        const mailOptions = {
            from: 'changfourafrica@gmail.com',
            to: 'changfourafrica@gmail.com',
            subject: 'chess tournament issue',
            text: `a user of the chess tournament app has had this issue : ${issue}`
        };

        await transporter.sendMail(mailOptions);
        res.json({ success: true, message: 'Issue reported successfully.' });
    } catch (err) {
        console.error('Error sending issue report email:', err);
        res.json({ success: true, message: 'Issue reported but email failed.' });
    }
});

// Admin Endpoint to view reported issues directly
app.get('/api/admin/issues', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    const sheetUrl = process.env.GOOGLE_SHEET_UI_URL || '#';
    res.send(`
        <html>
            <head>
                <title>Admin - Issues</title>
                <style>
                    body { font-family: Arial, sans-serif; padding: 40px; text-align: center; }
                    .btn { display: inline-block; padding: 10px 20px; background-color: #4CAF50; color: white; text-decoration: none; border-radius: 4px; font-weight: bold; }
                    .btn:hover { background-color: #45a049; }
                    p { font-size: 1.2em; color: #555; }
                </style>
            </head>
            <body>
                <h2>Tournament Issues Admin</h2>
                <p>Issues are tracked in MongoDB and synced to Google Sheets!</p>
                <p>You can view them, sort them, and mark them as "Dealt With" directly in the spreadsheet.</p>
                <br/>
                <a href="${sheetUrl}" class="btn" target="_blank">Open Google Sheets Dashboard</a>
            </body>
        </html>
    `);
});

// Redirect /index.html to / so browsers always navigate to the canonical root URL
app.get('/index.html', (req, res) => {
    res.redirect(302, '/');
});

// Serve static files: never cache HTML/JS/CSS so updates apply immediately; cache media assets for 1 day
app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: '1d',
    setHeaders: (res, filePath) => {
        if (/\.html$/i.test(filePath)) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Content-Disposition', 'inline');
            res.setHeader('X-Content-Type-Options', 'nosniff');
        }
        if (/\.(html|js|css)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }
    }
}));

// Global tournament instance
const tournament = new Tournament();

const accountStore = new AccountStore({
    usersFilePath: path.join(__dirname, 'users.json'),
    sessionsFilePath: path.join(__dirname, 'sessions.json'),
    legacyUsersFiles: [path.join(__dirname, '..', 'TAT-2', 'TAT-2', 'web', 'users.json')]
});

tournament.onGameResultRecorded = async (humanResults) => {
    for (const hr of humanResults) {
        const updated = await accountStore.recordGameOutcome(hr.name, {
            eloChange: hr.eloChange,
            outcome: hr.outcome
        });
        if (updated) {
            const tp = tournament.getPlayerByName(hr.name);
            if (tp && !tp.isComputerPlayer()) {
                tp.setElo(updated.elo);
            }
        }
    }
};

// Active games storage
const activeGames = new Map();
GlobalAnalyzer.setGamesMap(activeGames);
let tournamentMonitorInterval = null;
let autoMatchmakingInterval = null;
let timeoutMonitorInterval = null;

// Game offers storage
let gameOffers = [];
let offerIdCounter = 1;

// Tournament AI for strategic decisions
const tournamentAI = new TournamentAI(tournament);

// Human priority delay - computers must wait this long before accepting offers
const HUMAN_PRIORITY_DELAY = 10000; // 10 seconds

// Helper to create and start a game
function createGame(playersArray, timeControlMinutes, incrementSeconds = 0, timeStages = [], variant = 'standard', startPos = 'random', cooldownSeconds = 10, gameId = null, secretOptions = null) {
    // Check if tournament is running before creating game
    if (!tournament.checkIsRunning()) {
        console.warn(`Cannot create game: Tournament is not running`);
        return { success: false, error: 'Tournament is not running' };
    }

    let gamePlayers = [...playersArray]; // Copy to avoid mutating original

    // Logic for New Game vs Restore
    if (!gameId) {
        // NEW GAME: Randomize player order (colors)
        for (let i = gamePlayers.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [gamePlayers[i], gamePlayers[j]] = [gamePlayers[j], gamePlayers[i]];
        }

        // Generate unique ID using timestamp and random string to avoid collisions across server restarts
        gameId = `game_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;

        console.log(`[COLOR] Matchup: original ${playersArray.join(' vs ')} -> randomized ${gamePlayers.join(', ')}`);
    } else {
        // RESTORE: Trust provided players order
        console.log(`[RESTORE] Game ${gameId}: ${gamePlayers.join(', ')}`);
    }

    const tPlayers = gamePlayers.map(name => tournament.getPlayerByName(name));
    if (tPlayers.some(p => !p)) return { success: false, error: 'One or more players not found' };

    // Get ELO ratings
    const elos = tPlayers.map(p => p.getElo());

    // Strict Busy Check (skip if restoring?)
    // If restoring, players ARE busy probably.
    // Let's assume if gameId is provided, we skip busy check or handle it.
    // Actually, 'loadState' manages busy flag.
    // So createGame should just proceed.
    // But if we call createGame during restore, we might want to skip this check?
    // Or we expect players to NOT be busy yet because we just loaded them?
    // 'loadState' sets players busy status AFTER creating game? 
    // Or we rely on createGame to set them busy.
    // Ideally, createGame sets them busy.
    // So players should be free before this.
    // NOTE: In `fromJSON`, player busy status is loaded. We might need to clear it before calling createGame?
    // OR, we instantiate ChessGame manually in loadState and don't use createGame?
    // `createGame` does a lot of setup (worker threads, event coding).
    // Better to use `createGame` logic but reused.
    // For now, let's assume players are free when we call this (because we reset them or they are loaded as such).

    // Actually, if loaded from JSON, they might be marked busy=true.
    // We should allow busy players if `gameId` matches their `activeGameId`.
    // Check busy status
    for (const p of tPlayers) {
        if (p.isBusy() && p.getActiveGameId() !== gameId) {
            console.warn(`Cannot create game: ${p.getName()} is busy in ${p.getActiveGameId()}`);
            return { success: false, error: `${p.getName()} is busy` };
        }
    }

    let game = null;

    const handleGameEnd = (result) => {
        console.log(`Game ${gameId} ended. Winner: ${result.winner}, Reason: ${result.reason}`);

        const endedPlayers = gamePlayers.map(name => tournament.getPlayerByName(name));

        try {
            if (endedPlayers.every(p => p)) {
                const duration = game ? game.getDuration() : 0;
                const playerNames = game && game.players ? game.players.map(p => p.name) : gamePlayers;
                const gameVariant = game ? game.variant : variant;
                if (tournament.isRunning || result.reason !== 'tournament_timeout') {
                    // Do not award survival bonus time to an already-eliminated player
                    let effectiveWinner = result.winner;
                    if (tournament.mode === 'survival' && effectiveWinner) {
                        const winPlayer = tournament.getPlayerByName(effectiveWinner);
                        if (winPlayer && winPlayer.eliminated) {
                            effectiveWinner = null;
                        }
                    }
                    tournament.recordGameResult(playerNames, effectiveWinner, duration, gameVariant);
                }
            }
        } catch (e) {
            console.error(`Error recording game result for game ${gameId}:`, e);
        } finally {
            endedPlayers.forEach(p => { 
                if (p) {
                    p.setBusy(false);
                    if (p.setLastGameEndTime) p.setLastGameEndTime(Date.now());
                }
            });
            if (game && game.cleanup) game.cleanup();

            // Delay game deletion to give clients time to see the final game state
            setTimeout(() => {
                if (activeGames.get(gameId) === game) {
                    activeGames.delete(gameId);
                    console.log(`Game ${gameId} removed from active games after delay`);
                }
            }, 30000);

            // Save state immediately after game end
            saveState();
        }
    };

    try {
        // Assign colors based on variant and position in randomized array
        const is4PlayerVariant = String(variant || '').toLowerCase().includes('4player');
        const colorNames = is4PlayerVariant
            ? ['red', 'blue', 'yellow', 'green']
            : ['white', 'black', 'red', 'blue', 'yellow', 'green'];
        const assignedPlayers = gamePlayers.map((name, index) => ({
            name,
            color: colorNames[index] || `color${index}`
        }));

        const playerElosMap = {};
        tPlayers.forEach((p, idx) => {
            playerElosMap[assignedPlayers[idx].color] = p.getElo();
        });

        game = new ChessGame(
            assignedPlayers,
            gameId,
            timeControlMinutes,
            handleGameEnd, // timeControlOrGameOver
            incrementSeconds,
            timeStages,
            variant,
            startPos,
            cooldownSeconds,
            playerElosMap
        );
        if (secretOptions) {
            game.secretOptions = secretOptions;
        }

        // Set busy state for all human players
        tPlayers.forEach(p => {
            if (!p.isComputerPlayer()) {
                p.setBusy(true);
            }
        });

        game.getTournamentTimeRemaining = () => tournament.getRemainingTime();

        // Use each player's persistent engine (already warm) instead of creating a
        // brand-new ComputerPlayer per game, which would trigger a Stockfish boot delay.
        let hasComputer = false;
        let isAllComputers = true;

        assignedPlayers.forEach((assigned, idx) => {
            const p = tPlayers[idx];
            if (p.isComputerPlayer()) {
                hasComputer = true;
                game.setPlayerType(assigned.color, 'computer', p.getLevel(), p.getEngine());
            } else {
                isAllComputers = false;
            }
            p.setBusy(true, gameId);
        });

        activeGames.set(gameId, game);

        console.log(`Starting game ${gameId} (variant: ${variant}, players: ${assignedPlayers.map(p => p.name).join(', ')})`);
        game.startGame();

        saveState(); // Save state after creation

        return { success: true, gameId, isComputerVsComputer: isAllComputers, message: 'Game started' };
    } catch (err) {
        console.error(`[CREATE_GAME ERROR] Failed to create game ${gameId}:`, err);
        tPlayers.forEach(p => { if (p) p.setBusy(false); });
        return { success: false, error: err.message || 'Failed to create game' };
    }
}

// ================= Persistence Logic =================
const STATE_FILE = path.join(__dirname, 'tournament_state.json');
const STATE_BACKUP_FILE = path.join(__dirname, 'tournament_state.backup.json');
const fs = require('fs');
let stateLoaded = false;
let saveStateInterval = null;
let dbLoadFailed = false;
let pendingSavePromise = Promise.resolve();
let isShuttingDown = false;

// Create backup of state file before saving new state
function backupState() {
    try {
        if (fs.existsSync(STATE_FILE)) {
            fs.copyFileSync(STATE_FILE, STATE_BACKUP_FILE);
        }
    } catch (err) {
        console.error('[BACKUP] Failed to backup state:', err.message);
    }
}

function saveState({ force = false } = {}) {
    if (!stateLoaded) return Promise.resolve();
    if (force) dbLoadFailed = false;

    const state = {
        timestamp: Date.now(),
        tournament: tournament.toJSON(),
        activeGames: Array.from(activeGames.values()).filter(g => !g.isGameOver).map(g => g.toJSON()),
        gameOffers: gameOffers
    };

    try {
        backupState();
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    } catch (err) {
        console.error('[STATE_SAVE] Failed to write local state file:', err.message);
    }

    if (typeof tournamentStateCollection !== 'undefined' && tournamentStateCollection && !dbLoadFailed) {
        pendingSavePromise = pendingSavePromise
            .then(() => tournamentStateCollection.updateOne(
                { _id: 'stateData_tat2' },
                { $set: { data: state } },
                { upsert: true }
            ))
            .catch(err => console.error('[DB] Failed to save state', err));
        return pendingSavePromise;
    }

    return Promise.resolve();
}

async function loadState() {
    try {
        let data;
        if (typeof tournamentStateCollection !== 'undefined' && tournamentStateCollection) {
            const retryDelays = [400, 800];
            for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                    const doc = await tournamentStateCollection.findOne({ _id: 'stateData_tat2' });
                    if (doc && doc.data) data = doc.data;
                    dbLoadFailed = false;
                    break;
                } catch (err) {
                    console.error(`[DB] loadState attempt ${attempt}/3 failed:`, err.message);
                    if (attempt < 3) {
                        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt - 1]));
                    } else {
                        dbLoadFailed = true;
                        console.error('[DB] All loadState attempts failed; skipping DB overwrites until a mutating action succeeds.');
                    }
                }
            }
        }
        if (!data && fs.existsSync(STATE_FILE)) {
            data = JSON.parse(fs.readFileSync(STATE_FILE));
        }
        if (!data) return;
        console.log('[STATE_LOAD] Loading tournament state...');

        // Verbose logging for debugging timer issues
        const savedTimestamp = data.timestamp;
        const savedStartTime = data.tournament?.startTime;
        const savedDuration = data.tournament?.durationLimit;
        const savedIsRunning = data.tournament?.isRunning;

        console.log(`[STATE_LOAD] File timestamp: ${new Date(savedTimestamp).toISOString()}`);
        console.log(`[STATE_LOAD] Tournament isRunning: ${savedIsRunning}`);

        if (savedIsRunning && savedStartTime && savedDuration) {
            const elapsed = Date.now() - savedStartTime;
            const remaining = savedDuration - elapsed;
            console.log(`[STATE_LOAD] StartTime: ${new Date(savedStartTime).toISOString()}`);
            console.log(`[STATE_LOAD] Duration limit: ${(savedDuration / 60000).toFixed(1)} minutes`);
            console.log(`[STATE_LOAD] Elapsed since start: ${(elapsed / 60000).toFixed(1)} minutes`);
            console.log(`[STATE_LOAD] Remaining time: ${(remaining / 60000).toFixed(1)} minutes`);

            if (remaining <= 0) {
                console.log(`[STATE_LOAD] WARNING: Tournament time already expired!`);
            }
        }

        // Restore Tournament
        const restoredTournament = Tournament.fromJSON(data.tournament);
        tournament.players = restoredTournament.players;
        tournament.isRunning = restoredTournament.isRunning;
        tournament.startTime = restoredTournament.startTime;
        tournament.durationLimit = restoredTournament.durationLimit;
        tournament.mode = restoredTournament.mode || 'legacy';
        tournament.gamesCompleted = restoredTournament.gamesCompleted || 0;
        tournament.resultsRecorded = Boolean(restoredTournament.resultsRecorded);
        tournament.allowVariants = restoredTournament.allowVariants;
        tournament.allowedVariants = restoredTournament.allowedVariants;
        tournament.lastRoster = Array.isArray(restoredTournament.lastRoster) ? restoredTournament.lastRoster : [];
        tournament.lastConfig = restoredTournament.lastConfig || null;

        const expiredWhileDown = Boolean(
            tournament.isRunning &&
            tournament.startTime &&
            tournament.durationLimit &&
            tournament.mode !== 'survival' &&
            (Date.now() - tournament.startTime >= tournament.durationLimit)
        );

        // Sync restored human players' Elos with shared permanent AccountStore
        for (const p of tournament.players) {
            if (!p.isComputerPlayer()) {
                const acc = await accountStore.getUserByUsername(p.getName());
                if (acc && typeof acc.elo === 'number') {
                    p.setElo(acc.elo);
                }
            }
        }

        // Restore Offers (filter out any corrupted offers that failed to start a game)
        gameOffers = (data.gameOffers || []).filter(o => o && Array.isArray(o.acceptedBy) && o.acceptedBy.length < (o.requiredPlayers || 2));
        if (gameOffers.length > 0) {
            offerIdCounter = Math.max(...gameOffers.map(o => o.id)) + 1;
        }

        // Restore Active Games
        activeGames.clear();
        if (data.activeGames) {
            for (const gameData of data.activeGames) {
                let game = null;
                const handleGameEnd = (result) => {
                    console.log(`Game ${gameData.gameId} ended. Winner: ${result.winner}, Reason: ${result.reason}`);
                    const playerNames = game && game.players ? game.players.map(p => p.name) : [gameData.player1, gameData.player2].filter(Boolean);
                    const endedPlayers = playerNames.map(name => tournament.getPlayerByName(name));
                    try {
                        if (endedPlayers.length > 0 && endedPlayers.every(p => p)) {
                            if (tournament.isRunning || result.reason !== 'tournament_timeout') {
                                tournament.recordGameResult(playerNames, result.winner, game ? game.getDuration() : 0, game ? game.variant : gameData.variant);
                            }
                        }
                    } catch (e) {
                        console.error(`Error recording game result for game ${gameData.gameId}:`, e);
                    } finally {
                        endedPlayers.forEach(p => {
                            if (p) {
                                p.setBusy(false);
                                if (p.setLastGameEndTime) p.setLastGameEndTime(Date.now());
                            }
                        });
                        if (game && game.cleanup) game.cleanup();

                        // Delay game deletion to give clients time to see the final game state
                        setTimeout(() => {
                            if (activeGames.get(gameData.gameId) === game) {
                                activeGames.delete(gameData.gameId);
                                console.log(`Game ${gameData.gameId} removed from active games after delay`);
                            }
                        }, 30000);

                        saveState();
                    }
                };

                const enginesByColor = {};
                const gamePlayersList = Array.isArray(gameData.players) && gameData.players.length > 0
                    ? gameData.players
                    : [
                        gameData.player1 ? { name: gameData.player1, color: 'white' } : null,
                        gameData.player2 ? { name: gameData.player2, color: 'black' } : null
                    ].filter(Boolean);

                for (const gp of gamePlayersList) {
                    const tp = tournament.getPlayerByName(gp.name);
                    if (tp && tp.isComputerPlayer()) {
                        enginesByColor[gp.color] = tp.getEngine();
                    }
                }

                game = ChessGame.fromJSON(gameData, handleGameEnd, {
                    enginesByColor,
                    deferStart: true
                });
                game.getTournamentTimeRemaining = () => tournament.getRemainingTime();

                if (game.isGameOver) {
                    console.log(`Skipping already completed game ${game.gameId} during restore`);
                    continue;
                }

                activeGames.set(game.gameId, game);

                if (!expiredWhileDown && tournament.isRunning) {
                    for (const gp of game.players) {
                        const tp = tournament.getPlayerByName(gp.name);
                        if (tp) tp.setBusy(true, game.gameId);
                    }
                    const hasComputer = Object.values(game.playerTypes || {}).some(t => t === 'computer') ||
                        game.whitePlayerType === 'computer' || game.blackPlayerType === 'computer';
                    if (hasComputer && !game.isGameOver) {
                        console.log(`Resuming game ${game.gameId} (computers involved)`);
                        game.startGame();
                    }
                }
            }

            if (data.activeGames.length > 0) {
                const maxId = Math.max(...data.activeGames.map(g => parseInt(String(g.gameId || '').replace('game_', ''), 10)));
                if (!isNaN(maxId)) gameIdCounter = maxId + 1;
            }
        }

        if (expiredWhileDown) {
            console.log('[STATE_LOAD] Tournament expired while server was down; finalizing gracefully.');
            finalizeExpiredTournament();
        } else if (!tournament.isRunning) {
            tournament.getPlayers().forEach(p => p.setBusy(false));
        }

        console.log('State loaded successfully.');
    } catch (err) {
        console.error('Failed to load state:', err);
    }
}

async function recordTournamentResults() {
    if (tournament.resultsRecorded) return;
    const players = tournament.getPlayers();
    if (players.length < 2) return;

    const anyEliminated = players.some(p => p.eliminated);
    const anyScore = players.some(p => (p.getScore() || 0) > 0);
    if (!tournament.gamesCompleted && !anyEliminated && !anyScore) {
        console.log('[TOURNAMENT_RESULTS] Skipping permanent stats: no games or scores recorded.');
        tournament.resultsRecorded = true;
        return;
    }
    tournament.resultsRecorded = true;

    const sortedPlayers = [...players].sort((a, b) => {
        if (tournament.mode === 'survival') {
            if (a.eliminated && !b.eliminated) return 1;
            if (!a.eliminated && b.eliminated) return -1;
            if (a.eliminated && b.eliminated && a.eliminationPosition && b.eliminationPosition) {
                return a.eliminationPosition - b.eliminationPosition;
            }
            const timeDiff = (b.timeLeft || 0) - (a.timeLeft || 0);
            if (timeDiff !== 0) return timeDiff;
        }
        const scoreDiff = (b.getScore() || 0) - (a.getScore() || 0);
        if (scoreDiff !== 0) return scoreDiff;
        return (b.getElo() || 0) - (a.getElo() || 0);
    });

    const durationMs = tournament.mode === 'survival'
        ? Math.max(0, tournament.startTime ? Date.now() - tournament.startTime : 0)
        : Math.max(0, Number(tournament.durationLimit) || (tournament.startTime ? Date.now() - tournament.startTime : 0));

    for (let index = 0; index < sortedPlayers.length; index++) {
        const p = sortedPlayers[index];
        if (!p.isComputerPlayer()) {
            const position = index + 1;
            await accountStore.recordTournamentFinish(p.getName(), { position, durationMs });
        }
    }
}

function finalizeExpiredTournament() {
    tournament.isRunning = false;

    if (gameOffers.length > 0) {
        const clearedOffers = gameOffers.length;
        gameOffers.length = 0;
        console.log(`Cleared ${clearedOffers} pending game offers`);
    }

    if (activeGames.size > 0) {
        console.log('Tournament ended. Terminating all unfinished active games...');
        for (const [gameId, game] of activeGames.entries()) {
            if (!game.isGameOver) {
                let winner = null;
                if (tournament.mode === 'survival' && game.players) {
                    const surviving = game.players.filter(gp => {
                        const tp = tournament.getPlayerByName(gp.name);
                        return tp && !tp.eliminated;
                    });
                    if (surviving.length === 1) winner = surviving[0].name;
                } else {
                    const usesClocks = typeof game.usesClocks === 'function' ? game.usesClocks() : true;
                    const liveState = typeof game.getState === 'function' ? game.getState() : game;
                    if (usesClocks) {
                        if (Array.isArray(game.players) && game.players.length > 2 && liveState.timeRemaining) {
                            let bestTime = -1;
                            let tied = false;
                            for (const gp of game.players) {
                                const t = Number(liveState.timeRemaining[gp.color]) || 0;
                                if (t > bestTime) {
                                    bestTime = t;
                                    winner = gp.name;
                                    tied = false;
                                } else if (t === bestTime) {
                                    tied = true;
                                }
                            }
                            if (tied) winner = null;
                        } else {
                            const whiteTime = liveState.whiteTimeRemaining ?? game.whiteTimeRemaining ?? 0;
                            const blackTime = liveState.blackTimeRemaining ?? game.blackTimeRemaining ?? 0;
                            game.whiteTimeRemaining = whiteTime;
                            game.blackTimeRemaining = blackTime;
                            winner = whiteTime > blackTime ? game.player1 : (blackTime > whiteTime ? game.player2 : null);
                        }
                    } else {
                        winner = null;
                    }
                }

                console.log(`Ending game ${gameId}: ${game.player1} vs ${game.player2}. Winner: ${winner || 'Draw'}`);
                game.isGameOver = true;
                game.winner = winner;
                game.termination = 'tournament_timeout';
                if (game.onGameOver) {
                    game.onGameOver({ winner, reason: 'tournament_timeout' });
                } else {
                    if (game.cleanup) game.cleanup();
                    setTimeout(() => {
                        if (activeGames.get(gameId) === game) {
                            activeGames.delete(gameId);
                            console.log(`Game ${gameId} removed from active games after delay`);
                        }
                    }, 30000);
                }
            }
        }
    }

    tournament.getPlayers().forEach(p => p.setBusy(false));
    recordTournamentResults().catch(err => console.error('[TOURNAMENT_RESULTS] Error:', err));

    if (tournamentMonitorInterval) { clearInterval(tournamentMonitorInterval); tournamentMonitorInterval = null; }
    if (autoMatchmakingInterval) { clearInterval(autoMatchmakingInterval); autoMatchmakingInterval = null; }
    if (timeoutMonitorInterval) { clearInterval(timeoutMonitorInterval); timeoutMonitorInterval = null; }

    saveState({ force: true });
}

// Start or restart all tournament monitor intervals (used by both startup and /api/start)
function startTournamentMonitors() {
    // Start tournament monitor
    if (tournamentMonitorInterval) { clearInterval(tournamentMonitorInterval); tournamentMonitorInterval = null; }
    tournamentMonitorInterval = setInterval(() => {
        const isRunning = tournament.checkIsRunning();
        const remaining = tournament.getRemainingTime();
        
        // Handle player eliminations in survival mode while tournament is still running
        if (isRunning && tournament.mode === 'survival') {
            const eliminatedNames = new Set(tournament.players.filter(p => p.eliminated).map(p => p.getName()));
            if (eliminatedNames.size > 0) {
                for (const [gameId, game] of activeGames.entries()) {
                    if (!game.isGameOver && game.players) {
                        const hasEliminated = game.players.some(p => eliminatedNames.has(p.name));
                        if (hasEliminated) {
                            console.log(`Ending game ${gameId} because a player was eliminated from survival tournament.`);
                            game.isGameOver = true;
                            // Find surviving players to assign win, or draw if all eliminated
                            const surviving = game.players.filter(p => !eliminatedNames.has(p.name));
                            let winner = null;
                            if (surviving.length === 1) winner = surviving[0].name;
                            game.winner = winner;
                            if (game.onGameOver) game.onGameOver({ winner, reason: 'survival_elimination' });
                            if (game.cleanup) game.cleanup();
                            activeGames.delete(gameId);
                        }
                    }
                }
            }
        }

        if (Math.random() < 0.05) {
            console.log(`[MONITOR] Running: ${isRunning}, Remaining: ${(remaining / 60000).toFixed(1)}m, ActiveGames: ${activeGames.size}, Offers: ${gameOffers.length}`);
        }

        if (!isRunning) {
            finalizeExpiredTournament();
        }
    }, 1000);

    // Timeout Monitor: Check for flagged games every second
    if (timeoutMonitorInterval) { clearInterval(timeoutMonitorInterval); timeoutMonitorInterval = null; }
    timeoutMonitorInterval = setInterval(() => {
        try {
            if (activeGames.size > 0) {
                for (const [gameId, game] of activeGames.entries()) {
                    if (!game.isGameOver) {
                        try {
                            game.checkTimeout();
                        } catch (err) {
                            console.error(`[TIMEOUT MONITOR] Error checking timeout for game ${gameId}:`, err);
                        }
                    }
                }
            }
        } catch (e) {
            console.error('[TIMEOUT MONITOR] Global error:', e);
        }
    }, 1000);

    // Start auto-matchmaking
    if (autoMatchmakingInterval) { clearInterval(autoMatchmakingInterval); autoMatchmakingInterval = null; }
    autoMatchmakingInterval = setInterval(() => {
        try {
            if (!tournament.checkIsRunning()) return;

            const remainingTime = tournament.getRemainingTime();
            const players = tournament.getPlayers();

            // Ensure there are enough players in the tournament to play a game
            if (players.length < 2) return;

            // Self-healing: clear busy state if player is not in any active game
            for (const p of players) {
                if (p.isBusy()) {
                    const activeGameId = p.getActiveGameId();
                    const activeGame = activeGameId ? activeGames.get(activeGameId) : null;
                    if (!activeGame || activeGame.isGameOver) {
                        let gameFound = false;
                        for (const [id, game] of activeGames.entries()) {
                            if (game.isGameOver) continue;
                            const inGame = game.players ? game.players.some(gp => gp.name === p.getName()) : (game.player1 === p.getName() || game.player2 === p.getName());
                            if (inGame) {
                                gameFound = true;
                                break;
                            }
                        }
                        if (!gameFound) {
                            console.log(`[Self-Healing] Clearing stuck busy state for ${p.getName()}`);
                            p.setBusy(false);
                        }
                    }
                }
            }

            // Find idle computers
            const idleComputers = players.filter(p =>
                p.isComputerPlayer() &&
                !p.eliminated &&
                !p.isBusy() &&
                !gameOffers.some(o => o.acceptedBy && o.acceptedBy.includes(p.getName()))
            );

            const candidates = players.filter(p => !p.isBusy() && !p.eliminated);

            if (Math.random() < 0.2) {
                console.log(`[Matchmaking] ${idleComputers.length} idle computers, ${gameOffers.length} active offers, ${candidates.length} available players`);
            }

            // Offer creation
            idleComputers.sort(() => Math.random() - 0.5);
            let newOffersCount = 0;
            const MAX_NEW_OFFERS = 3;

            for (const bot of idleComputers) {
                if (newOffersCount >= MAX_NEW_OFFERS) break;
                if (bot.isBusy()) continue;

                const shouldCreateOffer = Math.random() <= 0.4;
                if (!shouldCreateOffer) {
                    continue;
                }

                const match = TournamentAI.findBestMatch(bot, candidates, remainingTime, tournament);

                if (match) {
                    const reqPlayers = getRequiredPlayersForVariant(match.variant);
                    const nonEliminatedCount = players.filter(p => !p.eliminated).length;
                    if (nonEliminatedCount < reqPlayers) {
                        console.log(`[MATCHMAKING] ${bot.getName()} skipping offer for ${match.variant} - requires ${reqPlayers} players but only ${nonEliminatedCount} active`);
                        continue;
                    }

                    const offer = {
                        id: offerIdCounter++,
                        creator: bot.getName(),
                        acceptedBy: [bot.getName()],
                        requiredPlayers: reqPlayers,
                        elo: bot.getElo(),
                        timeControl: match.timeControl,
                        increment: match.increment,
                        variant: match.variant || 'standard',
                        targets: ['Any'],
                        timestamp: Date.now(),
                        secretOptions: tournament.secretOptions || { queens: 2, kings: 1, elizabeths: 0 }
                    };

                    console.log(`Auto-offer: ${bot.getName()} offering ${offer.timeControl}m+${offer.increment}s [${offer.variant}]`);
                    gameOffers.push(offer);
                    newOffersCount++;
                } else {
                    console.log(`[MATCHMAKING] ${bot.getName()} failed to find match - candidates: ${candidates.length}, remaining: ${remainingTime}ms`);
                }
            }

            // Offer acceptance
            const now = Date.now();

            if (gameOffers.length > 0 && Math.random() < 0.2) {
                console.log(`[MATCHMAKING] Processing ${gameOffers.length} offers. Computers: ${players.filter(p => p.isComputerPlayer()).map(p => `${p.getName()}(busy=${p.isBusy()})`).join(', ')}`);
            }

            // Iterate over a copy to safely modify the original array
            const currentOffers = [...gameOffers];
            for (const offer of currentOffers) {
                // Skip if already removed
                if (!gameOffers.some(o => o.id === offer.id)) continue;

                const offerAge = now - offer.timestamp;
                if (offerAge < HUMAN_PRIORITY_DELAY) {
                    continue;
                }

                const creator = tournament.getPlayerByName(offer.creator);
                if (!creator || creator.isBusy() || creator.eliminated) {
                    console.log(`[MATCHMAKING] Removing offer ${offer.id}: creator ${offer.creator} busy, eliminated, or not found`);
                    gameOffers = gameOffers.filter(o => o.id !== offer.id);
                    continue;
                }

                const validBots = players.filter(p => {
                    if (!p.isComputerPlayer() || p.isBusy() || p.eliminated || offer.acceptedBy.includes(p.getName())) return false;
                    if (offer.targets && offer.targets.length > 0 && !offer.targets.includes('Any')) {
                        return offer.targets.includes(p.getName());
                    }
                    // Check if CPU just left a game within the 10-second priority window
                    const lastGameEnd = p.getLastGameEndTime ? p.getLastGameEndTime() : (p.lastGameEndTime || 0);
                    if (lastGameEnd > 0 && (now - lastGameEnd < HUMAN_PRIORITY_DELAY)) {
                        return false;
                    }
                    return true;
                });

                if (validBots.length > 0) {
                    validBots.sort(() => Math.random() - 0.5);
                    const ai = new TournamentAI(tournament);

                    for (const bot of validBots) {
                        if (bot.isBusy() || bot.eliminated) continue;
                        const evalResult = ai.evaluateOffer(offer, bot);

                        if (evalResult.shouldAccept) {
                            console.log(`Auto-accept: ${bot.getName()} accepting offer from ${offer.creator} (Reason: ${evalResult.reason})`);
                            
                            offer.acceptedBy.push(bot.getName());
                            
                            if (offer.acceptedBy.length >= offer.requiredPlayers) {
                                const result = createGame(offer.acceptedBy, offer.timeControl, offer.increment, offer.timeStages, offer.variant, offer.startPos, offer.cooldown, null, offer.secretOptions);
                                if (!result.success) {
                                    console.error(`[MATCHMAKING ERROR] Failed: ${result.error}`);
                                    gameOffers = gameOffers.filter(o => o.id !== offer.id); // clear broken offer
                                    break;
                                }
                                gameOffers = gameOffers.filter(o => o.id !== offer.id);
                                gameOffers = gameOffers.filter(o => !o.acceptedBy.some(p => offer.acceptedBy.includes(p)));
                            }
                            break;
                        }
                    }
                }
            }
        } catch (err) {
            console.error('[MATCHMAKING ERROR]', err);
        }
    }, 1000);
}

// If tournament was running when we loaded state, restart the monitor intervals
function restartMonitorsOnLoad() {
    if (tournament.checkIsRunning()) {
        console.log('[STARTUP] Tournament is running, starting monitor intervals...');
        startTournamentMonitors();
    } else if (tournament.startTime && tournament.durationLimit > 0 && (activeGames.size > 0 || gameOffers.length > 0)) {
        console.log('[STARTUP] Tournament expired with lingering games/offers; finalizing...');
        finalizeExpiredTournament();
    }
}

// Periodic save interval is started in startServer() only after loadState() completes

async function gracefulShutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[SHUTDOWN] Received ${signal}, saving state...`);

    if (saveStateInterval) { clearInterval(saveStateInterval); saveStateInterval = null; }
    if (tournamentMonitorInterval) { clearInterval(tournamentMonitorInterval); tournamentMonitorInterval = null; }
    if (autoMatchmakingInterval) { clearInterval(autoMatchmakingInterval); autoMatchmakingInterval = null; }
    if (timeoutMonitorInterval) { clearInterval(timeoutMonitorInterval); timeoutMonitorInterval = null; }

    try {
        await Promise.race([
            saveState(),
            new Promise(resolve => setTimeout(resolve, 4000))
        ]);
    } catch (err) {
        console.error('[SHUTDOWN] Error saving state:', err);
    }

    try {
        tournament.getPlayers().forEach(p => {
            if (typeof p.destroyEngine === 'function') p.destroyEngine();
        });
    } catch (err) {
        console.error('[SHUTDOWN] Error destroying engines:', err);
    }

    if (typeof dbClient !== 'undefined' && dbClient) {
        try {
            await Promise.race([
                dbClient.close(),
                new Promise(resolve => setTimeout(resolve, 1500))
            ]);
        } catch (err) {
            console.error('[SHUTDOWN] Error closing MongoDB client:', err);
        }
    }

    process.exit(0);
}

// Save on exit
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));


// ================= User Authentication & Management =================

app.post('/api/signup', async (req, res) => {
    const { username, password, browserId } = req.body || {};
    const result = await accountStore.signup(username, password);
    if (!result.success) {
        return res.status(400).json({
            error: result.error,
            ...(result.alreadyRegistered ? { alreadyRegistered: true } : {})
        });
    }

    if (browserId) {
        const existingPlayer = tournament.getPlayerByBrowserId(browserId);
        if (existingPlayer && !existingPlayer.isComputerPlayer() && !existingPlayer.isBusy()) {
            tournament.players = tournament.players.filter(p => p !== existingPlayer);
        }
    }

    res.json(result);
});

app.post('/api/login', async (req, res) => {
    const { username, password, browserId } = req.body || {};
    const result = await accountStore.login(username, password);
    if (!result.success) {
        return res.status(result.status || 401).json({ error: result.error });
    }

    // Remove previous guest player from this browser if not currently in a game
    if (browserId) {
        const existingPlayer = tournament.getPlayerByBrowserId(browserId);
        if (existingPlayer && !existingPlayer.isComputerPlayer() && !existingPlayer.isBusy() && existingPlayer.getName().toLowerCase() !== result.username.toLowerCase()) {
            tournament.players = tournament.players.filter(p => p !== existingPlayer);
            console.log(`[LOGIN] Removed previous player ${existingPlayer.getName()} for browserId ${browserId}`);
        }
    }

    res.json(result);
});

app.post('/api/logout', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        const username = await accountStore.logout(token);
        if (username) {
            const lower = username.toLowerCase();
            if (typeof tournament !== 'undefined' && tournament.unregisterPlayer) {
                tournament.unregisterPlayer(username);
            }
            if (typeof gameOffers !== 'undefined') {
                gameOffers = gameOffers
                    .filter(o => (o.creator || o.player || '').toLowerCase() !== lower)
                    .map(o => {
                        if (Array.isArray(o.acceptedBy)) {
                            o.acceptedBy = o.acceptedBy.filter(n => n.toLowerCase() !== lower);
                        }
                        return o;
                    })
                    .filter(o => !Array.isArray(o.acceptedBy) || o.acceptedBy.length > 0);
            }
            saveState({ force: true });
            console.log(`[LOGOUT] Logged out ${username} and cleaned up open lobby state`);
        }
    }
    res.json({ success: true });
});

app.get('/api/me', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Not authenticated' });
    }
    const token = authHeader.split(' ')[1];
    const userDoc = await accountStore.getSessionUser(token);
    if (!userDoc) {
        return res.status(401).json({ error: 'Session expired or invalid' });
    }
    const stats = AccountStore.formatPublicStats(userDoc);
    res.json({
        success: true,
        username: userDoc.username,
        elo: userDoc.elo,
        stats
    });
});

app.get('/api/leaderboard', async (req, res) => {
    const leaderboard = await accountStore.getLeaderboard();
    res.json(leaderboard);
});

// API Routes

// Register a player
app.post('/api/register', async (req, res) => {
    let { name, isComputer, level, browserId } = req.body || {};
    const clientIP = req.ip || req.connection.remoteAddress || 'unknown';
    console.log(`Register request: ${name}, isComputer: ${isComputer}, level: ${level}, IP: ${clientIP}`);

    if (tournament.checkIsRunning() && tournament.mode === 'survival') {
        return res.status(400).json({ error: 'Cannot join a survival tournament that has already started.' });
    }

    let initialElo = null;
    const authHeader = req.headers.authorization;
    let sessionUser = null;

    if (!isComputer) {
        if (authHeader && authHeader.startsWith('Bearer ')) {
            const token = authHeader.split(' ')[1];
            sessionUser = await accountStore.getSessionUser(token);
            if (!sessionUser) {
                return res.status(401).json({ error: 'Session expired or invalid. Please log out and log in again.' });
            }
        }

        if (sessionUser) {
            // Logged in: Ensure they register with their authenticated name
            if (name && name.trim() && name.trim().toLowerCase() !== sessionUser.username.toLowerCase()) {
                return res.status(400).json({ error: 'You can only register as your logged-in username' });
            }
            name = sessionUser.username; // Force exact case of the registered account
            initialElo = (sessionUser.elo !== null && sessionUser.elo !== undefined) ? sessionUser.elo : 400;
        } else {
            // Not logged in: Guest player
            if (!name || name.trim() === '') {
                return res.status(400).json({ error: 'Player name is required' });
            }
            name = name.trim();
            // Block if the name belongs to a registered user (across TAT and TAT 2)
            const existingUser = await accountStore.getUserByUsername(name);
            if (existingUser) {
                return res.status(401).json({
                    error: `The name "${existingUser.username}" is already registered to an account. Please log in to use it or choose a different name.`,
                    alreadyRegistered: true,
                    reason: 'account'
                });
            }
            // Prevent multiple guest registrations from the same browser
            if (browserId) {
                const existingByBrowserId = tournament.getPlayerByBrowserId(browserId);
                if (existingByBrowserId && !existingByBrowserId.isComputerPlayer()) {
                    return res.status(400).json({
                        error: `This device is already registered as ${existingByBrowserId.getName()}`,
                        existingPlayer: existingByBrowserId.getName()
                    });
                }
            }
        }
    } else {
        if (!name || name.trim() === '') {
            return res.status(400).json({ error: 'Player name is required' });
        }
        name = name.trim();
    }

    const existing = tournament.getPlayerByName(name);
    if (existing) {
        // If the user is logged in and they are already in the tournament, sync their Elo & client
        if (sessionUser && existing.getName().toLowerCase() === sessionUser.username.toLowerCase()) {
            if (initialElo !== null) existing.setElo(initialElo);
            return res.json({ success: true, message: 'Re-synced with existing tournament registration', name: existing.getName() });
        }
        return res.status(400).json({
            error: `The name "${existing.getName()}" is already registered in this tournament. Please choose a different name.`,
            alreadyRegistered: true,
            reason: 'tournament'
        });
    }

    if (!isComputer) {
        console.log(`[REGISTER] Human player "${name}" registering from IP: ${clientIP}, browserId: ${browserId} with Elo ${initialElo}`);
    }

    tournament.registerPlayer(name, isComputer || false, level !== undefined ? level : null, browserId || null, clientIP, initialElo);
    saveState({ force: true });
    console.log(`Player registered: ${name} from IP: ${clientIP}`);
    res.json({ success: true, message: 'Player registered', name: name });
});

// Reset tournament
app.post('/api/reset', (req, res) => {
    // Log who is resetting
    console.log(`[RESET] Request from IP: ${req.ip}, User-Agent: ${req.get('User-Agent')}`);

    tournament.reset();
    activeGames.forEach(game => {
        game.isGameOver = true;
        game.cleanup();
    });
    activeGames.clear();
    gameOffers.length = 0;


    if (tournamentMonitorInterval) { clearInterval(tournamentMonitorInterval); tournamentMonitorInterval = null; }
    if (autoMatchmakingInterval) { clearInterval(autoMatchmakingInterval); autoMatchmakingInterval = null; }
    if (timeoutMonitorInterval) { clearInterval(timeoutMonitorInterval); timeoutMonitorInterval = null; }

    saveState({ force: true });
    console.log('Tournament reset via API');
    res.json({ success: true, message: 'Tournament reset successfully' });
});



// Get server info (LAN IPs for sharing)
app.get('/api/server-info', (req, res) => {
    const os = require('os');
    const networkInterfaces = os.networkInterfaces();
    const lanIPs = [];

    for (const interfaceName in networkInterfaces) {
        for (const iface of networkInterfaces[interfaceName]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                lanIPs.push(iface.address);
            }
        }
    }

    res.json({
        port: PORT,
        lanIPs,
        localUrl: `http://localhost:${PORT}`,
        lanUrls: lanIPs.map(ip => `http://${ip}:${PORT}`)
    });
});

// Clear scores only (keep players)
app.post('/api/clear-scores', (req, res) => {
    const players = tournament.getPlayers();
    players.forEach(player => {
        player.score = 0;
        player.eliminated = false;
        player.timeLeft = 0;
        player.eliminationPosition = null;
        player.busy = false;
        player.activeGameId = null;
        player.lastGameEndTime = null;
        if (player._engine && typeof player._engine.resetForNewGame === 'function') {
            player._engine.resetForNewGame();
        }
    });

    // Stop running tournament but keep players
    tournament.isRunning = false;
    tournament.startTime = null;
    tournament.durationLimit = 0;
    tournament.gamesCompleted = 0;
    tournament.resultsRecorded = false;
    activeGames.forEach(game => {
        game.isGameOver = true;
        game.cleanup();
    });
    activeGames.clear();
    gameOffers.length = 0;

    if (tournamentMonitorInterval) { clearInterval(tournamentMonitorInterval); tournamentMonitorInterval = null; }
    if (autoMatchmakingInterval) { clearInterval(autoMatchmakingInterval); autoMatchmakingInterval = null; }
    if (timeoutMonitorInterval) { clearInterval(timeoutMonitorInterval); timeoutMonitorInterval = null; }

    saveState({ force: true });
    console.log('Scores cleared via API, players kept');
    res.json({ success: true, message: 'Scores cleared successfully' });
});

// Helper to parse tournament duration payload
function parseTournamentDurationMs(body = {}) {
    const { durationMinutes, hours, minutes, duration } = body;
    if (durationMinutes) {
        return Number(durationMinutes) * 60 * 1000;
    } else if (duration) {
        return Number(duration) * 1000;
    } else if (hours !== undefined || minutes !== undefined) {
        const h = parseInt(hours || 0, 10);
        const m = parseInt(minutes || 0, 10);
        return (h * 3600 + m * 60) * 1000;
    }
    return 0;
}

// Start or non-destructively update tournament
app.post('/api/start', (req, res) => {
    const { allowVariants, allowedVariants, mode, secretOptions, update } = req.body || {};

    if (secretOptions) {
        tournament.secretOptions = secretOptions;
    }

    const durationMs = parseTournamentDurationMs(req.body || {});
    const variantsAllowed = allowVariants !== undefined ? allowVariants : true;
    const specificVariants = allowedVariants || ['standard', 'freestyle', 'kungfu', 'crazyhouse', 'kingofthehill', 'atomic', '4player', '3player_hex', '2player_hex', '6x6', '6x6_same_bishop', '4x4', '4x4_pawn_center', 'secret', 'fogofwar'];
    const tournamentMode = mode || tournament.mode || 'survival';

    // Non-destructive mid-tournament update (preserves scores and elapsed timer)
    if (update && tournament.checkIsRunning()) {
        const result = tournament.updateTournament(durationMs, variantsAllowed, specificVariants, tournamentMode);
        if (!result.success) {
            return res.status(400).json({ error: result.error });
        }
        saveState({ force: true });
        return res.json({
            success: true,
            updated: true,
            remainingTime: result.remainingTime,
            durationLimit: result.durationLimit,
            mode: result.mode,
            message: 'Tournament updated (scores preserved)'
        });
    }

    if (durationMs <= 0) {
        return res.status(400).json({ error: 'Valid duration required' });
    }

    if (tournament.getPlayers().length < 2) {
        return res.status(400).json({ error: 'Need at least 2 players' });
    }

    // Clean up any leftover games and offers from a previous tournament before starting a new one
    if (activeGames.size > 0) {
        for (const [, game] of activeGames.entries()) {
            game.isGameOver = true;
            if (game.cleanup) game.cleanup();
        }
        activeGames.clear();
    }
    gameOffers.length = 0;

    console.log(`Start tournament request: ${(durationMs / 60000).toFixed(1)} minutes, mode: ${tournamentMode}`);
    tournament.startTournament(durationMs, variantsAllowed, specificVariants, tournamentMode);

    // Start tournament monitor, timeout monitor, and auto-matchmaking intervals
    startTournamentMonitors();

    saveState({ force: true });
    res.json({ success: true, message: 'Tournament started' });
});

// Non-destructive update endpoint for running tournament
app.post('/api/update', (req, res) => {
    const { allowVariants, allowedVariants, mode } = req.body || {};
    const durationMs = parseTournamentDurationMs(req.body || {});
    const variantsAllowed = allowVariants !== undefined ? allowVariants : tournament.allowVariants;
    const specificVariants = allowedVariants || tournament.allowedVariants;

    const result = tournament.updateTournament(durationMs, variantsAllowed, specificVariants, mode);
    if (!result.success) {
        return res.status(400).json({ error: result.error });
    }
    saveState({ force: true });
    res.json({
        success: true,
        updated: true,
        remainingTime: result.remainingTime,
        durationLimit: result.durationLimit,
        mode: result.mode,
        message: 'Tournament updated (scores preserved)'
    });
});

// Extend a running tournament or resume a finished one with more time
app.post('/api/extend', (req, res) => {
    const addMinutes = Number(req.body && req.body.addMinutes);
    if (!Number.isFinite(addMinutes) || addMinutes <= 0 || addMinutes > 1440) {
        return res.status(400).json({ error: 'addMinutes must be a positive number up to 1440' });
    }

    const result = tournament.extendTournament(Math.round(addMinutes * 60 * 1000));
    if (!result.success) {
        return res.status(400).json({ error: result.error });
    }

    if (result.resumed) {
        startTournamentMonitors();
    }

    saveState({ force: true });
    res.json({
        success: true,
        ...result,
        message: result.resumed
            ? `Tournament resumed with +${addMinutes}m (players & scores kept!)`
            : `Added +${addMinutes}m to tournament clock`
    });
});

// Restore the last reset tournament roster on the server
app.post('/api/restore-roster', async (req, res) => {
    if (tournament.checkIsRunning()) {
        return res.status(400).json({ error: 'Cannot restore roster while tournament is running' });
    }
    if (!Array.isArray(tournament.lastRoster) || tournament.lastRoster.length === 0) {
        return res.status(400).json({ error: 'No previous roster available to restore' });
    }

    let restoredCount = 0;
    for (const entry of tournament.lastRoster) {
        if (!entry || !entry.name) continue;
        if (tournament.getPlayerByName(entry.name)) continue;

        if (entry.isComputer) {
            tournament.registerPlayer(entry.name, true, entry.level, null, null, null);
            restoredCount++;
        } else {
            let elo = (typeof entry.elo === 'number') ? entry.elo : 400;
            try {
                const acc = await accountStore.getUserByUsername(entry.name);
                if (acc && typeof acc.elo === 'number') {
                    elo = acc.elo;
                }
            } catch (err) {
                console.error('[RESTORE_ROSTER] Account lookup failed for', entry.name, err.message);
            }
            tournament.registerPlayer(entry.name, false, null, entry.browserId || null, entry.clientIP || null, elo);
            restoredCount++;
        }
    }

    tournament.startTime = null;
    tournament.isRunning = false;
    saveState({ force: true });

    res.json({
        success: true,
        restoredCount,
        config: tournament.lastConfig || null,
        message: restoredCount > 0
            ? `Restored ${restoredCount} player${restoredCount === 1 ? '' : 's'} from the previous tournament!`
            : 'All players from the previous roster are already registered.'
    });
});

// Get tournament status
app.get('/api/status', (req, res) => {
    const isRunning = tournament.checkIsRunning();
    const players = tournament.getPlayers().map(p => ({
        name: p.getName(),
        score: p.getScore(),
        isComputer: p.isComputerPlayer(),
        level: p.getLevel(),
        elo: p.getElo(),  // All players now have ELO
        eliminated: p.eliminated || false,
        timeLeft: p.timeLeft || 0,
        eliminationPosition: p.eliminationPosition || null
    }));

    // Sort by score descending
    players.sort((a, b) => b.score - a.score);

    res.json({
        isRunning,
        remainingTime: tournament.getRemainingTime(),
        startTime: tournament.startTime,
        durationLimit: tournament.durationLimit,
        players,
        offers: gameOffers,
        lastRoster: (tournament.lastRoster || []).map(p => ({
            name: p.name,
            isComputer: p.isComputer,
            level: p.level,
            elo: p.elo
        })),
        lastConfig: tournament.lastConfig || null,
        // Expose current config so UI can sync
        config: {
            durationLimit: tournament.durationLimit,
            allowVariants: tournament.allowVariants,
            allowedVariants: tournament.allowedVariants,
            mode: tournament.mode
        }
    });
});

// Record game result
app.post('/api/result', (req, res) => {
    const { player1, player2, winner, duration, variant } = req.body;

    if (!player1 || !player2) {
        return res.status(400).json({ error: 'Both players required' });
    }

    const p1 = tournament.getPlayerByName(player1);
    const p2 = tournament.getPlayerByName(player2);

    if (!p1 || !p2) {
        return res.status(400).json({ error: 'Player not found' });
    }

    const gameDuration = duration || 60000; // Default 1 minute

    // Use Tournament's recordGameResult for ELO and score multipliers
    tournament.recordGameResult([player1, player2], winner || null, gameDuration, variant || 'standard');
    saveState({ force: true });

    res.json({ success: true, message: 'Result recorded' });
});

// Game Offer Routes

// Create a new game offer
app.post('/api/offers/create', (req, res) => {
    const { player1, timeControl, increment, targets, variant, startPos, cooldown, secretOptions } = req.body;

    console.log(`[OFFER_CREATE] Received: player1=${player1}, variant=${variant}, startPos=${startPos}`);

    // Check if tournament is running
    if (!tournament.checkIsRunning()) {
        return res.status(400).json({ error: 'Tournament is not running' });
    }

    if (!player1 || !timeControl) {
        return res.status(400).json({ error: 'Player name and time control required' });
    }

    const player = tournament.getPlayerByName(player1);
    if (!player) {
        return res.status(400).json({ error: 'Player not found' });
    }

    if (player.isBusy()) {
        // Player is busy, but maybe they are just waiting in an N-player offer that has been pending for >30s?
        // We will allow creating an offer only if they are not in an active game
        // And if they are in an offer, it must be >30s old.
        // Actually, busy means they are in a game or they just accepted something recently.
        // The prompt says: "players who have accepted should be able to acept other offers and make other offers after they have been waiting for offer with more than two people for 30 sec"
        // Let's implement this logic below.
    }

    const now = Date.now();
    
    // Check if player is in any ACTIVE game (not just an offer)
    let inActiveGame = false;
    for (const [gId, game] of activeGames.entries()) {
        if (!game.isGameOver && game.players.some(p => p.name === player1)) {
            // If a human player navigated back to the lobby from a game against only computers
            // and is explicitly posting a new offer, automatically conclude/abandon the old CPU game
            // so they are never stuck unable to make offers.
            const otherPlayersAreComputers = !player.isComputerPlayer() && game.players.every(gp => {
                if (gp.name === player1) return true;
                const tp = tournament.getPlayerByName(gp.name);
                return tp && tp.isComputerPlayer();
            });
            if (otherPlayersAreComputers) {
                console.log(`[OFFER_CREATE] Player ${player1} creating new offer while in bot game ${gId} — concluding old bot game.`);
                const humanObj = game.players.find(gp => gp.name === player1);
                if (humanObj && game.players.length === 2) {
                    game.resign(humanObj.color);
                } else {
                    game.isGameOver = true;
                    const botWinner = game.players.find(gp => gp.name !== player1);
                    if (game.onGameOver) game.onGameOver({ winner: botWinner ? botWinner.name : null, reason: 'abandonment' });
                    if (game.cleanup) game.cleanup();
                }
                player.setBusy(false);
            } else {
                inActiveGame = true;
                break;
            }
        }
    }
    
    if (inActiveGame) {
        return res.status(400).json({ error: 'Player is currently in an active game' });
    }

    // Check if player has pending offers
    const playerOffers = gameOffers.filter(o => o.acceptedBy.includes(player1));
    for (const o of playerOffers) {
        // If they already have a 1v1 offer or are the sole player in an offer, replace/remove their old offer
        // so they can always post a fresh offer without getting blocked.
        if (o.requiredPlayers <= 2 || o.acceptedBy.length === 1) {
            gameOffers = gameOffers.filter(existing => existing.id !== o.id);
        } else if (now - o.timestamp < 30000) {
            // Allow leaving the N-player lobby if they created it, otherwise remove them from acceptedBy
            o.acceptedBy = o.acceptedBy.filter(name => name !== player1);
            if (o.acceptedBy.length === 0) {
                gameOffers = gameOffers.filter(existing => existing.id !== o.id);
            }
        }
    }

    // enforce variant restrictions
    const requestedVariant = variant || 'standard';
    const requestedVariantsList = requestedVariant.split(',');
    for (const v of requestedVariantsList) {
        if (!tournament.allowedVariants.includes(v.trim())) {
            return res.status(400).json({ error: `${v} variant is not allowed in this tournament` });
        }
    }

    // config parse
    const config = parseTimeControl(timeControl, increment);

    let reqPlayers = 2;
    if (requestedVariantsList.includes('4player')) reqPlayers = 4;
    else if (requestedVariantsList.includes('3player_hex')) reqPlayers = 3;

    const offer = {
        id: offerIdCounter++,
        creator: player1, // creator of the offer
        acceptedBy: [player1], // array of players who have joined
        requiredPlayers: reqPlayers,
        elo: player.getElo(),
        timeControl: config.minutes,
        increment: config.increment,
        timeStages: config.stages,
        targets: targets || ['Any'],
        timestamp: now,
        variant: requestedVariant,
        startPos: startPos || 'random',
        cooldown: cooldown || 10,
        secretOptions
    };

    gameOffers.push(offer);
    saveState({ force: true });
    res.json({ success: true, gameStarted: false, offerId: offer.id, message: 'Offer created', offer: offer });
});

// Accept a game offer
app.post('/api/offers/accept', (req, res) => {
    const { offerId, player2 } = req.body; // Renamed playerName to player2

    // Check if tournament is running
    if (!tournament.checkIsRunning()) {
        return res.status(400).json({ error: 'Tournament is not running' });
    }

    const offerIndex = gameOffers.findIndex(o => o.id === parseInt(offerId)); // Used gameOffers and parseInt to match existing structure
    if (offerIndex === -1) {
        return res.status(404).json({ error: 'Offer not found' });
    }

    const offer = gameOffers[offerIndex];

    if (offer.acceptedBy.includes(player2)) {
        return res.status(400).json({ error: 'You have already accepted this offer' });
    }

    // Check if player2 is allowed
    if (!offer.targets.includes('Any') && !offer.targets.includes(player2)) {
        return res.status(403).json({ error: 'You are not eligible to accept this offer' });
    }

    const acceptor = tournament.getPlayerByName(player2);
    if (!acceptor) {
        return res.status(400).json({ error: 'Player not found' });
    }

    const now = Date.now();
    let inActiveGame = false;
    for (const [gId, game] of activeGames.entries()) {
        if (!game.isGameOver && game.players.some(p => p.name === player2)) {
            const otherPlayersAreComputers = !acceptor.isComputerPlayer() && game.players.every(gp => {
                if (gp.name === player2) return true;
                const tp = tournament.getPlayerByName(gp.name);
                return tp && tp.isComputerPlayer();
            });
            if (otherPlayersAreComputers) {
                console.log(`[OFFER_ACCEPT] Player ${player2} accepting new offer while in bot game ${gId} — concluding old bot game.`);
                const humanObj = game.players.find(gp => gp.name === player2);
                if (humanObj && game.players.length === 2) {
                    game.resign(humanObj.color);
                } else {
                    game.isGameOver = true;
                    const botWinner = game.players.find(gp => gp.name !== player2);
                    if (game.onGameOver) game.onGameOver({ winner: botWinner ? botWinner.name : null, reason: 'abandonment' });
                    if (game.cleanup) game.cleanup();
                }
                acceptor.setBusy(false);
            } else {
                inActiveGame = true;
                break;
            }
        }
    }
    if (inActiveGame) {
        return res.status(400).json({ error: 'You are currently in an active game' });
    }

    // We no longer block accepting if they have pending offers, as starting a game cleans them up.

    // Add player to the offer
    offer.acceptedBy.push(player2);
    
    // Check if we have enough players to start the game
    if (offer.acceptedBy.length < offer.requiredPlayers) {
        // Not enough players yet, just return success that they joined the lobby
        return res.json({ success: true, gameStarted: false, message: `Joined lobby (${offer.acceptedBy.length}/${offer.requiredPlayers})` });
    }

    // We have enough players! Start the game.
    console.log(`Creating game: ${offer.acceptedBy.join(' vs ')} (colors randomized by createGame)`);
    const result = createGame(offer.acceptedBy, offer.timeControl, offer.increment, offer.timeStages, offer.variant, offer.startPos, offer.cooldown, null, offer.secretOptions);

    if (!result.success) {
        // If game creation failed, remove the last player so they can try again? Or remove the offer?
        // Let's remove the offer if creation failed fundamentally, to avoid it being stuck.
        gameOffers.splice(offerIndex, 1);
        return res.status(400).json(result);
    }

    // Remove the offer that successfully started
    gameOffers.splice(offerIndex, 1);

    // Remove all other pending offers that contain ANY of these users
    gameOffers = gameOffers.filter(o => !o.acceptedBy.some(p => offer.acceptedBy.includes(p)));

    // Since the format changed, we return the game start payload
    saveState({ force: true });
    res.json(result);
});

// Chess Game Routes

function getAuthorizedHumanParticipant(game, playerName) {
    if (!game || !playerName || typeof playerName !== 'string') return null;
    const normalized = playerName.trim().toLowerCase();
    if (!normalized) return null;
    const playerObj = game.players.find(p => p.name && p.name.toLowerCase() === normalized);
    if (!playerObj) return null;
    // Block spectators from spoofing a computer player's name
    if (game.playerTypes && game.playerTypes[playerObj.color] === 'computer') return null;
    const tPlayer = tournament.getPlayerByName(playerObj.name);
    if (tPlayer && tPlayer.isComputerPlayer()) return null;
    return playerObj;
}

// Start a new game
app.post('/api/game/start', (req, res) => {
    const { player1, player2, timeControl, increment, variant } = req.body;

    // Config parse
    const config = parseTimeControl(timeControl, increment);

    const result = createGame([player1, player2], config.minutes, config.increment, config.stages, variant || 'standard');

    if (!result.success) {
        return res.status(400).json(result);
    }

    res.json(result);
});

// Send custom action (e.g., Secret Chess setup)
app.post('/api/game/:gameId/action', (req, res) => {
    const { gameId } = req.params;
    const { player, action } = req.body || {};
    
    const game = activeGames.get(gameId);
    if (!game) return res.status(404).json({ error: 'Game not found' });
    
    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    let handled = false;
    for (const strategy of game.variantStrategies) {
        if (strategy.handleAction && strategy.handleAction(action, participant.color)) {
            handled = true;
            break;
        }
    }
    
    if (handled) {
        game.lastMoveTime = Date.now(); // Reset timeout
        // Save state immediately
        saveState();
        return res.json({ success: true });
    } else {
        return res.status(400).json({ success: false, error: 'Action not handled by any variant' });
    }
});

// Get game state (viewable by any human player or spectator)
app.get('/api/game/:gameId', (req, res) => {
    const { gameId } = req.params;
    const { player, spectate } = req.query;
    const game = activeGames.get(gameId);

    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    // Check for timeout
    if (!game.isGameOver) {
        game.checkTimeout();
    }

    const participant = spectate === '1' ? null : getAuthorizedHumanParticipant(game, player);
    const effectiveViewerName = participant ? participant.name : null;
    const gameState = game.getState(effectiveViewerName);

    gameState.isSpectator = !participant;
    gameState.viewerColor = participant ? participant.color : null;

    // Inject ELOs for legacy 2P fields and full playerElos map
    const p1 = tournament.getPlayerByName(game.player1);
    const p2 = tournament.getPlayerByName(game.player2);

    gameState.player1Elo = p1 ? p1.getElo() : null;
    gameState.player2Elo = p2 ? p2.getElo() : null;
    gameState.playerElos = gameState.playerElos || {};
    for (const gp of game.players) {
        const tp = tournament.getPlayerByName(gp.name);
        if (tp) {
            gameState.playerElos[gp.color] = tp.getElo();
            gameState.playerElos[gp.name] = tp.getElo();
        }
    }

    // Add tournament time remaining
    if (tournament.mode === 'survival' && player) {
        const playerObj = tournament.getPlayerByName(player);
        if (playerObj) {
            const elapsed = Date.now() - tournament.startTime;
            gameState.tournamentTimeRemaining = Math.max(0, tournament.durationLimit + playerObj.score - elapsed);
        } else {
            gameState.tournamentTimeRemaining = tournament.getRemainingTime();
        }
    } else {
        gameState.tournamentTimeRemaining = tournament.getRemainingTime();
    }
    gameState.tournamentIsRunning = tournament.isRunning;

    res.json(gameState);
});

// Get valid moves for a piece
app.get('/api/game/:gameId/valid-moves', (req, res) => {
    const { gameId } = req.params;
    const { x, y } = req.query;

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const startX = parseInt(x);
    const startY = parseInt(y);

    if (isNaN(startX) || isNaN(startY)) {
        return res.status(400).json({ error: 'Invalid coordinates' });
    }

    const moves = game.getLegalMovesForPiece(startX, startY);
    res.json({ success: true, moves });
});

// Make a move
app.post('/api/game/:gameId/move', (req, res) => {
    const { gameId } = req.params;
    const { startX, startY, endX, endY, player, promotionPiece } = req.body || {};

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    console.log(`Move request for game ${gameId}: ${startX},${startY} -> ${endX},${endY} by ${participant.name} (promo: ${promotionPiece})`);

    const result = game.makeMove(startX, startY, endX, endY, participant.name, promotionPiece);
    console.log(`Move result:`, result);

    res.json(result);
});

// Crazyhouse: Drop a piece from reserve
app.post('/api/game/:gameId/drop', (req, res) => {
    const { gameId } = req.params;
    const { pieceType, x, y, player } = req.body || {};

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    console.log(`Drop request for game ${gameId}: ${pieceType} @ ${x},${y} by ${participant.name}`);

    const result = game.dropPiece(pieceType, x, y, participant.name);
    console.log(`Drop result:`, result);

    res.json(result);
});

// Get valid moves for a piece
app.get('/api/game/:gameId/moves', (req, res) => {
    const { gameId } = req.params;
    const { x, y } = req.query;

    if (x === undefined || y === undefined) {
        return res.status(400).json({ error: 'Missing coordinates' });
    }

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const moves = game.getValidMoves(parseInt(x), parseInt(y));
    res.json({ moves });
});

// Resign
app.post('/api/game/:gameId/resign', (req, res) => {
    const { gameId } = req.params;
    const { player } = req.body || {};

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    const result = game.resign(participant.color);

    if (!result.success) {
        return res.status(400).json({ success: false, error: result.error });
    }

    res.json({ success: true, winner: game.winner, eliminated: result.eliminated || null });
});

// Offer draw
app.post('/api/game/:gameId/offer-draw', (req, res) => {
    const { gameId } = req.params;
    const { player } = req.body || {};

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    const result = game.offerDraw(participant.color);

    if (!result.success) {
        return res.status(400).json({ success: false, error: result.error });
    }

    res.json({ success: true, message: 'Draw offered' });
});

// Accept draw
app.post('/api/game/:gameId/accept-draw', (req, res) => {
    const { gameId } = req.params;
    const { player } = req.body || {};

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    if (game.drawOfferedBy && participant.color === game.drawOfferedBy) {
        return res.status(400).json({ success: false, error: 'Cannot accept your own draw offer' });
    }

    const result = game.acceptDraw();

    if (!result.success) {
        return res.status(400).json({ success: false, error: result.error });
    }

    res.json({ success: true, message: 'Draw accepted' });
});

// Decline draw
app.post('/api/game/:gameId/decline-draw', (req, res) => {
    const { gameId } = req.params;
    const { player } = req.body || {};

    const game = activeGames.get(gameId);
    if (!game) {
        return res.status(404).json({ error: 'Game not found' });
    }

    const participant = getAuthorizedHumanParticipant(game, player);
    if (!participant) {
        return res.status(403).json({ success: false, error: 'Spectators cannot affect games' });
    }

    if (game.drawOfferedBy && participant.color === game.drawOfferedBy) {
        return res.status(400).json({ success: false, error: 'Cannot decline your own draw offer' });
    }

    const result = game.declineDraw();

    if (!result.success) {
        return res.status(400).json({ success: false, error: result.error });
    }

    res.json({ success: true, message: 'Draw declined' });
});

// Get list of active games (all games viewable by any human player)
app.get('/api/games', (req, res) => {
    const games = Array.from(activeGames.values())
        .filter(game => !game.isGameOver) // Hide completed games from the active games list
        .map(game => {
            const state = game.getState();
            return {
                gameId: state.gameId,
                player1: state.player1,
                player2: state.player2,
                players: state.players,
                playerTypes: state.playerTypes,
                isGameOver: state.isGameOver,
                winner: state.winner,
                currentPlayer: state.currentPlayer,
                moveCount: state.moveHistory ? state.moveHistory.length : 0,
                timeControl: state.timeControl,
                increment: state.increment,
                duration: state.duration,
                variant: state.variant,
                player1Elo: state.player1Elo,
                player2Elo: state.player2Elo,
                playerElos: state.playerElos,
                tournamentTimeRemaining: tournament.getRemainingTime(),
                player1TimeLeft: tournament.getPlayerByName(state.player1)?.timeLeft || 0,
                player2TimeLeft: tournament.getPlayerByName(state.player2)?.timeLeft || 0
            };
        });
    res.json({ games, mode: tournament.mode });
});

// Helper to parse time control inputs
function parseTimeControl(input, inputIncrement = 0) {
    if (typeof input === 'string') {
        switch (input.toLowerCase()) {
            case 'classical':
                return { minutes: 120, increment: 30, stages: [{ moves: 40, minutes: 60 }, { moves: 60, minutes: 15 }] };
            case 'uscf':
                return { minutes: 90, increment: 30, stages: [{ moves: 40, minutes: 30 }] };
            case 'g60':
                return { minutes: 60, increment: 0, stages: [] };
            case 'g90':
                return { minutes: 90, increment: 30, stages: [] };
        }
    }
    const minutes = parseFloat(input);
    const inc = parseFloat(inputIncrement);
    return { minutes: isNaN(minutes) ? 10 : minutes, increment: isNaN(inc) ? 0 : inc, stages: [] };
}


// Start server on 0.0.0.0 for LAN access
async function startServer() {
    if (typeof connectDB === 'function') await connectDB();
    await accountStore.init(db);
    if (typeof loadState === 'function') await loadState();
    stateLoaded = true;
    if (saveStateInterval) clearInterval(saveStateInterval);
    saveStateInterval = setInterval(saveState, 5000);
    restartMonitorsOnLoad();

    app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n╔══════════════════════════════════════════════════════════════╗`);
    console.log(`║           Chess Tournament Server Started!                   ║`);
    console.log(`╚══════════════════════════════════════════════════════════════╝`);
    console.log(`\nLocal:    http://localhost:${PORT}`);

    // Get and display LAN IP addresses
    const os = require('os');
    const networkInterfaces = os.networkInterfaces();
    const lanIPs = [];

    for (const interfaceName in networkInterfaces) {
        for (const iface of networkInterfaces[interfaceName]) {
            // Skip internal (loopback) and non-IPv4 addresses
            if (iface.family === 'IPv4' && !iface.internal) {
                lanIPs.push(iface.address);
            }
        }
    }

    if (lanIPs.length > 0) {
        console.log(`\nLAN Access (for other devices on same WiFi):`);
        lanIPs.forEach(ip => {
            console.log(`          http://${ip}:${PORT}`);
        });
        console.log(`\nShare these URLs with other players!`);
    }

    console.log(`\n────────────────────────────────────────────────────────────────`);
});
}
startServer();

// Prevent event loop from emptying (Keep-Alive)
setInterval(() => { }, 1000 * 60 * 60); // 1 hour

// Exit logging
process.on('exit', (code) => {
    console.log(`[SERVER EXIT] Process exiting with code: ${code}`);
    require('fs').appendFileSync('server_exit.log', `[${new Date().toISOString()}] Process exited with code ${code}\n`);
});

process.on('beforeExit', (code) => {
    console.log(`[SERVER BEFORE_EXIT] Event loop empty? Code: ${code}`);
    require('fs').appendFileSync('server_exit.log', `[${new Date().toISOString()}] beforeExit (event loop empty) code ${code}\n`);
});
