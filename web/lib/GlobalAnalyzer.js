/**
 * GlobalAnalyzer - Computes board evaluation for the eval bar display.
 *
 * The previous implementation used a dedicated Stockfish worker_thread, but
 * this crashed repeatedly because multiple Stockfish.js instances share global
 * state (global.Module, global.onmessage) and conflict with the ComputerPlayer
 * workers already running on the server. The result was game.evaluation always
 * staying at 0.
 *
 * This implementation computes a fast, synchronous material + positional
 * evaluation directly from the board state. It updates every 200ms without
 * any inter-process communication, and produces values in centipawns that
 * the client eval bar can correctly display.
 */

// Piece values in centipawns (matches SimpleEngine)
const PIECE_VALUES = {
    pawn:   100,
    knight: 320,
    bishop: 330,
    rook:   500,
    queen:  900,
    king:   0   // King value excluded from material count
};

// Piece-square tables (positive = good for white, relative to centre control)
// Values are in centipawns. Tables are indexed [y][x] with y=0 being rank 8 (black's side).
const PST = {
    pawn: [
        [ 0,  0,  0,  0,  0,  0,  0,  0],
        [50, 50, 50, 50, 50, 50, 50, 50],
        [10, 10, 20, 30, 30, 20, 10, 10],
        [ 5,  5, 10, 25, 25, 10,  5,  5],
        [ 0,  0,  0, 20, 20,  0,  0,  0],
        [ 5, -5,-10,  0,  0,-10, -5,  5],
        [ 5, 10, 10,-20,-20, 10, 10,  5],
        [ 0,  0,  0,  0,  0,  0,  0,  0]
    ],
    knight: [
        [-50,-40,-30,-30,-30,-30,-40,-50],
        [-40,-20,  0,  0,  0,  0,-20,-40],
        [-30,  0, 10, 15, 15, 10,  0,-30],
        [-30,  5, 15, 20, 20, 15,  5,-30],
        [-30,  0, 15, 20, 20, 15,  0,-30],
        [-30,  5, 10, 15, 15, 10,  5,-30],
        [-40,-20,  0,  5,  5,  0,-20,-40],
        [-50,-40,-30,-30,-30,-30,-40,-50]
    ],
    bishop: [
        [-20,-10,-10,-10,-10,-10,-10,-20],
        [-10,  0,  0,  0,  0,  0,  0,-10],
        [-10,  0,  5, 10, 10,  5,  0,-10],
        [-10,  5,  5, 10, 10,  5,  5,-10],
        [-10,  0, 10, 10, 10, 10,  0,-10],
        [-10, 10, 10, 10, 10, 10, 10,-10],
        [-10,  5,  0,  0,  0,  0,  5,-10],
        [-20,-10,-10,-10,-10,-10,-10,-20]
    ],
    rook: [
        [ 0,  0,  0,  0,  0,  0,  0,  0],
        [ 5, 10, 10, 10, 10, 10, 10,  5],
        [-5,  0,  0,  0,  0,  0,  0, -5],
        [-5,  0,  0,  0,  0,  0,  0, -5],
        [-5,  0,  0,  0,  0,  0,  0, -5],
        [-5,  0,  0,  0,  0,  0,  0, -5],
        [-5,  0,  0,  0,  0,  0,  0, -5],
        [ 0,  0,  0,  5,  5,  0,  0,  0]
    ],
    queen: [
        [-20,-10,-10, -5, -5,-10,-10,-20],
        [-10,  0,  0,  0,  0,  0,  0,-10],
        [-10,  0,  5,  5,  5,  5,  0,-10],
        [ -5,  0,  5,  5,  5,  5,  0, -5],
        [  0,  0,  5,  5,  5,  5,  0, -5],
        [-10,  5,  5,  5,  5,  5,  0,-10],
        [-10,  0,  5,  0,  0,  0,  0,-10],
        [-20,-10,-10, -5, -5,-10,-10,-20]
    ],
    king: [
        [-30,-40,-40,-50,-50,-40,-40,-30],
        [-30,-40,-40,-50,-50,-40,-40,-30],
        [-30,-40,-40,-50,-50,-40,-40,-30],
        [-30,-40,-40,-50,-50,-40,-40,-30],
        [-20,-30,-30,-40,-40,-30,-30,-20],
        [-10,-20,-20,-20,-20,-20,-20,-10],
        [ 20, 20,  0,  0,  0,  0, 20, 20],
        [ 20, 30, 10,  0,  0, 10, 30, 20]
    ]
};

/**
 * Evaluate the board and return centipawns (positive = white advantage).
 * y=0 is black's back rank (rank 8), y=7 is white's back rank (rank 1).
 */
function evaluateBoard(board, variant) {
    if (!board || !board.grid) return 0;
    let score = 0;
    let whiteKing = null;
    let blackKing = null;
    const width = board.width || 8;
    const height = board.height || 8;
    const vStr = String(variant || 'standard');

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const piece = board.grid[x] && board.grid[x][y];
            if (!piece || piece === 'invalid') continue;

            // Do not leak hidden Secret Chess roles through the evaluation bar
            const effectiveType = (piece.isSecret && !piece.secretRevealed) ? 'pawn' : piece.type;

            if (effectiveType === 'king') {
                if (piece.isWhite) whiteKing = { x, y };
                else if (piece.color === 'black') blackKing = { x, y };
            }

            const material = PIECE_VALUES[effectiveType] || 0;
            const pst = (width === 8 && height === 8) ? PST[effectiveType] : null;
            let positional = 0;
            
            if (vStr.includes('kingofthehill') && effectiveType === 'king') {
                // Skip standard defensive PST for king in KOTH
                positional = 0;
            } else if (pst) {
                const tableY = piece.isWhite ? y : (7 - y);
                positional = pst[tableY][x] || 0;
            }

            const pieceScore = material + positional;
            if (piece.color === 'white') score += pieceScore;
            else if (piece.color === 'black') score -= pieceScore;
        }
    }

    // Variant adjustments (2-player 8x8)
    if (width === 8 && height === 8) {
        if (vStr.includes('atomic')) {
            if (!whiteKing) return -30000;
            if (!blackKing) return  30000;
        }
        if (vStr.includes('kingofthehill')) {
            if (whiteKing && (whiteKing.x === 3 || whiteKing.x === 4) && (whiteKing.y === 3 || whiteKing.y === 4)) return  30000;
            if (blackKing && (blackKing.x === 3 || blackKing.x === 4) && (blackKing.y === 3 || blackKing.y === 4)) return -30000;
            
            const getCenterDist = (king) => {
                if (!king) return 10;
                const dx = Math.min(Math.abs(king.x - 3), Math.abs(king.x - 4));
                const dy = Math.min(Math.abs(king.y - 3), Math.abs(king.y - 4));
                return Math.max(dx, dy);
            };
            const wDist = getCenterDist(whiteKing);
            const bDist = getCenterDist(blackKing);
            
            const kothScoreMap = {0: 30000, 1: 500, 2: 200, 3: 50, 4: 0};
            score += (kothScoreMap[wDist] || 0);
            score -= (kothScoreMap[bDist] || 0);
        }
    }

    return score;
}

class GlobalAnalyzer {
    constructor() {
        this.activeGames = null;
        this._interval = null;
        this.pendingEvals = new Set();
        console.log('[GLOBAL_ANALYZER] Initialized');
    }

    setGamesMap(gamesMap) {
        this.activeGames = gamesMap;
        this.startLoop();
    }

    startLoop() {
        if (this._interval) clearInterval(this._interval);

        // Run loop every 500ms
        this._interval = setInterval(() => {
            if (!this.activeGames) return;
            for (const [gameId, game] of this.activeGames.entries()) {
                if (game.isGameOver) continue;
                if (this.pendingEvals.has(gameId)) continue; // Throttle per game

                try {
                    const whiteScore = evaluateBoard(game.board, game.variant);
                    game.evaluation = whiteScore;
                } catch (e) {
                    // Silently ignore errors
                }
            }
        }, 500);
        if (this._interval.unref) this._interval.unref();
    }
}

module.exports = new GlobalAnalyzer();
