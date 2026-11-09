const BaseVariant = require('./BaseVariant');
const Piece = require('../core/Piece');

class SecretChess extends BaseVariant {
    constructor(game) {
        super(game);
        this.secretPieces = {}; // { playerColor: [{ x, y, type }] }
        this.setupComplete = {};
        this._pendingReveal = false;
    }

    setupBoard() {
        this.game.players.forEach(p => {
            this.secretPieces[p.color] = [];
            this.setupComplete[p.color] = false;
        });
        this.game.secretSetupPhase = true;
    }

    autoSetupForComputer(color) {
        if (this.setupComplete[color]) return;
        const secretOptions = this.game.secretOptions || { queens: 2, kings: 1, elizabeths: 0 };
        const pawns = [];
        for (let x = 0; x < this.game.board.width; x++) {
            for (let y = 0; y < this.game.board.height; y++) {
                const piece = this.game.board.getPiece(x, y);
                if (piece && piece !== 'invalid' && piece.color === color && piece.type === 'pawn') {
                    pawns.push({ x, y });
                }
            }
        }
        pawns.sort(() => Math.random() - 0.5);

        const typesToAssign = [];
        for (let i = 0; i < (secretOptions.queens || 0); i++) typesToAssign.push('queen');
        for (let i = 0; i < (secretOptions.kings || 0); i++) typesToAssign.push('king');
        for (let i = 0; i < (secretOptions.elizabeths || 0); i++) typesToAssign.push('queen_elizabeth');

        const secrets = [];
        for (let i = 0; i < Math.min(pawns.length, typesToAssign.length); i++) {
            secrets.push({ x: pawns[i].x, y: pawns[i].y, type: typesToAssign[i] });
        }
        this.handleAction({ type: 'secret_setup', secrets }, color);
    }

    startGameHook() {
        this.game.players.forEach(p => {
            if (this.game.playerTypes && this.game.playerTypes[p.color] === 'computer') {
                this.autoSetupForComputer(p.color);
            }
        });
        if (this.game.secretSetupPhase) {
            return true; // Wait for human player(s) to finish secret setup before scheduling moves
        }
        return false;
    }

    isValidMove(startX, startY, endX, endY, isWhiteTurn) {
        if (this.game.secretSetupPhase) return false;
        return true;
    }

    validateMove(fromFile, fromRank, toFile, toRank, color) {
        if (this.game.secretSetupPhase) return 'Setup phase in progress';

        this._pendingReveal = false;
        const piece = this.game.board.getPiece(fromFile, fromRank);
        if (piece && piece !== 'invalid' && piece.isSecret && !piece.secretRevealed) {
            const tempPawn = new Piece(color, 'pawn');
            const couldPawnMove = tempPawn.isValidMove(this.game.board, fromFile, fromRank, toFile, toRank);
            if (!couldPawnMove) {
                this._pendingReveal = true;
            }
        }
        return null;
    }

    onMoveSuccess(fromFile, fromRank, toFile, toRank, color) {
        if (this._pendingReveal) {
            const movedPiece = this.game.board.getPiece(toFile, toRank);
            if (movedPiece && movedPiece !== 'invalid' && movedPiece.isSecret) {
                movedPiece.secretRevealed = true;
            }
            this._pendingReveal = false;
        }
    }

    modifyGameStatePayload(payload, playerColor) {
        payload.secretSetupPhase = this.game.secretSetupPhase;
        payload.secretOptions = this.game.secretOptions || { queens: 2, kings: 1, elizabeths: 0 };
        payload.setupComplete = playerColor ? !!this.setupComplete[playerColor] : false;

        const newBoard = JSON.parse(JSON.stringify(payload.board));
        const width = this.game.board.width;
        const height = this.game.board.height;

        for (let x = 0; x < width; x++) {
            for (let y = 0; y < height; y++) {
                const realPiece = this.game.board.getPiece(x, y);
                const cell = newBoard[x] && newBoard[x][y];
                if (!realPiece || realPiece === 'invalid' || !cell || cell === 'invalid') continue;

                if (realPiece.isSecret && !realPiece.secretRevealed && realPiece.color !== playerColor) {
                    cell.type = 'pawn';
                    cell.symbol = realPiece.isWhite ? 'P' : 'p';
                    cell.unicode = realPiece.isWhite ? '♙' : '♟';
                    delete cell.isSecret;
                    delete cell.secretRevealed;
                }
            }
        }

        payload.board = newBoard;
        return payload;
    }

    handleAction(action, playerColor) {
        if (!action || action.type !== 'secret_setup' || !this.game.secretSetupPhase) {
            return false;
        }
        if (!playerColor || this.setupComplete[playerColor]) {
            return false;
        }
        const secretsList = Array.isArray(action.secrets) ? action.secrets : [];
        const secretOptions = this.game.secretOptions || { queens: 2, kings: 1, elizabeths: 0 };

        // Count requested pieces & reject duplicates
        let qCount = 0, kCount = 0, qeCount = 0;
        const seenCoords = new Set();
        for (const secret of secretsList) {
            if (!secret || typeof secret.x !== 'number' || typeof secret.y !== 'number') continue;
            const coordKey = `${secret.x},${secret.y}`;
            if (seenCoords.has(coordKey)) return false;
            seenCoords.add(coordKey);
            if (secret.type === 'queen') qCount++;
            else if (secret.type === 'king') kCount++;
            else if (secret.type === 'queen_elizabeth') qeCount++;
            else return false;
        }

        if (qCount > (secretOptions.queens || 0) || kCount > (secretOptions.kings || 0) || qeCount > (secretOptions.elizabeths || 0)) {
            return false; // Exceeded limits
        }

        const board = this.game.board;
        for (const secret of secretsList) {
            if (!secret || typeof secret.x !== 'number' || typeof secret.y !== 'number') continue;
            const piece = board.getPiece(secret.x, secret.y);
            if (piece && piece !== 'invalid' && piece.color === playerColor && piece.type === 'pawn') {
                this.secretPieces[playerColor].push({ x: secret.x, y: secret.y, type: secret.type });
                piece.type = secret.type;
                piece.isSecret = true;
                piece.secretRevealed = false;
            }
        }
        this.setupComplete[playerColor] = true;

        // Check if all players are done
        const allDone = this.game.players.every(p => this.setupComplete[p.color]);
        if (allDone) {
            this.game.secretSetupPhase = false;
            this.game.lastMoveTime = Date.now();

            // If combined with KungFu, start KungFu loops now if not already started
            const kungfuStrategy = this.game.variantStrategies.find(s => s.hasCooldowns && s.hasCooldowns());
            if (kungfuStrategy && kungfuStrategy.startGameHook) {
                kungfuStrategy.startGameHook();
            } else {
                const currentColor = this.game.getCurrentColor();
                if (this.game.playerTypes && this.game.playerTypes[currentColor] === 'computer') {
                    this.game._waitForComputersReady(() => {
                        if (!this.game.isGameOver && !this.game._cleanedUp) {
                            this.game.scheduleComputerMove();
                        }
                    });
                }
            }
        }
        return true;
    }

    onCheckmate(color) {
        const width = this.game.board.width;
        const height = this.game.board.height;
        // Find all active kings
        const kings = [];
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const piece = this.game.board.getPiece(x, y);
                if (piece && piece !== 'invalid' && piece.type === 'king' && piece.color === color && !piece.frozen) {
                    kings.push({ x, y, piece });
                }
            }
        }

        let frozeAny = false;
        let activeKingsCount = kings.length;

        for (const king of kings) {
            // Is this specific king attacked?
            let attacked = false;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const enemyPiece = this.game.board.getPiece(x, y);
                    if (enemyPiece && enemyPiece !== 'invalid' && enemyPiece.color !== color) {
                        if (enemyPiece.isValidMove(this.game.board, x, y, king.x, king.y)) {
                            attacked = true;
                            break;
                        }
                    }
                }
                if (attacked) break;
            }

            if (attacked) {
                king.piece.frozen = true;
                king.piece.secretRevealed = true;
                frozeAny = true;
                activeKingsCount--;
            }
        }

        if (frozeAny && activeKingsCount > 0) {
            return true;
        }
        
        return false;
    }
}

module.exports = SecretChess;
