const BaseVariant = require('./BaseVariant');

class HexChess extends BaseVariant {
    constructor(game) {
        super(game);
        // Stub for now
    }
    setupBoard() {
        const is3Player = String(this.game.variant || '').includes('3player_hex');
        this.game.board.setupHexBoard(is3Player);
    }
}
module.exports = HexChess;
