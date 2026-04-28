import Database from 'better-sqlite3';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.join(__dirname, '../data/bot_storage.db');

// Ensure data directory exists
if (!fs.existsSync(path.dirname(DB_PATH))) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
}

const db: SqliteDatabase = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

// Initialize Schema
db.exec(`
    CREATE TABLE IF NOT EXISTS positions (
        address TEXT PRIMARY KEY,
        symbol TEXT,
        name TEXT,
        entryPrice REAL,
        amount REAL,
        costBasisSol REAL,
        timestamp INTEGER,
        profitPct REAL,
        source TEXT,
        riskLevel TEXT,
        aiMode TEXT,
        buySolPriceUsd REAL,
        buyContextLabel TEXT,
        txSignature TEXT,
        marketValueUsd REAL,
        pnlUsd REAL,
        lastSyncedAt INTEGER,
        maxObservedAbsMovePct REAL,
        pairAddress TEXT,
        marketCapUsd REAL,
        trailingStopActive INTEGER,
        trailingStopPrice REAL,
        highestPrice REAL
    );

    CREATE TABLE IF NOT EXISTS closed_trades (
        id TEXT PRIMARY KEY,
        address TEXT,
        symbol TEXT,
        name TEXT,
        source TEXT,
        aiMode TEXT,
        walletAddress TEXT,
        buyPrice REAL,
        sellPrice REAL,
        amountSold REAL,
        costBasisUsd REAL,
        proceedsUsd REAL,
        realizedPnlUsd REAL,
        realizedPnlPct REAL,
        costBasisSol REAL,
        proceedsSol REAL,
        realizedPnlSol REAL,
        buySolPriceUsd REAL,
        sellSolPriceUsd REAL,
        buyTimestamp INTEGER,
        sellTimestamp INTEGER,
        buyContextLabel TEXT,
        buyTxSignature TEXT,
        sellTxSignature TEXT,
        closeReason TEXT,
        marketCapUsd REAL,
        buyMarketCapUsd REAL,
        sellMarketCapUsd REAL
    );

    CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER,
        level TEXT,
        message TEXT,
        source TEXT
    );
`);

export { db };

// Helper class for database operations
export class BotDatabase {
    // Positions
    static getAllPositions(): any[] {
        return db.prepare('SELECT * FROM positions').all();
    }

    static upsertPosition(pos: any) {
        const columns = Object.keys(pos).join(', ');
        const placeholders = Object.keys(pos).map(() => '?').join(', ');
        const values = Object.values(pos);
        
        const stmt = db.prepare(`
            INSERT OR REPLACE INTO positions (${columns})
            VALUES (${placeholders})
        `);
        return stmt.run(...values);
    }

    static deletePosition(address: string) {
        return db.prepare('DELETE FROM positions WHERE address = ?').run(address);
    }

    static clearPositions() {
        return db.prepare('DELETE FROM positions').run();
    }

    // Closed Trades
    static getAllClosedTrades(): any[] {
        return db.prepare('SELECT * FROM closed_trades ORDER BY sellTimestamp DESC').all();
    }

    static addClosedTrade(trade: any) {
        const columns = Object.keys(trade).join(', ');
        const placeholders = Object.keys(trade).map(() => '?').join(', ');
        const values = Object.values(trade);
        
        const stmt = db.prepare(`
            INSERT OR REPLACE INTO closed_trades (${columns})
            VALUES (${placeholders})
        `);
        return stmt.run(...values);
    }

    // Buy Opportunities
    static getAllBuyOpportunities(): any[] {
        return db.prepare('SELECT * FROM buy_opportunities ORDER BY timestamp DESC').all();
    }

    static upsertBuyOpportunity(opp: any) {
        // Filter out fields that don't exist in the DB schema
        const schemaFields = [
            'address', 'symbol', 'name', 'source', 'aiMode', 'price', 'score', 'riskLevel', 
            'status', 'message', 'timestamp', 'requiredSol', 'availableSol', 'direction', 
            'analysisReasoning', 'volume24h', 'txns24h', 'volume5m', 'txns5m', 
            'buySellRatio5m', 'momentumScore', 'holderCount', 'marketCapUsd', 'fdvUsd', 
            'ageHours', 'txSignature'
        ];
        
        const filtered: any = {};
        for (const field of schemaFields) {
            if (opp[field] !== undefined) {
                filtered[field] = opp[field];
            }
        }

        const columns = Object.keys(filtered).join(', ');
        const placeholders = Object.keys(filtered).map(() => '?').join(', ');
        const values = Object.values(filtered);
        
        const stmt = db.prepare(`
            INSERT OR REPLACE INTO buy_opportunities (${columns})
            VALUES (${placeholders})
        `);
        return stmt.run(...values);
    }

    static clearBuyOpportunities() {
        return db.prepare('DELETE FROM buy_opportunities').run();
    }

    // Logs
    static addLog(level: string, message: string, source: string = 'system') {
        return db.prepare('INSERT INTO logs (timestamp, level, message, source) VALUES (?, ?, ?, ?)')
            .run(Date.now(), level, message, source);
    }

    static getRecentLogs(limit: number = 200): any[] {
        return db.prepare('SELECT * FROM logs ORDER BY timestamp DESC LIMIT ?').all(limit);
    }
}
