import type { AiMode, SnipingProfile, LiquidityFilterMode, BotConfig } from './types.js';
import dotenv from 'dotenv';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_STATE_PATH = path.join(__dirname, '../data/runtime-config.json');

const readNumberEnv = (value: string | undefined, fallback: number): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};

export class ConfigManager {
    public config: BotConfig;

    constructor() {
        const preBuySimulationMinutes = Math.max(0, readNumberEnv(process.env.PRE_BUY_SIMULATION_MINUTES, 0));
        const simulationModeDefault = process.env.SIMULATION_MODE === 'true';
        const simulationDurationDefaultMinutes = Math.max(
            1,
            Math.round(readNumberEnv(process.env.SIMULATION_DURATION_MINUTES, preBuySimulationMinutes > 0 ? preBuySimulationMinutes : 10))
        );

        const hotTokenMinVolumeUsdDefault = Number(process.env.HOT_TOKEN_MIN_VOLUME_USD || 25000);
        const hotLaunchMinVolume5mUsdDefault = Number(process.env.HOT_LAUNCH_MIN_VOLUME_5M_USD || 2500);

        this.config = {
            tradingEnabled: false,
            simulationMode: simulationModeDefault,
            buyAmount: Number(process.env.DEFAULT_BUY_AMOUNT || 0.1),
            takeProfit: 50,
            stopLoss: 25,
            liveDurationMinutes: Number(process.env.LIVE_DURATION_MINUTES || 0),
            virtualBalance: Number(process.env.INITIAL_VIRTUAL_BALANCE || 1.0),
            simulationBuyAmount: Number(process.env.SIMULATION_BUY_AMOUNT || 0.1),
            simulationTakeProfitPct: Number(process.env.SIMULATION_TAKE_PROFIT_PCT || 50),
            simulationStopLossPct: Math.max(1, Math.min(95, readNumberEnv(process.env.SIMULATION_STOP_LOSS_PCT || process.env.SIMULATION_CUT_LOSS_PCT, 25))),
            simulationDurationMinutes: simulationDurationDefaultMinutes,
            trailingBufferPct: Number(process.env.TRAILING_BUFFER_PCT || 15),
            preBuySimulationMinutes: preBuySimulationMinutes,
            simulationMaxBuys: Math.max(1, Math.round(readNumberEnv(process.env.SIMULATION_MAX_BUYS, 10))),
            simulationMaxTokenAgeHours: Math.max(1, readNumberEnv(process.env.SIMULATION_MAX_TOKEN_AGE_HOURS, 24)),
            simulationMinVolumeUsd: Math.max(1000, readNumberEnv(process.env.SIMULATION_MIN_VOLUME_USD, hotTokenMinVolumeUsdDefault)),
            simulationMinVolume5mUsd: Math.max(250, readNumberEnv(process.env.SIMULATION_MIN_VOLUME_5M_USD, hotLaunchMinVolume5mUsdDefault)),
            simulationPreviousBuysOnly: process.env.SIMULATION_PREVIOUS_BUYS_ONLY === 'true',
            highRiskEnabled: process.env.HIGH_RISK_ENABLED === 'true',
            aiMode: this.normalizeAiMode(process.env.AI_MODE),
            snipingProfile: this.normalizeSnipingProfile(process.env.SNIPING_PROFILE),
            liquidityFilterMode: this.normalizeLiquidityFilterMode(process.env.LIQUIDITY_FILTER_MODE),
            minAiScore: readNumberEnv(process.env.SNIPING_MIN_AI_SCORE, 15),
            minLiquidityUsd: Number(process.env.SNIPING_MIN_LIQUIDITY_USD || 5000),
            minVolume24hUsd: hotTokenMinVolumeUsdDefault,
            minVolume5mUsd: hotLaunchMinVolume5mUsdDefault,
            maxTokenAgeHours: Number(process.env.MAX_SCAN_TOKEN_AGE_HOURS || 24),
            minMarketCapUsd: Number(process.env.MIN_BUY_CAP_USD || 10000),
            maxMarketCapUsd: Number(process.env.MAX_BUY_CAP_USD || 500000),
            snipingEnabled: process.env.SNIPING_ENABLED !== 'false',
            axiomDiscoverEnabled: process.env.AXIOM_DISCOVER_ENABLED !== 'false',
            hotLaunchMinBuySellRatio: Math.max(0.5, Number(process.env.HOT_LAUNCH_MIN_BUY_SELL_RATIO || 1.15)),
            burstActivityThreshold: Number(process.env.BURST_ACTIVITY_THRESHOLD || 15),
            burstActivityWindowMs: Number(process.env.BURST_ACTIVITY_WINDOW_MS || 10000),
            hotLaunchMinTxns5m: Math.max(2, Number(process.env.HOT_LAUNCH_MIN_TXNS_5M || 12)),
            hotLaunchMinScoreFloor: Math.max(1, Math.round(readNumberEnv(process.env.HOT_LAUNCH_MIN_SCORE_FLOOR, 12))),
            hotLaunchMaxAgeMinutes: Math.max(1, Number(process.env.HOT_LAUNCH_MAX_AGE_MINUTES || 5)),
            pumpFunMinDiscoveryGapMs: Math.max(0, Number(process.env.PUMP_FUN_MIN_DISCOVERY_GAP_MS || 500)),
            consecutiveLossCooldownMs: Math.max(0, Math.round(readNumberEnv(process.env.CONSECUTIVE_LOSS_COOLDOWN_MS, 15 * 60 * 1000))),
            strictAiDecision: process.env.STRICT_AI_DECISION === 'true',
            hyperScalperMode: process.env.HYPER_SCALPER_MODE === 'true',
            maxOpenPositions: Math.max(1, Math.round(readNumberEnv(process.env.MAX_OPEN_POSITIONS, 6))),
            maxConsecutiveLosses: Math.max(0, Math.round(readNumberEnv(process.env.MAX_CONSECUTIVE_LOSSES, 4))),
            maxDailyLossUsd: Math.max(0, readNumberEnv(process.env.MAX_DAILY_LOSS_USD, 75))
        };
    }

    public normalizeAiMode(value: unknown): AiMode {
        const s = String(value || 'hybrid').toLowerCase();
        if (['old', 'new', 'hybrid', 'validator', 'deepseek'].includes(s)) return s as AiMode;
        return 'hybrid';
    }

    public normalizeSnipingProfile(value: unknown): SnipingProfile {
        const s = String(value || 'balanced').toLowerCase();
        if (['safety', 'balanced', 'aggressive'].includes(s)) return s as SnipingProfile;
        return 'balanced';
    }

    public normalizeLiquidityFilterMode(value: unknown): LiquidityFilterMode {
        const s = String(value || 'conservative').toLowerCase();
        if (['conservative', 'aggressive'].includes(s)) return s as LiquidityFilterMode;
        return 'conservative';
    }

    public normalizeNumber(val: any, fallback: number, min?: number, max?: number): number {
        let n = parseFloat(val);
        if (isNaN(n)) return fallback;
        if (min !== undefined) n = Math.max(min, n);
        if (max !== undefined) n = Math.min(max, n);
        return n;
    }

    public async persistConfig() {
        try {
            await fs.mkdir(path.dirname(CONFIG_STATE_PATH), { recursive: true });
            const payload = JSON.stringify({
                ...this.config,
                tradingEnabled: this.config.tradingEnabled
            }, null, 2);
            await fs.writeFile(CONFIG_STATE_PATH, payload, 'utf8');
        } catch (error) {
            console.error(`[STATE] Failed to persist config: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    public async loadPersistedConfig() {
        try {
            const raw = await fs.readFile(CONFIG_STATE_PATH, 'utf8');
            const parsed = JSON.parse(raw);
            this.config = {
                ...this.config,
                ...parsed,
                // Ensure specific enums are normalized even if loaded from JSON
                aiMode: this.normalizeAiMode(parsed.aiMode),
                snipingProfile: this.normalizeSnipingProfile(parsed.snipingProfile),
                liquidityFilterMode: this.normalizeLiquidityFilterMode(parsed.liquidityFilterMode)
            };
        } catch (error) {
            // No persisted config or error, keep defaults
        }
    }
}
