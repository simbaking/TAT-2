const BaseVariant = require('./BaseVariant');

class KungFu extends BaseVariant {
    setupBoard() {
        // Board layout is initialized by the active layout strategy (Standard, Chess960, 4Player, etc.)
    }

    validateMove(fromFile, fromRank, toFile, toRank, color) {
        const key = `${fromFile},${fromRank}`;
        const cooldown = this.game.cooldowns.get(key);
        if (cooldown && Date.now() < cooldown) {
            return 'Piece is on cooldown';
        }
        return null;
    }

    checkTurn(color) {
        return null; // KungFu doesn't use turns
    }

    handleKingCapture(fromFile, fromRank, toFile, toRank, targetPiece, color) {
        if (targetPiece && targetPiece.type === 'king') {
            this.game.board.movePiece(fromFile, fromRank, toFile, toRank);
            this.game.isGameOver = true;
            
            const playerObj = this.game.players.find(p => p.color === color);
            this.game.winner = playerObj ? playerObj.name : color;
            
            this.game.termination = 'king_capture';
            if (this.game.onGameOver) {
                this.game.onGameOver({ winner: this.game.winner, reason: 'king_capture' });
            }
            this.game.cleanup();
            return true;
        }
        return false;
    }

    onMoveSuccess(fromFile, fromRank, toFile, toRank, color) {
        const destKey = `${toFile},${toRank}`;
        this.game.cooldowns.set(destKey, Date.now() + this.game.cooldownMs);
    }

    shouldToggleTurn() {
        return false;
    }

    shouldCheckGameEnd() {
        return false;
    }

    startGameHook() {
        for (const p of this.game.players) {
            const isComp = (this.game.playerTypes && this.game.playerTypes[p.color] === 'computer') ||
                (p.color === 'white' && this.game.whitePlayerType === 'computer') ||
                (p.color === 'black' && this.game.blackPlayerType === 'computer');
            if (isComp && this.game.computerPlayers[p.color]) {
                this.game.startKungFuComputerLoop(p.color);
            }
        }
        return true;
    }

    hasCooldowns() {
        return true;
    }

    usesClocks() {
        return false;
    }
}

module.exports = KungFu;
