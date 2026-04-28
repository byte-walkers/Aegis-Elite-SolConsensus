import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import type { ClosedTrade, StopSummary, Position, BotConfig } from './bot.js';
import type { PositionManager } from './position_manager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const POSITIONS_STATE_PATH = path.join(__dirname, '../data/positions.json');
const CONFIG_STATE_PATH = path.join(__dirname, '../data/runtime-config.json');
const TRADE_STATE_PATH = path.join(__dirname, '../data/trades.json');
const BOUGHT_CONTRACTS_STATE_PATH = path.join(__dirname, '../data/bought-contracts.json');
const SIMULATION_HISTORY_STATE_PATH = path.join(__dirname, '../data/simulation-history.json');

export class StateManager {
    constructor(
        private positionManager: PositionManager,
        private addLog: (msg: string) => void
    ) {}

    // --- Loading Methods ---

    public async loadPositions(): Promise<void> {
        try {
            await this.positionManager.loadPositions();
        } catch (error) {
            this.addLog(`[STATE] Failed to load positions: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    public async loadTradeState(): Promise<{ closedTrades: ClosedTrade[]; lastStopSummary: StopSummary | null }> {
        try {
            const raw = await fs.readFile(TRADE_STATE_PATH, 'utf8');
            const data = JSON.parse(raw);
            return {
                closedTrades: Array.isArray(data.closedTrades) ? data.closedTrades : [],
                lastStopSummary: data.lastStopSummary || null
            };
        } catch (error) {
            return { closedTrades: [], lastStopSummary: null };
        }
    }

    public async loadBoughtContracts(): Promise<Set<string>> {
        try {
            const raw = await fs.readFile(BOUGHT_CONTRACTS_STATE_PATH, 'utf8');
            const data = JSON.parse(raw);
            return new Set(Array.isArray(data) ? data : []);
        } catch (error) {
            return new Set();
        }
    }

    public async loadSimulationHistory(): Promise<Set<string>> {
        try {
            const raw = await fs.readFile(SIMULATION_HISTORY_STATE_PATH, 'utf8');
            const data = JSON.parse(raw);
            return new Set(Array.isArray(data) ? data : []);
        } catch (error) {
            return new Set();
        }
    }

    // --- Persistence Methods ---

    public async savePositions(): Promise<void> {
        try {
            await this.positionManager.savePositions();
        } catch (error) {
            this.addLog(`[STATE] Failed to persist positions: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    public async saveTradeState(trade: ClosedTrade): Promise<void> {
        try {
            BotDatabase.addClosedTrade(trade);
        } catch (error) {
            this.addLog(`[STATE] Failed to persist trade to DB: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    public async saveBoughtContracts(boughtContracts: Set<string>): Promise<void> {
        try {
            await fs.mkdir(path.dirname(BOUGHT_CONTRACTS_STATE_PATH), { recursive: true });
            const payload = JSON.stringify(Array.from(boughtContracts).sort(), null, 2);
            await fs.writeFile(BOUGHT_CONTRACTS_STATE_PATH, payload, 'utf8');
        } catch (error) {
            this.addLog(`[STATE] Failed to persist bought-contract history: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    public async saveSimulationHistory(history: Set<string>): Promise<void> {
        try {
            await fs.mkdir(path.dirname(SIMULATION_HISTORY_STATE_PATH), { recursive: true });
            const payload = JSON.stringify(Array.from(history), null, 2);
            await fs.writeFile(SIMULATION_HISTORY_STATE_PATH, payload, 'utf8');
        } catch (error) {
            this.addLog(`[STATE] Failed to persist simulation history: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    public async saveConfig(config: BotConfig): Promise<void> {
        try {
            await fs.mkdir(path.dirname(CONFIG_STATE_PATH), { recursive: true });
            const payload = JSON.stringify(config, null, 2);
            await fs.writeFile(CONFIG_STATE_PATH, payload, 'utf8');
        } catch (error) {
            this.addLog(`[STATE] Failed to persist config: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }
}
