const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Shared permanent persistent Account & All-Time Leaderboard store for TAT and TAT 2.
 *
 * Uses per-user documents in MongoDB (`accounts` collection, `_id = username.toLowerCase()`)
 * and per-token documents (`account_sessions` collection, `_id = token`) so TAT and TAT 2
 * share one unified account & combined leaderboard system safely without cross-server
 * blob overwrites or account expiration. Falls back to atomic local JSON files when offline.
 */
class AccountStore {
    constructor(options = {}) {
        this.db = options.db || null;
        this.usersFilePath = options.usersFilePath || path.join(__dirname, '..', 'users.json');
        this.sessionsFilePath = options.sessionsFilePath || path.join(__dirname, '..', 'sessions.json');
        this.legacyUsersFiles = options.legacyUsersFiles || [];

        this.accountsCol = null;
        this.sessionsCol = null;

        // Local fallback / cache maps
        this.localAccounts = new Map(); // lowerUsername -> account doc
        this.localSessions = new Map(); // token -> { _id, username, lowerUsername, createdAt, lastSeenAt }

        // Short-lived leaderboard cache to avoid hammering MongoDB under polling while keeping TAT & TAT 2 in sync
        this._leaderboardCache = null;
        this._leaderboardCacheTime = 0;
        this._leaderboardCacheTTL = 1500; // 1.5s
    }

    setDatabase(db) {
        this.db = db || null;
        if (this.db) {
            this.accountsCol = this.db.collection('accounts');
            this.sessionsCol = this.db.collection('account_sessions');
        } else {
            this.accountsCol = null;
            this.sessionsCol = null;
        }
    }

    static hashPassword(password) {
        const salt = crypto.randomBytes(16).toString('hex');
        const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
        return `scrypt$${salt}$${derived}`;
    }

    static verifyPassword(password, storedHash) {
        if (!storedHash || typeof storedHash !== 'string') {
            return { valid: false, needsUpgrade: false };
        }
        if (storedHash.startsWith('scrypt$')) {
            const parts = storedHash.split('$');
            if (parts.length !== 3) return { valid: false, needsUpgrade: false };
            const [, salt, expectedHex] = parts;
            try {
                const actual = crypto.scryptSync(String(password), salt, 64);
                const expected = Buffer.from(expectedHex, 'hex');
                if (actual.length !== expected.length) return { valid: false, needsUpgrade: false };
                return { valid: crypto.timingSafeEqual(actual, expected), needsUpgrade: false };
            } catch (e) {
                return { valid: false, needsUpgrade: false };
            }
        }
        // Legacy SHA-256 compatibility
        const sha = crypto.createHash('sha256').update(String(password)).digest('hex');
        if (sha === storedHash) {
            return { valid: true, needsUpgrade: true };
        }
        return { valid: false, needsUpgrade: false };
    }

    static normalizeLegacyUser(username, raw = {}) {
        const cleanName = String(username || raw.username || '').trim();
        const lower = cleanName.toLowerCase();
        const now = Date.now();
        const elo = (typeof raw.elo === 'number' && !Number.isNaN(raw.elo)) ? Math.max(1, raw.elo) : 400;
        const peakElo = (typeof raw.peakElo === 'number' && !Number.isNaN(raw.peakElo))
            ? Math.max(elo, raw.peakElo)
            : elo;
        const gamesWon = Number(raw.gamesWon) || 0;
        const gamesLost = Number(raw.gamesLost) || 0;
        const gamesDrawn = Number(raw.gamesDrawn) || 0;
        const gamesPlayed = Number(raw.gamesPlayed) || (gamesWon + gamesLost + gamesDrawn);
        const tournamentsPlayed = Number(raw.tournamentsPlayed ?? raw.totalTournaments) || 0;
        const tournamentWins = Number(raw.tournamentWins) || 0;
        const totalPosition = Number(raw.totalPosition) || 0;
        const totalTournamentTimeMs = Math.max(0, Number(raw.totalTournamentTimeMs) || 0);
        const weightedPositionSum = Math.max(0, Number(raw.weightedPositionSum) || 0);

        return {
            _id: lower,
            username: cleanName,
            passwordHash: raw.passwordHash || '',
            elo,
            peakElo,
            gamesPlayed,
            gamesWon,
            gamesLost,
            gamesDrawn,
            tournamentsPlayed,
            tournamentWins,
            totalPosition,
            totalTournamentTimeMs,
            weightedPositionSum,
            createdAt: raw.createdAt || raw.lastLogin || now,
            lastLogin: raw.lastLogin || now,
            updatedAt: raw.updatedAt || now
        };
    }

    static formatPublicStats(doc) {
        if (!doc) return null;
        const tournamentsPlayed = Number(doc.tournamentsPlayed ?? doc.totalTournaments) || 0;
        const totalPosition = Number(doc.totalPosition) || 0;
        const totalTournamentTimeMs = Math.max(0, Number(doc.totalTournamentTimeMs) || 0);
        const weightedPositionSum = Math.max(0, Number(doc.weightedPositionSum) || 0);
        const gamesWon = Number(doc.gamesWon) || 0;
        const gamesLost = Number(doc.gamesLost) || 0;
        const gamesDrawn = Number(doc.gamesDrawn) || 0;
        const gamesPlayed = Number(doc.gamesPlayed) || (gamesWon + gamesLost + gamesDrawn);
        const elo = (typeof doc.elo === 'number' && !Number.isNaN(doc.elo)) ? doc.elo : 400;
        const peakElo = (typeof doc.peakElo === 'number' && !Number.isNaN(doc.peakElo))
            ? Math.max(elo, doc.peakElo)
            : elo;

        return {
            username: doc.username,
            elo,
            peakElo,
            tournamentWins: Number(doc.tournamentWins) || 0,
            tournamentsPlayed,
            totalTournamentTimeMs,
            gamesPlayed,
            gamesWon,
            gamesLost,
            gamesDrawn,
            avgEndingPosition: tournamentsPlayed > 0 ? (totalPosition / tournamentsPlayed) : null,
            avgWeightedPosition: totalTournamentTimeMs > 0 ? (weightedPositionSum / totalTournamentTimeMs) : null
        };
    }

    _invalidateCache() {
        this._leaderboardCache = null;
        this._leaderboardCacheTime = 0;
    }

    _readJsonSafe(filePath) {
        try {
            if (filePath && fs.existsSync(filePath)) {
                const raw = fs.readFileSync(filePath, 'utf8').trim();
                if (raw) return JSON.parse(raw);
            }
        } catch (err) {
            console.error(`[AccountStore] Failed reading ${filePath}:`, err.message);
        }
        return null;
    }

    _writeLocalFiles() {
        try {
            const usersObj = {};
            for (const doc of this.localAccounts.values()) {
                usersObj[doc.username] = {
                    username: doc.username,
                    passwordHash: doc.passwordHash,
                    elo: doc.elo,
                    peakElo: doc.peakElo,
                    gamesPlayed: doc.gamesPlayed,
                    gamesWon: doc.gamesWon,
                    gamesLost: doc.gamesLost,
                    gamesDrawn: doc.gamesDrawn,
                    tournamentsPlayed: doc.tournamentsPlayed,
                    tournamentWins: doc.tournamentWins,
                    totalPosition: doc.totalPosition,
                    totalTournamentTimeMs: doc.totalTournamentTimeMs || 0,
                    weightedPositionSum: doc.weightedPositionSum || 0,
                    createdAt: doc.createdAt,
                    lastLogin: doc.lastLogin,
                    updatedAt: doc.updatedAt
                };
            }
            const tmpUsers = `${this.usersFilePath}.tmp.${process.pid}`;
            fs.writeFileSync(tmpUsers, JSON.stringify(usersObj, null, 2), 'utf8');
            fs.renameSync(tmpUsers, this.usersFilePath);
        } catch (err) {
            // Non-fatal on read-only / ephemeral hosts when MongoDB is primary
            if (!this.accountsCol) {
                console.error('[AccountStore] Error writing local users file:', err.message);
            }
        }

        try {
            const sessionsObj = {};
            for (const [token, sess] of this.localSessions.entries()) {
                sessionsObj[token] = sess.username;
            }
            const tmpSessions = `${this.sessionsFilePath}.tmp.${process.pid}`;
            fs.writeFileSync(tmpSessions, JSON.stringify(sessionsObj, null, 2), 'utf8');
            fs.renameSync(tmpSessions, this.sessionsFilePath);
        } catch (err) {
            if (!this.sessionsCol) {
                console.error('[AccountStore] Error writing local sessions file:', err.message);
            }
        }
    }

    async init(db = null) {
        if (db) this.setDatabase(db);

        // 1. Gather any local JSON users/sessions (including optional legacy paths)
        const candidateUserFiles = [this.usersFilePath, ...this.legacyUsersFiles];
        for (const file of candidateUserFiles) {
            const parsed = this._readJsonSafe(file);
            if (parsed && typeof parsed === 'object') {
                for (const [uname, udata] of Object.entries(parsed)) {
                    if (!uname || !udata || typeof udata !== 'object' || !udata.passwordHash) continue;
                    const doc = AccountStore.normalizeLegacyUser(uname, udata);
                    if (doc._id && !this.localAccounts.has(doc._id)) {
                        this.localAccounts.set(doc._id, doc);
                    }
                }
            }
        }

        const parsedSessions = this._readJsonSafe(this.sessionsFilePath);
        if (parsedSessions && typeof parsedSessions === 'object') {
            const now = Date.now();
            for (const [token, username] of Object.entries(parsedSessions)) {
                if (!token || typeof username !== 'string') continue;
                this.localSessions.set(token, {
                    _id: token,
                    username,
                    lowerUsername: username.toLowerCase(),
                    createdAt: now,
                    lastSeenAt: now
                });
            }
        }

        // 2. If MongoDB is connected, migrate any legacy blobs & local accounts into `accounts` / `account_sessions`
        if (this.db && this.accountsCol && this.sessionsCol) {
            try {
                // Migrate legacy `users` collection `{ _id: 'usersData', data: {...} }`
                const legacyUsersDoc = await this.db.collection('users').findOne({ _id: 'usersData' });
                if (legacyUsersDoc && legacyUsersDoc.data && typeof legacyUsersDoc.data === 'object') {
                    for (const [uname, udata] of Object.entries(legacyUsersDoc.data)) {
                        if (!uname || !udata || typeof udata !== 'object' || !udata.passwordHash) continue;
                        const doc = AccountStore.normalizeLegacyUser(uname, udata);
                        if (doc._id) {
                            await this.accountsCol.updateOne(
                                { _id: doc._id },
                                { $setOnInsert: doc },
                                { upsert: true }
                            );
                        }
                    }
                }

                // Also ensure any local JSON accounts are present in MongoDB without overwriting newer DB records
                for (const doc of this.localAccounts.values()) {
                    await this.accountsCol.updateOne(
                        { _id: doc._id },
                        { $setOnInsert: doc },
                        { upsert: true }
                    );
                }

                // Migrate legacy `sessions` collection `{ _id: 'sessionsData', data: {...} }`
                const legacySessionsDoc = await this.db.collection('sessions').findOne({ _id: 'sessionsData' });
                if (legacySessionsDoc && legacySessionsDoc.data && typeof legacySessionsDoc.data === 'object') {
                    const now = Date.now();
                    for (const [token, username] of Object.entries(legacySessionsDoc.data)) {
                        if (!token || typeof username !== 'string') continue;
                        await this.sessionsCol.updateOne(
                            { _id: token },
                            {
                                $setOnInsert: {
                                    _id: token,
                                    username,
                                    lowerUsername: username.toLowerCase(),
                                    createdAt: now,
                                    lastSeenAt: now
                                }
                            },
                            { upsert: true }
                        );
                    }
                }

                for (const [token, sess] of this.localSessions.entries()) {
                    await this.sessionsCol.updateOne(
                        { _id: token },
                        { $setOnInsert: sess },
                        { upsert: true }
                    );
                }

                // Warm local cache from MongoDB
                const allAccounts = await this.accountsCol.find({}).toArray();
                this.localAccounts.clear();
                for (const doc of allAccounts) {
                    const normalized = AccountStore.normalizeLegacyUser(doc.username || doc._id, doc);
                    this.localAccounts.set(normalized._id, normalized);
                }

                const allSessions = await this.sessionsCol.find({}).toArray();
                this.localSessions.clear();
                for (const sess of allSessions) {
                    if (sess && sess._id && sess.username) {
                        this.localSessions.set(sess._id, sess);
                    }
                }

                console.log(`[AccountStore] Initialized with MongoDB (${this.localAccounts.size} permanent accounts, ${this.localSessions.size} active sessions).`);
            } catch (err) {
                console.error('[AccountStore] MongoDB init/migration error:', err);
            }
        } else {
            this._writeLocalFiles();
            console.log(`[AccountStore] Initialized in local file mode (${this.localAccounts.size} permanent accounts).`);
        }
    }

    async getUserByUsername(username) {
        if (!username || typeof username !== 'string') return null;
        const lower = username.trim().toLowerCase();
        if (!lower) return null;

        if (this.accountsCol) {
            try {
                const doc = await this.accountsCol.findOne({ _id: lower });
                if (doc) {
                    const normalized = AccountStore.normalizeLegacyUser(doc.username || doc._id, doc);
                    this.localAccounts.set(lower, normalized);
                    return normalized;
                }
                this.localAccounts.delete(lower);
                return null;
            } catch (err) {
                console.error('[AccountStore] getUserByUsername DB error:', err.message);
            }
        }
        return this.localAccounts.get(lower) || null;
    }

    async signup(username, password) {
        if (!username || typeof username !== 'string' || !password || typeof password !== 'string') {
            return { success: false, error: 'Username and password required' };
        }
        const cleanUsername = username.trim();
        if (!cleanUsername) {
            return { success: false, error: 'Username and password required' };
        }
        if (cleanUsername.length > 32) {
            return { success: false, error: 'Username must be 32 characters or fewer' };
        }
        if (password.length < 1) {
            return { success: false, error: 'Password is required' };
        }

        const lower = cleanUsername.toLowerCase();
        const existing = await this.getUserByUsername(cleanUsername);
        if (existing) {
            return { success: false, error: `The username "${existing.username}" is already registered. Please log in or choose a different username.`, alreadyRegistered: true };
        }

        const now = Date.now();
        const accountDoc = {
            _id: lower,
            username: cleanUsername,
            passwordHash: AccountStore.hashPassword(password),
            elo: 400,
            peakElo: 400,
            gamesPlayed: 0,
            gamesWon: 0,
            gamesLost: 0,
            gamesDrawn: 0,
            tournamentsPlayed: 0,
            tournamentWins: 0,
            totalPosition: 0,
            totalTournamentTimeMs: 0,
            weightedPositionSum: 0,
            createdAt: now,
            lastLogin: now,
            updatedAt: now
        };

        if (this.accountsCol) {
            try {
                await this.accountsCol.insertOne(accountDoc);
            } catch (err) {
                if (err && err.code === 11000) {
                    return { success: false, error: `The username "${cleanUsername}" is already registered. Please log in or choose a different username.`, alreadyRegistered: true };
                }
                console.error('[AccountStore] signup DB error:', err);
                return { success: false, error: 'Failed to create account' };
            }
        }

        this.localAccounts.set(lower, accountDoc);
        const token = await this._createSession(accountDoc.username);
        this._invalidateCache();
        if (!this.accountsCol) this._writeLocalFiles();

        const stats = AccountStore.formatPublicStats(accountDoc);
        return {
            success: true,
            token,
            username: accountDoc.username,
            elo: accountDoc.elo,
            stats
        };
    }

    async login(username, password) {
        if (!username || !password) {
            return { success: false, error: 'Missing credentials', status: 400 };
        }
        const cleanUsername = String(username).trim();
        const accountDoc = await this.getUserByUsername(cleanUsername);
        if (!accountDoc) {
            return { success: false, error: 'Invalid username or password', status: 401 };
        }

        const { valid, needsUpgrade } = AccountStore.verifyPassword(password, accountDoc.passwordHash);
        if (!valid) {
            return { success: false, error: 'Invalid username or password', status: 401 };
        }

        const now = Date.now();
        accountDoc.lastLogin = now;
        accountDoc.updatedAt = now;
        const updates = { lastLogin: now, updatedAt: now };
        if (needsUpgrade) {
            accountDoc.passwordHash = AccountStore.hashPassword(password);
            updates.passwordHash = accountDoc.passwordHash;
        }

        this.localAccounts.set(accountDoc._id, accountDoc);
        if (this.accountsCol) {
            try {
                await this.accountsCol.updateOne({ _id: accountDoc._id }, { $set: updates });
            } catch (err) {
                console.error('[AccountStore] login update DB error:', err.message);
            }
        } else {
            this._writeLocalFiles();
        }

        const token = await this._createSession(accountDoc.username);
        const stats = AccountStore.formatPublicStats(accountDoc);
        return {
            success: true,
            token,
            username: accountDoc.username,
            elo: accountDoc.elo,
            stats
        };
    }

    async _createSession(actualUsername) {
        const token = crypto.randomBytes(32).toString('hex');
        const now = Date.now();
        const sessionDoc = {
            _id: token,
            username: actualUsername,
            lowerUsername: actualUsername.toLowerCase(),
            createdAt: now,
            lastSeenAt: now
        };
        this.localSessions.set(token, sessionDoc);

        if (this.sessionsCol) {
            try {
                await this.sessionsCol.insertOne(sessionDoc);
            } catch (err) {
                console.error('[AccountStore] _createSession DB error:', err.message);
            }
        } else {
            this._writeLocalFiles();
        }
        return token;
    }

    async getSessionUser(token) {
        if (!token || typeof token !== 'string') return null;
        let sess = this.localSessions.get(token) || null;

        if (!sess && this.sessionsCol) {
            try {
                sess = await this.sessionsCol.findOne({ _id: token });
                if (sess && sess.username) {
                    this.localSessions.set(token, sess);
                }
            } catch (err) {
                console.error('[AccountStore] getSessionUser DB error:', err.message);
            }
        }

        if (!sess || !sess.username) return null;
        const userDoc = await this.getUserByUsername(sess.username);
        return userDoc;
    }

    async logout(token) {
        if (!token || typeof token !== 'string') return null;
        let sess = this.localSessions.get(token) || null;
        if (!sess && this.sessionsCol) {
            try {
                sess = await this.sessionsCol.findOne({ _id: token });
            } catch (err) {
                // ignore
            }
        }
        this.localSessions.delete(token);

        if (this.sessionsCol) {
            try {
                await this.sessionsCol.deleteOne({ _id: token });
            } catch (err) {
                console.error('[AccountStore] logout DB error:', err.message);
            }
        } else {
            this._writeLocalFiles();
        }
        return sess ? sess.username : null;
    }

    /**
     * Atomically record a completed game's Elo delta and W/L/D outcome for a registered account.
     * Guests (non-registered usernames) return null cleanly.
     */
    async recordGameOutcome(username, { eloChange = 0, outcome = 'loss' } = {}) {
        if (!username || typeof username !== 'string') return null;
        const lower = username.trim().toLowerCase();
        if (!lower) return null;

        const delta = Number.isFinite(eloChange) ? eloChange : 0;
        const winInc = outcome === 'win' ? 1 : 0;
        const lossInc = outcome === 'loss' ? 1 : 0;
        const drawInc = outcome === 'draw' ? 1 : 0;
        const now = Date.now();

        if (this.accountsCol) {
            try {
                const res = await this.accountsCol.findOneAndUpdate(
                    { _id: lower },
                    [
                        {
                            $set: {
                                elo: { $max: [1, { $add: [{ $ifNull: ['$elo', 400] }, delta] }] },
                                gamesPlayed: { $add: [{ $ifNull: ['$gamesPlayed', 0] }, 1] },
                                gamesWon: { $add: [{ $ifNull: ['$gamesWon', 0] }, winInc] },
                                gamesLost: { $add: [{ $ifNull: ['$gamesLost', 0] }, lossInc] },
                                gamesDrawn: { $add: [{ $ifNull: ['$gamesDrawn', 0] }, drawInc] },
                                updatedAt: now
                            }
                        },
                        {
                            $set: {
                                peakElo: { $max: [{ $ifNull: ['$peakElo', 400] }, '$elo'] }
                            }
                        }
                    ],
                    { returnDocument: 'after' }
                );
                const updatedDoc = res && res.value !== undefined ? res.value : res;
                if (!updatedDoc) return null;
                const normalized = AccountStore.normalizeLegacyUser(updatedDoc.username || lower, updatedDoc);
                this.localAccounts.set(lower, normalized);
                this._invalidateCache();
                return AccountStore.formatPublicStats(normalized);
            } catch (err) {
                console.error('[AccountStore] recordGameOutcome DB error:', err.message);
            }
        }

        // Offline / local fallback
        const existing = this.localAccounts.get(lower);
        if (!existing) return null;
        existing.elo = Math.max(1, (existing.elo || 400) + delta);
        existing.peakElo = Math.max(existing.peakElo || 400, existing.elo);
        existing.gamesPlayed = (existing.gamesPlayed || 0) + 1;
        existing.gamesWon = (existing.gamesWon || 0) + winInc;
        existing.gamesLost = (existing.gamesLost || 0) + lossInc;
        existing.gamesDrawn = (existing.gamesDrawn || 0) + drawInc;
        existing.updatedAt = now;
        this.localAccounts.set(lower, existing);
        this._invalidateCache();
        this._writeLocalFiles();
        return AccountStore.formatPublicStats(existing);
    }

    /**
     * Atomically record a tournament ending position & 1st-place win for a registered account.
     */
    async recordTournamentFinish(username, { position, durationMs = 0 } = {}) {
        if (!username || typeof username !== 'string') return null;
        const pos = Number(position);
        if (!Number.isFinite(pos) || pos < 1) return null;
        const lower = username.trim().toLowerCase();
        if (!lower) return null;

        const winInc = pos === 1 ? 1 : 0;
        const rawDur = Number(durationMs);
        const dur = (Number.isFinite(rawDur) && rawDur > 0) ? Math.round(rawDur) : 0;
        const weightedPosInc = dur > 0 ? (pos * dur) : 0;
        const now = Date.now();

        if (this.accountsCol) {
            try {
                const res = await this.accountsCol.findOneAndUpdate(
                    { _id: lower },
                    {
                        $inc: {
                            tournamentsPlayed: 1,
                            tournamentWins: winInc,
                            totalPosition: pos,
                            totalTournamentTimeMs: dur,
                            weightedPositionSum: weightedPosInc
                        },
                        $set: { updatedAt: now }
                    },
                    { returnDocument: 'after' }
                );
                const updatedDoc = res && res.value !== undefined ? res.value : res;
                if (!updatedDoc) return null;
                const normalized = AccountStore.normalizeLegacyUser(updatedDoc.username || lower, updatedDoc);
                this.localAccounts.set(lower, normalized);
                this._invalidateCache();
                return AccountStore.formatPublicStats(normalized);
            } catch (err) {
                console.error('[AccountStore] recordTournamentFinish DB error:', err.message);
            }
        }

        const existing = this.localAccounts.get(lower);
        if (!existing) return null;
        existing.tournamentsPlayed = (existing.tournamentsPlayed || 0) + 1;
        existing.tournamentWins = (existing.tournamentWins || 0) + winInc;
        existing.totalPosition = (existing.totalPosition || 0) + pos;
        existing.totalTournamentTimeMs = (existing.totalTournamentTimeMs || 0) + dur;
        existing.weightedPositionSum = (existing.weightedPositionSum || 0) + weightedPosInc;
        existing.updatedAt = now;
        this.localAccounts.set(lower, existing);
        this._invalidateCache();
        this._writeLocalFiles();
        return AccountStore.formatPublicStats(existing);
    }

    async getLeaderboard() {
        const now = Date.now();
        if (this._leaderboardCache && (now - this._leaderboardCacheTime < this._leaderboardCacheTTL)) {
            return this._leaderboardCache;
        }

        let docs = [];
        if (this.accountsCol) {
            try {
                docs = await this.accountsCol.find({}).toArray();
                this.localAccounts.clear();
                for (const d of docs) {
                    const norm = AccountStore.normalizeLegacyUser(d.username || d._id, d);
                    this.localAccounts.set(norm._id, norm);
                }
            } catch (err) {
                console.error('[AccountStore] getLeaderboard DB error:', err.message);
                docs = Array.from(this.localAccounts.values());
            }
        } else {
            docs = Array.from(this.localAccounts.values());
        }

        const leaderboard = docs
            .map(doc => AccountStore.formatPublicStats(doc))
            .filter(Boolean)
            .sort((a, b) => {
                if (b.elo !== a.elo) return b.elo - a.elo;
                if (b.tournamentWins !== a.tournamentWins) return b.tournamentWins - a.tournamentWins;
                if (b.gamesWon !== a.gamesWon) return b.gamesWon - a.gamesWon;
                return a.username.localeCompare(b.username);
            });

        this._leaderboardCache = leaderboard;
        this._leaderboardCacheTime = now;
        return leaderboard;
    }
}

module.exports = AccountStore;
