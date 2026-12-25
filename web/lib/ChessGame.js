const Piece = require('./core/Piece');
const Board = require('./core/Board');

// Chess game manager
class ChessGame {
    constructor(player1OrPlayers, player2OrGameId, gameIdOrTime, timeControlOrGameOver = 10, onGameOverOrInc = null, incrementOrStages = 0, timeStagesOrVariant = [], variantOrPos = 'standard', startPosOrCooldown = 'random', cooldownOrElos = 10, player1Elo = 1200, player2Elo = 1200) {
        
        // Handle N-player or legacy 2-player signatures
        if (Array.isArray(player1OrPlayers)) {
            // N-player signature
            this.players = player1OrPlayers; // e.g. [{name: 'Alice', color: 'white'}, {name: 'Bob', color: 'black'}, ...]
            this.gameId = player2OrGameId;
            this.timeControlMinutes = gameIdOrTime || 10;
            this.onGameOver = timeControlOrGameOver;
            this.incrementSeconds = onGameOverOrInc || 0;
            this.timeStages = incrementOrStages || [];
            this.variant = timeStagesOrVariant || 'standard';
            this.startPos = variantOrPos || 'random';
            this.cooldownSeconds = startPosOrCooldown || 10;
            this.playerElos = cooldownOrElos || {};
        } else {
            // Legacy 2-player signature
            const legacyVariantStr = String(variantOrPos || 'standard');
            const p1Color = legacyVariantStr.includes('4player') ? 'red' : 'white';
            const p2Color = legacyVariantStr.includes('4player') ? 'blue' : 'black';
            this.players = [
                {name: player1OrPlayers, color: p1Color},
                {name: player2OrGameId, color: p2Color}
            ];
            this.gameId = gameIdOrTime;
            this.timeControlMinutes = timeControlOrGameOver || 10;
            this.onGameOver = onGameOverOrInc;
            this.incrementSeconds = incrementOrStages || 0;
            this.timeStages = timeStagesOrVariant || [];
            this.variant = variantOrPos || 'standard';
            this.startPos = startPosOrCooldown || 'random';
            this.cooldownSeconds = cooldownOrElos || 10;
            this.playerElos = {
                [p1Color]: player1Elo,
                [p2Color]: player2Elo
            };
        }

        // Setup legacy getters for backward compatibility (with multi-player fallback)
        this.player1 = this.players.find(p => p.color === 'white')?.name || this.players[0]?.name;
        this.player2 = this.players.find(p => p.color === 'black')?.name || this.players[1]?.name;
        
        this.turnOrder = this.players.map(p => p.color);
        this.currentTurnIndex = 0;
        this.eliminatedColors = new Set();
        this._cleanedUp = false;

        this.startPosId = null; // Stores the specific 960 ID
        this.cooldowns = new Map(); // Kung Fu Chess cooldowns: "x,y" -> timestamp
        this.cooldownMs = this.cooldownSeconds * 1000; // Configurable cooldown duration
        
        const variantList = Array.isArray(this.variant) ? this.variant : (typeof this.variant === 'string' ? this.variant.split(',') : ['standard']);

        // Determine board dimensions based on variant
        let boardWidth = 8, boardHeight = 8;
        if (variantList.includes('4player')) { boardWidth = 14; boardHeight = 14; }
        else if (variantList.includes('6x6') || variantList.includes('6x6_same_bishop')) { boardWidth = 6; boardHeight = 6; }
        else if (variantList.includes('4x4') || variantList.includes('4x4_pawn_center')) { boardWidth = 4; boardHeight = 4; }
        
        this.board = new Board(boardWidth, boardHeight);

        console.log(`[ChessGame] Constructor called with variant: "${this.variant}", startPos: "${this.startPos}", cooldown: ${this.cooldownSeconds}s`);

        const Standard = require('./variants/Standard');
        const Atomic = require('./variants/Atomic');
        const Crazyhouse = require('./variants/Crazyhouse');
        const KungFu = require('./variants/KungFu');
        const KingOfTheHill = require('./variants/KingOfTheHill');
        const Chess960 = require('./variants/Chess960');
        const FourPlayer = require('./variants/FourPlayer');
        const SixBySix = require('./variants/SixBySix');
        const FourByFour = require('./variants/FourByFour');
        const HexChess = require('./variants/HexChess');
        const SecretChess = require('./variants/SecretChess');
        const FogOfWar = require('./variants/FogOfWar');

        this.variantStrategies = [];
        for (const v of variantList) {
            switch (v.trim()) {
                case 'atomic': this.variantStrategies.push(new Atomic(this)); break;
                case 'crazyhouse': this.variantStrategies.push(new Crazyhouse(this)); break;
                case 'kungfu': this.variantStrategies.push(new KungFu(this)); break;
                case 'kingofthehill': this.variantStrategies.push(new KingOfTheHill(this)); break;
                case 'freestyle': this.variantStrategies.push(new Chess960(this)); break;
                case '4player': this.variantStrategies.push(new FourPlayer(this)); break;
                case '6x6': 
                    if (!this.variantStrategies.some(s => s instanceof SixBySix)) {
                        const sameBishop = variantList.includes('6x6_same_bishop');
                        this.variantStrategies.push(new SixBySix(this, sameBishop));
                    }
                    break;
                case '6x6_same_bishop':
                    if (!this.variantStrategies.some(s => s instanceof SixBySix)) {
                        this.variantStrategies.push(new SixBySix(this, true));
                    }
                    break;
                case '4x4': 
                    if (!this.variantStrategies.some(s => s instanceof FourByFour)) {
                        const pawnCenter = variantList.includes('4x4_pawn_center');
                        this.variantStrategies.push(new FourByFour(this, pawnCenter)); 
                    }
                    break;
                case '4x4_pawn_center':
                    if (!this.variantStrategies.some(s => s instanceof FourByFour)) {
                        this.variantStrategies.push(new FourByFour(this, true)); 
                    }
                    break;
                case '3player_hex': 
                case '2player_hex': this.variantStrategies.push(new HexChess(this)); break;
                case 'secret': this.variantStrategies.push(new SecretChess(this)); break;
                case 'fogofwar': this.variantStrategies.push(new FogOfWar(this)); break;
                case 'standard': this.variantStrategies.push(new Standard(this)); break;
            }
        }
        const hasLayoutStrategy = this.variantStrategies.some(s =>
            s instanceof Standard ||
            s instanceof Chess960 ||
            s instanceof Atomic ||
            s instanceof FourPlayer ||
            s instanceof SixBySix ||
            s instanceof FourByFour ||
            s instanceof HexChess
        );
        if (!hasLayoutStrategy) {
            this.variantStrategies.unshift(new Standard(this));
        }

        for (const strategy of this.variantStrategies) {
            if (strategy.setupBoard) strategy.setupBoard();
        }

        this.isGameOver = false;
        this.winner = null;
        this.termination = null; // 'checkmate', 'stalemate', 'draw', 'resignation', 'timeout'
        this.moveHistory = [];

        // Time control
        const tc = Number(this.timeControlMinutes);
        this.timeControlMs = (isNaN(tc) || tc <= 0 ? 10 : tc) * 60 * 1000;
        const inc = Number(this.incrementSeconds);
        this.incrementMs = (isNaN(inc) ? 0 : inc) * 1000;

        // Initialize per-player state
        this.timeRemaining = {};
        this.playerTypes = {};
        this.computerPlayers = {};
        this.isComputerThinking = {};
        this.kingMoved = {};
        this.kingsideRookMoved = {};
        this.queensideRookMoved = {};
        this.capturedPieces = { white: [], black: [] };
        this.reserves = { white: [], black: [] };

        for (const p of this.players) {
            this.timeRemaining[p.color] = this.timeControlMs;
            this.playerTypes[p.color] = 'human';
            this.computerPlayers[p.color] = null;
            this.isComputerThinking[p.color] = false;
            this.kingMoved[p.color] = false;
            this.kingsideRookMoved[p.color] = false;
            this.queensideRookMoved[p.color] = false;
            this.capturedPieces[p.color] = [];
            this.reserves[p.color] = [];
        }

        // Backward compatibility properties
        Object.defineProperty(this, 'whiteTimeRemaining', { get: () => this.timeRemaining['white'], set: (v) => this.timeRemaining['white'] = v });
        Object.defineProperty(this, 'blackTimeRemaining', { get: () => this.timeRemaining['black'], set: (v) => this.timeRemaining['black'] = v });
        Object.defineProperty(this, 'isWhiteTurn', { get: () => this.turnOrder[this.currentTurnIndex] === 'white', set: (v) => { const idx = this.turnOrder.indexOf(v ? 'white' : 'black'); if (idx !== -1) this.currentTurnIndex = idx; } });
        Object.defineProperty(this, 'capturedByWhite', { get: () => this.capturedPieces['white'], set: (v) => this.capturedPieces['white'] = v });
        Object.defineProperty(this, 'capturedByBlack', { get: () => this.capturedPieces['black'], set: (v) => this.capturedPieces['black'] = v });
        Object.defineProperty(this, 'whiteReserve', { get: () => this.reserves['white'], set: (v) => this.reserves['white'] = v });
        Object.defineProperty(this, 'blackReserve', { get: () => this.reserves['black'], set: (v) => this.reserves['black'] = v });
        Object.defineProperty(this, 'whiteKingMoved', { get: () => this.kingMoved['white'], set: (v) => this.kingMoved['white'] = v });
        Object.defineProperty(this, 'blackKingMoved', { get: () => this.kingMoved['black'], set: (v) => this.kingMoved['black'] = v });
        Object.defineProperty(this, 'whiteKingsideRookMoved', { get: () => this.kingsideRookMoved['white'], set: (v) => this.kingsideRookMoved['white'] = v });
        Object.defineProperty(this, 'whiteQueensideRookMoved', { get: () => this.queensideRookMoved['white'], set: (v) => this.queensideRookMoved['white'] = v });
        Object.defineProperty(this, 'blackKingsideRookMoved', { get: () => this.kingsideRookMoved['black'], set: (v) => this.kingsideRookMoved['black'] = v });
        Object.defineProperty(this, 'blackQueensideRookMoved', { get: () => this.queensideRookMoved['black'], set: (v) => this.queensideRookMoved['black'] = v });
        Object.defineProperty(this, 'player1Elo', { get: () => this.playerElos['white'], set: (v) => this.playerElos['white'] = v });
        Object.defineProperty(this, 'player2Elo', { get: () => this.playerElos['black'], set: (v) => this.playerElos['black'] = v });

        this.whitePlayerType = 'human'; // legacy
        this.blackPlayerType = 'human'; // legacy

        this.startTime = Date.now();
        this.lastMoveTime = Date.now();
        this.drawOfferedBy = null; // color string
        this.getTournamentTimeRemaining = null;
        this.lastMove = null; // Stores {startX, startY, endX, endY, piece}
    }

    getCurrentColor() {
        return this.turnOrder[this.currentTurnIndex];
    }

    getCurrentPlayerName() {
        const color = this.getCurrentColor();
        const p = this.players.find(p => p.color === color);
        return p ? p.name : color;
    }

    nextTurn() {
        if (!this.players.length) return;
        for (let i = 0; i < this.players.length; i++) {
            this.currentTurnIndex = (this.currentTurnIndex + 1) % this.players.length;
            const nextColor = this.turnOrder[this.currentTurnIndex];
            if (!this.eliminatedColors || !this.eliminatedColors.has(nextColor)) {
                break;
            }
        }
    }

    get960Position(id) {
        // Algorithm to convert integer 0-959 to piece array
        // Based on Scharnagl's method

        const pieceArr = new Array(8).fill(null);

        // 1. Place Bishops
        // Remainder of id / 4 determines light bishop pos (1, 3, 5, 7)
        const lightSquares = [1, 3, 5, 7];
        const darkSquares = [0, 2, 4, 6];

        const r1 = id % 4;
        const q1 = Math.floor(id / 4);

        const r2 = q1 % 4;
        const q2 = Math.floor(q1 / 4);

        pieceArr[lightSquares[r1]] = 'bishop';
        pieceArr[darkSquares[r2]] = 'bishop';

        // 2. Place Queen
        // q2 % 6 determines queen position among 6 empty squares
        const r3 = q2 % 6;
        const q3 = Math.floor(q2 / 6);

        let empty = pieceArr.map((p, i) => p === null ? i : -1).filter(i => i !== -1);
        pieceArr[empty[r3]] = 'queen';

        // 3. Place Knights
        // q3 (0-9) determines knight positions among 5 empty squares
        // There are 10 ways to place 2 identical items in 5 slots (5C2 = 10)
        // Order: NN---, N-N--, N--N-, N---N, -NN--, -N-N-, -N--N, --NN-, --N-N, ---NN
        const knightConfigs = [
            [0, 1], [0, 2], [0, 3], [0, 4],
            [1, 2], [1, 3], [1, 4],
            [2, 3], [2, 4],
            [3, 4]
        ];

        // However, standard Scharnagl numbering uses q3 directly for specific KNIGHT placement?
        // Wait, standard implementation uses specific lookup or derivation.
        // Let's use the combinatorial number system for 5C2.
        // Actually, the q3 value (0-9) maps directly to the 10 combinations.
        // Let's deduce the specific mapping usually used.
        // Common standard: 
        // 0: N N - - -
        // 1: N - N - -
        // ...

        const kConfig = knightConfigs[q3];
        empty = pieceArr.map((p, i) => p === null ? i : -1).filter(i => i !== -1);

        pieceArr[empty[kConfig[0]]] = 'knight';
        pieceArr[empty[kConfig[1]]] = 'knight';

        // 4. Place Rooks and King
        // Remaining 3 slots are Rook, King, Rook
        empty = pieceArr.map((p, i) => p === null ? i : -1).filter(i => i !== -1);
        pieceArr[empty[0]] = 'rook';
        pieceArr[empty[1]] = 'king';
        pieceArr[empty[2]] = 'rook';

        return pieceArr;
    }

    generate960Position(id = null) {
        if (id === null || id === undefined || id === 'random') {
            id = Math.floor(Math.random() * 960);
        }

        // Ensure ID is valid
        id = parseInt(id);
        if (isNaN(id) || id < 0 || id > 959) id = Math.floor(Math.random() * 960);

        this.startPosId = id;
        return this.get960Position(id);
    }

    setPlayerType(color, type, level = 10, injectedEngine = null) {
        this.playerTypes[color] = type;
        if (color === 'white') this.whitePlayerType = type;
        if (color === 'black') this.blackPlayerType = type;

        if (type === 'computer') {
            const ComputerPlayer = require('./ComputerPlayer');
            if (injectedEngine) {
                // Use the player's persistent, already-warm engine.
                // Mark it shared so cleanup() doesn't terminate it.
                injectedEngine.resetForNewGame();
                if (typeof injectedEngine.prepareForVariant === 'function') {
                    injectedEngine.prepareForVariant(this.variant);
                }
                this.computerPlayers[color] = injectedEngine;
                this.computerPlayers[`${color}IsShared`] = true;
                console.log(`[PLAYER] ${color} using persistent engine (level ${level}) — already warm`);
            } else {
                this.computerPlayers[color] = new ComputerPlayer(level, this.variant);
                this.computerPlayers[`${color}IsShared`] = false;
            }
            if (this.computerPlayers[color]) {
                for (const strategy of this.variantStrategies) {
                    if (strategy.setupComputerPlayer) {
                        strategy.setupComputerPlayer(this.computerPlayers[color]);
                    }
                }
            }
        } else {
            this.computerPlayers[color] = null;
            this.computerPlayers[`${color}IsShared`] = false;
        }
    }

    startGame() {
        console.log(`startGame called. White: ${this.whitePlayerType}, Black: ${this.blackPlayerType}, Variant: ${this.variant}`);

        for (const strategy of this.variantStrategies) {
            if (strategy.startGameHook) {
                const handled = strategy.startGameHook();
                if (handled) return;
            }
        }

        // Standard chess: Wait for all Stockfish workers to be ready before scheduling
        // the first move. Stockfish initialises asynchronously, so calling
        // scheduleComputerMove() immediately can hit an unready worker and silently freeze.
        this._waitForComputersReady(() => {
            if (!this.isGameOver && !this._cleanedUp) {
                this.scheduleComputerMove();
            }
        });
    }

    /**
     * Poll until all computer players that need Stockfish have isReady === true,
     * then invoke callback. Gives up after ~3 s and fires anyway (SimpleEngine fallback
     * in getBestMove will handle it).
     */
    _waitForComputersReady(callback, attempts = 0) {
        if (this.isGameOver || this._cleanedUp) return;
        const MAX_ATTEMPTS = 35;  // 35 × 100 ms = 3.5 s max wait
        const POLL_INTERVAL = 100;

        const allReady = this.players.every(p => !this.computerPlayers[p.color] || this.computerPlayers[p.color].isReady);

        if (allReady) {
            console.log(`[COMPUTER] All workers ready after ${attempts * POLL_INTERVAL}ms — scheduling first move`);
            callback();
        } else if (attempts >= MAX_ATTEMPTS) {
            console.warn(`[COMPUTER] Workers not ready after ${MAX_ATTEMPTS * POLL_INTERVAL}ms — scheduling anyway (fallback will handle it)`);
            callback();
        } else {
            setTimeout(() => this._waitForComputersReady(callback, attempts + 1), POLL_INTERVAL);
        }
    }

    // Kung Fu Chess: Continuous computer move loop
    startKungFuComputerLoop(color) {
        const isWhite = color === 'white';
        const computer = this.computerPlayers[color];
        const playerObj = this.players.find(p => p.color === color);
        const playerName = playerObj ? playerObj.name : (isWhite ? this.player1 : this.player2);

        if (!computer) return;
        if (!this._kungFuLoopsStarted) this._kungFuLoopsStarted = new Set();
        if (this._kungFuLoopsStarted.has(color)) return;
        this._kungFuLoopsStarted.add(color);

        console.log(`[KungFu] Starting computer loop for ${color}`);

        const makeNextMove = () => {
            if (this.isGameOver || this._cleanedUp) {
                console.log(`[KungFu] Game over or cleaned up, stopping ${color} loop`);
                return;
            }

            if (this.secretSetupPhase) {
                setTimeout(makeNextMove, 500);
                return;
            }

            const hasCustomPiecesOrKings = this.variant && (String(this.variant).includes('secret') || String(this.variant).includes('fogofwar'));
            const isUnsupportedEngineGeometry = this.board.width !== 8 || this.board.height !== 8 || this.board.isHex || this.players.length > 2 || hasCustomPiecesOrKings;

            // Quick analysis for Kung Fu - fixed 300ms since no personal clocks
            const thinkTime = 300;
            const waitTime = Math.floor(thinkTime * 2.5);  // 2.5x multiplier like standard games

            if (computer.level <= 0 || isUnsupportedEngineGeometry) {
                const legalMoves = this.getLegalMoves(color).filter(m => {
                    const cd = this.cooldowns.get(`${m.startX},${m.startY}`);
                    return !cd || Date.now() >= cd;
                });
                if (legalMoves.length === 0) {
                    setTimeout(makeNextMove, 500);
                    return;
                }
                const selected = legalMoves[Math.floor(Math.random() * legalMoves.length)];
                const moveResult = this.makeMove(selected.startX, selected.startY, selected.endX, selected.endY, playerName);
                if (moveResult.success) {
                    console.log(`[KungFu] ${color} moved ${selected.move}`);
                    setTimeout(makeNextMove, waitTime);
                } else {
                    setTimeout(makeNextMove, 300);
                }
                return;
            }

            // Get current board FEN for analysis
            const fen = this.board.toFEN(isWhite);

            computer.getBestMove(fen, (result) => {
                if (this.isGameOver || this._cleanedUp) return;

                const bestMove = result.move;
                if (!bestMove) {
                    // No move found, retry after delay
                    setTimeout(makeNextMove, 500);
                    return;
                }

                const fromFile = bestMove.charCodeAt(0) - 97;
                const fromRank = 8 - parseInt(bestMove[1]);
                const toFile = bestMove.charCodeAt(2) - 97;
                const toRank = 8 - parseInt(bestMove[3]);
                const promoMap = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
                const promoPiece = bestMove.length >= 5 ? (promoMap[bestMove[4].toLowerCase()] || 'queen') : 'queen';

                // Check if this piece is on cooldown
                const key = `${fromFile},${fromRank}`;
                const cooldown = this.cooldowns.get(key);
                if (cooldown && Date.now() < cooldown) {
                    // Try another legal non-cooldown move so the bot doesn't stall on one piece
                    const fallbackMoves = this.getLegalMoves(color).filter(m => {
                        const cd = this.cooldowns.get(`${m.startX},${m.startY}`);
                        return !cd || Date.now() >= cd;
                    });
                    if (fallbackMoves.length > 0) {
                        const alt = fallbackMoves[Math.floor(Math.random() * fallbackMoves.length)];
                        const altResult = this.makeMove(alt.startX, alt.startY, alt.endX, alt.endY, playerName);
                        if (altResult.success) {
                            console.log(`[KungFu] ${color} moved ${alt.move} (cooldown fallback)`);
                            setTimeout(makeNextMove, waitTime);
                            return;
                        }
                    }
                    const remWait = cooldown - Date.now() + 50;
                    console.log(`[KungFu] ${color} piece on cooldown, waiting ${remWait}ms`);
                    setTimeout(makeNextMove, Math.min(remWait, 1000));
                    return;
                }

                // Make the move
                const moveResult = this.makeMove(fromFile, fromRank, toFile, toRank, playerName, promoPiece);

                if (moveResult.success) {
                    console.log(`[KungFu] ${color} moved ${bestMove}`);
                    // Wait using standard 2.5x multiplier before next move
                    setTimeout(makeNextMove, waitTime);
                } else {
                    // Move failed (piece might not belong to us or invalid), retry
                    console.log(`[KungFu] ${color} move failed: ${moveResult.error}, retrying...`);
                    setTimeout(makeNextMove, 300);
                }
            }, thinkTime, this.variant);
        };

        // Start the loop with staggered initial delay per player index
        const colorIdx = Math.max(0, this.turnOrder.indexOf(color));
        const initialDelay = 500 + colorIdx * 300;
        setTimeout(makeNextMove, initialDelay);
    }

    isCastlingMove(startX, startY, endX, endY) {
        for (const strategy of this.variantStrategies) {
            if (strategy.isCastlingMove) {
                const isCastling = strategy.isCastlingMove(startX, startY, endX, endY);
                if (isCastling) return true;
            }
        }
        // Default fallback (Standard)
        const piece = this.board.getPiece(startX, startY);
        if (!piece || piece.type !== 'king') return false;
        if (startY !== endY) return false;
        return Math.abs(endX - startX) === 2;
    }

    canCastle(colorOrIsWhite, isKingside) {
        const color = typeof colorOrIsWhite === 'boolean' ? (colorOrIsWhite ? 'white' : 'black') : colorOrIsWhite;
        for (const strategy of this.variantStrategies) {
            if (strategy.canCastle) {
                const canCastleResult = strategy.canCastle(color, isKingside);
                if (canCastleResult) return true;
            }
        }
        return false;
    }


    usesClocks() {
        return !this.variantStrategies.some(s => typeof s.usesClocks === 'function' && !s.usesClocks());
    }

    toJSON() {
        const computerLevels = {};
        for (const p of this.players) {
            computerLevels[p.color] = this.computerPlayers[p.color] ? this.computerPlayers[p.color].level : null;
        }
        return {
            gameId: this.gameId,
            player1: this.player1,
            player2: this.player2,
            players: this.players,
            turnOrder: this.turnOrder,
            currentTurnIndex: this.currentTurnIndex,
            eliminatedColors: Array.from(this.eliminatedColors || []),
            playerElos: this.playerElos,
            player1Elo: this.player1Elo,
            player2Elo: this.player2Elo,
            variant: this.variant,
            startPos: this.startPos,
            startPosId: this.startPosId,
            cooldownMs: this.cooldownMs,
            timeControlMs: this.timeControlMs,
            incrementMs: this.incrementMs,
            timeStages: this.timeStages,
            startTime: this.startTime,
            isWhiteTurn: this.isWhiteTurn,
            timeRemaining: { ...this.timeRemaining },
            whiteTimeRemaining: this.whiteTimeRemaining,
            blackTimeRemaining: this.blackTimeRemaining,
            lastMoveTime: this.lastMoveTime,
            board: this.board.toJSON(),
            moveHistory: this.moveHistory,
            capturedPieces: this.capturedPieces,
            capturedByWhite: this.capturedByWhite,
            capturedByBlack: this.capturedByBlack,
            reserves: this.reserves,
            playerTypes: { ...this.playerTypes },
            whitePlayerType: this.whitePlayerType,
            blackPlayerType: this.blackPlayerType,
            isComputerThinking: this.isComputerThinking,
            isGameOver: this.isGameOver,
            winner: this.winner,
            termination: this.termination,
            kingMoved: { ...this.kingMoved },
            kingsideRookMoved: { ...this.kingsideRookMoved },
            queensideRookMoved: { ...this.queensideRookMoved },
            whiteKingMoved: this.whiteKingMoved,
            blackKingMoved: this.blackKingMoved,
            whiteKingsideRookMoved: this.whiteKingsideRookMoved,
            whiteQueensideRookMoved: this.whiteQueensideRookMoved,
            blackKingsideRookMoved: this.blackKingsideRookMoved,
            blackQueensideRookMoved: this.blackQueensideRookMoved,
            lastMove: this.lastMove,
            secretOptions: this.secretOptions || null,
            computerLevels
        };
    }

    static fromJSON(data, onGameOver, options = {}) {
        const cooldownSeconds = (data.cooldownMs || 10000) / 1000;
        const timeControlMinutes = (data.timeControlMs || 600000) / 60 / 1000;
        const incrementSeconds = (data.incrementMs || 0) / 1000;

        let game;
        if (Array.isArray(data.players) && data.players.length > 0) {
            game = new ChessGame(
                data.players,
                data.gameId,
                timeControlMinutes,
                onGameOver,
                incrementSeconds,
                data.timeStages,
                data.variant,
                data.startPos,
                cooldownSeconds,
                data.playerElos || {}
            );
        } else {
            game = new ChessGame(
                data.player1,
                data.player2,
                data.gameId,
                timeControlMinutes,
                onGameOver,
                incrementSeconds,
                data.timeStages,
                data.variant,
                data.startPos,
                cooldownSeconds,
                data.player1Elo,
                data.player2Elo
            );
        }

        if (Array.isArray(data.turnOrder) && data.turnOrder.length > 0) {
            game.turnOrder = [...data.turnOrder];
        }
        if (typeof data.currentTurnIndex === 'number') {
            game.currentTurnIndex = data.currentTurnIndex;
        } else if (typeof data.isWhiteTurn === 'boolean') {
            game.isWhiteTurn = data.isWhiteTurn;
        }
        if (Array.isArray(data.eliminatedColors)) {
            game.eliminatedColors = new Set(data.eliminatedColors);
        }

        game.startPosId = data.startPosId;
        game.startTime = data.startTime;
        if (data.timeRemaining && typeof data.timeRemaining === 'object') {
            game.timeRemaining = { ...game.timeRemaining, ...data.timeRemaining };
        } else {
            if (typeof data.whiteTimeRemaining === 'number') game.whiteTimeRemaining = data.whiteTimeRemaining;
            if (typeof data.blackTimeRemaining === 'number') game.blackTimeRemaining = data.blackTimeRemaining;
        }
        game.lastMoveTime = Date.now();

        game.board = Board.fromJSON(data.board);
        game.moveHistory = data.moveHistory || [];
        if (data.capturedPieces && typeof data.capturedPieces === 'object') {
            game.capturedPieces = { ...game.capturedPieces, ...data.capturedPieces };
        } else {
            game.capturedByWhite = data.capturedByWhite || [];
            game.capturedByBlack = data.capturedByBlack || [];
        }
        if (data.reserves && typeof data.reserves === 'object') {
            game.reserves = { ...game.reserves, ...data.reserves };
        }
        if (data.playerTypes && typeof data.playerTypes === 'object') {
            game.playerTypes = { ...game.playerTypes, ...data.playerTypes };
        }
        if (data.whitePlayerType) game.whitePlayerType = data.whitePlayerType;
        if (data.blackPlayerType) game.blackPlayerType = data.blackPlayerType;
        game.isComputerThinking = {};
        for (const p of game.players) {
            game.isComputerThinking[p.color] = false;
        }
        game.isGameOver = Boolean(data.isGameOver);
        game.winner = data.winner;
        game.termination = data.termination;
        if (data.kingMoved && typeof data.kingMoved === 'object') {
            game.kingMoved = { ...game.kingMoved, ...data.kingMoved };
        } else {
            game.whiteKingMoved = Boolean(data.whiteKingMoved);
            game.blackKingMoved = Boolean(data.blackKingMoved);
        }
        if (data.kingsideRookMoved && typeof data.kingsideRookMoved === 'object') {
            game.kingsideRookMoved = { ...game.kingsideRookMoved, ...data.kingsideRookMoved };
        } else {
            game.whiteKingsideRookMoved = Boolean(data.whiteKingsideRookMoved);
            game.blackKingsideRookMoved = Boolean(data.blackKingsideRookMoved);
        }
        if (data.queensideRookMoved && typeof data.queensideRookMoved === 'object') {
            game.queensideRookMoved = { ...game.queensideRookMoved, ...data.queensideRookMoved };
        } else {
            game.whiteQueensideRookMoved = Boolean(data.whiteQueensideRookMoved);
            game.blackQueensideRookMoved = Boolean(data.blackQueensideRookMoved);
        }
        game.lastMove = data.lastMove;
        if (data.secretOptions) game.secretOptions = data.secretOptions;

        const enginesByColor = (options && options.enginesByColor) || {};
        for (const p of game.players) {
            const color = p.color;
            const pType = game.playerTypes[color] ||
                (color === 'white' ? data.whitePlayerType : (color === 'black' ? data.blackPlayerType : 'human'));
            const level = data.computerLevels ? data.computerLevels[color] : null;
            if (pType === 'computer' && level !== null && level !== undefined) {
                const injected = enginesByColor[color] ||
                    (color === 'white' ? options.whiteEngine : null) ||
                    (color === 'black' ? options.blackEngine : null) ||
                    null;
                game.setPlayerType(color, 'computer', level, injected);
            }
        }

        // Restore any running computers unless caller defers start
        if (!game.isGameOver && !options.deferStart) {
            game.startGame();
        }

        return game;
    }


    // Check if a king can capture in atomic (answer: never)
    isAtomicKingCapture(startX, startY, endX, endY) {
        const piece = this.board.getPiece(startX, startY);
        if (!piece || piece.type !== 'king') return false;

        const targetPiece = this.board.getPiece(endX, endY);
        return targetPiece !== null; // King is trying to capture something
    }

    wouldExplodeOwnKing(startX, startY, endX, endY) {
        // Simulate move
        const piece = this.board.getPiece(startX, startY);
        const capturedPiece = this.board.getPiece(endX, endY);
        
        this.board.setPiece(endX, endY, piece);
        this.board.setPiece(startX, startY, null);
        
        let explodesKing = false;
        if (capturedPiece) {
            // Check adjacent squares of endX, endY for own king
            const adjacent = this.getAdjacentSquares(endX, endY);
            for (const sq of adjacent) {
                const adjPiece = this.board.getPiece(sq.x, sq.y);
                if (adjPiece && adjPiece.type === 'king' && adjPiece.isWhite === piece.isWhite) {
                    explodesKing = true;
                    break;
                }
            }
            // Check if the moving piece itself is the king (capturer explodes)
            if (piece.type === 'king') {
                explodesKing = true;
            }
        }
        
        // Undo move
        this.board.setPiece(startX, startY, piece);
        this.board.setPiece(endX, endY, capturedPiece);
        
        return explodesKing;
    }


    makeMove(fromFile, fromRank, toFile, toRank, player, promotionPiece = 'queen') {
        if (this.isGameOver) return { success: false, error: 'Game is over' };

        // 1. Basic Turn Validation (Skipped for Kung Fu)
        // Use case-insensitive comparison to handle URL/localStorage case differences
        const playerObj = this.players.find(p => p.name && p.name.toLowerCase() === (player || '').toLowerCase());

        // Validate player is actually in this game
        if (!playerObj) {
            return { success: false, error: `Player ${player} is not in this game (players: ${this.players.map(p => p.name).join(', ')})` };
        }
        const color = playerObj.color;
        const isWhite = color === 'white';

        let turnError = null;
        for (const strategy of this.variantStrategies) {
            if (strategy.checkTurn) {
                turnError = strategy.checkTurn(color);
                if (turnError) break;
            }
        }
        if (turnError) {
            return { success: false, error: turnError };
        }

        const piece = this.board.getPiece(fromFile, fromRank);
        if (!piece || piece === 'invalid') return { success: false, error: 'No piece at source' };

        // Ownership check for the piece
        if (piece.color !== color) {
            return { success: false, error: 'Cannot move opponent piece' };
        }

        // 2. Custom validation hook for variants (Atomic, KungFu cooldowns, etc.)
        for (const strategy of this.variantStrategies) {
            if (strategy.validateMove) {
                const error = strategy.validateMove(fromFile, fromRank, toFile, toRank, color);
                if (error) return { success: false, message: error };
            }
        }

        // 3. Move Legality
        let isCastling = false;
        if (!piece.isValidMove(this.board, fromFile, fromRank, toFile, toRank)) {
            const isEnPassant = this.isEnPassantMove(fromFile, fromRank, toFile, toRank);
            isCastling = this.isCastlingMove(fromFile, fromRank, toFile, toRank);

            // Check En Passant and Castling
            if (!isEnPassant && !isCastling) {
                return { success: false, error: 'Invalid move' };
            }

            if (isCastling) {
                const isKingside = toFile > fromFile;
                if (!this.canCastle(piece.color, isKingside)) {
                    return { success: false, error: 'Invalid castling move' };
                }
            }
        }



        // 4. Execute Move
        const targetPiece = this.board.getPiece(toFile, toRank);

        // Handle special King Capture (Kung Fu Win Condition)
        for (const strategy of this.variantStrategies) {
            if (strategy.handleKingCapture) {
                if (strategy.handleKingCapture(fromFile, fromRank, toFile, toRank, targetPiece, color)) {
                    return { success: true, isGameOver: true, winner: this.winner };
                }
            }
        }

        // Standard execution — pass validated castling side to executeMove
        const castlingSide = isCastling ? (toFile > fromFile ? 'kingside' : 'queenside') : null;
        const moveResult = this.executeMove(fromFile, fromRank, toFile, toRank, promotionPiece, castlingSide);

        // Check if executeMove failed (e.g., move leaves king in check)
        if (!moveResult.success) {
            return moveResult;
        }

        // 5. Post-Move Updates
        for (const strategy of this.variantStrategies) {
            if (strategy.onMoveSuccess) {
                strategy.onMoveSuccess(fromFile, fromRank, toFile, toRank, color);
            }
        }
        // Note: Turn toggle is handled in executeMove(), not here

        this.lastMoveTime = Date.now();
        return moveResult;  // Return the actual result from executeMove
    }

    /**
     * Crazyhouse: Drop a piece from reserve onto the board
     * @param {string} pieceType - The type of piece to drop (pawn, knight, bishop, rook, queen)
     * @param {number} x - Target x coordinate (file)
     * @param {number} y - Target y coordinate (rank)
     * @param {string} playerName - The player making the drop
     * @returns {object} Result with success flag and message
     */
    dropPiece(pieceType, x, y, playerName) {
        const supportsDrops = this.variantStrategies.some(s => s.supportsDrops && s.supportsDrops());
        if (!supportsDrops) {
            return { success: false, message: 'Drop moves not supported in this variant' };
        }

        for (const strategy of this.variantStrategies) {
            if (strategy.dropPiece) {
                return strategy.dropPiece(pieceType, x, y, playerName);
            }
        }

        return { success: false, message: 'Drop logic not implemented for this variant' };
    }

    getKingFile(colorOrIsWhite, rank) {
        const targetColor = typeof colorOrIsWhite === 'boolean' ? (colorOrIsWhite ? 'white' : 'black') : colorOrIsWhite;
        const width = this.board.width || 8;
        for (let i = 0; i < width; i++) {
            const p = this.board.getPiece(i, rank);
            if (p && p.type === 'king' && p.color === targetColor) return i;
        }
        return 4; // Default
    }

    isSquareAttacked(x, y, byIsWhite) {
        // Simple iteration of all opponent pieces to see if any attack (x,y)
        // This is expensive but necessary for 960 validation
        const width = this.board.width || 8;
        const height = this.board.height || 8;
        
        for (let ry = 0; ry < height; ry++) {
            for (let rx = 0; rx < width; rx++) {
                const p = this.board.getPiece(rx, ry);
                if (p && p.isWhite === byIsWhite) {
                    // Temporarily remove the piece at (x,y) if it's the king of the current player
                    // to prevent self-check detection issues during attack checks.
                    const originalPieceAtTarget = this.board.getPiece(x, y);
                    let tempRemoved = null;
                    if (originalPieceAtTarget && originalPieceAtTarget.type === 'king' && originalPieceAtTarget.isWhite !== byIsWhite) {
                        this.board.setPiece(x, y, null);
                        tempRemoved = originalPieceAtTarget;
                    }

                    let isValid = false;
                    if (p.type === 'pawn') {
                        // Pawns attack diagonally 1 square, regardless of what's on the target square
                        const direction = p.isWhite ? -1 : 1;
                        if (Math.abs(rx - x) === 1 && ry + direction === y) {
                            isValid = true;
                        }
                    } else {
                        isValid = p.isValidMove(this.board, rx, ry, x, y);
                    }

                    // Restore the piece if it was temporarily removed
                    if (tempRemoved) {
                        this.board.setPiece(x, y, tempRemoved);
                    }

                    if (isValid) return true;
                }
            }
        }
        return false;
    }

    // Check if a move is an en passant capture
    isEnPassantMove(startX, startY, endX, endY) {
        const piece = this.board.getPiece(startX, startY);
        if (!piece || piece.type !== 'pawn') return false;

        // Pawn moving diagonally to empty square
        if (Math.abs(endX - startX) !== 1) return false;
        if (!this.board.getPiece(endX, endY)) {
            // Check if last move was a 2-square pawn advance
            if (!this.lastMove) return false;
            if (this.lastMove.piece !== 'pawn') return false;

            // Check if opponent pawn moved 2 squares
            const lastMoveDistance = Math.abs(this.lastMove.endY - this.lastMove.startY);
            if (lastMoveDistance !== 2) return false;

            // Check if opponent pawn is adjacent
            if (this.lastMove.endX !== endX) return false;
            if (this.lastMove.endY !== startY) return false;

            // Check if capturing pawn is on correct rank
            const correctRank = piece.isWhite ? 3 : 4;
            if (startY !== correctRank) return false;

            return true;
        }
        return false;
    }

    checkTimeout() {
        if (this.isGameOver || this._cleanedUp) return false;
        if (this.secretSetupPhase || !this.usesClocks()) {
            return false; // Real-time KungFu or setup phase does not use per-turn clocks
        }

        const now = Date.now();
        const timeSpent = now - this.lastMoveTime;
        const activeColor = this.getCurrentColor();
        const rem = this.timeRemaining[activeColor];

        if (typeof rem === 'number' && rem - timeSpent <= 0) {
            this.timeRemaining[activeColor] = 0;

            if (this.players.length > 2) {
                this.eliminatedColors.add(activeColor);
                const activePlayers = this.players.filter(p => !this.eliminatedColors.has(p.color));
                if (activePlayers.length <= 1) {
                    this.isGameOver = true;
                    this.winner = activePlayers[0] ? activePlayers[0].name : null;
                    this.termination = 'timeout';
                    console.log(`Server detected ${activeColor} timeout — ${this.winner} wins`);
                    if (this.onGameOver) this.onGameOver({ winner: this.winner, reason: 'timeout' });
                    this.cleanup();
                    return true;
                }
                console.log(`Server detected ${activeColor} timeout — eliminated (${activePlayers.length} players remain)`);
                this.nextTurn();
                this.lastMoveTime = now;
                this.scheduleComputerMove();
                return false;
            }

            const otherPlayer = this.players.find(p => p.color !== activeColor);
            this.isGameOver = true;
            this.winner = otherPlayer ? otherPlayer.name : (activeColor === 'white' ? this.player2 : this.player1);
            this.termination = 'timeout';
            console.log(`Server detected ${activeColor} timeout`);
            if (this.onGameOver) this.onGameOver({ winner: this.winner, reason: 'timeout' });
            this.cleanup();
            return true;
        }
        return false;
    }

    getCurrentPlayer() {
        return this.getCurrentPlayerName();
    }

    applyClockUpdateForMove(movingColor) {
        if (!this.usesClocks()) return;
        const timeSpent = Date.now() - this.lastMoveTime;
        const color = movingColor || this.getCurrentColor();
        const playerCount = Math.max(1, this.players.length);

        if (typeof this.timeRemaining[color] === 'number') {
            this.timeRemaining[color] = Math.max(0, this.timeRemaining[color] - timeSpent) + this.incrementMs;

            if (this.timeStages && this.timeStages.length > 0) {
                const moveCount = Math.ceil(this.moveHistory.length / playerCount);
                const stage = this.timeStages.find(s => s.moves === moveCount);
                if (stage && this.moveHistory.length % playerCount === (this.turnOrder.indexOf(color) + 1) % playerCount) {
                    const addedMs = stage.minutes * 60000;
                    this.timeRemaining[color] += addedMs;
                    console.log(`[GAME] Added ${stage.minutes}m to ${color} at move ${moveCount}`);
                }
            }
        }
    }

    executeMove(startX, startY, endX, endY, promotionPiece = 'queen', castlingSide = null) {
        const piece = this.board.getPiece(startX, startY);
        // Helper variables for castling logic
        let destKingX = endX;
        let rank = startY;
        let rookStartX, destRookX;

        // Only execute as castling if makeMove validated it and passed the side
        if (castlingSide) {
            const isCastlingKingside = castlingSide === 'kingside';

            rookStartX = isCastlingKingside ? 7 : 0;
            for (const strategy of this.variantStrategies) {
                if (strategy.getRookStartX) {
                    rookStartX = strategy.getRookStartX(piece.color, isCastlingKingside);
                }
            }
            // Define Standard 960 Castling Targets
            // King -> G (6) / C (2)
            // Rook -> F (5) / D (3)
            destKingX = isCastlingKingside ? 6 : 2;
            destRookX = isCastlingKingside ? 5 : 3;

            // Execute Move Safely:
            // 1. Get Rook
            const rook = this.board.getPiece(rookStartX, rank);

            // 2. Clear both starting squares
            this.board.setPiece(startX, rank, null); // Clear King start
            this.board.setPiece(rookStartX, rank, null); // Clear Rook start

            // 3. Place pieces at destinations
            this.board.setPiece(destKingX, rank, piece);
            this.board.setPiece(destRookX, rank, rook);

            // Record move
            this.moveHistory.push({
                startX,
                startY,
                endX: destKingX,
                endY: rank,
                player: this.getCurrentPlayer(),
                castling: isCastlingKingside ? 'kingside' : 'queenside',
                rookStartX: rookStartX
            });

            // Mark king as moved
            if (piece.isWhite) {
                this.whiteKingMoved = true;
            } else {
                this.blackKingMoved = true;
            }

            // Update last move
            this.lastMove = { startX, startY, endX: destKingX, endY: rank, piece: 'king' };

        } else {
            // Check for en passant before normal move
            const isEnPassant = this.isEnPassantMove(startX, startY, endX, endY);

            // Store captured piece BEFORE executing move (for potential undo)
            let capturedPiece = null;
            let capturedPawnForEnPassant = null;

            if (isEnPassant) {
                // For en passant, the captured pawn is not at the destination
                const capturedPawnY = startY;
                capturedPawnForEnPassant = this.board.getPiece(endX, capturedPawnY);

                // Execute en passant manually
                this.board.setPiece(endX, endY, piece);
                this.board.setPiece(startX, startY, null);
                this.board.setPiece(endX, capturedPawnY, null);

                // Check if this leaves king in check
                if (this.isKingInCheck(piece.isWhite)) {
                    // Undo en passant
                    this.board.setPiece(startX, startY, piece);
                    this.board.setPiece(endX, endY, null);
                    this.board.setPiece(endX, capturedPawnY, capturedPawnForEnPassant);
                    return { success: false, message: 'Move would leave king in check' };
                }

                // Record captured pawn
                if (capturedPawnForEnPassant) {
                    if (piece.isWhite) {
                        this.capturedByWhite.push({ type: 'pawn', isWhite: false });
                        for (const strategy of this.variantStrategies) {
                            if (strategy.onPieceCaptured) strategy.onPieceCaptured(capturedPawnForEnPassant, 'white');
                        }
                    } else {
                        this.capturedByBlack.push({ type: 'pawn', isWhite: true });
                        for (const strategy of this.variantStrategies) {
                            if (strategy.onPieceCaptured) strategy.onPieceCaptured(capturedPawnForEnPassant, 'black');
                        }
                    }
                }

                let handledCapture = false;
                for (const strategy of this.variantStrategies) {
                    if (strategy.executeCapture) {
                        const captureResult = strategy.executeCapture(startX, startY, endX, endY, piece, capturedPawnForEnPassant);
                        if (captureResult.handled) {
                            handledCapture = true;
                            if (captureResult.gameOver) {
                                return { success: true, isGameOver: true, winner: this.winner };
                            }
                        }
                    }
                }

                this.moveHistory.push({
                    startX,
                    startY,
                    endX,
                    endY,
                    player: this.getCurrentPlayer(),
                    enPassant: true
                });
            } else {
                // Normal move - store any piece at destination
                capturedPiece = this.board.getPiece(endX, endY);

                // Execute normal move
                const result = this.board.movePiece(startX, startY, endX, endY, promotionPiece);
                if (!result.success) {
                    return result;
                }

                // Handle capture extensions (like atomic explosions)
                let handledCapture = false;
                if (capturedPiece) {
                    for (const strategy of this.variantStrategies) {
                        if (strategy.executeCapture) {
                            const captureResult = strategy.executeCapture(startX, startY, endX, endY, piece, capturedPiece);
                            if (captureResult.handled) {
                                handledCapture = true;
                                if (captureResult.gameOver) {
                                    return { success: true, isGameOver: true, winner: this.winner };
                                }
                            }
                        }
                    }
                }

                if (!handledCapture) {
                    // Non-atomic or non-capture: standard check handling
                    if (this.variantStrategies.every(s => !s.isKingSafetyEnforced || s.isKingSafetyEnforced()) && this.isKingInCheck(piece.color)) {
                        // Undo move
                        this.board.setPiece(startX, startY, piece);
                        this.board.setPiece(endX, endY, capturedPiece);
                        return { success: false, message: 'Move would leave king in check' };
                    }

                    // Record captured piece
                    if (capturedPiece) {
                        if (this.capturedPieces[piece.color]) {
                            this.capturedPieces[piece.color].push({ type: capturedPiece.type, isWhite: capturedPiece.isWhite, color: capturedPiece.color });
                        }
                        for (const strategy of this.variantStrategies) {
                            if (strategy.onPieceCaptured) strategy.onPieceCaptured(capturedPiece, piece.color);
                        }
                    }

                    // Include promotionPiece if this was a promotion
                    const historyEntry = { startX, startY, endX, endY, player: this.getCurrentPlayer() };
                    if (piece && piece.type !== 'pawn' && this.board.getPiece(endX, endY)?.wasPromoted) {
                        // Piece was just promoted by board.movePiece - record what it became
                        historyEntry.promotionPiece = this.board.getPiece(endX, endY).type;
                    }
                    this.moveHistory.push(historyEntry);
                }
            }

            // Track king and rook movements for castling
            if (piece.type === 'king') {
                if (piece.isWhite) {
                    this.whiteKingMoved = true;
                } else {
                    this.blackKingMoved = true;
                }
            } else if (piece.type === 'rook') {
                // Check if rook is moving from starting position
                if (piece.isWhite && startY === 7) {
                    if (startX === 0) this.whiteQueensideRookMoved = true;
                    if (startX === 7) this.whiteKingsideRookMoved = true;
                } else if (!piece.isWhite && startY === 0) {
                    if (startX === 0) this.blackQueensideRookMoved = true;
                    if (startX === 7) this.blackKingsideRookMoved = true;
                }
            }
            // Update last move for en passant tracking
            this.lastMove = { startX, startY, endX, endY, piece: piece.type };
        }

        // Apply clock deduction, increment, and time stage bonuses
        const movingColor = piece ? piece.color : this.getCurrentColor();
        this.applyClockUpdateForMove(movingColor);

        if (this.variantStrategies.some(s => s.shouldToggleTurn && !s.shouldToggleTurn())) {
            this.lastMoveTime = Date.now();
            return { success: true, isGameOver: false };
        }

        const colorWhoMoved = this.getCurrentColor();
        const playerWhoMovedName = this.getCurrentPlayerName();
        this.nextTurn();
        this.lastMoveTime = Date.now(); // Reset timer for next player

        let victoryReason = null;
        for (const strategy of this.variantStrategies) {
            if (strategy.checkVictoryCondition) {
                victoryReason = strategy.checkVictoryCondition(colorWhoMoved);
                if (victoryReason) break;
            }
        }
        if (victoryReason) {
            this.isGameOver = true;
            this.winner = playerWhoMovedName;
            this.termination = victoryReason;
            console.log(`Victory condition met! ${this.winner} wins by ${victoryReason}!`);
            if (this.onGameOver) this.onGameOver({ winner: this.winner, reason: victoryReason });
            this.cleanup();
            return { success: true, gameOver: true, winner: this.winner, reason: victoryReason };
        }

        // Check for checkmate or stalemate for the next player
        if (this.variantStrategies.every(s => !s.shouldCheckGameEnd || s.shouldCheckGameEnd())) {
            const nextPlayerColor = this.getCurrentColor();
            
            if (this.isCheckmate(nextPlayerColor)) {
                let handled = false;
                for (const strategy of this.variantStrategies) {
                    if (strategy.onCheckmate && strategy.onCheckmate(nextPlayerColor)) {
                        handled = true;
                        break;
                    }
                }
                
                if (!handled) {
                    this.isGameOver = true;
                    this.winner = playerWhoMovedName; // The player who just moved wins
                    this.termination = 'checkmate';
                    console.log(`Checkmate! ${this.winner} wins!`);
                    if (this.onGameOver) this.onGameOver({ winner: this.winner, reason: 'checkmate' });
                    this.cleanup();
                    return { success: true, gameOver: true, winner: this.winner, reason: 'checkmate' };
                } else {
                    console.log('Checkmate handled by variant.');
                }
            }

            if (this.isStalemate(nextPlayerColor)) {
                this.isGameOver = true;
                this.winner = null;
                this.termination = 'stalemate';
                console.log('Stalemate! Game is a draw.');
                if (this.onGameOver) this.onGameOver({ winner: null, reason: 'stalemate' });
                this.cleanup();
                return { success: true, gameOver: true, winner: null, reason: 'stalemate' };
            }
        }

        // Check if next player is computer
        const nextColor = this.getCurrentColor();
        const nextPlayerType = this.playerTypes[nextColor] || (this.isWhiteTurn ? this.whitePlayerType : this.blackPlayerType);
        const computer = this.computerPlayers[nextColor];

        console.log(`[DEBUG_MOVE] Turn switch: currentColor=${nextColor}, nextPlayerType=${nextPlayerType}, computerExists=${!!computer}, isGameOver=${this.isGameOver}`);

        if (!this.isGameOver) {
            this.scheduleComputerMove();
        }

        return { success: true, gameOver: this.isGameOver, winner: this.winner };
    }

    scheduleComputerMove(delayOverride = null, retryCount = 0) {
        if (this.isGameOver || this._cleanedUp) return;

        const colorName = this.getCurrentColor();

        // Failsafe: Cap retries, but instead of resigning, fallback to a random legal move
        const MAX_RETRIES = 10;
        if (retryCount >= MAX_RETRIES) {
            console.error(`[COMPUTER] Max retries (${MAX_RETRIES}) exceeded for ${colorName} — falling back to random move to prevent freeze`);
            const legalMoves = this.getLegalMoves();
            if (legalMoves.length > 0) {
                const selected = legalMoves[Math.floor(Math.random() * legalMoves.length)];
                const fromFile = selected.startX !== undefined ? selected.startX : (selected.move.charCodeAt(0) - 97);
                const fromRank = selected.startY !== undefined ? selected.startY : (8 - parseInt(selected.move[1]));
                const toFile = selected.endX !== undefined ? selected.endX : (selected.move.charCodeAt(2) - 97);
                const toRank = selected.endY !== undefined ? selected.endY : (8 - parseInt(selected.move[3]));
                const computerName = this.getCurrentPlayerName();
                this.makeMove(fromFile, fromRank, toFile, toRank, computerName);
            }
            if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
            return;
        }

        const nextPlayerType = this.playerTypes[colorName] || (colorName === 'white' ? this.whitePlayerType : (colorName === 'black' ? this.blackPlayerType : 'human'));
        const computer = this.computerPlayers[colorName];

        if (nextPlayerType === 'computer' && computer) {
            console.log(`[DEBUG_MOVE] Triggering computer move! Retry: ${retryCount}`);
            let fen = this.board.toFEN(this.isWhiteTurn);
            
            // Add pocket to FEN for Fairy-Stockfish if Crazyhouse
            if (this.variantStrategies.some(s => s.supportsDrops && s.supportsDrops())) {
                const charMap = { 'pawn': 'P', 'knight': 'N', 'bishop': 'B', 'rook': 'R', 'queen': 'Q' };
                let pocket = '';
                if (this.whiteReserve) {
                    for (const p of this.whiteReserve) pocket += charMap[p] || '';
                }
                if (this.blackReserve) {
                    for (const p of this.blackReserve) pocket += (charMap[p] || '').toLowerCase();
                }
                const parts = fen.split(' ');
                parts[0] += `[${pocket}]`;
                fen = parts.join(' ');
            }
            const isComputerWhite = colorName === 'white';

            // Use lock to prevent concurrent computer moves for the same player
            if (retryCount === 0) {
                if (this.isComputerThinking && this.isComputerThinking[colorName]) {
                    console.warn(`[COMPUTER] scheduleComputerMove ignored: ${colorName} is already thinking.`);
                    return;
                }
                if (!this.isComputerThinking) this.isComputerThinking = {};
                this.isComputerThinking[colorName] = true;
            }

            // Calculate delay
            let finalDelay = delayOverride;

            if (finalDelay === null) {
                // Let ComputerPlayer handle the timing logic (consistency check + delay)
                // We just trigger it immediately
                finalDelay = 0;
            }

            console.log(`[COMPUTER] Scheduling move for ${colorName} in ${finalDelay}ms`);

            setTimeout(() => {
                if (this.isGameOver || this._cleanedUp) return; // Game might have ended during delay

                // Get actual remaining time for the computer to calculate thinking time
                let currentTimeRemaining = this.timeRemaining[colorName] !== undefined
                    ? this.timeRemaining[colorName]
                    : (this.isWhiteTurn ? this.whiteTimeRemaining : this.blackTimeRemaining);
                if (typeof currentTimeRemaining !== 'number' || isNaN(currentTimeRemaining)) {
                    currentTimeRemaining = 60000;
                }

                // Also consider tournament time if available (use the smaller of the two)
                if (this.getTournamentTimeRemaining) {
                    const tournamentTime = this.getTournamentTimeRemaining();
                    console.log(`[COMPUTER] Time check - Game clock: ${currentTimeRemaining}ms, Tournament: ${tournamentTime}ms`);
                    if (tournamentTime !== null && tournamentTime > 0 && tournamentTime < currentTimeRemaining) {
                        console.log(`[COMPUTER] Using tournament time (${tournamentTime}ms) instead of game clock (${currentTimeRemaining}ms)`);
                        currentTimeRemaining = tournamentTime;
                    }
                }

                try {
                    const hasCustomPiecesOrKings = this.variant && (String(this.variant).includes('secret') || String(this.variant).includes('fogofwar'));
                    const isUnsupportedEngineGeometry = this.board.width !== 8 || this.board.height !== 8 || this.board.isHex || this.players.length > 2 || hasCustomPiecesOrKings;
                    const isLowLevel = computer.level === -1 || computer.level === 0 || isUnsupportedEngineGeometry;
                    const isCrazyhouseLowLevel = isLowLevel && !isUnsupportedEngineGeometry && this.variantStrategies.some(s => s.supportsDrops && s.supportsDrops());

                    if (isLowLevel && !isCrazyhouseLowLevel) {
                        const legalMoves = this.getLegalMoves();
                        console.log(`[COMPUTER] Level ${computer.level}: Using game's getLegalMoves, found ${legalMoves.length} moves`);

                        if (legalMoves.length === 0) {
                            console.error(`[COMPUTER] Level ${computer.level}: No legal moves found`);
                            if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                            return;
                        }

                        // Pick a move: prefer captures for higher levels on custom geometry, random for -1/0
                        let selectedMove;
                        if (computer.level === -1) {
                            selectedMove = legalMoves[Math.floor(Math.random() * legalMoves.length)];
                        } else if (computer.level > 0 || computer.level === -0.5) {
                            const captures = legalMoves.filter(m => {
                                const t = this.board.getPiece(m.endX, m.endY);
                                return t && t !== 'invalid';
                            });
                            if (captures.length > 0 && Math.random() < 0.75) {
                                selectedMove = captures[Math.floor(Math.random() * captures.length)];
                            } else {
                                selectedMove = legalMoves[Math.floor(Math.random() * legalMoves.length)];
                            }
                        } else {
                            const shuffled = [...legalMoves].sort(() => Math.random() - 0.5);
                            selectedMove = shuffled[0];
                        }
                        const bestMove = selectedMove.move;

                        // Responsive, non-instant thinking delay capped so long time controls never stall bots
                        const safeTimeRemaining = (typeof currentTimeRemaining === 'number' && Number.isFinite(currentTimeRemaining) && currentTimeRemaining >= 0)
                            ? currentTimeRemaining
                            : 60000;
                        const hasCooldowns = this.variantStrategies.some(s => s.hasCooldowns && s.hasCooldowns());
                        const divisor = hasCooldowns ? 1000 : 250;
                        let thinkDelay;
                        if (computer.level === -1) {
                            thinkDelay = Math.min(3000, Math.max(100, Math.floor(safeTimeRemaining / divisor) * 2) + 1000);
                            if (!hasCooldowns && safeTimeRemaining < 20000 && typeof computer.computeTargetThinkTime === 'function') {
                                thinkDelay = Math.min(thinkDelay, computer.computeTargetThinkTime(safeTimeRemaining, this.variant));
                            }
                        } else if (computer.level === 0) {
                            const consistencyTime = Math.max(50, Math.floor(safeTimeRemaining / divisor));
                            const minTarget = typeof computer.computeTargetThinkTime === 'function'
                                ? computer.computeTargetThinkTime(safeTimeRemaining, this.variant)
                                : 1100;
                            thinkDelay = Math.min(2800, Math.max(minTarget, consistencyTime * 5));
                        } else {
                            thinkDelay = typeof computer.computeTargetThinkTime === 'function'
                                ? computer.computeTargetThinkTime(safeTimeRemaining, this.variant)
                                : 1100;
                        }
                        console.log(`[COMPUTER] Level ${computer.level}: Selected move ${bestMove}, thinking for ${thinkDelay}ms`);

                        setTimeout(() => {
                            if (this.isGameOver || this._cleanedUp) return;

                            // Verify turn hasn't changed during delay
                            if (this.getCurrentColor() !== colorName) {
                                console.log(`[COMPUTER] Turn changed during think delay — aborting stale move`);
                                if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                                return;
                            }

                            const fromFile = selectedMove.startX !== undefined ? selectedMove.startX : (bestMove.charCodeAt(0) - 97);
                            const fromRank = selectedMove.startY !== undefined ? selectedMove.startY : (8 - parseInt(bestMove[1]));
                            const toFile = selectedMove.endX !== undefined ? selectedMove.endX : (bestMove.charCodeAt(2) - 97);
                            const toRank = selectedMove.endY !== undefined ? selectedMove.endY : (8 - parseInt(bestMove[3]));

                            const computerName = this.getCurrentPlayerName();
                            const moveResult = this.makeMove(fromFile, fromRank, toFile, toRank, computerName);

                            if (moveResult.success) {
                                if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                            } else {
                                console.error(`[COMPUTER] Level ${computer.level}: Move ${bestMove} failed unexpectedly: ${moveResult.error || moveResult.message}`);
                                this.scheduleComputerMove(200 * Math.min(retryCount + 1, 10), retryCount + 1);
                            }
                        }, thinkDelay);
                        return;
                    }

                    // For other levels, use the standard computer.getBestMove flow
                    // OR for Crazyhouse, use getCrazyhouseMove which understands drops
                    const isCrazyhouse = this.variantStrategies.some(s => s.supportsDrops && s.supportsDrops());
                    const reserve = isCrazyhouse ? (this.reserves[colorName] || []) : [];

                    const moveCallback = (result) => {
                        if (this.isGameOver || this._cleanedUp) return;

                        try {
                            // Handle drop moves (Crazyhouse)
                            if (result.isDrop) {
                                const computerName = this.getCurrentPlayerName();
                                console.log(`[COMPUTER] Crazyhouse drop: ${result.pieceType} to (${result.x}, ${result.y})`);
                                const dropResult = this.dropPiece(result.pieceType, result.x, result.y, computerName);

                                if (dropResult.success) {
                                    if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                                } else {
                                    console.error(`[COMPUTER] Drop failed: ${dropResult.message}. Retrying...`);
                                    this.scheduleComputerMove(200 * Math.min(retryCount + 1, 10), retryCount + 1);
                                }
                                return;
                            }

                            const bestMove = result.move;
                            const evaluation = result.evaluation;

                            // Handle stockfish errors / no moves found
                            if (!bestMove || bestMove === '(none)') {
                                console.error(`[COMPUTER] Engine returned ${bestMove ? '(none)' : 'null'} for ${colorName} - resetting engine and retrying...`);
                                computer.init(computer.currentWorkerVariant || 'standard'); // Safely restart keeping worker type
                                this.scheduleComputerMove(1000, retryCount + 1);
                                return;
                            }

                            // Verify turn hasn't changed during engine thinking
                            if (this.getCurrentColor() !== colorName) {
                                console.log(`[COMPUTER] Turn changed during engine thinking — aborting stale move`);
                                if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                                return;
                            }

                            // Decision logic (Resign/Draw) - only on first try to avoid spam loop
                            if (retryCount === 0 && this.players.length === 2) {
                                const computerEval = isComputerWhite ? evaluation : -evaluation;
                                const myElo = isComputerWhite ? (this.player1Elo || 1200) : (this.player2Elo || 1200);
                                const oppElo = isComputerWhite ? (this.player2Elo || 1200) : (this.player1Elo || 1200);
                                const myTime = isComputerWhite ? this.whiteTimeRemaining : this.blackTimeRemaining;
                                const oppTime = isComputerWhite ? this.blackTimeRemaining : this.whiteTimeRemaining;

                                if (this.shouldResign(computerEval, computer.level, this.getDuration())) {
                                    console.log(`${colorName} computer resigning (eval: ${computerEval}, duration: ${this.getDuration()}ms)`);
                                    if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                                    this.resign(colorName);
                                    return;
                                } else if (this.shouldOfferDraw(computerEval, computer.level, myElo, oppElo, myTime, oppTime, this.moveHistory.length / 2, result.wdl)) {
                                    console.log(`${colorName} computer offering draw (eval: ${computerEval}, wdl: ${JSON.stringify(result.wdl)})`);
                                    this.offerDraw(colorName);
                                }
                            }

                            // Parse and execute move (including optional 5th char promotion piece)
                            const fromFile = bestMove.charCodeAt(0) - 97;
                            const fromRank = 8 - parseInt(bestMove[1]);
                            const toFile = bestMove.charCodeAt(2) - 97;
                            const toRank = 8 - parseInt(bestMove[3]);
                            const promoMap = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
                            const promoPiece = bestMove.length >= 5 ? (promoMap[bestMove[4].toLowerCase()] || 'queen') : 'queen';

                            const computerName = this.getCurrentPlayerName();
                            const moveResult = this.makeMove(fromFile, fromRank, toFile, toRank, computerName, promoPiece);

                            if (moveResult.success) {
                                if (this.isComputerThinking) this.isComputerThinking[colorName] = false;
                            } else {
                                console.error(`[COMPUTER] Level ${computer.level}: Move ${bestMove} failed unexpectedly: ${moveResult.error || moveResult.message}`);
                                this.scheduleComputerMove(200 * Math.min(retryCount + 1, 10), retryCount + 1);
                            }
                            return;

                        } catch (err) {
                            console.error('Error processing computer move:', err);
                            this.scheduleComputerMove(1000, retryCount + 1);
                        }
                    };

                    if (isCrazyhouse) {
                        computer.getCrazyhouseMove(fen, reserve, moveCallback, currentTimeRemaining);
                    } else {
                        computer.getBestMove(fen, moveCallback, currentTimeRemaining, this.variant);
                    }
                } catch (outerErr) {
                    console.error('[COMPUTER] Critical error in scheduleComputerMove:', outerErr);
                    this.scheduleComputerMove(1000, retryCount + 1);
                }
            }, finalDelay);
        }
    }

    shouldResign(evaluation, level, durationMs) {
        // If they are winning or roughly even, they shouldn't ever resign
        if (evaluation >= -150) return false;

        // Calculate base expected duration: TimeControl + (Increment * 40)
        const baseExpectedMs = this.timeControlMs + (this.incrementMs * 40);
        if (baseExpectedMs <= 0) return false; // Fallback

        // The game eval as a loss value (e.g. 500 cp down = 500)
        const evalLoss = Math.abs(evaluation);

        // Scale the endpoint from 0 to 1.0 at:
        // baseExpectedMs * (1 + ((1500 - evalLoss) * (1/3000)))
        const targetDurationMs = baseExpectedMs * (1 + ((1500 - evalLoss) / 3000));

        // Time ratio from 0.0 to 1.0
        const timeRatio = Math.max(0, Math.min(1.0, durationMs / targetDurationMs));

        // Evaluate how bad the position is to determine the shape of the exponential curve.
        const minLoss = 150;   // Slightly losing
        const maxLoss = 1500;  // Completely lost (down a queen and a rook)

        // Calculate where we are on the loss spectrum (0.0 to 1.0)
        const lossFraction = Math.max(0, Math.min(1.0, (evalLoss - minLoss) / (maxLoss - minLoss)));

        // Map to an exponent between 10 (even/slightly losing) and 1 (very bad/hopeless).
        // - Exponent 1: A straight line from 0 to 100% over the game duration.
        // - Exponent 10: A very flat curve that stays near 0% then sharply spikes to 100% at the end.
        const exponent = 1 + 9 * (1 - lossFraction);

        // Calculate the resignation probability for this specific turn
        const probability = Math.pow(timeRatio, exponent);

        return Math.random() < probability;
    }

    shouldOfferDraw(evaluation, level, myElo, oppElo, myTime, oppTime, moveNumber, wdl) {
        // Don't offer too early
        if (moveNumber < 20) return false;

        // Don't offer if already offered recently (simple check to avoid spam, though state is tracked elsewhere)
        if (this.drawOfferedBy) return false;

        // WDL Check: If it's more likely that the position won't go our way (Loss + Draw > Win)
        // OR if Draw is extremely likely (>50% / 500 per mille)
        if (wdl && (wdl.l + wdl.d > wdl.w || wdl.d > 500)) {
            // High chance to offer draw since the engine itself sees a draw/loss as likely
            if (Math.random() < 0.15) return true;
        }

        // Favorable but unlikely to convert:
        // Position is equal or in our favor (evaluation >= -50), but WDL win probability is low
        // AND we are handicapped by low time, low skill level, or a much stronger opponent.
        if (evaluation >= -50 && wdl && wdl.w < wdl.d + wdl.l) {
            const lowTime = this.timeControlMs > 0 && myTime < 30000;
            const outmatched = oppElo > myElo + 100;
            const lowLevel = level < 10;
            
            if (lowTime || outmatched || lowLevel) {
                // 20% chance to offer a draw when we recognize we probably can't convert the advantage
                if (Math.random() < 0.20) return true;
            }
        }

        // 1. Equal Position (0.00 +/- 50cp)
        // Only offer with low probability to simulate human hesitance
        if (evaluation >= -50 && evaluation <= 50) {
            return Math.random() < 0.10; // 10% chance per move in drawn positions
        }

        // 2. Strategic Save (Opponent is much stronger but I'm holding)
        // If opponent is +200 ELO better, and position is equal or slightly worse but holdable
        if (oppElo > myElo + 200 && evaluation >= -100 && evaluation <= 50) {
            return Math.random() < 0.05; // 5% chance
        }

        // 3. Time Trouble
        // Opponent is low on time (< 30s) but I have time (> 60s) AND position is not winning for me
        // Actually etiquette says: "If your opponent has much more time but you're slightly ahead... pos is drawish"
        // Or if I am in time trouble?
        // Let's implement: I am okay on time, Opponent is low, position is equal. Press them? No, that's mean.
        // User said: "Time Trouble: If your opponent has much more time but you're slightly ahead... and position is drawish"
        // Meaning: I have less time, Opponent has more. I want to bail out.
        if (this.timeControlMs > 0 && myTime < 30000 && oppTime > 60000 && evaluation >= -50 && evaluation <= 100) {
            return Math.random() < 0.20; // 20% chance to beg for draw
        }

        // 4. Opponent Strength / Respect
        // If I am worse (-200 to -100) but opponent is super strong, I might offer? No, usually you offer when equal.
        // User: "Opponent's Strength: To show respect... or if you know you're outmatched."

        return false;
    }




    /**
     * Get all legal moves for the current player.
     * Returns array of { from: 'e2', to: 'e4' } style moves.
     * This uses the actual game state for correct move validation.
     */
    getLegalMoves(colorOverride = null) {
        const moves = [];
        const targetColor = colorOverride || this.getCurrentColor();
        const isWhite = targetColor === 'white';
        const width = this.board.width || 8;
        const height = this.board.height || 8;

        // Find all pieces of current player
        for (let startY = 0; startY < height; startY++) {
            for (let startX = 0; startX < width; startX++) {
                const piece = this.board.getPiece(startX, startY);
                if (!piece || piece === 'invalid' || piece.color !== targetColor || piece.frozen) continue;

                // Try all possible destinations
                for (let endY = 0; endY < height; endY++) {
                    for (let endX = 0; endX < width; endX++) {
                        if (startX === endX && startY === endY) continue; // Can't move to same square
                        const destPiece = this.board.getPiece(endX, endY);
                        if (destPiece === 'invalid') continue;
                        if (!piece.isValidMove(this.board, startX, startY, endX, endY)) continue;

                        // Test if move leaves king in check by simulating
                        let leavesInCheck = false;

                        try {
                            // Temporarily make the move
                            this.board.grid[endX][endY] = piece;
                            this.board.grid[startX][startY] = null;

                            // Check if king is still in check
                            if (this.variantStrategies.every(s => !s.isKingSafetyEnforced || s.isKingSafetyEnforced())) {
                                leavesInCheck = this.isKingInCheck(targetColor);
                            }
                            if (leavesInCheck && this.variantStrategies.some(s => s.overridesKingSafety && s.overridesKingSafety(startX, startY, endX, endY, piece, destPiece))) {
                                leavesInCheck = false;
                            }
                        } finally {
                            // ALWAYS restore the board state
                            this.board.grid[startX][startY] = piece;
                            this.board.grid[endX][endY] = destPiece;
                        }

                        if (!leavesInCheck && this.variantStrategies.every(s => !s.filterLegalMove || s.filterLegalMove(startX, startY, endX, endY, piece, destPiece))) {
                            const from = String.fromCharCode(97 + startX) + (height - startY);
                            const to = String.fromCharCode(97 + endX) + (height - endY);
                            moves.push({ from, to, move: from + to, startX, startY, endX, endY });
                        }
                    }
                }
            }
        }

        // Add castling moves (not covered by isValidMove which only allows 1-square king moves)
        if ((targetColor === 'white' || targetColor === 'black') && width === 8 && height === 8) {
            const kingRank = isWhite ? 7 : 0;
            const kingFile = this.getKingFile(targetColor, kingRank);
            const fromActual = String.fromCharCode(97 + kingFile) + (8 - kingRank);
            // Kingside
            if (this.canCastle(targetColor, true)) {
                const toActual = String.fromCharCode(97 + 6) + (8 - kingRank);
                moves.push({ from: fromActual, to: toActual, move: fromActual + toActual, startX: kingFile, startY: kingRank, endX: 6, endY: kingRank });
            }
            // Queenside
            if (this.canCastle(targetColor, false)) {
                const toActual = String.fromCharCode(97 + 2) + (8 - kingRank);
                moves.push({ from: fromActual, to: toActual, move: fromActual + toActual, startX: kingFile, startY: kingRank, endX: 2, endY: kingRank });
            }
        }

        return moves;
    }

    isKingInCheck(colorOrIsWhite) {
        const targetColor = typeof colorOrIsWhite === 'boolean' ? (colorOrIsWhite ? 'white' : 'black') : colorOrIsWhite;

        // Variants: some variants redefine check completely (e.g. adjacent kings in Atomic are not in check)
        for (const strategy of this.variantStrategies) {
            if (strategy.isKingInCheck) {
                const variantCheck = strategy.isKingInCheck(targetColor);
                if (variantCheck !== null) return variantCheck;
            }
        }

        // Find all active kings' positions
        const kings = [];
        const width = this.board.width || 8;
        const height = this.board.height || 8;
        
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const piece = this.board.getPiece(x, y);
                // In SecretChess, checkmated kings are marked as frozen
                if (piece && piece.type === 'king' && piece.color === targetColor && !piece.frozen) {
                    kings.push({x, y});
                }
            }
        }

        if (kings.length === 0) {
            // No active kings (maybe captured in KungFu/Atomic, or all frozen)
            return false;
        }

        // Check if any opponent piece can attack ANY of the active kings
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const piece = this.board.getPiece(x, y);
                if (piece && piece !== 'invalid' && piece.color !== targetColor) {
                    for (const king of kings) {
                        if (piece.isValidMove(this.board, x, y, king.x, king.y)) {
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    // Get all legal moves for a player (simplified - doesn't check for moving into check)
    hasLegalMoves(colorOrIsWhite) {
        const targetColor = typeof colorOrIsWhite === 'boolean' ? (colorOrIsWhite ? 'white' : 'black') : colorOrIsWhite;
        const width = this.board.width || 8;
        const height = this.board.height || 8;
        
        for (let startY = 0; startY < height; startY++) {
            for (let startX = 0; startX < width; startX++) {
                const piece = this.board.getPiece(startX, startY);
                if (!piece || piece === 'invalid' || piece.color !== targetColor || piece.frozen) continue;

                // Try all possible destination squares
                for (let endY = 0; endY < height; endY++) {
                    for (let endX = 0; endX < width; endX++) {
                        if (startX === endX && startY === endY) continue;

                        // Check if this move is valid
                        if (piece.isValidMove(this.board, startX, startY, endX, endY)) {
                            // Simulate the move to see if it leaves the king in check
                            const capturedPiece = this.board.getPiece(endX, endY);
                            this.board.grid[endX][endY] = piece;
                            this.board.grid[startX][startY] = null;

                            let isLegal = true;
                            if (this.variantStrategies.every(s => !s.isKingSafetyEnforced || s.isKingSafetyEnforced())) {
                                isLegal = !this.isKingInCheck(targetColor);
                            }
                            
                            // 5. Some variants allow moving into check under certain conditions
                            // e.g. Atomic: Moving into check is fine if it blows up the opponent's king.
                            if (!isLegal && this.variantStrategies.some(s => s.overridesKingSafety && s.overridesKingSafety(startX, startY, endX, endY, piece, capturedPiece))) {
                                isLegal = true;
                            }

                            // Undo the move
                            this.board.grid[startX][startY] = piece;
                            this.board.grid[endX][endY] = capturedPiece;

                            if (isLegal && this.variantStrategies.every(s => !s.filterLegalMove || s.filterLegalMove(startX, startY, endX, endY, piece, capturedPiece))) {
                                return true; // Found a legal move
                            }
                        }
                    }
                }
            }
        }

        // In Crazyhouse, a player may also have a legal drop from reserve (e.g. blocking check)
        if (this.variantStrategies.some(s => s.supportsDrops && s.supportsDrops())) {
            const reserve = this.reserves[targetColor];
            if (reserve && reserve.length > 0) {
                const uniqueTypes = [...new Set(reserve)];
                for (const pieceType of uniqueTypes) {
                    const testPiece = new Piece(targetColor, pieceType);
                    for (let y = 0; y < height; y++) {
                        if (pieceType === 'pawn' && (y === 0 || y === height - 1)) continue;
                        for (let x = 0; x < width; x++) {
                            if (this.board.getPiece(x, y) !== null) continue;
                            this.board.grid[x][y] = testPiece;
                            let inCheck = false;
                            if (this.variantStrategies.every(s => !s.isKingSafetyEnforced || s.isKingSafetyEnforced())) {
                                inCheck = this.isKingInCheck(targetColor);
                            }
                            this.board.grid[x][y] = null;
                            if (!inCheck) return true;
                        }
                    }
                }
            }
        }

        return false; // No legal moves found
    }

    // Check if the current position is checkmate for the given color
    isCheckmate(isWhite) {
        return this.isKingInCheck(isWhite) && !this.hasLegalMoves(isWhite);
    }

    // Check if the current position is stalemate for the given color
    isStalemate(isWhite) {
        return !this.isKingInCheck(isWhite) && !this.hasLegalMoves(isWhite);
    }

    // Get all legal moves for a specific piece at (x, y)
    getLegalMovesForPiece(x, y) {
        const piece = this.board.getPiece(x, y);
        if (!piece || piece === 'invalid' || piece.frozen) return [];

        const moves = [];
        const width = this.board.width || 8;
        const height = this.board.height || 8;
        
        for (let endY = 0; endY < height; endY++) {
            for (let endX = 0; endX < width; endX++) {
                if (x === endX && y === endY) continue;

                if (piece.isValidMove(this.board, x, y, endX, endY)) {
                    // Simulate move to check for king safety
                    const capturedPiece = this.board.getPiece(endX, endY);
                    this.board.grid[endX][endY] = piece;
                    this.board.grid[x][y] = null;

                    let isLegal = true;

                    // Standard check: would move leave king in check?
                    if (this.variantStrategies.every(s => !s.isKingSafetyEnforced || s.isKingSafetyEnforced())) {
                        isLegal = !this.isKingInCheck(piece.color);
                    }

                    // 5. Check if variant overrides king safety
                    if (!isLegal && this.variantStrategies.some(s => s.overridesKingSafety && s.overridesKingSafety(x, y, endX, endY, piece, capturedPiece))) {
                        isLegal = true;
                    }

                    // Undo move simulation
                    this.board.grid[x][y] = piece;
                    this.board.grid[endX][endY] = capturedPiece;

                    // Variants: Additional filters
                    if (isLegal && this.variantStrategies.every(s => !s.filterLegalMove || s.filterLegalMove(x, y, endX, endY, piece, capturedPiece))) {
                        moves.push({ x: endX, y: endY });
                    }
                }
            }
        }

        // Add castling moves for king
        if (piece.type === 'king' && (piece.color === 'white' || piece.color === 'black') && width === 8 && height === 8) {
            const rank = piece.isWhite ? 7 : 0;
            // Only check castling if king is on its starting rank
            if (y === rank) {
                // Kingside castling (target: g-file = x:6)
                if (this.canCastle(piece.color, true)) {
                    moves.push({ x: 6, y: rank });
                    for (const strategy of this.variantStrategies) {
                        if (strategy.getAdditionalCastlingMoves) {
                            moves.push(...strategy.getAdditionalCastlingMoves(piece.color, true, rank));
                        }
                    }
                }
                // Queenside castling (target: c-file = x:2)
                if (this.canCastle(piece.color, false)) {
                    moves.push({ x: 2, y: rank });
                    for (const strategy of this.variantStrategies) {
                        if (strategy.getAdditionalCastlingMoves) {
                            moves.push(...strategy.getAdditionalCastlingMoves(piece.color, false, rank));
                        }
                    }
                }
            }
        }

        // Add en passant moves for pawn
        if (piece.type === 'pawn') {
            const direction = piece.isWhite ? -1 : 1;
            const enPassantRank = piece.isWhite ? 3 : 4;

            // Only check en passant if pawn is on correct rank
            if (y === enPassantRank && this.lastMove && this.lastMove.piece === 'pawn') {
                const lastMoveDistance = Math.abs(this.lastMove.endY - this.lastMove.startY);

                // Check if opponent pawn just moved 2 squares and is adjacent
                if (lastMoveDistance === 2 && this.lastMove.endY === y) {
                    // Check left and right for en passant target
                    for (const dx of [-1, 1]) {
                        const targetX = x + dx;
                        if (targetX >= 0 && targetX < 8 && this.lastMove.endX === targetX) {
                            const enPassantY = y + direction;

                            // Simulate en passant to verify it doesn't leave king in check
                            const capturedPawn = this.board.getPiece(targetX, y);
                            this.board.grid[targetX][enPassantY] = piece;
                            this.board.grid[x][y] = null;
                            this.board.grid[targetX][y] = null;

                            let isLegal = true;
                            if (this.variantStrategies.every(s => !s.isKingSafetyEnforced || s.isKingSafetyEnforced())) {
                                isLegal = !this.isKingInCheck(piece.color);
                            }

                            // 5. Restore board state
                            this.board.setPiece(x, y, piece);
                            this.board.setPiece(targetX, enPassantY, null); // En passant destination is empty originally
                            this.board.setPiece(targetX, y, capturedPawn);

                            // 6. Additional variant filters
                            if (isLegal && this.variantStrategies.every(s => !s.filterLegalMove || s.filterLegalMove(x, y, targetX, enPassantY, piece, capturedPawn))) {
                                moves.push({ x: targetX, y: enPassantY });
                            }
                        }
                    }
                }
            }
        }

        return moves;
    }

    getDuration() {
        return Date.now() - this.startTime;
    }

    getValidMoves(startX, startY) {
        return this.getLegalMovesForPiece(startX, startY);
    }

    getState(playerName = null) {
        const usesClocks = this.usesClocks();
        const activeColor = this.getCurrentColor();
        const timeSpent = (!this.isGameOver && !this.secretSetupPhase && usesClocks) ? (Date.now() - this.lastMoveTime) : 0;

        const currentTimes = {};
        for (const p of this.players) {
            const base = typeof this.timeRemaining[p.color] === 'number' ? this.timeRemaining[p.color] : this.timeControlMs;
            currentTimes[p.color] = Math.max(0, p.color === activeColor ? base - timeSpent : base);
        }

        const currentWhiteTime = currentTimes['white'] !== undefined ? currentTimes['white'] : (currentTimes[this.players[0]?.color] ?? 0);
        const currentBlackTime = currentTimes['black'] !== undefined ? currentTimes['black'] : (currentTimes[this.players[1]?.color] ?? 0);

        let payload = {
            gameId: this.gameId,
            player1: this.player1,
            player2: this.player2,
            players: this.players,
            playerTypes: { ...this.playerTypes },
            eliminatedColors: Array.from(this.eliminatedColors || []),
            board: this.board.toJSON(),
            isWhiteTurn: this.isWhiteTurn,
            currentColor: activeColor,
            currentPlayer: this.getCurrentPlayer(),
            isGameOver: this.isGameOver,
            winner: this.winner,
            termination: this.termination,
            duration: this.getDuration(),
            moveHistory: this.moveHistory,
            timeRemaining: currentTimes,
            whiteTimeRemaining: Math.max(0, currentWhiteTime),
            blackTimeRemaining: Math.max(0, currentBlackTime),
            usesClocks,
            timeControl: this.timeControlMs / 60000,
            increment: this.incrementMs / 1000,
            drawOfferedBy: this.drawOfferedBy,
            whitePlayerType: this.whitePlayerType,
            blackPlayerType: this.blackPlayerType,
            capturedByWhite: this.capturedByWhite || [],
            capturedByBlack: this.capturedByBlack || [],
            capturedPieces: this.capturedPieces,
            variant: this.variant,
            startPosId: this.startPosId,
            cooldowns: Object.fromEntries(this.cooldowns),
            cooldownMs: this.cooldownMs,
            // Crazyhouse reserves
            whiteReserve: this.whiteReserve || [],
            blackReserve: this.blackReserve || [],
            reserves: this.reserves,
            player1Elo: this.player1Elo,
            player2Elo: this.player2Elo,
            playerElos: this.playerElos,
            evaluation: this.evaluation || 0
        };

        let playerColor = null;
        if (playerName) {
            const playerObj = this.players.find(p => p.name && p.name.toLowerCase() === String(playerName).toLowerCase());
            // Never grant private vision for a CPU player's slot to an HTTP requester
            if (playerObj && this.playerTypes[playerObj.color] !== 'computer') {
                playerColor = playerObj.color;
            }
        }

        for (const strategy of this.variantStrategies) {
            if (strategy.modifyGameStatePayload) {
                payload = strategy.modifyGameStatePayload(payload, playerColor);
            }
        }

        return payload;
    }

    offerDraw(color) {
        if (this.isGameOver) {
            return { success: false, error: 'Game is already over' };
        }
        this.drawOfferedBy = color;
        console.log(`${color} offered a draw`);
        return { success: true };
    }

    acceptDraw() {
        if (!this.drawOfferedBy) {
            return { success: false, error: 'No draw offer to accept' };
        }
        this.isGameOver = true;
        this.winner = null; // null represents a draw
        this.termination = 'draw_agreement';
        console.log('Draw accepted');
        if (this.onGameOver) {
            this.onGameOver({ winner: null, reason: 'draw_agreement' });
        }
        this.cleanup();
        return { success: true };
    }

    declineDraw() {
        if (!this.drawOfferedBy) {
            return { success: false, error: 'No draw offer to decline' };
        }
        this.drawOfferedBy = null;
        console.log('Draw declined');
        return { success: true };
    }

    resign(color) {
        if (this.isGameOver) {
            return { success: false, error: 'Game is already over' };
        }
        if (this.players.length > 2) {
            this.eliminatedColors.add(color);
            const activePlayers = this.players.filter(p => !this.eliminatedColors.has(p.color));
            if (activePlayers.length <= 1) {
                this.isGameOver = true;
                this.winner = activePlayers[0] ? activePlayers[0].name : null;
                this.termination = 'resignation';
                console.log(`${color} resigned. Winner: ${this.winner}`);
                if (this.onGameOver) {
                    this.onGameOver({ winner: this.winner, reason: 'resignation' });
                }
                this.cleanup();
                return { success: true };
            }
            console.log(`${color} resigned and is eliminated (${activePlayers.length} players remain)`);
            if (this.getCurrentColor() === color) {
                this.nextTurn();
                this.lastMoveTime = Date.now();
                this.scheduleComputerMove();
            }
            return { success: true, eliminated: color };
        }
        const otherPlayer = this.players.find(p => p.color !== color);
        this.isGameOver = true;
        this.winner = otherPlayer ? otherPlayer.name : (color === 'white' ? this.player2 : this.player1);
        this.termination = 'resignation';
        console.log(`${color} resigned. Winner: ${this.winner}`);
        if (this.onGameOver) {
            this.onGameOver({ winner: this.winner, reason: 'resignation' });
        }
        this.cleanup();
        return { success: true };
    }

    cleanup() {
        this._cleanedUp = true;
        for (const color of Object.keys(this.computerPlayers)) {
            if (color.endsWith('IsShared')) continue;
            const comp = this.computerPlayers[color];
            if (!comp) continue;
            if (this.computerPlayers[`${color}IsShared`]) {
                // Persistent engine — reset per-game state while keeping the worker alive
                console.log(`[GAME] Stopping ${color} engine search (shared — worker stays alive)`);
                if (typeof comp.resetForNewGame === 'function') {
                    comp.resetForNewGame();
                } else {
                    if (comp.isPondering || comp.pendingCallback) {
                        comp.sendCommand('stop');
                    }
                    comp.clearPonderState && comp.clearPonderState();
                }
            } else {
                console.log(`[GAME] Terminating ${color} Computer`);
                comp.quit();
            }
        }
    }
}

module.exports = { ChessGame, Board, Piece };
