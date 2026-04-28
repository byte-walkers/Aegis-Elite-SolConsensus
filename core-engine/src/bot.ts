import { SolanaService } from './solana.js';
import { AIClient } from './ai_client.js';
import type { AIRuntimeStatus, TokenData, AnalysisResult } from './ai_client.js';
import { fetchGeckoData } from './gecko_client.js';
import { MarketDataService } from './market_data.js';
import type { DexMarketData } from './market_data.js';
import { PositionManager } from './position_manager.js';
import { BotDatabase } from './database.js';
import { BotApiServer } from './api_server.js';
import { ScannerService } from './scanner.js';
import { ExecutionManager } from './execution_manager.js';
import { PnlCalculator } from './pnl_calculator.js';
import { StateManager } from './state_manager.js';
import { ConfigManager } from './config_manager.js';
import type { AiMode, SnipingProfile, LiquidityFilterMode, BotConfig, Position, ClosedTrade, OpportunityStatus, OpportunityDirection, RiskGateLevel, BuyOpportunity } from './types.js';
import dotenv from 'dotenv';
import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { calculateConsecutiveLosses, calculateTodayRealizedPnlUsd, ScoringService } from './risk_guards.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const POSITIONS_STATE_PATH = path.join(__dirname, '../data/positions.json');
const CONFIG_STATE_PATH = path.join(__dirname, '../data/runtime-config.json');
const TRADE_STATE_PATH = path.join(__dirname, '../data/trades.json');
const BOUGHT_CONTRACTS_STATE_PATH = path.join(__dirname, '../data/bought-contracts.json');
const SIMULATION_HISTORY_STATE_PATH = path.join(__dirname, '../data/simulation-history.json');
const DEXSCREENER_API_BASE_URL = 'https://api.dexscreener.com';
const readNumberEnv = (value: string | undefined, fallback: number): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};

export type { AiMode, SnipingProfile, LiquidityFilterMode, BotConfig, Position, DexMarketData, ClosedTrade, BuyOpportunity, OpportunityStatus, OpportunityDirection, RiskGateLevel };

export interface WalletPnlBreakdown {
    walletAddress: string;
    realizedPnlUsd: number;
    realizedPnlPct: number;
    closedTrades: number;
}
export interface BuyOpportunityEvaluation {
    status: OpportunityStatus;
    message: string;
    availableSol: number;
}

export type SimulationCloseReason = 'duration_elapsed' | 'cut_loss' | 'take_profit';

export interface SimulatedPreBuyPosition {
    key: string;
    address: string;
    symbol: string;
    source: string;
    entryPrice: number;
    currentPrice: number;
    entryMarketCapUsd?: number;
    currentMarketCapUsd?: number;
    requiredSol: number;
    profitPct: number;
    pnlSol: number;
    pnlUsd: number;
    startedAt: number;
    endsAt: number;
    simulationDurationMinutes: number;
    lastUpdatedAt: number;
    riskLevel?: string;
    pairAddress?: string;
    marketCapUsd?: number;
    trailingStopActive?: boolean;
}

export interface SimulatedPreBuyClosedTrade {
    key: string;
    address: string;
    symbol: string;
    source: string;
    requiredSol: number;
    entryPrice: number;
    exitPrice: number;
    entryMarketCapUsd?: number;
    exitMarketCapUsd?: number;
    pnlBasis: 'MARKET_CAP' | 'PRICE';
    profitPct: number;
    pnlSol: number;
    pnlUsd: number;
    startedAt: number;
    endedAt: number;
    closeReason: SimulationCloseReason;
    riskLevel?: string;
}

export interface SimulatedPreBuyPnlSummary {
    activePositions: number;
    closedTrades: number;
    totalTrades: number;
    totalAllocatedSol: number;
    unrealizedPnlSol: number;
    unrealizedPnlUsd: number;
    unrealizedPnlPct: number;
    realizedPnlSol: number;
    realizedPnlUsd: number;
    totalPnlSol: number;
    totalPnlUsd: number;
    totalProfitSol: number;
    totalProfitUsd: number;
    totalLossSol: number;
    totalLossUsd: number;
    wins: number;
    losses: number;
    winRatePct: number;
    winLossRatio: number;
    buyCount: number;
    buyLimit: number;
    remainingBuySlots: number;
    buyLimitReached: boolean;
    monitoringOnly: boolean;
    cutLossPct: number;
    maxTokenAgeHours: number;
    minVolume24hUsd: number;
    minVolume5mUsd: number;
    startedAt: number;
    lastBuyAt?: number;
    completedAt?: number;
    updatedAt: number;
}

export interface Hot8hCandidate {
    address: string;
    symbol: string;
    name: string;
    source: string;
    sourceTags?: string[] | undefined;
    timestamp: number;
    price?: number | undefined;
    liquidity?: number | undefined;
    volume24h?: number | undefined;
    txns24h?: number | undefined;
    volume5m?: number | undefined;
    txns5m?: number | undefined;
    buySellRatio5m?: number | undefined;
    momentumScore?: number | undefined;
    ageHours?: number | undefined;
    marketCapUsd?: number | undefined;
    fdvUsd?: number | undefined;
    score?: number | undefined;
    riskLevel?: string | undefined;
    status?: OpportunityStatus | 'WATCHLIST' | undefined;
    message?: string | undefined;
    signalLabels?: string[] | undefined;
    preBuySimulationMinutes?: number | undefined;
    preBuySimulationRemainingMs?: number | undefined;
    preBuySimulationStartedAt?: number | undefined;
    preBuySimulationStatus?: 'PENDING' | 'PASSED' | undefined;
}

export interface RuntimeLogEntry {
    timestamp: number;
    message: string;
}

export class TradingBot {
    public solana: SolanaService;
    public ai: AIClient;
    public marketData: MarketDataService;
    public positionManager: PositionManager;
    public scanner: ScannerService;
    public executionManager: ExecutionManager;
    public configManager: ConfigManager = new ConfigManager();
    public pnlCalculator: PnlCalculator;
    public stateManager: StateManager;


    public get config() { return this.configManager.config; }
    public set config(value: BotConfig) { this.configManager.config = value; }

    public get preBuySimulationMinutes() { return this.config.preBuySimulationMinutes; }

    public solBalance: number = 0;
    public buyOpportunities: Map<string, BuyOpportunity> = new Map();
    private opportunityAuditByAddress: Map<string, BuyOpportunity> = new Map();
    public hot8hCandidates: Map<string, Hot8hCandidate> = new Map();
    public closedTrades: ClosedTrade[] = [];
    private boughtContracts: Set<string> = new Set();
    public lastUpdate: number = Date.now();
    public lastSolPriceSyncAt: number = 0;
    public lastSolPriceUsd: number | null = null;
    public lastAiRuntimeSyncAt: number = 0;
    public aiRuntimeStatus: AIRuntimeStatus = {
        status: 'offline',
        current_mode: 'hybrid',
        available_modes: ['old', 'new', 'hybrid', 'validator', 'deepseek'],
        profiles: {},
        current_profile: {},
        active_models: [],
        model_catalog: {}
    };

    constructor(customPassword?: string) {
        this.solana = new SolanaService(customPassword);
        this.ai = new AIClient();
        this.marketData = new MarketDataService(
            this.config.snipingEnabled,
            this.config.hotLaunchMaxAgeMinutes
        );
        this.positionManager = new PositionManager();
        this.scanner = new ScannerService(this);
        this.executionManager = new ExecutionManager(this);
        this.pnlCalculator = new PnlCalculator(this.positionManager, null);
        this.stateManager = new StateManager(this.positionManager, (msg) => this.addLog(msg));
        
        // Finalize configuration after all managers are ready
        this.config.tradingEnabled = this.solana.isTradingEnabled();
    }
    public lastStopSummary: StopSummary | null = null;
    public recentDiscoveries: Map<string, number> = new Map();
    public liveLaunchObservedAt: Map<string, number> = new Map();
    private scheduledLaunchRechecks: Map<string, ReturnType<typeof setTimeout>> = new Map();
    private launchRecheckAttempts: Map<string, number> = new Map();
    private preBuySimulationObservedAt: Map<string, number> = new Map();
    private scheduledPreBuySimulationRechecks: Map<string, ReturnType<typeof setTimeout>> = new Map();
    public simulatedPreBuyPositions: Map<string, SimulatedPreBuyPosition> = new Map();
    public simulatedPreBuyClosedTrades: SimulatedPreBuyClosedTrade[] = [];
    private simulationBoughtAddresses: Set<string> = new Set();
    private simulationHistoricalBoughtAddresses: Set<string> = new Set();
    private simulationSessionStartedAt = Date.now();
    private simulationLastBuyAt: number | null = null;
    private simulationCompletedAt: number | null = null;
    private simulationMonitoringOnlyLogged = false;
    public inFlightDiscoveries: Set<string> = new Set();
    public recentLogs: RuntimeLogEntry[] = [];
    public importantLogs: RuntimeLogEntry[] = [];
    public lastUpdate: number = Date.now();
    private readonly simulationDurationDefaultMinutes = 30;
    public latestAnalysis: (AnalysisResult & { aiMode: AiMode }) | null = null;
    public balanceLabel = 'Virtual Balance';
    public walletAddress: string | null = null;
    public lastSolPriceUsd: number | null = null;
    private readonly legacyDefaultCostBasisSol = 0.0999;
    private lastSolPriceSyncAt = 0;
    public aiRuntimeStatus: AIRuntimeStatus = {
        status: 'offline',
        current_mode: 'hybrid',
        available_modes: ['old', 'new', 'hybrid', 'validator', 'deepseek'],
        profiles: {},
        current_profile: {},
        active_models: [],
        model_catalog: {}
    };
    private lastAiRuntimeSyncAt = 0;
    public isClosingAllPositions = false;
    private closeAllPositionsPromise: Promise<void> | null = null;
    public readonly discoveryCooldownMs = Number(process.env.DISCOVERY_TOKEN_TTL_MS || 120000);
    public get burstActivityThreshold() { return this.config.burstActivityThreshold; }
    public get burstActivityWindowMs() { return this.config.burstActivityWindowMs; }
    public readonly tokenBurstCounter: Map<string, number[]> = new Map();
    public readonly hotTokenScanEnabled = process.env.HOT_TOKEN_SCAN_ENABLED !== 'false';
    public get axiomDiscoverEnabled() { return this.config.axiomDiscoverEnabled ?? (process.env.AXIOM_DISCOVER_ENABLED !== 'false'); }
    public get axiomDiscoverUrl() { return process.env.AXIOM_DISCOVER_URL || 'https://axiom.trade/discover'; }
    public get axiomDiscoverSyncIntervalMs() { return Math.max(20_000, Number(process.env.AXIOM_DISCOVER_SYNC_INTERVAL_MS || 45_000)); }
    public get axiomMaxCandidates() { return Math.max(4, Number(process.env.AXIOM_MAX_CANDIDATES || 12)); }
    public get hotTokenMinVolumeUsd() { return this.config.minVolume24hUsd; }
    public get hotLaunchMinVolume5mUsd() { return this.config.minVolume5mUsd; }
    public get maxScanTokenAgeHours() { return this.config.maxTokenAgeHours; }
    public get snipingEnabled() { return this.config.snipingEnabled; }
    public get snipingMinLiquidityUsd() { return this.config.minLiquidityUsd; }
    
    // Additional rules mapped to config or kept as static if not in config yet
    public get hotLaunchMinTxns5m() { return this.config.hotLaunchMinTxns5m; }
    public get hotLaunchMinBuySellRatio() { return this.config.hotLaunchMinBuySellRatio; }
    public get pumpFunMinDiscoveryGapMs() { return this.config.pumpFunMinDiscoveryGapMs; }
    public get hotLaunchMaxAgeMinutes() { return this.config.hotLaunchMaxAgeMinutes; }
    public get maxBuyTokenAgeHours() { return this.config.maxTokenAgeHours / 3; } // Assume hot buy window is 1/3 of scan window or similar logic
    public get minBuyCapUsd() { return this.config.minMarketCapUsd; }
    public get maxBuyCapUsd() { return this.config.maxMarketCapUsd; }
    public get hotTokenMinTxns24h() { return Number(process.env.HOT_TOKEN_MIN_TXNS_24H || 100); }
    public get hotTokenMinMomentumScore() { return Math.max(20, Number(process.env.HOT_TOKEN_MIN_MOMENTUM_SCORE || 45)); }
    public get hotTokenProfileBatchSize() { return Math.min(30, Number(process.env.HOT_TOKEN_PROFILE_BATCH_SIZE || 30)); }
    public get hotTokenMinLiquidityUsd() { return this.config.minLiquidityUsd * 2; } // Typically trending has more liq
    public get hotTokenMaxCandidates() { return Number(process.env.HOT_TOKEN_MAX_CANDIDATES || 8); }
    public get scanBatchConcurrency() { return Math.max(1, Math.min(6, Math.round(readNumberEnv(process.env.SCAN_BATCH_CONCURRENCY, 3)))); }

    public get hotTokenMaxAgeHours() { return this.config.maxTokenAgeHours; }
    private get snipingMinVolumeUsd() { return this.config.minVolume24hUsd / 5; }
    private get snipingMinTxns24h() { return 25; }
    private get snipingMinAiScore() { return this.config.minAiScore; }
    private get highRiskSnipingMinLiquidityUsd() { return this.config.minLiquidityUsd / 3; }
    private get highRiskSnipingMinVolumeUsd() { return this.config.minVolume24hUsd / 10; }
    private get highRiskSnipingMinTxns24h() { return 8; }
    private get highRiskSnipingMinAiScore() { return Math.max(1, this.config.minAiScore - 10); }
    private get launchRecheckMaxAttempts() { return 3; }
    public get preBuySimulationMs() { return Math.max(0, Math.round(this.preBuySimulationMinutes * 60_000)); }
    public get simulationPreviousBuysOnly() { return this.config.simulationPreviousBuysOnly; }
    public get simulationMaxBuys() { return this.config.simulationMaxBuys; }
    public get simulationMaxTokenAgeHours() { return this.config.simulationMaxTokenAgeHours; }
    public get simulationMinVolumeUsd() { return this.config.simulationMinVolumeUsd; }
    public get simulationMinVolume5mUsd() { return this.config.simulationMinVolume5mUsd; }
    private readonly simulationClosedTradeMaxEntries = Math.max(100, Math.round(readNumberEnv(process.env.SIMULATION_CLOSED_TRADES_MAX, 2000)));
    private readonly noMovementAutoSellEnabled = process.env.NO_MOVEMENT_AUTO_SELL_ENABLED !== 'false';
    public get strictAiDecision() { return this.config.strictAiDecision; }
    public get hyperScalperMode() { return this.config.hyperScalperMode || false; }
    public get maxOpenPositions() { return this.config.maxOpenPositions; }
    public get maxConsecutiveLosses() { return this.config.maxConsecutiveLosses; }
    public get maxDailyLossUsd() { return this.config.maxDailyLossUsd; }
    public get consecutiveLossCooldownMs() { return this.config.consecutiveLossCooldownMs; }
    private readonly recentLogMaxEntries = Math.max(100, Number(process.env.RECENT_LOG_MAX_ENTRIES || 400));
    private readonly importantLogRetentionMs = Math.max(60_000, Number(process.env.IMPORTANT_LOG_RETENTION_MS || 86_400_000));
    private readonly importantLogMaxEntries = Math.max(200, Number(process.env.IMPORTANT_LOG_MAX_ENTRIES || 4000));
    private readonly opportunityAuditMaxEntries = Math.max(100, Math.round(readNumberEnv(process.env.OPPORTUNITY_AUDIT_MAX_ENTRIES, 800)));
    private readonly importantLogMarkers = [
        '[SIGNAL]',
        '[BUY-OPPORTUNITY]',
        '[BUY-RESTRICTED]',
        '[BUY]',
        '[BUY-FAILED]',
        '[SELL]',
        '[SELL-FAILED]',
        '[AUTO-SELL]',
        '[ERROR]',
        '[RPC]',
        '[AXIOM]',
        '[SUMMARY]',
        '[CONFIG]',
        '[STATE]',
        '[PUMP.FUN]',
        '[BAGS]',
        '[BONKSWAP]',
        '[RAYDIUM]',
        'DISCOVERY ['
    ];
    private readonly noMovementSellWindowMs = Math.max(60_000, readNumberEnv(process.env.NO_MOVEMENT_SELL_WINDOW_MS, 10 * 60 * 1000));
    private readonly noMovementSellThresholdPct = Math.max(0.1, readNumberEnv(process.env.NO_MOVEMENT_SELL_THRESHOLD_PCT, 2));
    private readonly momentumExitEnabled = process.env.MOMENTUM_EXIT_ENABLED !== 'false';
    private readonly momentumExitMinScore = Math.max(5, readNumberEnv(process.env.MOMENTUM_EXIT_MIN_SCORE, 22));
    private readonly dumpExitMinTxns5m = Math.max(4, Math.round(readNumberEnv(process.env.DUMP_EXIT_MIN_TXNS_5M, 14)));
    private readonly dumpExitMinSellPressure = Math.max(1.05, readNumberEnv(process.env.DUMP_EXIT_MIN_SELL_PRESSURE, 1.35));
    private readonly hotLaunchHardStopLossPct = Math.max(2, Math.min(50, readNumberEnv(process.env.HOT_LAUNCH_HARD_STOP_LOSS_PCT, 12)));
    public get hotLaunchMinScoreFloor() { return this.config.hotLaunchMinScoreFloor; }
    public readonly axiom403BackoffMs = Math.max(60_000, Math.round(readNumberEnv(process.env.AXIOM_403_BACKOFF_MS, 600_000)));
    private readonly maxTradeHistoryEntries = Math.max(200, Math.round(readNumberEnv(process.env.MAX_TRADE_HISTORY_ENTRIES, 5000)));
    private readonly positionPricePollIntervalMs = Math.max(250, readNumberEnv(process.env.POSITION_PRICE_POLL_INTERVAL_MS, 500));
    private readonly rpcHealthCheckIntervalMs = Math.max(5000, readNumberEnv(process.env.RPC_HEALTH_CHECK_INTERVAL_MS, 15000));
    public get hunterScanIntervalMs() { return Math.max(10_000, Math.round(readNumberEnv(process.env.HUNTER_SCAN_INTERVAL_MS, 20_000))); }
    public get momentumFixedTokens() { return this.parseAddressList(process.env.MOMENTUM_FIXED_TOKENS); }
    private isPriceMonitorTickRunning = false;
    private readonly inFlightSellAddresses = new Set<string>();
    public isHunterScanRunning = false;
    public botStarted = false;
    public lastAxiomDiscoverSyncAt = 0;
    public lastAxiomErrorLogAt = 0;
    public lastAxiomParseWarningAt = 0;
    public axiomBackoffUntil = 0;
    public lastPumpFunDiscoveryAt = 0;
    private rpcHealthWasFailing = false;
    private lastRuntimeRefreshAt = 0;
    private lastPositionsPersistAt = 0;
    private tradingPausedUntil = 0;
    private lastClosedTradeMarketCapBackfillAt = 0;
    private isClosedTradeMarketCapBackfillRunning = false;
    private readonly closedTradeMarketCapBackfillIntervalMs = Math.max(60_000, Math.round(readNumberEnv(process.env.CLOSED_TRADE_MARKET_CAP_BACKFILL_INTERVAL_MS, 10 * 60 * 1000)));
    private readonly runtimeRefreshMinIntervalMs = Math.max(500, readNumberEnv(process.env.RUNTIME_REFRESH_MIN_INTERVAL_MS, 2000));
    private readonly positionsPersistMinIntervalMs = Math.max(500, readNumberEnv(process.env.POSITIONS_PERSIST_MIN_INTERVAL_MS, 2000));
    
    private normalizeAiMode(value: unknown): AiMode {
        return value === 'old' || value === 'new' || value === 'hybrid' || value === 'validator' || value === 'deepseek'
            ? value
            : 'hybrid';
    }

    private normalizeSnipingProfile(value: unknown): SnipingProfile {
        return value === 'safety' || value === 'balanced' || value === 'aggressive'
            ? value
            : 'balanced';
    }

    private normalizeLiquidityFilterMode(value: unknown): 'conservative' | 'aggressive' {
        return value === 'aggressive' ? 'aggressive' : 'conservative';
    }

    private normalizeNumber(value: unknown, fallback: number, min?: number, max?: number): number {
        const parsed = Number(value);
        if (!Number.isFinite(parsed)) {
            return fallback;
        }

        let normalized = parsed;
        if (typeof min === 'number') {
            normalized = Math.max(min, normalized);
        }
        if (typeof max === 'number') {
            normalized = Math.min(max, normalized);
        }
        return normalized;
    }

    private parseAddressList(value?: string): string[] {
        if (!value) {
            return [];
        }

        return value
            .split(',')
            .map(item => item.trim())
            .filter(item => item.length >= 32);
    }

    public normalizeTokenAddress(value: unknown): string | null {
        if (typeof value !== 'string') {
            return null;
        }

        const trimmed = value.trim();
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)) {
            return null;
        }

        return trimmed;
    }

    public parseAgeHours(value: unknown): number | undefined {
        if (typeof value === 'number' && Number.isFinite(value)) {
            if (value > 1_000_000_000_000) {
                return Math.max(0, (Date.now() - value) / (1000 * 60 * 60));
            }
            if (value > 1_000_000_000) {
                return Math.max(0, (Date.now() - (value * 1000)) / (1000 * 60 * 60));
            }
            if (value >= 0) {
                return value;
            }
        }

        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!trimmed) {
                return undefined;
            }

            const directNumber = Number(trimmed);
            if (Number.isFinite(directNumber)) {
                return this.parseAgeHours(directNumber);
            }

            const unitMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/i);
            if (unitMatch) {
                const amount = Number(unitMatch[1] || 0);
                const unit = String(unitMatch[2] || '').toLowerCase();
                if (unit.startsWith('m')) return amount / 60;
                if (unit.startsWith('h')) return amount;
                if (unit.startsWith('d')) return amount * 24;
            }

            const parsedDate = Date.parse(trimmed);
            if (!Number.isNaN(parsedDate)) {
                return Math.max(0, (Date.now() - parsedDate) / (1000 * 60 * 60));
            }
        }

        return undefined;
    }

    private toNumber(value: unknown): number | undefined {
        if (typeof value === 'number') {
            return Number.isFinite(value) ? value : undefined;
        }
        if (typeof value === 'string') {
            const parsed = Number(value.replace(/[$,\s]/g, ''));
            return Number.isFinite(parsed) ? parsed : undefined;
        }
        return undefined;
    }

    private getRiskRank(level: string): number {
        switch (level) {
            case 'LOW':
                return 1;
            case 'MEDIUM':
                return 2;
            case 'HIGH':
            default:
                return 3;
        }
    }

    private deriveOpportunityDirection(decision: string, riskLevel: string, score: number): 'BULLISH' | 'CAUTIOUS' | 'BEARISH' {
        if (decision === 'BUY' && riskLevel === 'LOW' && score >= Math.max(this.config.minAiScore, 18)) {
            return 'BULLISH';
        }

        if (riskLevel === 'HIGH' || score < Math.max(10, this.config.minAiScore - 2)) {
            return 'BEARISH';
        }

        return 'CAUTIOUS';
    }

    private canOverrideSkipDecision(dexData: DexMarketData, score: number, riskLevel: string): boolean {
        if (riskLevel === 'HIGH' && !this.config.highRiskEnabled) {
            return false;
        }

        const strongScore = score >= Math.max(this.config.minAiScore + 8, 22);
        const healthyMomentum = (dexData.momentumScore ?? 0) >= 60;
        const strongRecentVolume = (dexData.volume5m ?? 0) >= Math.max(1200, this.hotLaunchMinVolume5mUsd * 0.75);
        const strongRecentTxns = (dexData.txns5m ?? 0) >= Math.max(7, Math.round(this.hotLaunchMinTxns5m * 0.75));
        const strongBuyPressure = (dexData.buySellRatio5m ?? 0) >= Math.max(1.02, this.hotLaunchMinBuySellRatio - 0.1);

        const momentumVotes = [healthyMomentum, strongRecentVolume, strongRecentTxns, strongBuyPressure].filter(Boolean).length;
        return strongScore && momentumVotes >= 2;
    }

    private buildSnipingGateDebug(dexData: DexMarketData, thresholds: ReturnType<TradingBot['getLaunchAwareSnipingThresholds']>, score: number, riskLevel: string): string {
        const checks = [
            `score=${score}/${thresholds.minAiScore}`,
            `risk=${riskLevel}/${thresholds.maxRiskLevel}`,
            `vol24h=${Math.round(dexData.volume24h ?? 0)}/${Math.round(thresholds.minVolumeUsd)}`,
            `txns24h=${Math.round(dexData.txns24h ?? 0)}/${Math.round(thresholds.minTxns24h)}`,
            `vol5m=${Math.round(dexData.volume5m ?? 0)}/${Math.round(this.hotLaunchMinVolume5mUsd)}`,
            `txns5m=${Math.round(dexData.txns5m ?? 0)}/${Math.round(this.hotLaunchMinTxns5m)}`,
            `b/s5m=${(dexData.buySellRatio5m ?? 0).toFixed(2)}/${this.hotLaunchMinBuySellRatio.toFixed(2)}`
        ];
        return checks.join(' | ');
    }

    public addLog(msg: string) {
        const now = Date.now();
        const timestamp = new Date(now).toLocaleTimeString();
        const formattedMsg = `[${timestamp}] ${msg}`;
        console.log(formattedMsg);
        const entry: RuntimeLogEntry = {
            timestamp: now,
            message: formattedMsg
        };

        this.recentLogs.unshift(entry);
        if (this.recentLogs.length > this.recentLogMaxEntries) {
            this.recentLogs.length = this.recentLogMaxEntries;
        }

        if (this.isImportantLog(msg)) {
            this.importantLogs.unshift(entry);
        }

        // Persist to SQLite
        BotDatabase.addLog(this.isImportantLog(msg) ? 'WARN' : 'INFO', msg);
        this.pruneImportantLogs(now);
    }

    private isImportantLog(message: string): boolean {
        const normalized = String(message || '').toUpperCase();
        return this.importantLogMarkers.some(marker => normalized.includes(marker));
    }

    private pruneImportantLogs(now = Date.now()) {
        const cutoff = now - this.importantLogRetentionMs;
        this.importantLogs = this.importantLogs.filter(entry => entry.timestamp >= cutoff);
        if (this.importantLogs.length > this.importantLogMaxEntries) {
            this.importantLogs.length = this.importantLogMaxEntries;
        }
    }

    public getRecentOpportunities(): BuyOpportunity[] {
        return Array.from(this.buyOpportunities.values())
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 50);
    }

    public getDashboardLogs(): string[] {
        this.pruneImportantLogs();
        const merged = [...this.recentLogs, ...this.importantLogs]
            .sort((a, b) => b.timestamp - a.timestamp);

        const unique = new Set<string>();
        const logs: string[] = [];
        for (const entry of merged) {
            if (unique.has(entry.message)) {
                continue;
            }
            unique.add(entry.message);
            logs.push(entry.message);
        }

        return logs;
    }

    async start() {
        await this.loadPersistedConfig();
        await this.syncAiMode();
        await this.loadPersistedPositions();
        await this.loadPersistedTradeState();
        await this.loadBoughtContractsState();
        await this.hydrateSimulationHistory();
        await this.refreshRuntimeState();
        await this.syncTrackedPositions();
        this.addLog(`--- STARTING AI TRADING BOT (${this.solana.getModeLabel()}) ---`);
        this.addLog(
            `[RISK-GUARD] strictAI=${this.strictAiDecision ? 'ON' : 'OFF'} | maxOpen=${this.maxOpenPositions} | maxDailyLoss=$${this.maxDailyLossUsd.toFixed(2)} | maxConsecutiveLoss=${this.maxConsecutiveLosses} | cooldown=${Math.round(this.consecutiveLossCooldownMs / 60_000)}m | preBuySim=${Math.round(this.preBuySimulationMs / 60_000)}m | simPrevBuysOnly=${this.simulationPreviousBuysOnly ? 'ON' : 'OFF'}`
        );
        this.addLog(
            `[SIMULATION] mode=${this.config.simulationMode ? 'ON' : 'OFF'} | balance=${this.config.virtualBalance.toFixed(2)} SOL | buys=${this.simulationMaxBuys} | duration=${this.config.simulationDurationMinutes}m | TP=+${this.config.simulationTakeProfitPct}% | SL=-${this.config.simulationTakeProfitPct}% | isolated=${this.config.simulationMode ? 'YES' : 'NO'}`
        );
        new BotApiServer(this).start();
        
        this.solana.listenForNewPools(async (tokenAddress) => {
            await this.scanner.handleNewDiscovery(tokenAddress, 'Raydium');
        });

        this.solana.listenForPumpFun(async (tokenAddress) => {
            await this.scanner.handleNewDiscovery(tokenAddress, 'Pump.fun');
        });

        this.solana.listenForBags(async (tokenAddress) => {
            await this.scanner.handleNewDiscovery(tokenAddress, 'Bags');
        });

        this.solana.listenForBonkSwap(async (tokenAddress) => {
            await this.scanner.handleNewDiscovery(tokenAddress, 'BonkSwap');
        });

        this.scanner.startMomentumHunter();
        setInterval(() => this.syncTrackedPositions(), 300_000);
        this.startPriceMonitor();
        this.startRpcHealthMonitor();
    }

    public async handleNewDiscovery(tokenAddress: string, source: string, preloadedDexData?: DexMarketData) {
        return this.scanner.handleNewDiscovery(tokenAddress, source, preloadedDexData);
    }

    public shouldThrottleDiscovery(source: string): boolean {
        if (source !== 'Pump.fun' || this.pumpFunMinDiscoveryGapMs <= 0) {
            return false;
        }

        const now = Date.now();
        const gap = now - this.lastPumpFunDiscoveryAt;
        this.addLog(`[DEBUG-SYNC] Source: ${source} | Gap: ${gap}ms | MinGap: ${this.pumpFunMinDiscoveryGapMs}ms`);
        if (gap < this.pumpFunMinDiscoveryGapMs) {
            return true;
        }

        this.lastPumpFunDiscoveryAt = now;
        return false;
    }

    public async processToken(tokenAddress: string, source: string = 'Unknown', preloadedDexData?: DexMarketData) {
        if (!this.botStarted) {
            return;
        }
        try {
            this.addLog(`[DEBUG-PROCESS] Checking ${tokenAddress.substring(0,8)} | MinLiq: ${this.config.minLiquidityUsd} | MinVol24h: ${this.config.minVolume24hUsd} | MinMCap: ${this.config.minMarketCapUsd} | AI: ${this.config.aiMode.toUpperCase()}`);
            const marketDataStartedAt = Date.now();
            const rawDexData = preloadedDexData ?? await this.marketData.getDexDataWithRetry(tokenAddress, source, (msg) => this.addLog(msg));
            if (!rawDexData) {
                this.addLog(`[SKIP] No market data found yet for ${tokenAddress.substring(0, 8)}... token likely still being indexed by DexScreener.`);
                this.scheduleLaunchRecheck(tokenAddress, source, 'market data not yet ready');
                return;
            }

            const launchKey = this.buildLaunchTrackingKey(tokenAddress, source);
            const observedAt = this.liveLaunchObservedAt.get(launchKey);
            const dexData = this.marketData.hydrateLiveLaunchMetadata(tokenAddress, source, rawDexData, observedAt);
            const sourceLabel = dexData.sourceLabel || source;
            if (this.hasPreviouslyBoughtContract(tokenAddress)) {
                this.upsertBuyOpportunity({
                    address: tokenAddress,
                    symbol: dexData.symbol,
                    name: dexData.name,
                    source: sourceLabel,
                    aiMode: this.config.aiMode,
                    price: dexData.price,
                    score: 0,
                    riskLevel: 'MEDIUM',
                    status: 'BUY_RESTRICTED',
                    message: `Contract ${dexData.symbol} already bought previously. Bot skipping repeat buy for the same CA.`,
                    timestamp: Date.now(),
                    requiredSol: this.config.buyAmount,
                    availableSol: this.config.virtualBalance,
                    direction: 'BEARISH',
                    ...this.buildOpportunityMetrics(dexData)
                });
                this.addLog(`[SKIP] ${dexData.symbol}: contract address already bought before.`);
                return;
            }

            const effectiveAgeHours = this.marketData.getEffectiveTokenAgeHours(dexData, observedAt);
            
            // --- STRICT BUY AGE LIMIT ENFORCEMENT ---
            if (effectiveAgeHours !== null && effectiveAgeHours > this.maxBuyTokenAgeHours) {
                const message = `[SKIP-BUY-AGE] ${dexData.symbol} age is ${effectiveAgeHours.toFixed(2)}h, which exceeds your dashboard BUY limit of ${this.maxBuyTokenAgeHours.toFixed(2)}h.`;
                this.addLog(message);
                this.upsertBuyOpportunity({
                    address: tokenAddress,
                    symbol: dexData.symbol,
                    name: dexData.name,
                    source: sourceLabel,
                    aiMode: this.config.aiMode,
                    price: dexData.price,
                    score: 0,
                    riskLevel: 'HIGH',
                    status: 'AI_SKIPPED',
                    message: `Token age (${effectiveAgeHours.toFixed(1)}h) exceeds dashboard limit (${this.maxBuyTokenAgeHours}h).`,
                    timestamp: Date.now(),
                    requiredSol: this.config.buyAmount,
                    availableSol: this.config.virtualBalance,
                    direction: 'BEARISH',
                    ...this.buildOpportunityMetrics(dexData)
                });
                return;
            }

            const scanWindowLabel = this.marketData.getScanWindowLabel(effectiveAgeHours, this.maxScanTokenAgeHours);
            if (!scanWindowLabel) {
                this.addLog(`[SKIP-SCAN-AGE] ${dexData.symbol}: age ${typeof effectiveAgeHours === 'number' ? `${effectiveAgeHours.toFixed(2)}h` : 'unknown'} exceeds SCAN limit of ${this.maxScanTokenAgeHours}h.`);
                return;
            }
            const windowedDexData = this.marketData.attachSignalLabels(dexData, [scanWindowLabel]);
            this.upsertHot8hCandidate({
                address: tokenAddress,
                symbol: windowedDexData.symbol,
                name: windowedDexData.name,
                source: sourceLabel,
                sourceTags: [sourceLabel],
                timestamp: Date.now(),
                price: windowedDexData.price,
                liquidity: windowedDexData.liquidity,
                volume24h: windowedDexData.volume24h,
                txns24h: windowedDexData.txns24h,
                volume5m: windowedDexData.volume5m,
                txns5m: windowedDexData.txns5m,
                buySellRatio5m: windowedDexData.buySellRatio5m,
                momentumScore: windowedDexData.momentumScore,
                ageHours: this.marketData.getEffectiveTokenAgeHours(windowedDexData, observedAt) ?? undefined,
                marketCapUsd: windowedDexData.marketCapUsd,
                fdvUsd: windowedDexData.fdvUsd,
                status: 'WATCHLIST',
                message: `Queued for AI/gate evaluation from ${sourceLabel}`,
                signalLabels: windowedDexData.signalLabels || []
            });
            const snipingThresholds = this.marketData.isSnipingSource(source)
                ? this.getLaunchAwareSnipingThresholds(windowedDexData, tokenAddress, source)
                : null;
            const minimumLiquidity = snipingThresholds
                ? snipingThresholds.minLiquidityUsd
                : 100;

            this.addLog(
                `[MARKET] ${windowedDexData.symbol} from ${source} ready in ${Date.now() - marketDataStartedAt}ms | window ${scanWindowLabel} | liq $${Math.round(windowedDexData.liquidity).toLocaleString()} | vol5m $${Math.round(windowedDexData.volume5m ?? 0).toLocaleString()} | txns5m ${Math.round(windowedDexData.txns5m ?? 0)} | vol24h $${Math.round(windowedDexData.volume24h ?? 0).toLocaleString()} | txns24h ${Math.round(windowedDexData.txns24h ?? 0)} | mom ${Math.round(windowedDexData.momentumScore ?? 0)} | age ${
                    typeof effectiveAgeHours === 'number' ? `${(effectiveAgeHours * 60).toFixed(1)}m` : 'n/a'
                }`
            );

            const simulationModeRestriction = this.getSimulationModeRestriction(tokenAddress, source, windowedDexData);
            if (simulationModeRestriction) {
                this.upsertBuyOpportunity({
                    address: tokenAddress,
                    symbol: windowedDexData.symbol,
                    name: windowedDexData.name,
                    source: sourceLabel,
                    aiMode: this.config.aiMode,
                    price: windowedDexData.price,
                    score: 0,
                    riskLevel: 'MEDIUM',
                    status: 'BUY_RESTRICTED',
                    message: simulationModeRestriction,
                    timestamp: Date.now(),
                    requiredSol: this.config.buyAmount,
                    availableSol: this.config.virtualBalance,
                    direction: 'BEARISH',
                    ...this.buildOpportunityMetrics(windowedDexData)
                });
                this.addLog(`[SIMULATION-BUY-RESTRICTED] ${windowedDexData.symbol}: ${simulationModeRestriction}`);
                return;
            }

            const safetyAssessment = this.buildTokenSafetyAssessment(windowedDexData, tokenAddress, source);
            if (!this.isSimulationModeEnabled() && safetyAssessment.blocked) {
                this.upsertBuyOpportunity({
                    address: tokenAddress,
                    symbol: dexData.symbol,
                    name: dexData.name,
                    source: sourceLabel,
                    aiMode: this.config.aiMode,
                    price: dexData.price,
                    score: 0,
                    riskLevel: 'HIGH',
                    status: 'BUY_RESTRICTED',
                    message: safetyAssessment.reason,
                    timestamp: Date.now(),
                    requiredSol: this.config.buyAmount,
                    availableSol: this.config.virtualBalance,
                    direction: 'BEARISH',
                    ...this.buildOpportunityMetrics(safetyAssessment.dexData)
                });
                this.addLog(`[SCAM-FILTER] ${dexData.symbol}: ${safetyAssessment.reason}`);
                return;
            }

            // Basic Filter: Min Liquidity
            if (!this.isSimulationModeEnabled() && windowedDexData.liquidity < minimumLiquidity) {
                this.addLog(`Skipped: Low Liquidity (${windowedDexData.liquidity}) for ${windowedDexData.symbol} from ${source}`);
                if (this.shouldScheduleSnipingWarmupRecheck(windowedDexData, tokenAddress, source, 0, 'LOW')) {
                    this.scheduleLaunchRecheck(tokenAddress, source, 'liquidity not yet mature');
                }
                return;
            }

            const earlyWindowHours = this.hotLaunchMaxAgeMinutes / 60;
            const isEarlyHotWindow = typeof effectiveAgeHours === 'number' && effectiveAgeHours <= earlyWindowHours;
            if (!this.isSimulationModeEnabled() && this.marketData.isSnipingSource(source) && isEarlyHotWindow) {
                const volume5m = windowedDexData.volume5m ?? 0;
                const txns5m = windowedDexData.txns5m ?? 0;
                const buySellRatio5m = windowedDexData.buySellRatio5m ?? 0;
                const momentumPassSignals = [
                    volume5m >= this.hotLaunchMinVolume5mUsd,
                    txns5m >= this.hotLaunchMinTxns5m,
                    buySellRatio5m >= this.hotLaunchMinBuySellRatio
                ].filter(Boolean).length;
                const minMomentumSignals = this.config.snipingProfile === 'aggressive' ? 1 : 2;
                if (momentumPassSignals < minMomentumSignals) {
                    this.addLog(
                        `[SKIP-MOMENTUM] ${dexData.symbol}: early momentum not sufficient (${momentumPassSignals}/3 signals passed, need ${minMomentumSignals}) | vol5m=$${Math.round(volume5m).toLocaleString()}, txns5m=${Math.round(txns5m)}, buy/sell=${buySellRatio5m.toFixed(2)}.`
                    );
                    this.scheduleLaunchRecheck(tokenAddress, source, '5m momentum not yet sufficient');
                    return;
                }
            }

            // Basic filters pass, now fetch external data to save API credits in parallel
            const [geckoData] = await Promise.all([
                fetchGeckoData(tokenAddress)
            ]);

            if (geckoData) {
                this.addLog(`[GECKO] Data integrated for ${windowedDexData.symbol} | GT Score: ${geckoData.security?.gtScore ?? 'n/a'}`);
            }

            const geckoSecurity = geckoData?.security;
            const aiPayload: TokenData = {
                address: tokenAddress,
                symbol: windowedDexData.symbol,
                name: windowedDexData.name,
                decimals: 9,
                initial_liquidity: windowedDexData.liquidity,
                total_supply: 1000000000,
                is_mint_revoked: geckoSecurity ? (geckoSecurity.mintAuthority === null) : false,
                is_freeze_revoked: geckoSecurity ? (geckoSecurity.freezeAuthority === null) : false,
                is_lp_burned: geckoSecurity ? (geckoSecurity.gtScore >= 75) : false,
                top_holders: [],
                source: sourceLabel,
                social_links: safetyAssessment.dexData.socialLinks || {},
                description: this.buildDexDescription(safetyAssessment.dexData),
                security_validation_status: safetyAssessment.dexData.securityValidationStatus || 'unverified',
                gecko_data: geckoData,
                ...this.buildAiTokenContext(safetyAssessment.dexData)
            };

            const analysisStartedAt = Date.now();
            const analysis = this.shouldUseSnipingAi(source)
                ? await this.ai.analyzeSniping(aiPayload, this.config.aiMode)
                : this.isMomentumLikeSource(source)
                    ? await this.ai.analyzeMomentum(aiPayload, this.config.aiMode)
                    : await this.ai.analyzeToken(aiPayload, this.config.aiMode);
            this.latestAnalysis = {
                ...analysis,
                aiMode: this.config.aiMode
            };
            this.addLog(
                `[AI] ${windowedDexData.symbol} via ${this.shouldUseSnipingAi(source) ? 'sniping' : this.isMomentumLikeSource(source) ? 'momentum' : 'token'} in ${
                    Date.now() - analysisStartedAt
                }ms | decision ${analysis.decision} | risk ${analysis.risk_level} | score ${analysis.score}`
            );
            
            // Priority Scoring via Centralized Scoring Service
            const finalScore = ScoringService.calculateFinalScore(
                analysis.score,
                analysis.risk_level,
                windowedDexData,
                source,
                this.hyperScalperMode,
                this.hotTokenMinVolumeUsd,
                this.hotLaunchMinVolume5mUsd,
                this.hotLaunchMinTxns5m,
                this.hotLaunchMinBuySellRatio,
                this.maxBuyTokenAgeHours,
                effectiveAgeHours
            );

            this.addLog(`AI Score [${windowedDexData.symbol}]: ${finalScore} (Risk: ${analysis.risk_level})`);
            this.addLog(
                `[DECISION-TRACE] ${windowedDexData.symbol}: ai=${this.config.aiMode.toUpperCase()} | source=${sourceLabel} | decision=${analysis.decision} | risk=${analysis.risk_level} | score=${finalScore} | liq=$${Math.round(windowedDexData.liquidity).toLocaleString()} | vol5m=$${Math.round(windowedDexData.volume5m ?? 0).toLocaleString()} | txns5m=${Math.round(windowedDexData.txns5m ?? 0)} | b/s5m=${(windowedDexData.buySellRatio5m ?? 0).toFixed(2)} | mom=${Math.round(windowedDexData.momentumScore ?? 0)} | age=${typeof effectiveAgeHours === 'number' ? `${effectiveAgeHours.toFixed(2)}h` : 'n/a'}`
            );
            const decisionOverridden = !this.strictAiDecision
                && analysis.decision !== 'BUY'
                && this.canOverrideSkipDecision(windowedDexData, finalScore, analysis.risk_level);
            const effectiveDecision = decisionOverridden ? 'BUY' : analysis.decision;
            const direction = this.deriveOpportunityDirection(effectiveDecision, analysis.risk_level, finalScore);
            if (decisionOverridden) {
                this.addLog(`[DECISION-OVERRIDE] ${windowedDexData.symbol}: AI=${analysis.decision} changed to BUY because of strong score/momentum.`);
            }

            if (effectiveDecision !== 'BUY') {
                this.upsertBuyOpportunity({
                    address: tokenAddress,
                    symbol: windowedDexData.symbol,
                    name: windowedDexData.name,
                    source: sourceLabel,
                    aiMode: this.config.aiMode,
                    price: windowedDexData.price,
                    score: finalScore,
                    riskLevel: analysis.risk_level,
                    status: 'AI_SKIPPED',
                    message: `AI skip: ${analysis.reasoning}`,
                    timestamp: Date.now(),
                    requiredSol: this.config.buyAmount,
                    availableSol: this.config.virtualBalance,
                    direction,
                    analysisReasoning: analysis.reasoning,
                    ...this.buildOpportunityMetrics(windowedDexData)
                });
                this.addLog(`[SKIP] ${windowedDexData.symbol}: AI decision ${analysis.decision} | score ${finalScore} | risk ${analysis.risk_level}`);
                if (this.shouldScheduleSnipingWarmupRecheck(windowedDexData, tokenAddress, source, finalScore, analysis.risk_level)) {
                    this.scheduleLaunchRecheck(tokenAddress, source, 'AI still skipping, launch might change as market matures');
                }
                return;
            }

            const effectiveMinAiScore = this.getEffectiveMinAiScore(source);
            if (finalScore < effectiveMinAiScore) {
                this.upsertBuyOpportunity({
                    address: tokenAddress,
                    symbol: windowedDexData.symbol,
                    name: windowedDexData.name,
                    source: sourceLabel,
                    aiMode: this.config.aiMode,
                    price: windowedDexData.price,
                    score: finalScore,
                    riskLevel: analysis.risk_level,
                    status: 'AI_SKIPPED',
                    message: `AI score ${finalScore} is still below threshold ${effectiveMinAiScore}. ${analysis.reasoning}`,
                    timestamp: Date.now(),
                    requiredSol: this.config.buyAmount,
                    availableSol: this.config.virtualBalance,
                    direction,
                    analysisReasoning: analysis.reasoning,
                    ...this.buildOpportunityMetrics(windowedDexData)
                });
                this.addLog(`[SKIP] ${windowedDexData.symbol}: score ${finalScore} below threshold ${effectiveMinAiScore}`);
                if (this.shouldScheduleSnipingWarmupRecheck(windowedDexData, tokenAddress, source, finalScore, analysis.risk_level)) {
                    this.scheduleLaunchRecheck(tokenAddress, source, 'AI score not enough, waiting for launch to develop');
                }
                return;
            }

            this.addLog(`[SIGNAL] ${windowedDexData.symbol}: AI approved candidate from ${source}. Checking wallet and execution status...`);
            
            await this.executeBuy(tokenAddress, windowedDexData, source, finalScore, analysis.risk_level);
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            this.addLog(`[ERROR] Failed to process ${tokenAddress.substring(0,6)} from ${source}: ${message}`);
        }
    }

    public async refreshSolUsdPrice(force: boolean = false) {
        const now = Date.now();
        if (!force && (now - this.lastSolPriceSyncAt) < 30000) {
            return;
        }

        try {
            const dexData = await this.marketData.getDexData('So11111111111111111111111111111111111111112');
            if (dexData?.price && dexData.price > 0) {
                this.lastSolPriceUsd = dexData.price;
                this.pnlCalculator.updateSolPrice(this.lastSolPriceUsd);
                this.lastSolPriceSyncAt = now;
            }
        } catch {
            // Keep the last known SOL/USD price when refresh fails.
        }
    }

    private buildBuyContextLabel(dexData: DexMarketData, source: string): string {
        if (this.marketData.isSnipingSource(source) || (typeof dexData.ageHours === 'number' && dexData.ageHours <= 1)) {
            return 'New Launch';
        }

        if (typeof dexData.ageHours === 'number' && dexData.ageHours <= this.maxBuyTokenAgeHours) {
            return `Hot (${dexData.ageHours.toFixed(1)}h)`;
        }

        if (typeof dexData.ageHours === 'number') {
            return `Running ${dexData.ageHours.toFixed(1)}h`;
        }

        return source;
    }

    private inferPlausibleSolPriceUsd(solAmount?: number, usdAmount?: number): number | null {
        if (typeof solAmount !== 'number' || typeof usdAmount !== 'number' || solAmount <= 0 || usdAmount <= 0) {
            return null;
        }

        const impliedPrice = usdAmount / solAmount;
        if (!Number.isFinite(impliedPrice) || impliedPrice < 5 || impliedPrice > 1000) {
            return null;
        }

        return impliedPrice;
    }

    private inferPlausibleSolAmount(solPriceUsd?: number | null, usdAmount?: number): number | null {
        if (typeof solPriceUsd !== 'number' || typeof usdAmount !== 'number' || solPriceUsd <= 0 || usdAmount <= 0) {
            return null;
        }

        const impliedSol = usdAmount / solPriceUsd;
        if (!Number.isFinite(impliedSol) || impliedSol <= 0 || impliedSol > 5) {
            return null;
        }

        return impliedSol;
    }

    private isCorruptedLegacyUsdTrade(trade: ClosedTrade): boolean {
        if (typeof trade.costBasisSol === 'number' && typeof trade.proceedsSol === 'number') {
            return false;
        }

        return Math.abs(trade.costBasisUsd || 0) > 1000
            || Math.abs(trade.proceedsUsd || 0) > 1000
            || Math.abs(trade.realizedPnlUsd || 0) > 1000;
    }

    private selectSolPriceUsd(...candidates: Array<number | null | undefined>): number | null {
        for (const candidate of candidates) {
            if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
                return candidate;
            }
        }

        return null;
    }

    private normalizeClosedTradeUsdValues(trade: ClosedTrade): { trade: ClosedTrade; changed: boolean } {
        const fallbackBuySolPriceUsd = this.inferPlausibleSolPriceUsd(trade.costBasisSol, trade.costBasisUsd);
        const fallbackSellSolPriceUsd = this.inferPlausibleSolPriceUsd(trade.proceedsSol, trade.proceedsUsd);
        const buySolPriceUsd = this.selectSolPriceUsd(trade.buySolPriceUsd, fallbackBuySolPriceUsd, this.lastSolPriceUsd);
        const sellSolPriceUsd = this.selectSolPriceUsd(trade.sellSolPriceUsd, fallbackSellSolPriceUsd, this.lastSolPriceUsd, buySolPriceUsd);

        const inferredCostBasisSol = typeof trade.costBasisSol === 'number'
            ? trade.costBasisSol
            : this.inferPlausibleSolAmount(buySolPriceUsd, trade.costBasisUsd);
        const normalizedCostBasisSol = typeof inferredCostBasisSol === 'number'
            ? inferredCostBasisSol
            : (this.isCorruptedLegacyUsdTrade(trade) && buySolPriceUsd ? this.legacyDefaultCostBasisSol : undefined);
        const normalizedProceedsSol = typeof trade.proceedsSol === 'number'
            ? trade.proceedsSol
            : this.inferPlausibleSolAmount(sellSolPriceUsd, trade.proceedsUsd);

        const nextCostBasisUsd = typeof normalizedCostBasisSol === 'number' && buySolPriceUsd
            ? normalizedCostBasisSol * buySolPriceUsd
            : trade.costBasisUsd;
        const nextProceedsUsd = typeof normalizedProceedsSol === 'number' && sellSolPriceUsd
            ? normalizedProceedsSol * sellSolPriceUsd
            : trade.proceedsUsd;
        const nextRealizedPnlUsd = nextProceedsUsd - nextCostBasisUsd;
        const nextRealizedPnlSol = typeof normalizedCostBasisSol === 'number' && typeof normalizedProceedsSol === 'number'
            ? normalizedProceedsSol - normalizedCostBasisSol
            : trade.realizedPnlSol;
        const nextRealizedPnlPct = nextCostBasisUsd > 0
            ? (nextRealizedPnlUsd / nextCostBasisUsd) * 100
            : trade.realizedPnlPct;

        const changed = Math.abs((trade.costBasisUsd || 0) - nextCostBasisUsd) > 0.000001
            || Math.abs((trade.proceedsUsd || 0) - nextProceedsUsd) > 0.000001
            || Math.abs((trade.realizedPnlUsd || 0) - nextRealizedPnlUsd) > 0.000001
            || (typeof normalizedCostBasisSol === 'number' && Math.abs((trade.costBasisSol || 0) - normalizedCostBasisSol) > 0.000001)
            || (typeof normalizedProceedsSol === 'number' && Math.abs((trade.proceedsSol || 0) - normalizedProceedsSol) > 0.000001)
            || (typeof nextRealizedPnlSol === 'number' && Math.abs((trade.realizedPnlSol || 0) - nextRealizedPnlSol) > 0.000001)
            || Math.abs((trade.realizedPnlPct || 0) - nextRealizedPnlPct) > 0.000001
            || (buySolPriceUsd !== null && Math.abs((trade.buySolPriceUsd || 0) - buySolPriceUsd) > 0.000001)
            || (sellSolPriceUsd !== null && Math.abs((trade.sellSolPriceUsd || 0) - sellSolPriceUsd) > 0.000001);

        return {
            changed,
            trade: {
                ...trade,
                costBasisUsd: nextCostBasisUsd,
                proceedsUsd: nextProceedsUsd,
                realizedPnlUsd: nextRealizedPnlUsd,
                realizedPnlPct: nextRealizedPnlPct,
                ...(typeof normalizedCostBasisSol === 'number' ? { costBasisSol: normalizedCostBasisSol } : {}),
                ...(typeof normalizedProceedsSol === 'number' ? { proceedsSol: normalizedProceedsSol } : {}),
                ...(typeof nextRealizedPnlSol === 'number' ? { realizedPnlSol: nextRealizedPnlSol } : {}),
                ...(buySolPriceUsd ? { buySolPriceUsd } : {}),
                ...(sellSolPriceUsd ? { sellSolPriceUsd } : {})
            }
        };
    }

    private async normalizeClosedTradesIfNeeded() {
        if (!this.closedTrades.length) {
            return;
        }

        let changed = false;
        this.closedTrades = this.closedTrades.map(trade => {
            const normalized = this.normalizeClosedTradeUsdValues(trade);
            if (normalized.changed) {
                changed = true;
            }
            return normalized.trade;
        });

        if (changed) {
            await this.persistTradeState();
        }

        await this.backfillClosedTradeMarketCapsIfNeeded();
    }

    private async backfillClosedTradeMarketCapsIfNeeded() {
        if (this.isClosedTradeMarketCapBackfillRunning || !this.closedTrades.length) {
            return;
        }

        const now = Date.now();
        if ((now - this.lastClosedTradeMarketCapBackfillAt) < this.closedTradeMarketCapBackfillIntervalMs) {
            return;
        }
        this.lastClosedTradeMarketCapBackfillAt = now;

        const targets = this.closedTrades
            .filter(trade => {
                const hasCap = Number(trade.sellMarketCapUsd || trade.marketCapUsd || trade.buyMarketCapUsd || 0) > 0;
                return !hasCap && Boolean(trade.address);
            })
            .slice(0, 24);

        if (!targets.length) {
            return;
        }

        this.isClosedTradeMarketCapBackfillRunning = true;
        let changed = false;
        try {
            for (const trade of targets) {
                try {
                    const dexData = await this.marketData.getDexData(trade.address, trade.source);
                    const capValue = Number(dexData?.marketCapUsd || dexData?.fdvUsd || 0);
                    if (capValue > 0) {
                        trade.sellMarketCapUsd = capValue;
                        trade.marketCapUsd = capValue;
                        changed = true;
                    }
                } catch {
                    // Skip trade if market data lookup fails; next cycle can retry.
                }
            }
        } finally {
            this.isClosedTradeMarketCapBackfillRunning = false;
        }

        if (changed) {
            await this.persistTradeState();
            this.lastUpdate = Date.now();
        }
    }

    private buildClosedTradesOnlySummarySnapshot(now: number): PnlSummary {
        const current = this.buildPnlSummary();
        return {
            ...current,
            unrealizedPnlUsd: 0,
            unrealizedCostBasisUsd: 0,
            unrealizedPnlPct: 0,
            unrealizedPnlSol: 0,
            totalPnlUsd: current.realizedPnlUsd,
            totalPnlPct: current.realizedPnlPct,
            totalPnlSol: current.realizedPnlSol,
            activePositions: 0,
            modeBreakdown: current.modeBreakdown.map(item => ({
                ...item,
                activePositions: 0
            })),
            updatedAt: now
        };
    }

    private shouldNormalizeLastStopSummary(summary: PnlSummary): boolean {
        const usdLooksCorruptedComparedToSol = Math.abs(summary.totalPnlUsd || 0) > 1000 && Math.abs(summary.totalPnlSol || 0) < 5;
        const periodBreakdownMissingWinLoss = Array.isArray(summary.periodBreakdown)
            ? summary.periodBreakdown.some(period => typeof period.wins !== 'number' || typeof period.losses !== 'number')
            : true;
        return usdLooksCorruptedComparedToSol
            || !Array.isArray(summary.periodBreakdown)
            || !Array.isArray(summary.modeBreakdown)
            || periodBreakdownMissingWinLoss;
    }

    private async normalizeLastStopSummaryIfNeeded() {
        if (!this.lastStopSummary?.summary) {
            return;
        }

        if (!this.shouldNormalizeLastStopSummary(this.lastStopSummary.summary)) {
            return;
        }

        this.lastStopSummary = {
            ...this.lastStopSummary,
            summary: this.buildClosedTradesOnlySummarySnapshot(this.lastStopSummary.timestamp || Date.now())
        };
        await this.persistTradeState();
    }

    private getSnipingThresholds() {
        if (this.config.snipingProfile === 'safety') {
            return {
                profile: 'safety' as const,
                minLiquidityUsd: Math.max(this.snipingMinLiquidityUsd, 7000),
                minVolumeUsd: Math.max(this.snipingMinVolumeUsd, 7000),
                minTxns24h: Math.max(this.snipingMinTxns24h, 30),
                minAiScore: Math.max(this.snipingMinAiScore, 28),
                maxRiskLevel: 'LOW' as RiskGateLevel
            };
        }

        if (this.config.snipingProfile === 'aggressive') {
            return {
                profile: 'aggressive' as const,
                minLiquidityUsd: this.config.highRiskEnabled
                    ? this.highRiskSnipingMinLiquidityUsd
                    : Math.max(this.highRiskSnipingMinLiquidityUsd, 2000),
                minVolumeUsd: this.config.highRiskEnabled
                    ? this.highRiskSnipingMinVolumeUsd
                    : Math.max(this.highRiskSnipingMinVolumeUsd, 2000),
                minTxns24h: this.config.highRiskEnabled
                    ? this.highRiskSnipingMinTxns24h
                    : Math.max(this.highRiskSnipingMinTxns24h, 10),
                minAiScore: this.config.highRiskEnabled
                    ? this.highRiskSnipingMinAiScore
                    : Math.max(this.highRiskSnipingMinAiScore, 15),
                maxRiskLevel: this.config.highRiskEnabled ? 'HIGH' as RiskGateLevel : 'MEDIUM' as RiskGateLevel
            };
        }

        return {
            profile: 'balanced' as const,
            minLiquidityUsd: Math.max(this.highRiskSnipingMinLiquidityUsd, 3000),
            minVolumeUsd: Math.max(this.highRiskSnipingMinVolumeUsd, 3000),
            minTxns24h: Math.max(this.highRiskSnipingMinTxns24h, 15),
            minAiScore: Math.max(this.highRiskSnipingMinAiScore, 18),
            maxRiskLevel: 'MEDIUM' as RiskGateLevel
        };
    }

    private buildLaunchTrackingKey(tokenAddress: string, source: string): string {
        return `${source}:${tokenAddress}`;
    }

    public noteObservedLaunch(tokenAddress: string, source: string) {
        if (!this.marketData.isSnipingSource(source)) {
            return;
        }

        const key = this.buildLaunchTrackingKey(tokenAddress, source);
        if (!this.liveLaunchObservedAt.has(key)) {
            this.liveLaunchObservedAt.set(key, Date.now());
        }
    }

    public getObservedLaunchAgeHours(tokenAddress: string, source: string): number | null {
        const key = this.buildLaunchTrackingKey(tokenAddress, source);
        const observedAt = this.liveLaunchObservedAt.get(key);
        if (typeof observedAt !== 'number') {
            return null;
        }

        return Math.max(0, (Date.now() - observedAt) / (1000 * 60 * 60));
    }

    private getLaunchRecheckDelayMs(attempt: number): number {
        const schedule = [1500, 3500, 8000];
        return schedule[Math.min(attempt, schedule.length - 1)] || 8000;
    }

    public clearScheduledLaunchRecheck(recheckKey: string) {
        const timer = this.scheduledLaunchRechecks.get(recheckKey);
        if (timer) {
            clearTimeout(timer);
            this.scheduledLaunchRechecks.delete(recheckKey);
            this.launchRecheckAttempts.delete(recheckKey);
        }
    }

    private scheduleLaunchRecheck(tokenAddress: string, source: string, reason: string) {
        if (!this.marketData.isSnipingSource(source) || this.launchRecheckMaxAttempts <= 0) {
            return;
        }

        const recheckKey = this.buildLaunchTrackingKey(tokenAddress, source);
        if (this.scheduledLaunchRechecks.has(recheckKey) || this.positionManager.hasPosition(tokenAddress)) {
            return;
        }

        const attempts = this.launchRecheckAttempts.get(recheckKey) || 0;
        if (attempts >= this.launchRecheckMaxAttempts) {
            return;
        }

        const delayMs = this.getLaunchRecheckDelayMs(attempts);
        this.launchRecheckAttempts.set(recheckKey, attempts + 1);
        this.addLog(
            `[RECHECK] ${tokenAddress.substring(0, 8)}... from ${source}: ${reason}. Retry ${attempts + 1}/${this.launchRecheckMaxAttempts} in ${Math.round(delayMs / 1000)}s.`
        );

        const timer = setTimeout(() => {
            this.scheduledLaunchRechecks.delete(recheckKey);
            if (this.positionManager.hasPosition(tokenAddress) || this.inFlightDiscoveries.has(tokenAddress)) {
                return;
            }

            this.addLog(`[RECHECK] Reprocessing ${tokenAddress.substring(0, 8)}... from ${source}.`);
            void this.processToken(tokenAddress, source);
        }, delayMs);

        this.scheduledLaunchRechecks.set(recheckKey, timer);
    }

    private clearScheduledPreBuySimulationRecheck(simulationKey: string) {
        const timer = this.scheduledPreBuySimulationRechecks.get(simulationKey);
        if (timer) {
            clearTimeout(timer);
            this.scheduledPreBuySimulationRechecks.delete(simulationKey);
        }
    }

    private isSimulationModeEnabled(): boolean {
        return this.config.simulationMode === true;
    }

    private getSimulationDurationMinutes(): number {
        return Math.max(1, Math.round(this.config.simulationDurationMinutes || this.simulationDurationDefaultMinutes));
    }

    private getSimulationDurationMs(): number {
        return this.getSimulationDurationMinutes() * 60_000;
    }

    private resetSimulationSession(reason: string, options: { silent?: boolean } = {}) {
        for (const timer of this.scheduledPreBuySimulationRechecks.values()) {
            clearTimeout(timer);
        }

        this.scheduledPreBuySimulationRechecks.clear();
        this.preBuySimulationObservedAt.clear();
        this.simulatedPreBuyPositions.clear();
        this.simulatedPreBuyClosedTrades = [];
        this.simulationBoughtAddresses.clear();
        this.simulationHistoricalBoughtAddresses.clear();
        this.simulationSessionStartedAt = Date.now();
        this.simulationLastBuyAt = null;
        this.simulationCompletedAt = null;
        this.simulationMonitoringOnlyLogged = false;

        if (!options.silent) {
            this.addLog(`[SIMULATION] Session reset (${reason}).`);
        }
    }

    private getSimulationBoughtCount(): number {
        return this.simulationBoughtAddresses.size;
    }

    private isSimulationBuyLimitReached(): boolean {
        return this.getSimulationBoughtCount() >= this.simulationMaxBuys;
    }

    private hasSimulationTrackedAddress(address: string): boolean {
        return this.simulationHistoricalBoughtAddresses.has(address);
    }

    private noteSimulationBuy(address: string, symbol: string) {
        if (this.simulationHistoricalBoughtAddresses.has(address)) {
            return false;
        }

        this.simulationBoughtAddresses.add(address);
        this.simulationHistoricalBoughtAddresses.add(address);
        this.simulationLastBuyAt = Date.now();
        this.simulationCompletedAt = null;

        if (this.isSimulationBuyLimitReached() && !this.simulationMonitoringOnlyLogged) {
            this.simulationMonitoringOnlyLogged = true;
            this.addLog(
                `[SIMULATION] Buy limit ${this.getSimulationBoughtCount()}/${this.simulationMaxBuys} reached after ${symbol}. Bot entering monitoring-only mode until all simulation positions are finished.`
            );
        }

        return true;
    }

    private maybeRestartSimulationWindow(): boolean {
        if (!this.isSimulationModeEnabled()) {
            return false;
        }

        const now = Date.now();
        const durationMs = this.getSimulationDurationMs();
        const elapsedMs = now - this.simulationSessionStartedAt;
        if (elapsedMs < durationMs) {
            return false;
        }

        this.simulationSessionStartedAt = now;
        this.simulationBoughtAddresses.clear();
        this.simulationMonitoringOnlyLogged = false;
        this.simulationCompletedAt = null;
        this.simulationLastBuyAt = null;
        this.addLog(`[SIMULATION] Window expired after ${Math.round(durationMs / 60_000)}m. Starting new simulation buy window.`);
        return true;
    }

    private getSimulationHighVolumeLabel(dexData: DexMarketData): string | null {
        const volume24h = Number(dexData.volume24h || 0);
        if (volume24h >= this.simulationMinVolumeUsd) {
            return `24h volume $${Math.round(volume24h).toLocaleString()}`;
        }

        const volume5m = Number(dexData.volume5m || 0);
        if (volume5m >= this.simulationMinVolume5mUsd) {
            return `5m volume $${Math.round(volume5m).toLocaleString()}`;
        }

        return null;
    }

    private getSimulationModeRestriction(tokenAddress: string, source: string, dexData: DexMarketData): string | null {
        if (!this.isSimulationModeEnabled()) {
            return null;
        }

        this.maybeRestartSimulationWindow();

        if (this.hasSimulationTrackedAddress(tokenAddress)) {
            return `Token ${dexData.symbol} already entered a simulation session before, so skipping duplicate simulation buy.`;
        }

        if (this.isSimulationBuyLimitReached()) {
            return `Simulation buy limit of ${this.simulationMaxBuys} coins reached. Bot is now only monitoring purchased positions.`;
        }

        const launchKey = this.buildLaunchTrackingKey(tokenAddress, source);
        const observedAt = this.liveLaunchObservedAt.get(launchKey);
        const ageHours = this.marketData.getEffectiveTokenAgeHours(dexData, observedAt);
        if (typeof ageHours !== 'number' || !Number.isFinite(ageHours)) {
            return `Age of ${dexData.symbol} is not yet valid. Simulation buy is only allowed for tokens with age <= ${this.simulationMaxTokenAgeHours} hours.`;
        }

        if (ageHours > this.simulationMaxTokenAgeHours) {
            return `Age of ${dexData.symbol} ${ageHours.toFixed(2)} hours exceeds simulation limit of ${this.simulationMaxTokenAgeHours} hours.`;
        }

        const capBasis = typeof dexData.marketCapUsd === 'number' && dexData.marketCapUsd > 0
            ? { label: 'market cap', value: dexData.marketCapUsd }
            : typeof dexData.fdvUsd === 'number' && dexData.fdvUsd > 0
                ? { label: 'FDV', value: dexData.fdvUsd }
                : null;

        if (capBasis && capBasis.value < this.minBuyCapUsd) {
            return `Simulation buy of ${dexData.symbol} blocked because ${capBasis.label} $${Math.round(capBasis.value).toLocaleString()} is below the minimum simulation limit of $${Math.round(this.minBuyCapUsd).toLocaleString()}.`;
        }

        if (capBasis && capBasis.value > this.maxBuyCapUsd) {
            return `Simulation buy of ${dexData.symbol} blocked because ${capBasis.label} $${Math.round(capBasis.value).toLocaleString()} exceeds the simulation limit of $${Math.round(this.maxBuyCapUsd).toLocaleString()}.`;
        }


        return null;
    }

    private maybeFinalizeSimulationSession() {
        if (!this.isSimulationModeEnabled() || this.simulationCompletedAt) {
            return;
        }

        if (!this.isSimulationBuyLimitReached() || this.simulatedPreBuyPositions.size > 0) {
            return;
        }

        this.simulationCompletedAt = Date.now();
        const summary = this.buildSimulatedPreBuyPnlSummary(this.simulationCompletedAt);
        this.addLog(
            `[SIMULATION] Session completed | total=${summary.totalPnlUsd >= 0 ? '+' : ''}$${summary.totalPnlUsd.toFixed(4)} | profit=$${summary.totalProfitUsd.toFixed(4)} | loss=$${summary.totalLossUsd.toFixed(4)} | wins=${summary.wins} | losses=${summary.losses}.`
        );
    }

    private isValidSimulationMarketCap(value: unknown): value is number {
        return typeof value === 'number' && Number.isFinite(value) && value > 0;
    }

    private computeSimulationPnl(
        requiredSol: number,
        entryPrice: number,
        currentPrice: number,
        entryMarketCapUsd?: number,
        currentMarketCapUsd?: number
    ): { profitPct: number; pnlSol: number; pnlUsd: number; basis: 'MARKET_CAP' | 'PRICE' } {
        return this.pnlCalculator.computeSimulationPnl(requiredSol, entryPrice, currentPrice, entryMarketCapUsd, currentMarketCapUsd);
    }

    private clearPreBuySimulationState(tokenAddress: string, source: string) {
        const simulationKey = this.buildLaunchTrackingKey(tokenAddress, source);
        this.preBuySimulationObservedAt.delete(simulationKey);
        this.clearScheduledPreBuySimulationRecheck(simulationKey);
        if (!this.isSimulationModeEnabled()) {
            this.simulatedPreBuyPositions.delete(simulationKey);
        }
    }

    private getSimulationEligibilityRestriction(tokenAddress: string, symbol: string): string | null {
        if (this.isSimulationModeEnabled()) {
            return null;
        }

        if (this.preBuySimulationMs <= 0 || !this.simulationPreviousBuysOnly) {
            return null;
        }

        if (!this.boughtContracts.has(tokenAddress)) {
            return `Simulation limited to tokens previously bought by the bot. ${symbol} is not yet in the bot's buy history.`;
        }

        return null;
    }

    private upsertSimulatedPreBuyPosition(
        tokenAddress: string,
        source: string,
        symbol: string,
        entryPrice: number,
        requiredSol: number,
        startedAt: number,
        simulationDurationMs: number,
        riskLevel: string,
        pairAddress?: string,
        marketCapUsd?: number
    ) {
        if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
            return;
        }

        const simulationKey = this.buildLaunchTrackingKey(tokenAddress, source);
        const now = Date.now();
        const existing = this.simulatedPreBuyPositions.get(simulationKey);
        const baseEntryPrice = existing?.entryPrice && existing.entryPrice > 0 ? existing.entryPrice : entryPrice;
        const baseEntryMarketCapUsd = this.isValidSimulationMarketCap(existing?.entryMarketCapUsd)
            ? existing?.entryMarketCapUsd
            : (this.isValidSimulationMarketCap(marketCapUsd) ? marketCapUsd : undefined);
        const baseStartedAt = typeof existing?.startedAt === 'number' ? existing.startedAt : startedAt;
        
        // 0 = Unlimited Duration
        const configDuration = this.getSimulationDurationMinutes();
        const durationMinutes = configDuration === 0 ? 999999 : configDuration;
        const normalizedDurationMs = durationMinutes * 60_000;
        
        const currentPrice = entryPrice;
        const currentMarketCapUsd = this.isValidSimulationMarketCap(marketCapUsd)
            ? marketCapUsd
            : existing?.currentMarketCapUsd;
        const pnl = this.computeSimulationPnl(requiredSol, baseEntryPrice, currentPrice, baseEntryMarketCapUsd, currentMarketCapUsd);

        this.simulatedPreBuyPositions.set(simulationKey, {
            key: simulationKey,
            address: tokenAddress,
            symbol,
            source,
            entryPrice: baseEntryPrice,
            currentPrice,
            ...(this.isValidSimulationMarketCap(baseEntryMarketCapUsd) ? { entryMarketCapUsd: baseEntryMarketCapUsd } : {}),
            ...(this.isValidSimulationMarketCap(currentMarketCapUsd) ? { currentMarketCapUsd } : {}),
            requiredSol,
            profitPct: pnl.profitPct,
            pnlSol: pnl.pnlSol,
            pnlUsd: pnl.pnlUsd,
            startedAt: baseStartedAt,
            endsAt: baseStartedAt + normalizedDurationMs,
            simulationDurationMinutes: Math.max(1, Math.round(normalizedDurationMs / 60_000)),
            lastUpdatedAt: now,
            riskLevel,
            ...(pairAddress ? { pairAddress } : {}),
            ...(this.isValidSimulationMarketCap(currentMarketCapUsd) ? { marketCapUsd: currentMarketCapUsd } : {})
        });
    }

    private async refreshSimulatedPreBuyPositions() {
        if (this.simulatedPreBuyPositions.size === 0) {
            return;
        }

        const snapshots = await Promise.all(
            Array.from(this.simulatedPreBuyPositions.entries()).map(async ([key, position]) => ({
                key,
                position,
                dexData: await this.marketData.getDexData(position.address, position.source, position.pairAddress)
            }))
        );

        for (const snapshot of snapshots) {
            const existing = this.simulatedPreBuyPositions.get(snapshot.key);
            if (!existing) {
                continue;
            }

            if (!snapshot.dexData || !Number.isFinite(snapshot.dexData.price) || snapshot.dexData.price <= 0) {
                continue;
            }

            const currentPrice = snapshot.dexData.price;
            const currentMarketCapUsd = this.isValidSimulationMarketCap(snapshot.dexData.marketCapUsd)
                ? snapshot.dexData.marketCapUsd
                : existing.currentMarketCapUsd;
            const pnl = this.computeSimulationPnl(
                existing.requiredSol,
                existing.entryPrice,
                currentPrice,
                existing.entryMarketCapUsd,
                currentMarketCapUsd
            );

            this.simulatedPreBuyPositions.set(snapshot.key, {
                ...existing,
                currentPrice,
                ...(this.isValidSimulationMarketCap(currentMarketCapUsd) ? { currentMarketCapUsd } : {}),
                ...(this.isValidSimulationMarketCap(currentMarketCapUsd) ? { marketCapUsd: currentMarketCapUsd } : {}),
                profitPct: pnl.profitPct,
                pnlSol: pnl.pnlSol,
                pnlUsd: pnl.pnlUsd,
                lastUpdatedAt: Date.now(),
                ...(snapshot.dexData.pairAddress ? { pairAddress: snapshot.dexData.pairAddress } : {})
            });

            const maybeEnded = this.simulatedPreBuyPositions.get(snapshot.key);
            if (maybeEnded) {
                // Immediate Stop Loss
                if (maybeEnded.profitPct <= -this.config.simulationStopLossPct) {
                    this.finalizeSimulatedPreBuyPosition(snapshot.key, maybeEnded, currentPrice, maybeEnded.currentMarketCapUsd, 'cut_loss');
                    continue;
                }

                // Take Profit logic with Duration Delay
                if (maybeEnded.profitPct >= this.config.simulationTakeProfitPct) {
                    const now = Date.now();
                    if (now < maybeEnded.endsAt) {
                        // TP reached but duration not elapsed yet, WAIT
                        // Log periodically (approx once every 5 seconds assuming interval is 500ms)
                        if (Math.random() < 0.1) {
                            const remaining = ((maybeEnded.endsAt - now) / 60_000).toFixed(1);
                            this.addLog(`[SIM-TP-DELAY] ${maybeEnded.symbol} hit TP (${maybeEnded.profitPct.toFixed(2)}%), holding for ${remaining}m more.`);
                        }
                    } else {
                        // TP reached AND duration elapsed
                        this.finalizeSimulatedPreBuyPosition(snapshot.key, maybeEnded, currentPrice, maybeEnded.currentMarketCapUsd, 'take_profit');
                        continue;
                    }
                }

                // Default duration expiry
                const hasTimerSim = this.config.simulationDurationMinutes > 0;
                if (hasTimerSim && Date.now() >= maybeEnded.endsAt && !maybeEnded.trailingStopActive) {
                    this.finalizeSimulatedPreBuyPosition(snapshot.key, maybeEnded, currentPrice, maybeEnded.currentMarketCapUsd, 'duration_elapsed');
                    continue;
                }
            }
        }

        for (const [key, position] of Array.from(this.simulatedPreBuyPositions.entries())) {
            const hasTimer = position.simulationDurationMinutes > 0 && position.simulationDurationMinutes < 10000; // 10000 is a safety fallback for "unlimited"
            if (hasTimer && Date.now() >= position.endsAt && !position.trailingStopActive) {
                this.finalizeSimulatedPreBuyPosition(key, position, position.currentPrice, position.currentMarketCapUsd, 'duration_elapsed');
            }
        }

        this.maybeFinalizeSimulationSession();
    }

    private finalizeSimulatedPreBuyPosition(
        simulationKey: string,
        position: SimulatedPreBuyPosition,
        exitPrice: number,
        exitMarketCapUsd: number | undefined,
        reason: SimulationCloseReason
    ) {
        const normalizedExitPrice = Number.isFinite(exitPrice) && exitPrice > 0
            ? exitPrice
            : position.currentPrice;
        const normalizedExitMarketCapUsd = this.isValidSimulationMarketCap(exitMarketCapUsd)
            ? exitMarketCapUsd
            : position.currentMarketCapUsd;
        const pnl = this.computeSimulationPnl(
            position.requiredSol,
            position.entryPrice,
            normalizedExitPrice,
            position.entryMarketCapUsd,
            normalizedExitMarketCapUsd
        );
        const endedAt = Date.now();

        // Update Simulation Balance
        this.config.virtualBalance += pnl.pnlSol;
        void this.persistConfig();

        this.simulatedPreBuyClosedTrades.unshift({
            key: simulationKey,
            address: position.address,
            symbol: position.symbol,
            source: position.source,
            requiredSol: position.requiredSol,
            entryPrice: position.entryPrice,
            exitPrice: normalizedExitPrice,
            ...(this.isValidSimulationMarketCap(position.entryMarketCapUsd) ? { entryMarketCapUsd: position.entryMarketCapUsd } : {}),
            ...(this.isValidSimulationMarketCap(normalizedExitMarketCapUsd) ? { exitMarketCapUsd: normalizedExitMarketCapUsd } : {}),
            pnlBasis: pnl.basis,
            profitPct: pnl.profitPct,
            pnlSol: pnl.pnlSol,
            pnlUsd: pnl.pnlUsd,
            startedAt: position.startedAt,
            endedAt,
            closeReason: reason,
            ...(position.riskLevel ? { riskLevel: position.riskLevel } : {})
        });
        if (this.simulatedPreBuyClosedTrades.length > this.simulationClosedTradeMaxEntries) {
            this.simulatedPreBuyClosedTrades.length = this.simulationClosedTradeMaxEntries;
        }

        const existingOpportunity = this.buyOpportunities.get(position.address);
        const closeReasonLabel = reason === 'cut_loss'
            ? `SL -${this.config.simulationStopLossPct.toFixed(0)}%`
            : reason === 'take_profit'
                ? `Smart Trailing Exit (${this.config.trailingBufferPct}% buffer)`
                : position.simulationDurationMinutes >= 9999 ? 'Manual/Strategic Exit' : `Timer ${position.simulationDurationMinutes}m selesai`;
        this.upsertBuyOpportunity({
            address: position.address,
            symbol: position.symbol,
            name: existingOpportunity?.name || position.symbol,
            source: position.source,
            aiMode: existingOpportunity?.aiMode || this.config.aiMode,
            price: normalizedExitPrice,
            score: existingOpportunity?.score || 0,
            riskLevel: position.riskLevel || existingOpportunity?.riskLevel || 'MEDIUM',
            status: 'BOUGHT',
            message: `Simulation closed: ${closeReasonLabel} | entry $${position.entryPrice.toFixed(8)} -> exit $${normalizedExitPrice.toFixed(8)} | pnl ${pnl.profitPct >= 0 ? '+' : ''}${pnl.profitPct.toFixed(2)}%.`,
            timestamp: endedAt,
            requiredSol: position.requiredSol,
            availableSol: this.config.virtualBalance,
            direction: existingOpportunity?.direction || this.deriveOpportunityDirection('BUY', position.riskLevel || 'MEDIUM', existingOpportunity?.score || 0),
            ...(existingOpportunity?.analysisReasoning ? { analysisReasoning: existingOpportunity.analysisReasoning } : {}),
            ...(typeof existingOpportunity?.volume24h === 'number' ? { volume24h: existingOpportunity.volume24h } : {}),
            ...(typeof existingOpportunity?.txns24h === 'number' ? { txns24h: existingOpportunity.txns24h } : {}),
            ...(typeof existingOpportunity?.volume5m === 'number' ? { volume5m: existingOpportunity.volume5m } : {}),
            ...(typeof existingOpportunity?.txns5m === 'number' ? { txns5m: existingOpportunity.txns5m } : {}),
            ...(typeof existingOpportunity?.buySellRatio5m === 'number' ? { buySellRatio5m: existingOpportunity.buySellRatio5m } : {}),
            ...(typeof existingOpportunity?.momentumScore === 'number' ? { momentumScore: existingOpportunity.momentumScore } : {}),
            ...(typeof normalizedExitMarketCapUsd === 'number' ? { marketCapUsd: normalizedExitMarketCapUsd } : {}),
            ...(typeof existingOpportunity?.fdvUsd === 'number' ? { fdvUsd: existingOpportunity.fdvUsd } : {}),
            ...(typeof existingOpportunity?.ageHours === 'number' ? { ageHours: existingOpportunity.ageHours } : {}),
            ...(typeof existingOpportunity?.holderCount === 'number' ? { holderCount: existingOpportunity.holderCount } : {}),
            ...(Array.isArray(existingOpportunity?.signalLabels) ? { signalLabels: existingOpportunity.signalLabels } : {}),
            ...(existingOpportunity?.txSignature ? { txSignature: existingOpportunity.txSignature } : {}),
            preBuySimulationMinutes: position.simulationDurationMinutes,
            preBuySimulationRemainingMs: 0,
            preBuySimulationStartedAt: position.startedAt,
            preBuySimulationStatus: 'PASSED'
        });

        this.simulatedPreBuyPositions.delete(simulationKey);
        this.addLog(
            `[SIM-RESULT] ${position.symbol} selesai (${reason === 'cut_loss' ? `SL -${this.config.simulationStopLossPct.toFixed(0)}%` : reason === 'take_profit' ? `TP +${this.config.simulationTakeProfitPct.toFixed(0)}%` : 'duration elapsed'}) | basis=${pnl.basis} | pnl=${pnl.profitPct >= 0 ? '+' : ''}${pnl.profitPct.toFixed(2)}% | sol=${pnl.pnlSol >= 0 ? '+' : ''}${pnl.pnlSol.toFixed(4)}`
        );
    }

    private getSimulatedPreBuyPositions(): SimulatedPreBuyPosition[] {
        return Array.from(this.simulatedPreBuyPositions.values())
            .sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt)
            .slice(0, 24);
    }

    private getSimulatedPreBuyClosedTrades(): SimulatedPreBuyClosedTrade[] {
        return this.simulatedPreBuyClosedTrades
            .slice()
            .sort((a, b) => b.endedAt - a.endedAt)
            .slice(0, 24);
    }

    private buildSimulatedPreBuyPnlSummary(now: number = Date.now()): SimulatedPreBuyPnlSummary {
        const positions = Array.from(this.simulatedPreBuyPositions.values());
        const closedTrades = this.simulatedPreBuyClosedTrades;
        const totalAllocatedSol = positions.reduce((sum, pos) => sum + (pos.requiredSol || 0), 0);
        const unrealizedPnlSol = positions.reduce((sum, pos) => sum + (pos.pnlSol || 0), 0);
        const unrealizedPnlUsd = positions.reduce((sum, pos) => sum + (pos.pnlUsd || 0), 0);
        const realizedPnlSol = closedTrades.reduce((sum, trade) => sum + (trade.pnlSol || 0), 0);
        const realizedPnlUsd = closedTrades.reduce((sum, trade) => sum + (trade.pnlUsd || 0), 0);
        const allPnlSol = [
            ...positions.map(pos => Number(pos.pnlSol || 0)),
            ...closedTrades.map(trade => Number(trade.pnlSol || 0))
        ];
        const allPnlUsd = [
            ...positions.map(pos => Number(pos.pnlUsd || 0)),
            ...closedTrades.map(trade => Number(trade.pnlUsd || 0))
        ];
        const activeWins = positions.filter(pos => (pos.pnlSol || 0) >= 0).length;
        const activeLosses = positions.filter(pos => (pos.pnlSol || 0) < 0).length;
        const closedWins = closedTrades.filter(trade => (trade.pnlSol || 0) >= 0).length;
        const closedLosses = closedTrades.filter(trade => (trade.pnlSol || 0) < 0).length;
        const wins = activeWins + closedWins;
        const losses = activeLosses + closedLosses;
        const closedCount = closedTrades.length;
        const totalTrades = positions.length + closedCount;
        const comparableLosses = Math.max(1, losses);
        const winRatePct = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;
        const winLossRatio = wins / comparableLosses;
        const totalPnlSol = realizedPnlSol + unrealizedPnlSol;
        const totalPnlUsd = realizedPnlUsd + unrealizedPnlUsd;
        const totalProfitSol = allPnlSol.filter(value => value > 0).reduce((sum, value) => sum + value, 0);
        const totalProfitUsd = allPnlUsd.filter(value => value > 0).reduce((sum, value) => sum + value, 0);
        const totalLossSol = Math.abs(allPnlSol.filter(value => value < 0).reduce((sum, value) => sum + value, 0));
        const totalLossUsd = Math.abs(allPnlUsd.filter(value => value < 0).reduce((sum, value) => sum + value, 0));
        const buyCount = this.getSimulationBoughtCount();
        const buyLimit = this.simulationMaxBuys;
        const remainingBuySlots = Math.max(0, buyLimit - buyCount);
        const buyLimitReached = buyCount >= buyLimit;

        return {
            activePositions: positions.length,
            closedTrades: closedCount,
            totalTrades,
            totalAllocatedSol,
            unrealizedPnlSol,
            unrealizedPnlUsd,
            unrealizedPnlPct: totalAllocatedSol > 0 ? (unrealizedPnlSol / totalAllocatedSol) * 100 : 0,
            realizedPnlSol,
            realizedPnlUsd,
            totalPnlSol,
            totalPnlUsd,
            totalProfitSol,
            totalProfitUsd,
            totalLossSol,
            totalLossUsd,
            wins,
            losses,
            winRatePct,
            winLossRatio,
            buyCount,
            buyLimit,
            remainingBuySlots,
            buyLimitReached,
            monitoringOnly: buyLimitReached,
            cutLossPct: this.config.simulationStopLossPct,
            maxTokenAgeHours: this.simulationMaxTokenAgeHours,
            minVolume24hUsd: this.simulationMinVolumeUsd,
            minVolume5mUsd: this.simulationMinVolume5mUsd,
            startedAt: this.simulationSessionStartedAt,
            ...(typeof this.simulationLastBuyAt === 'number' ? { lastBuyAt: this.simulationLastBuyAt } : {}),
            ...(typeof this.simulationCompletedAt === 'number' ? { completedAt: this.simulationCompletedAt } : {}),
            updatedAt: now
        };
    }

    private getPreBuySimulationRestriction(
        tokenAddress: string,
        source: string,
        symbol: string
    ): { message: string; remainingMs: number; startedAt: number; totalMinutes: number } | null {
        if (this.isSimulationModeEnabled()) {
            return null;
        }

        if (this.preBuySimulationMs <= 0) {
            return null;
        }

        const simulationKey = this.buildLaunchTrackingKey(tokenAddress, source);
        const now = Date.now();
        const observedAt = this.preBuySimulationObservedAt.get(simulationKey);
        const firstSeenAt = typeof observedAt === 'number' ? observedAt : now;
        if (typeof observedAt !== 'number') {
            this.preBuySimulationObservedAt.set(simulationKey, firstSeenAt);
        }

        const elapsedMs = Math.max(0, now - firstSeenAt);
        if (elapsedMs >= this.preBuySimulationMs) {
            this.preBuySimulationObservedAt.delete(simulationKey);
            return null;
        }

        const remainingMs = Math.max(1000, this.preBuySimulationMs - elapsedMs);
        const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
        const simulationMinutes = Math.max(1, Math.round(this.preBuySimulationMs / 60_000));
        const effectiveStopLossPct = this.getEffectiveStopLossPct(source);
        return {
            message: `Pre-buy simulation ${simulationMinutes} minutes still active for ${symbol}. Remaining ${remainingMinutes} minutes before execution is allowed. During simulation: TP ${this.config.takeProfit.toFixed(2)}% / SL ${effectiveStopLossPct.toFixed(2)}% prioritized; if not hit, then time-exit at ${simulationMinutes} minutes.`,
            remainingMs,
            startedAt: firstSeenAt,
            totalMinutes: simulationMinutes
        };
    }

    private schedulePreBuySimulationRecheck(tokenAddress: string, source: string, reason: string, remainingMs: number) {
        if (this.isSimulationModeEnabled()) {
            return;
        }

        if (this.preBuySimulationMs <= 0) {
            return;
        }

        const simulationKey = this.buildLaunchTrackingKey(tokenAddress, source);
        if (this.positionManager.hasPosition(tokenAddress) || this.scheduledPreBuySimulationRechecks.has(simulationKey)) {
            return;
        }

        const delayMs = Math.max(1000, remainingMs);
        const delayMinutes = Math.max(1, Math.ceil(delayMs / 60_000));
        this.addLog(
            `[SIMULATION] ${tokenAddress.substring(0, 8)}... from ${source}: ${reason}. Rechecking in ${delayMinutes} minutes.`
        );

        const timer = setTimeout(() => {
            this.scheduledPreBuySimulationRechecks.delete(simulationKey);
            if (this.positionManager.hasPosition(tokenAddress) || this.inFlightDiscoveries.has(tokenAddress)) {
                return;
            }

            this.addLog(`[SIMULATION] Reprocessing ${tokenAddress.substring(0, 8)}... from ${source} after pre-buy simulation.`);
            void this.processToken(tokenAddress, source);
        }, delayMs);

        this.scheduledPreBuySimulationRechecks.set(simulationKey, timer);
    }

    private getLaunchAwareSnipingThresholds(dexData: DexMarketData, tokenAddress: string, source: string) {
        const base = this.getSnipingThresholds();
        const observedAt = this.liveLaunchObservedAt.get(this.buildLaunchTrackingKey(tokenAddress, source));
        const ageHours = this.marketData.getEffectiveTokenAgeHours(dexData, observedAt);
        const earlyWindowHours = this.hotLaunchMaxAgeMinutes / 60;

        if (ageHours === null || ageHours > earlyWindowHours) {
            return base;
        }

        if (ageHours <= Math.min(0.08, earlyWindowHours)) {
            return {
                ...base,
                minLiquidityUsd: Math.max(800, Math.round(base.minLiquidityUsd * 0.35)),
                minVolumeUsd: Math.max(this.hotLaunchMinVolume5mUsd, Math.round(base.minVolumeUsd * 0.45)),
                minTxns24h: Math.max(this.hotLaunchMinTxns5m, Math.round(base.minTxns24h * 0.45)),
                minAiScore: Math.max(10, base.minAiScore - 4)
            };
        }

        return {
            ...base,
            minLiquidityUsd: Math.max(1500, Math.round(base.minLiquidityUsd * 0.55)),
            minVolumeUsd: Math.max(Math.round(this.hotLaunchMinVolume5mUsd * 0.8), Math.round(base.minVolumeUsd * 0.6)),
            minTxns24h: Math.max(Math.round(this.hotLaunchMinTxns5m * 0.8), Math.round(base.minTxns24h * 0.6)),
            minAiScore: Math.max(12, base.minAiScore - 2)
        };
    }

    private shouldScheduleSnipingWarmupRecheck(dexData: DexMarketData, tokenAddress: string, source: string, score: number, riskLevel: string): boolean {
        if (!this.marketData.isSnipingSource(source)) {
            return false;
        }

        const observedAt = this.liveLaunchObservedAt.get(this.buildLaunchTrackingKey(tokenAddress, source));
        const ageHours = this.marketData.getEffectiveTokenAgeHours(dexData, observedAt);
        const earlyWindowHours = this.hotLaunchMaxAgeMinutes / 60;
        if (ageHours !== null && ageHours > earlyWindowHours) {
            return false;
        }

        const thresholds = this.getLaunchAwareSnipingThresholds(dexData, tokenAddress, source);
        return typeof dexData.ageHours !== 'number'
            || dexData.liquidity < thresholds.minLiquidityUsd
            || (dexData.volume24h ?? 0) < thresholds.minVolumeUsd
            || (dexData.txns24h ?? 0) < thresholds.minTxns24h
            || (dexData.volume5m ?? 0) < Math.max(500, this.hotLaunchMinVolume5mUsd * 0.5)
            || (dexData.txns5m ?? 0) < Math.max(4, Math.round(this.hotLaunchMinTxns5m * 0.5))
            || (score < thresholds.minAiScore && this.getRiskRank(riskLevel) <= this.getRiskRank(thresholds.maxRiskLevel));
    }

    private getNoMovementWindowMinutes(): number {
        return Math.max(1, Math.round(this.noMovementSellWindowMs / 60_000));
    }

    private shouldAutoSellForNoMovement(position: Position): boolean {
        if (!this.noMovementAutoSellEnabled) {
            return false;
        }

        const ageMs = Date.now() - position.timestamp;
        if (ageMs < this.noMovementSellWindowMs) {
            return false;
        }

        return (position.maxObservedAbsMovePct || 0) < this.noMovementSellThresholdPct;
    }

    private shouldAutoSellForMomentumWeakening(position: Position, dexData: DexMarketData): { shouldSell: boolean; reason?: string } {
        if (!this.momentumExitEnabled) {
            return { shouldSell: false };
        }

        const momentumScore = dexData.momentumScore ?? 0;
        const txns5m = dexData.txns5m ?? 0;
        const buySellRatio5m = dexData.buySellRatio5m ?? 0;
        const priceChange5m = dexData.priceChange5m ?? 0;

        if (momentumScore <= this.momentumExitMinScore && txns5m < this.hotLaunchMinTxns5m && buySellRatio5m < 1) {
            return {
                shouldSell: true,
                reason: `Auto Sell: Momentum Weakening (mom ${Math.round(momentumScore)}, txns5m ${Math.round(txns5m)}, b/s ${buySellRatio5m.toFixed(2)})`
            };
        }

        const sellPressureRatio = buySellRatio5m > 0 ? (1 / buySellRatio5m) : Number.POSITIVE_INFINITY;
        if (
            txns5m >= this.dumpExitMinTxns5m
            && sellPressureRatio >= this.dumpExitMinSellPressure
            && priceChange5m < -6
        ) {
            return {
                shouldSell: true,
                reason: `Auto Sell: Dump Risk (sell pressure ${sellPressureRatio.toFixed(2)}x, price 5m ${priceChange5m.toFixed(2)}%)`
            };
        }

        return { shouldSell: false };
    }

    private async executeBuy(
        address: string,
        dexData: DexMarketData,
        source: string = 'Unknown',
        score: number = 0,
        riskLevel: string = 'HIGH'
    ) {
        if (this.isSimulationModeEnabled()) {
            await this.executeSimulationBuy(address, dexData, source, score, riskLevel);
            return;
        }

        const amount = this.config.buyAmount;
        const buyContextLabel = this.buildBuyContextLabel(dexData, source);
        const [walletStatus] = await Promise.all([
            this.solana.getWalletStatus(),
            this.refreshSolUsdPrice()
        ]);
        const evaluation = this.evaluateBuyOpportunity(walletStatus, amount, address, dexData, source, score, riskLevel);
        const opportunityMessage = this.buildOpportunityMessage(evaluation, dexData.symbol, source, amount);
        const direction = this.deriveOpportunityDirection('BUY', riskLevel, score);

        this.upsertBuyOpportunity({
            address,
            symbol: dexData.symbol,
            name: dexData.name,
            source,
            aiMode: this.config.aiMode,
            price: dexData.price,
            score,
            riskLevel,
            status: evaluation.status,
            message: opportunityMessage,
            timestamp: Date.now(),
            requiredSol: amount,
            availableSol: evaluation.availableSol,
            direction,
            ...this.buildOpportunityMetrics(dexData)
        });

        if (evaluation.status === 'TRADING_DISABLED') {
            this.clearPreBuySimulationState(address, source);
            this.addLog(`[BUY-OPPORTUNITY] ${dexData.symbol}: ${evaluation.message}`);
            return;
        }

        if (evaluation.status === 'BUY_RESTRICTED') {
            this.clearPreBuySimulationState(address, source);
            this.addLog(`[BUY-RESTRICTED] ${dexData.symbol}: ${evaluation.message}`);
            if (this.shouldScheduleSnipingWarmupRecheck(dexData, address, source, score, riskLevel)) {
                this.scheduleLaunchRecheck(address, source, 'launch still warming up for buy');
            }
            return;
        }

        if (evaluation.status === 'INSUFFICIENT_BALANCE') {
            this.clearPreBuySimulationState(address, source);
            this.addLog(`[BUY-OPPORTUNITY] ${dexData.symbol}: ${evaluation.message}`);
            return;
        }

        const simulationEligibilityRestriction = this.getSimulationEligibilityRestriction(address, dexData.symbol);
        if (simulationEligibilityRestriction) {
            this.clearPreBuySimulationState(address, source);
            this.upsertBuyOpportunity({
                address,
                symbol: dexData.symbol,
                name: dexData.name,
                source,
                aiMode: this.config.aiMode,
                price: dexData.price,
                score,
                riskLevel,
                status: 'BUY_RESTRICTED',
                message: simulationEligibilityRestriction,
                timestamp: Date.now(),
                requiredSol: amount,
                availableSol: evaluation.availableSol,
                direction,
                ...this.buildOpportunityMetrics(dexData),
                preBuySimulationMinutes: Math.max(1, Math.round(this.preBuySimulationMs / 60_000)),
                preBuySimulationStatus: 'PENDING'
            });
            this.addLog(`[BUY-RESTRICTED] ${dexData.symbol}: ${simulationEligibilityRestriction}`);
            return;
        }

        const simulationRestriction = this.getPreBuySimulationRestriction(address, source, dexData.symbol);
        if (simulationRestriction) {
            const restrictionMessage = `Purchase delayed: ${simulationRestriction.message}`;
            this.upsertSimulatedPreBuyPosition(
                address,
                source,
                dexData.symbol,
                dexData.price,
                amount,
                simulationRestriction.startedAt,
                this.preBuySimulationMs,
                riskLevel,
                dexData.pairAddress,
                dexData.marketCapUsd
            );
            this.upsertBuyOpportunity({
                address,
                symbol: dexData.symbol,
                name: dexData.name,
                source,
                aiMode: this.config.aiMode,
                price: dexData.price,
                score,
                riskLevel,
                status: 'BUY_RESTRICTED',
                message: restrictionMessage,
                timestamp: Date.now(),
                requiredSol: amount,
                availableSol: evaluation.availableSol,
                direction,
                ...this.buildOpportunityMetrics(dexData),
                preBuySimulationMinutes: simulationRestriction.totalMinutes,
                preBuySimulationRemainingMs: simulationRestriction.remainingMs,
                preBuySimulationStartedAt: simulationRestriction.startedAt,
                preBuySimulationStatus: 'PENDING'
            });
            this.addLog(`[BUY-RESTRICTED] ${dexData.symbol}: ${restrictionMessage}`);
            this.schedulePreBuySimulationRecheck(address, source, simulationRestriction.message, simulationRestriction.remainingMs);
            return;
        }

        const simulationMinutes = Math.max(1, Math.round(this.preBuySimulationMs / 60_000));
        const simulationMeta = this.preBuySimulationMs > 0
            ? {
                preBuySimulationMinutes: simulationMinutes,
                preBuySimulationRemainingMs: 0,
                preBuySimulationStartedAt: Date.now() - this.preBuySimulationMs,
                preBuySimulationStatus: 'PASSED' as const
            }
            : {};

        try {
            // Proactive balance check (amount + small buffer for gas)
            const requiredSolWithGas = amount + 0.005;
            if (evaluation.availableSol < requiredSolWithGas) {
                this.addLog(`[BUY-SKIPPED] ${dexData.symbol}: Insufficient available SOL. Have ${evaluation.availableSol.toFixed(4)}, need ~${requiredSolWithGas.toFixed(4)}`);
                this.upsertBuyOpportunity({
                    address,
                    source,
                    ...this.buildOpportunityMetrics(dexData),
                    symbol: dexData.symbol,
                    name: dexData.name,
                    price: dexData.price,
                    score,
                    riskLevel,
                    timestamp: Date.now(),
                    aiMode: this.config.aiMode,
                    status: 'INSUFFICIENT_BALANCE',
                    message: `Insufficient SOL (${evaluation.availableSol.toFixed(4)} available, need ~${requiredSolWithGas.toFixed(4)})`,
                    requiredSol: amount,
                    availableSol: evaluation.availableSol
                });
                return;
            }

            this.addLog(`[BUY-OPPORTUNITY] ${dexData.symbol}: Ready to buy with ${evaluation.availableSol.toFixed(4)} SOL available.`);
            const execution = await this.solana.buyToken(address, amount);
            const tokenBalance = await this.solana.getTokenBalance(address);
            const ownedAmount = tokenBalance.amountUi > 0 ? tokenBalance.amountUi : execution.outputAmountUi;

            this.positionManager.addPosition({
                address,
                symbol: dexData.symbol,
                name: dexData.name,
                entryPrice: dexData.price,
                amount: ownedAmount,
                costBasisSol: execution.inputAmountUi,
                timestamp: Date.now(),
                profitPct: 0,
                source,
                riskLevel,
                aiMode: this.config.aiMode,
                ...(this.lastSolPriceUsd ? { buySolPriceUsd: this.lastSolPriceUsd } : {}),
                buyContextLabel,
                txSignature: execution.signature,
                marketValueUsd: dexData.price * ownedAmount,
                pnlUsd: 0,
                lastSyncedAt: Date.now(),
                maxObservedAbsMovePct: 0,
                ...(dexData.pairAddress ? { pairAddress: dexData.pairAddress } : {}),
                ...(typeof dexData.marketCapUsd === 'number' ? { marketCapUsd: dexData.marketCapUsd } : {})
            });

            this.upsertBuyOpportunity({
                address,
                symbol: dexData.symbol,
                name: dexData.name,
                source,
                aiMode: this.config.aiMode,
                price: dexData.price,
                score,
                riskLevel,
                status: 'BOUGHT',
                message: `Buy executed on-chain. Tx ${execution.signature.substring(0, 8)}...`,
                timestamp: Date.now(),
                requiredSol: amount,
                availableSol: Math.max(0, evaluation.availableSol - amount),
                direction,
                ...this.buildOpportunityMetrics(dexData),
                txSignature: execution.signature,
                ...simulationMeta
            });

            this.clearPreBuySimulationState(address, source);
            await this.rememberBoughtContract(address);
            await this.persistPositions();
            await this.refreshRuntimeState();
            await this.syncTrackedPositions();
            this.addLog(`[BUY] On-chain ${dexData.symbol} at $${dexData.price.toFixed(8)} (${source}) tx=${execution.signature.substring(0, 8)}...`);
            return;
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            this.upsertBuyOpportunity({
                address,
                symbol: dexData.symbol,
                name: dexData.name,
                source,
                aiMode: this.config.aiMode,
                price: dexData.price,
                score,
                riskLevel,
                status: 'BUY_FAILED',
                message: `Buy failed: ${message}`,
                timestamp: Date.now(),
                requiredSol: amount,
                availableSol: evaluation.availableSol,
                direction,
                ...this.buildOpportunityMetrics(dexData),
                ...simulationMeta
            });
            this.addLog(`[BUY-FAILED] ${dexData.symbol}: ${message}`);
            this.clearPreBuySimulationState(address, source);
            return;
        }
    }

    private async executeSimulationBuy(
        address: string,
        dexData: DexMarketData,
        source: string,
        score: number,
        riskLevel: string
    ) {
        const restriction = this.getSimulationModeRestriction(address, source, dexData);
        if (restriction) {
            this.upsertBuyOpportunity({
                address,
                symbol: dexData.symbol,
                name: dexData.name,
                source,
                aiMode: this.config.aiMode,
                price: dexData.price,
                score,
                riskLevel,
                status: 'BUY_RESTRICTED',
                message: restriction,
                timestamp: Date.now(),
                requiredSol: this.config.simulationBuyAmount,
                availableSol: this.config.virtualBalance,
                direction: 'BEARISH',
                ...this.buildOpportunityMetrics(dexData)
            });
            this.addLog(`[SIMULATION-BUY-RESTRICTED] ${dexData.symbol}: ${restriction}`);
            return;
        }

        const amount = this.config.simulationBuyAmount;
        if (this.config.virtualBalance < amount) {
            this.addLog(`[SIMULATION] ${dexData.symbol} skipped: simulation balance $${this.config.virtualBalance.toFixed(4)} SOL not enough for buy $${amount} SOL.`);
            return;
        }

        const now = Date.now();
        const durationMs = this.getSimulationDurationMs();
        const durationMinutes = this.getSimulationDurationMinutes();
        const direction = this.deriveOpportunityDirection('BUY', riskLevel, score);

        // Strict double-buy guard for simulation
        const hasActiveSimulation = Array.from(this.simulatedPreBuyPositions.keys()).some(key => key.startsWith(address));
        if (this.simulationHistoricalBoughtAddresses.has(address) || hasActiveSimulation) {
             this.addLog(`[SIMULATION] ${dexData.symbol}: duplicate simulation buy attempt ignored.`);
             return;
        }

        const registeredBuy = this.noteSimulationBuy(address, dexData.symbol);

        if (!registeredBuy) {
            this.addLog(`[SIMULATION] ${dexData.symbol}: duplicate simulation buy ignored.`);
            return;
        }

        // Persist history so it survives restart
        void this.rememberSimulationBoughtAddress(address);

        // Deduct from Simulation Balance
        this.config.virtualBalance -= amount;
        void this.persistConfig();

        this.upsertSimulatedPreBuyPosition(
            address,
            source,
            dexData.symbol,
            dexData.price,
            amount,
            now,
            durationMs,
            riskLevel,
            dexData.pairAddress,
            dexData.marketCapUsd
        );

        this.upsertBuyOpportunity({
            address,
            symbol: dexData.symbol,
            name: dexData.name,
            source,
            aiMode: this.config.aiMode,
            price: dexData.price,
            score,
            riskLevel,
            status: 'BOUGHT',
            message: `Simulation buy executed (${this.getSimulationBoughtCount()}/${this.simulationMaxBuys}, duration ${durationMinutes}m, TP +${this.config.simulationTakeProfitPct.toFixed(0)}%, SL -${this.config.simulationStopLossPct.toFixed(0)}%).`,
            timestamp: now,
            requiredSol: amount,
            availableSol: this.config.virtualBalance,
            direction,
            ...this.buildOpportunityMetrics(dexData),
            preBuySimulationMinutes: durationMinutes,
            preBuySimulationRemainingMs: durationMs,
            preBuySimulationStartedAt: now,
            preBuySimulationStatus: 'PENDING'
        });

        this.addLog(
            `[SIM-BUY] ${dexData.symbol} simulated buy at $${dexData.price.toFixed(8)} (${source}) | balance=${this.config.virtualBalance.toFixed(4)} SOL | duration=${durationMinutes}m | TP=+${this.config.simulationTakeProfitPct.toFixed(0)}% | SL=-${this.config.simulationStopLossPct.toFixed(0)}%`
        );
    }

    private async executeSell(address: string, percent: number = 100, closeReason: string = 'Strategy Exit') {
        const pos = this.positionManager.getPosition(address);
        if (!pos) return;
        if (this.inFlightSellAddresses.has(address)) {
            return;
        }

        const dexData = await this.marketData.getDexData(address, pos.source, pos.pairAddress);
        const profitPct = dexData
            ? ((dexData.price - pos.entryPrice) / pos.entryPrice) * 100
            : pos.profitPct;
        const amountBeforeSell = pos.amount;

        if (!this.solana.canTradeReal()) {
            return;
        }

        this.inFlightSellAddresses.add(address);
        try {
            const refreshSolPricePromise = this.refreshSolUsdPrice().catch(() => undefined);
            const walletStatusPromise = this.solana.getWalletStatus().catch(() => ({
                address: null,
                solBalance: 0,
                mode: 'WATCH_ONLY' as const,
                signerLoaded: this.solana.hasSigner(),
                canTrade: this.solana.canTradeReal()
            }));
            const execution = await this.solana.sellToken(address, percent);
            await refreshSolPricePromise;
            const walletStatus = await walletStatusPromise;
            const remainingBalance = await this.solana.getTokenBalance(address);
            const fallbackPrice = dexData?.price ?? pos.entryPrice;
            const soldAmount = Math.max(
                0,
                amountBeforeSell - remainingBalance.amountUi
            ) || Math.max(0, amountBeforeSell * Math.min(1, percent / 100));
            const fallbackCostBasisUsd = soldAmount * pos.entryPrice;
            const soldCostBasisSol = typeof pos.costBasisSol === 'number' && amountBeforeSell > 0
                ? pos.costBasisSol * (soldAmount / amountBeforeSell)
                : this.lastSolPriceUsd
                    ? fallbackCostBasisUsd / this.lastSolPriceUsd
                    : 0;
            const proceedsSol = execution.outputAmountUi;
            const buySolPriceUsd = this.selectSolPriceUsd(
                pos.buySolPriceUsd,
                this.inferPlausibleSolPriceUsd(typeof pos.costBasisSol === 'number' ? pos.costBasisSol : undefined, fallbackCostBasisUsd),
                this.lastSolPriceUsd
            );
            const sellSolPriceUsd = this.selectSolPriceUsd(
                this.lastSolPriceUsd,
                this.inferPlausibleSolPriceUsd(proceedsSol, soldAmount * fallbackPrice),
                buySolPriceUsd
            );
            const costBasisUsd = soldCostBasisSol > 0 && buySolPriceUsd
                ? soldCostBasisSol * buySolPriceUsd
                : soldAmount * pos.entryPrice;
            const proceedsUsd = proceedsSol > 0 && sellSolPriceUsd
                ? proceedsSol * sellSolPriceUsd
                : soldAmount * fallbackPrice;
            const realizedPnlUsd = proceedsUsd - costBasisUsd;
            const realizedPnlPct = costBasisUsd > 0
                ? (realizedPnlUsd / costBasisUsd) * 100
                : 0;
            const realizedPnlSol = proceedsSol - soldCostBasisSol;

            this.recordClosedTrade({
                id: `${address}:${execution.signature}`,
                address,
                symbol: pos.symbol,
                name: pos.name,
                source: pos.source || 'Unknown',
                walletAddress: walletStatus.address,
                buyPrice: pos.entryPrice,
                sellPrice: fallbackPrice,
                amountSold: soldAmount,
                costBasisUsd,
                proceedsUsd,
                realizedPnlUsd,
                realizedPnlPct,
                costBasisSol: soldCostBasisSol,
                proceedsSol,
                realizedPnlSol,
                ...(buySolPriceUsd ? { buySolPriceUsd } : {}),
                ...(sellSolPriceUsd ? { sellSolPriceUsd } : {}),
                buyTimestamp: pos.timestamp,
                sellTimestamp: Date.now(),
                ...(pos.aiMode ? { aiMode: pos.aiMode } : {}),
                ...(pos.buyContextLabel ? { buyContextLabel: pos.buyContextLabel } : {}),
                ...(pos.txSignature ? { buyTxSignature: pos.txSignature } : {}),
                sellTxSignature: execution.signature,
                closeReason,
                ...(typeof dexData?.marketCapUsd === 'number' ? { marketCapUsd: dexData.marketCapUsd } : {}),
                ...(typeof pos.marketCapUsd === 'number' ? { buyMarketCapUsd: pos.marketCapUsd } : {}),
                ...(typeof dexData?.marketCapUsd === 'number' ? { sellMarketCapUsd: dexData.marketCapUsd } : {})
            });

            if (remainingBalance.amountUi > 0) {
                pos.amount = remainingBalance.amountUi;
                if (typeof pos.costBasisSol === 'number') {
                    pos.costBasisSol = Math.max(0, pos.costBasisSol - soldCostBasisSol);
                } else {
                    delete pos.costBasisSol;
                }
                pos.marketValueUsd = remainingBalance.amountUi * fallbackPrice;
                pos.pnlUsd = pos.marketValueUsd - (pos.entryPrice * remainingBalance.amountUi);
                pos.lastSyncedAt = Date.now();
                if (dexData?.pairAddress) {
                    pos.pairAddress = dexData.pairAddress;
                }
                this.positionManager.addPosition(pos);
            } else {
                this.positionManager.removePosition(address);
            }

            await this.persistPositions();
            await this.persistTradeState();
            await this.refreshRuntimeState();
            await this.syncTrackedPositions();
            const pnlLabel = `${realizedPnlPct >= 0 ? '+' : ''}${realizedPnlPct.toFixed(2)}% / ${realizedPnlUsd >= 0 ? '+' : ''}$${realizedPnlUsd.toFixed(4)} / ${realizedPnlSol >= 0 ? '+' : ''}${realizedPnlSol.toFixed(4)} SOL`;
            this.addLog(
                `[SELL] ${pos.symbol} | entry $${pos.entryPrice.toFixed(8)} -> exit $${fallbackPrice.toFixed(8)} | PNL ${pnlLabel} | reason=${closeReason} | wallet ${walletStatus.address ? walletStatus.address.substring(0, 8) : 'n/a'}... | tx=${execution.signature.substring(0, 8)}...`
            );
            return;
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            this.addLog(`[SELL-FAILED] ${pos.symbol}: ${message}`);
            return;
        } finally {
            this.inFlightSellAddresses.delete(address);
        }
    }

    private async startPriceMonitor() {
        setInterval(async () => {
            if (this.isPriceMonitorTickRunning) {
                return;
            }

            this.isPriceMonitorTickRunning = true;
            try {
                const now = Date.now();
                if ((now - this.lastRuntimeRefreshAt) >= this.runtimeRefreshMinIntervalMs) {
                    await this.refreshRuntimeState();
                    await this.syncTrackedPositions();
                    this.lastRuntimeRefreshAt = now;
                }
                this.lastUpdate = Date.now();
                if (this.isClosingAllPositions) {
                    await this.persistPositions();
                    return;
                }

                const priceSnapshots = await Promise.all(
                    this.positionManager.getAllPositions().map(async (pos) => ({
                        addr: pos.address,
                        pos,
                        dexData: await this.marketData.getDexData(pos.address, pos.source, pos.pairAddress)
                    }))
                );

                let shouldPersistPositions = false;
                for (const { addr, pos, dexData } of priceSnapshots) {
                    if (dexData) {
                        const profitPct = ((dexData.price - pos.entryPrice) / pos.entryPrice) * 100;
                        pos.profitPct = profitPct;
                        pos.marketValueUsd = pos.amount * dexData.price;
                        pos.pnlUsd = pos.marketValueUsd - (pos.entryPrice * pos.amount);
                        pos.lastSyncedAt = Date.now();
                        pos.maxObservedAbsMovePct = Math.max(pos.maxObservedAbsMovePct || 0, Math.abs(profitPct));
                        shouldPersistPositions = true;
                        if (dexData.pairAddress) {
                            pos.pairAddress = dexData.pairAddress;
                        }
                        if (typeof dexData.marketCapUsd === 'number') {
                            pos.marketCapUsd = dexData.marketCapUsd;
                        }

                        // Duration check
                        if (this.config.liveDurationMinutes > 0) {
                            const ageMs = now - pos.timestamp;
                            if (ageMs >= this.config.liveDurationMinutes * 60_000) {
                                if (this.solana.canTradeReal()) {
                                    this.addLog(`[AUTO-SELL] ${pos.symbol}: live duration ${this.config.liveDurationMinutes}m elapsed.`);
                                    await this.executeSell(addr, 100, `Live Duration Elapsed (${this.config.liveDurationMinutes}m)`);
                                }
                                continue;
                            }
                        }

                        const effectiveStopLossPct = this.getEffectiveStopLossPct(pos.source);
                        const isTPReached = profitPct >= this.config.takeProfit;
                        const isSLReached = profitPct <= -effectiveStopLossPct;

                        // SMART TRAILING STOP LOGIC
                        const bufferPct = this.config.trailingBufferPct || 15;
                        const bufferMultiplier = 1 - (bufferPct / 100);

                        if (isTPReached && !pos.trailingStopActive) {
                            pos.trailingStopActive = true;
                            pos.highestPrice = dexData.price;
                            pos.trailingStopPrice = dexData.price * bufferMultiplier;
                            this.addLog(`[SMART-TRAILING] Activated for ${pos.symbol} at $${dexData.price.toFixed(8)} (TP ${profitPct.toFixed(2)}%). Initial SL: $${pos.trailingStopPrice.toFixed(8)} (${bufferPct}% buffer)`);
                        }

                        if (pos.trailingStopActive) {
                            // Update highest price and trailing stop
                            if (dexData.price > (pos.highestPrice || 0)) {
                                pos.highestPrice = dexData.price;
                                pos.trailingStopPrice = dexData.price * bufferMultiplier;
                            }

                            // Check if price hit trailing stop
                            if (dexData.price <= (pos.trailingStopPrice || 0)) {
                                if (this.solana.canTradeReal()) {
                                    const trailingProfit = ((dexData.price - pos.entryPrice) / pos.entryPrice) * 100;
                                    this.addLog(`[SMART-TRAILING] SL hit for ${pos.symbol} at $${dexData.price.toFixed(8)} (Final Profit: ${trailingProfit.toFixed(2)}%). Selling.`);
                                    await this.executeSell(addr, 100, 'Smart Trailing Stop');
                                    continue;
                                }
                            }
                        }

                        if ((isTPReached && !pos.trailingStopActive) || isSLReached) {
                            if (this.solana.canTradeReal()) {
                                if (isSLReached) {
                                    const stopLossReason = effectiveStopLossPct < this.config.stopLoss
                                        ? `Stop Loss (Hot Hard Cap ${effectiveStopLossPct.toFixed(2)}%)`
                                        : 'Stop Loss';
                                    await this.executeSell(addr, 100, stopLossReason);
                                    continue;
                                }

                                if (isTPReached && !pos.trailingStopActive) {
                                    // This branch is now only reached if trailing stop couldn't be activated for some reason
                                    await this.executeSell(addr, 100, 'Take Profit');
                                    continue;
                                }
                            }
                        }

                        const momentumExit = this.shouldAutoSellForMomentumWeakening(pos, dexData);
                        if (momentumExit.shouldSell && this.solana.canTradeReal()) {
                            this.addLog(`[AUTO-SELL] ${pos.symbol}: ${momentumExit.reason}`);
                            await this.executeSell(addr, 100, momentumExit.reason || 'Auto Sell: Momentum Weakening');
                            continue;
                        }

                        if (this.shouldAutoSellForNoMovement(pos)) {
                            if (this.solana.canTradeReal()) {
                                this.addLog(
                                    `[AUTO-SELL] ${pos.symbol}: no movement detected for ${this.getNoMovementWindowMinutes()} minutes. Max move ${(
                                        pos.maxObservedAbsMovePct || 0
                                    ).toFixed(2)}% < ${this.noMovementSellThresholdPct.toFixed(2)}%.`
                                );
                                await this.executeSell(addr, 100, 'Auto Sell: No Movement');
                            }
                        }
                    }
                }
                const persistNow = shouldPersistPositions && ((Date.now() - this.lastPositionsPersistAt) >= this.positionsPersistMinIntervalMs);
                if (persistNow) {
                    await this.persistPositions();
                    this.lastPositionsPersistAt = Date.now();
                }
                await this.refreshSimulatedPreBuyPositions();
            } finally {
                this.isPriceMonitorTickRunning = false;
            }
        }, this.positionPricePollIntervalMs);
    }

    private startRpcHealthMonitor() {
        const checkHealth = async () => {
            const result = await this.solana.probeRpcHealth();
            if (!result.ok) {
                if (!this.rpcHealthWasFailing) {
                    this.addLog(`[RPC] Health check failed: ${result.error || 'Unknown error'}`);
                }
                this.rpcHealthWasFailing = true;
                return;
            }

            if (this.rpcHealthWasFailing) {
                this.addLog(`[RPC] Health check recovered at slot ${result.slot ?? 'n/a'}.`);
            }
            this.rpcHealthWasFailing = false;
        };

        void checkHealth();
        setInterval(() => {
            void checkHealth();
        }, this.rpcHealthCheckIntervalMs);
    }

    public async syncAiMode(force: boolean = false): Promise<boolean> {
        this.config.aiMode = this.normalizeAiMode(this.config.aiMode);

        const response = await this.ai.setMode(this.config.aiMode);
        if (response) {
            this.aiRuntimeStatus = response;
            this.lastAiRuntimeSyncAt = Date.now();
            return true;
        }

        if (force) {
            this.aiRuntimeStatus = {
                ...this.aiRuntimeStatus,
                current_mode: this.config.aiMode
            };
        }

        return false;
    }

    private async refreshAiRuntimeState(force: boolean = false) {
        const now = Date.now();
        if (!force && (now - this.lastAiRuntimeSyncAt) < 5000) {
            return;
        }

        const runtimeStatus = await this.ai.getRuntimeStatus();
        if (runtimeStatus.status === 'ok') {
            this.aiRuntimeStatus = runtimeStatus;
        } else {
            this.aiRuntimeStatus = {
                ...this.aiRuntimeStatus,
                status: 'offline',
                current_mode: this.config.aiMode
            };
        }

        this.lastAiRuntimeSyncAt = now;
    }

    public async refreshRuntimeState(forceAiSync: boolean = false) {
        try {
            const walletStatus = await this.solana.getWalletStatus();
            await this.refreshSolUsdPrice();
            await this.normalizeClosedTradesIfNeeded();
            await this.normalizeLastStopSummaryIfNeeded();
            await this.refreshAiRuntimeState(forceAiSync);
            this.config.tradingEnabled = this.solana.isTradingEnabled();
            this.solBalance = walletStatus.solBalance;
            if (walletStatus.signerLoaded) {
                this.balanceLabel = walletStatus.canTrade ? 'Live Wallet Balance' : 'Wallet Balance';
                this.walletAddress = walletStatus.address;
                // DO NOT overwrite virtualBalance with real balance here
            } else {
                this.balanceLabel = 'Virtual Balance';
                this.walletAddress = null;
            }

            this.lastUpdate = Date.now();
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            this.addLog(`[RUNTIME] Failed to sync wallet state: ${message}`);
        }
    }

    private async syncTrackedPositions() {
        if (!this.solana.hasSigner() || this.positionManager.getAllPositions().length === 0) {
            return;
        }

        let changed = false;

        for (const pos of this.positionManager.getAllPositions()) {
            const address = pos.address;
            try {
                const tokenBalance = await this.solana.getTokenBalance(address);
                if (tokenBalance.amountUi <= 0) {
                    this.positionManager.removePosition(address);
                    this.addLog(`[SYNC] Removed ${pos.symbol} because on-chain balance is now zero.`);
                    changed = true;
                    continue;
                }

                pos.amount = tokenBalance.amountUi;
                pos.lastSyncedAt = Date.now();
                this.positionManager.addPosition(pos);
                changed = true;
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Unknown error';
                this.addLog(`[SYNC] Failed to refresh ${pos.symbol}: ${message}`);
            }
        }

        if (changed) {
            await this.persistPositions();
        }
    }

    private async loadPersistedConfig() {
        try {
            const raw = await fs.readFile(CONFIG_STATE_PATH, 'utf8');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') {
                return;
            }

            const nextTradingEnabled = typeof parsed.tradingEnabled === 'boolean'
                ? parsed.tradingEnabled
                : this.solana.isTradingEnabled();

            this.solana.setTradingEnabled(nextTradingEnabled);
            this.botStarted = nextTradingEnabled;
            this.config = {
                ...this.config,
                ...parsed,
                simulationMode: typeof (parsed as { simulationMode?: unknown }).simulationMode === 'boolean'
                    ? (parsed as { simulationMode: boolean }).simulationMode
                    : this.config.simulationMode,
                simulationDurationMinutes: this.normalizeNumber(
                    (parsed as { simulationDurationMinutes?: unknown }).simulationDurationMinutes ?? this.config.simulationDurationMinutes,
                    this.simulationDurationDefaultMinutes,
                    1,
                    24 * 60
                ),
                simulationStopLossPct: this.normalizeNumber(
                    (parsed as { simulationStopLossPct?: unknown }).simulationStopLossPct ?? (parsed as { simulationCutLossPct?: unknown }).simulationCutLossPct ?? this.config.simulationStopLossPct,
                    this.config.simulationStopLossPct,
                    1,
                    95
                ),
                simulationTakeProfitPct: this.normalizeNumber(
                    (parsed as { simulationTakeProfitPct?: unknown }).simulationTakeProfitPct ?? this.config.simulationTakeProfitPct,
                    this.config.simulationTakeProfitPct,
                    1,
                    2000
                ),
                simulationBuyAmount: this.normalizeNumber(
                    (parsed as { simulationBuyAmount?: unknown }).simulationBuyAmount ?? this.config.simulationBuyAmount,
                    this.config.simulationBuyAmount,
                    0.001
                ),
                virtualBalance: this.normalizeNumber(
                    (parsed as { virtualBalance?: unknown }).virtualBalance ?? this.config.virtualBalance,
                    this.config.virtualBalance,
                    0
                ),
                buyAmount: this.normalizeNumber(
                    (parsed as { buyAmount?: unknown }).buyAmount ?? this.config.buyAmount,
                    this.config.buyAmount,
                    0.001
                ),
                takeProfit: this.normalizeNumber(
                    (parsed as { takeProfit?: unknown }).takeProfit ?? this.config.takeProfit,
                    this.config.takeProfit,
                    1
                ),
                stopLoss: this.normalizeNumber(
                    (parsed as { stopLoss?: unknown }).stopLoss ?? this.config.stopLoss,
                    this.config.stopLoss,
                    1
                ),
                aiMode: this.normalizeAiMode((parsed as { aiMode?: unknown }).aiMode),
                snipingProfile: this.normalizeSnipingProfile((parsed as { snipingProfile?: unknown }).snipingProfile),
                tradingEnabled: this.solana.isTradingEnabled(),
                // Normalize Dynamic Rules
                minLiquidityUsd: this.normalizeNumber(parsed.minLiquidityUsd ?? this.config.minLiquidityUsd, this.config.minLiquidityUsd, 100),
                minVolume24hUsd: this.normalizeNumber(parsed.minVolume24hUsd ?? this.config.minVolume24hUsd, this.config.minVolume24hUsd, 100),
                minVolume5mUsd: this.normalizeNumber(parsed.minVolume5mUsd ?? this.config.minVolume5mUsd, this.config.minVolume5mUsd, 50),
                maxTokenAgeHours: this.normalizeNumber(parsed.maxTokenAgeHours ?? this.config.maxTokenAgeHours, this.config.maxTokenAgeHours, 0.1),
                minMarketCapUsd: this.normalizeNumber(parsed.minMarketCapUsd ?? parsed.minMCap ?? this.config.minMarketCapUsd, this.config.minMarketCapUsd, 1000),
                maxMarketCapUsd: this.normalizeNumber(parsed.maxMarketCapUsd ?? parsed.maxMCap ?? this.config.maxMarketCapUsd, this.config.maxMarketCapUsd, 5000),
                simulationMaxBuys: this.normalizeNumber(parsed.simulationMaxBuys ?? this.config.simulationMaxBuys, this.config.simulationMaxBuys, 1),
                simulationMaxTokenAgeHours: this.normalizeNumber(parsed.simulationMaxTokenAgeHours ?? this.config.simulationMaxTokenAgeHours, this.config.simulationMaxTokenAgeHours, 1),
                simulationMinVolumeUsd: this.normalizeNumber(parsed.simulationMinVolumeUsd ?? this.config.simulationMinVolumeUsd, this.config.simulationMinVolumeUsd, 100),
                simulationMinVolume5mUsd: this.normalizeNumber(parsed.simulationMinVolume5mUsd ?? this.config.simulationMinVolume5mUsd, this.config.simulationMinVolume5mUsd, 10),
                simulationPreviousBuysOnly: typeof parsed.simulationPreviousBuysOnly === 'boolean' ? parsed.simulationPreviousBuysOnly : this.config.simulationPreviousBuysOnly,
                preBuySimulationMinutes: this.normalizeNumber(parsed.preBuySimulationMinutes ?? this.config.preBuySimulationMinutes, this.config.preBuySimulationMinutes, 0),
                snipingEnabled: typeof parsed.snipingEnabled === 'boolean' ? parsed.snipingEnabled : this.config.snipingEnabled
            };

            // SECURITY: If virtualBalance is suspicious (likely real SOL was leaked), reset it to default 1.0
            if (this.config.virtualBalance > 50 || this.config.virtualBalance <= 0) {
                this.config.virtualBalance = 1.0;
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            if (!message.includes('ENOENT')) {
                this.addLog(`[STATE] Failed to load config: ${message}`);
            }
        }
    }

    private async loadPersistedPositions() {
        if (!this.solana.hasSigner()) {
            this.positionManager.clear();
            return;
        }
        await this.stateManager.loadPositions();
    }

    private async loadPersistedTradeState() {
        const { closedTrades, lastStopSummary } = await this.stateManager.loadTradeState();
        this.closedTrades = closedTrades;
        this.lastStopSummary = lastStopSummary;
    }

    private async loadBoughtContractsState() {
        this.boughtContracts = await this.stateManager.loadBoughtContracts();
    }

    private async persistPositions() {
        await this.stateManager.savePositions();
    }

    private async persistTradeState() {
        await this.stateManager.saveTradeState(this.closedTrades, this.lastStopSummary);
    }

    private async persistBoughtContractsState() {
        await this.stateManager.saveBoughtContracts(this.boughtContracts);
    }

    private async rememberSimulationBoughtAddress(address: string) {
        if (this.simulationHistoricalBoughtAddresses.has(address)) return;
        this.simulationHistoricalBoughtAddresses.add(address);
        await this.stateManager.saveSimulationHistory(this.simulationHistoricalBoughtAddresses);
    }

    private async hydrateSimulationHistory() {
        this.simulationHistoricalBoughtAddresses = await this.stateManager.loadSimulationHistory();
    }

    private hasPreviouslyBoughtContract(address: string): boolean {
        return this.boughtContracts.has(address) || (this.isSimulationModeEnabled() && this.simulationHistoricalBoughtAddresses.has(address));
    }

    private async rememberBoughtContract(address: string) {
        if (this.boughtContracts.has(address)) {
            return;
        }

        this.boughtContracts.add(address);
        await this.persistBoughtContractsState();
    }

    private async persistConfig() {
        try {
            await fs.mkdir(path.dirname(CONFIG_STATE_PATH), { recursive: true });
            const payload = JSON.stringify({
                ...this.config,
                tradingEnabled: this.config.tradingEnabled
            }, null, 2);
            await fs.writeFile(CONFIG_STATE_PATH, payload, 'utf8');
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            this.addLog(`[STATE] Failed to persist config: ${message}`);
        }
    }

    public startCloseAllPositionsSequence() {
        if (this.isClosingAllPositions) {
            return;
        }

        this.isClosingAllPositions = true;
        this.addLog('[CONFIG] Disable trading requested. Closing all open positions...');

        this.closeAllPositionsPromise = this.closeAllOpenPositions()
            .catch(error => {
                const message = error instanceof Error ? error.message : 'Unknown error';
                this.addLog(`[CONFIG] Close-all sequence failed: ${message}`);
            })
            .finally(async () => {
                this.solana.setTradingEnabled(false);
                this.config.tradingEnabled = false;
                this.isClosingAllPositions = false;
                this.closeAllPositionsPromise = null;
                this.lastStopSummary = {
                    reason: 'Disable Trading',
                    timestamp: Date.now(),
                    summary: this.buildPnlSummary()
                };
                await this.persistConfig();
                await this.persistTradeState();
                await this.refreshRuntimeState();
                const totalPnlUsd = this.lastStopSummary.summary.totalPnlUsd;
                const totalPnlPct = this.lastStopSummary.summary.totalPnlPct;
                this.addLog(`[SUMMARY] Trading stopped. Total PNL ${totalPnlUsd >= 0 ? '+' : ''}$${totalPnlUsd.toFixed(4)} (${totalPnlPct >= 0 ? '+' : ''}${totalPnlPct.toFixed(2)}%).`);
                this.addLog('[CONFIG] Trading disabled. All possible positions have been processed and bot is now monitoring only.');
            });
    }

    public async closeAllOpenPositions() {
        // Clear all pending rechecks and simulation states first to prevent new buys during sell-off
        this.scheduledLaunchRechecks.forEach(timer => clearTimeout(timer));
        this.scheduledLaunchRechecks.clear();
        this.scheduledPreBuySimulationRechecks.forEach(timer => clearTimeout(timer));
        this.scheduledPreBuySimulationRechecks.clear();
        this.preBuySimulationObservedAt.clear();
        
        // Handle Simulated Positions separately if needed, but here we clear them to stop simulation activity
        this.simulatedPreBuyPositions.clear();

        const openPositions = this.positionManager.getAllPositions();
        if (!openPositions.length) {
            this.addLog('[CONFIG] No open positions to close.');
            return;
        }

        this.addLog(`[CONFIG] Starting SMART SELL-ALL sequence for ${openPositions.length} position(s)...`);

        const sellPromises = openPositions.map(async (position) => {
            if (!this.positionManager.hasPosition(position.address)) return;

            // Logic: If PNL > 10%, sell immediately.
            // If PNL <= 10% (including negative), wait 30s. If still not moving up, sell.
            
            if (position.profitPct >= 10) {
                this.addLog(`[SMART-SELL] ${position.symbol} has ${position.profitPct.toFixed(2)}% profit (>10%). Selling immediately.`);
                await this.executeSell(position.address, 100, 'Smart Sell All (Profit > 10%)');
            } else {
                this.addLog(`[SMART-SELL] ${position.symbol} profit is ${position.profitPct.toFixed(2)}% (<=10%). Waiting 30s for recovery...`);
                
                const initialPrice = position.currentPrice || position.entryPrice;
                
                // Wait 30 seconds
                await new Promise(resolve => setTimeout(resolve, 30000));
                
                // Refresh position data
                const updatedPos = this.positionManager.getPosition(position.address);
                if (!updatedPos) return;

                const currentPrice = updatedPos.currentPrice || updatedPos.entryPrice;
                
                if (currentPrice > initialPrice) {
                    this.addLog(`[SMART-SELL] ${updatedPos.symbol} price improved during wait. Selling now to lock in better price.`);
                } else {
                    this.addLog(`[SMART-SELL] ${updatedPos.symbol} price stagnant or down after 30s. Executing exit.`);
                }
                
                await this.executeSell(updatedPos.address, 100, 'Smart Sell All (30s Timeout)');
            }
        });

        await Promise.all(sellPromises);
        this.addLog('[CONFIG] Smart Sell-All sequence completed.');
    }

    private getBuyOpportunities(): BuyOpportunity[] {
        return Array.from(this.buyOpportunities.values())
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 12);
    }

    private getHot8hPriorityScore(candidate: Hot8hCandidate): number {
        const score = Number(candidate.score || 0);
        const momentum = Number(candidate.momentumScore || 0);
        const volume24h = Number(candidate.volume24h || 0);
        const volume5m = Number(candidate.volume5m || 0);
        const txns24h = Number(candidate.txns24h || 0);
        const txns5m = Number(candidate.txns5m || 0);
        const buyPressure = Number(candidate.buySellRatio5m || 0);
        const ageHours = typeof candidate.ageHours === 'number' ? candidate.ageHours : 8;
        const freshnessBoost = Math.max(0, 80 - Math.round(ageHours * 9));

        return (score * 100)
            + (momentum * 40)
            + Math.min(240, volume24h / 2000)
            + Math.min(260, volume5m / 120)
            + Math.min(160, txns24h * 1.5)
            + Math.min(180, txns5m * 8)
            + (buyPressure * 85)
            + freshnessBoost;
    }

    private shouldIncludeHot8hCandidate(candidate: Hot8hCandidate): boolean {
        const ageHours = candidate.ageHours;
        if (typeof ageHours !== 'number' || !Number.isFinite(ageHours) || ageHours > 8) {
            return false;
        }

        const volume24h = Number(candidate.volume24h || 0);
        const txns24h = Number(candidate.txns24h || 0);
        const volume5m = Number(candidate.volume5m || 0);
        const txns5m = Number(candidate.txns5m || 0);
        const momentum = Number(candidate.momentumScore || 0);
        const buyPressure = Number(candidate.buySellRatio5m || 0);
        const score = Number(candidate.score || 0);

        const strong24h = volume24h >= Math.max(5000, this.hotTokenMinVolumeUsd * 0.2) && txns24h >= Math.max(30, this.hotTokenMinTxns24h * 0.3);
        const strong5m = volume5m >= Math.max(1000, this.hotLaunchMinVolume5mUsd * 0.45) && txns5m >= Math.max(6, this.hotLaunchMinTxns5m * 0.55);
        const strongMomentum = momentum >= Math.max(45, this.hotTokenMinMomentumScore - 5) && buyPressure >= Math.max(1, this.hotLaunchMinBuySellRatio - 0.15);
        const scoreSupported = score >= Math.max(12, this.config.minAiScore - 1);

        return (strong24h && (strong5m || strongMomentum))
            || (strong5m && strongMomentum)
            || (strongMomentum && scoreSupported);
    }

    public upsertHot8hCandidate(candidate: Hot8hCandidate) {
        if (!candidate.address) {
            return;
        }

        const sourceTags = Array.isArray(candidate.sourceTags)
            ? candidate.sourceTags.filter(Boolean)
            : (candidate.source ? [candidate.source] : []);
        const normalized: Hot8hCandidate = {
            ...candidate,
            sourceTags: Array.from(new Set(sourceTags)),
            timestamp: Number(candidate.timestamp || Date.now())
        };

        const existing = this.hot8hCandidates.get(candidate.address);
        if (existing) {
            const merged: Hot8hCandidate = {
                ...existing,
                ...normalized,
                source: normalized.source || existing.source,
                sourceTags: Array.from(new Set([...(existing.sourceTags || []), ...(normalized.sourceTags || [])])),
                signalLabels: Array.from(new Set([...(existing.signalLabels || []), ...(normalized.signalLabels || [])])),
                timestamp: Math.max(Number(existing.timestamp || 0), Number(normalized.timestamp || 0)),
                score: Math.max(Number(existing.score || 0), Number(normalized.score || 0))
            };
            this.hot8hCandidates.set(candidate.address, merged);
        } else {
            this.hot8hCandidates.set(candidate.address, normalized);
        }

        const trimmed = Array.from(this.hot8hCandidates.values())
            .filter(item => this.shouldIncludeHot8hCandidate(item))
            .sort((a, b) => this.getHot8hPriorityScore(b) - this.getHot8hPriorityScore(a))
            .slice(0, 36);
        this.hot8hCandidates = new Map(trimmed.map(item => [item.address, item]));
    }

    private syncHot8hCandidateFromOpportunity(opportunity: BuyOpportunity) {
        const sourceTags = [opportunity.source];
        this.upsertHot8hCandidate({
            address: opportunity.address,
            symbol: opportunity.symbol,
            name: opportunity.name,
            source: opportunity.source,
            sourceTags,
            timestamp: opportunity.timestamp || Date.now(),
            price: opportunity.price,
            volume24h: opportunity.volume24h,
            txns24h: opportunity.txns24h,
            volume5m: opportunity.volume5m,
            txns5m: opportunity.txns5m,
            buySellRatio5m: opportunity.buySellRatio5m,
            momentumScore: opportunity.momentumScore,
            ageHours: opportunity.ageHours,
            marketCapUsd: opportunity.marketCapUsd,
            fdvUsd: opportunity.fdvUsd,
            score: opportunity.score,
            riskLevel: opportunity.riskLevel,
            status: opportunity.status,
            message: opportunity.message,
            signalLabels: opportunity.signalLabels || [],
            preBuySimulationMinutes: opportunity.preBuySimulationMinutes,
            preBuySimulationRemainingMs: opportunity.preBuySimulationRemainingMs,
            preBuySimulationStartedAt: opportunity.preBuySimulationStartedAt,
            preBuySimulationStatus: opportunity.preBuySimulationStatus
        });
    }

    private getHot8hCandidates(): Hot8hCandidate[] {
        const mergedCandidates = Array.from(this.hot8hCandidates.values()).map(candidate => {
            const audit = this.opportunityAuditByAddress.get(candidate.address);
            if (!audit) {
                return candidate;
            }

            return {
                ...candidate,
                source: audit.source || candidate.source,
                sourceTags: Array.from(new Set([...(candidate.sourceTags || []), ...(audit.source ? [audit.source] : [])])),
                score: Math.max(Number(candidate.score || 0), Number(audit.score || 0)),
                riskLevel: audit.riskLevel || candidate.riskLevel,
                status: audit.status || candidate.status,
                message: audit.message || candidate.message,
                timestamp: Math.max(Number(candidate.timestamp || 0), Number(audit.timestamp || 0)),
                preBuySimulationMinutes: audit.preBuySimulationMinutes ?? candidate.preBuySimulationMinutes,
                preBuySimulationRemainingMs: audit.preBuySimulationRemainingMs ?? candidate.preBuySimulationRemainingMs,
                preBuySimulationStartedAt: audit.preBuySimulationStartedAt ?? candidate.preBuySimulationStartedAt,
                preBuySimulationStatus: audit.preBuySimulationStatus ?? candidate.preBuySimulationStatus
            };
        });

        return mergedCandidates
            .filter(item => this.shouldIncludeHot8hCandidate(item))
            .sort((a, b) => this.getHot8hPriorityScore(b) - this.getHot8hPriorityScore(a))
            .slice(0, 12);
    }

    private getRecentClosedTrades(): ClosedTrade[] {
        return [...this.closedTrades]
            .sort((a, b) => b.sellTimestamp - a.sellTimestamp);
    }

    public upsertBuyOpportunity(opportunity: BuyOpportunity) {
        if (!this.botStarted) {
            return;
        }
        this.opportunityAuditByAddress.set(opportunity.address, opportunity);
        const auditSorted = Array.from(this.opportunityAuditByAddress.values())
            .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
            .slice(0, this.opportunityAuditMaxEntries);
        this.opportunityAuditByAddress = new Map(auditSorted.map(item => [item.address, item]));

        this.buyOpportunities.set(opportunity.address, opportunity);
        const sorted = Array.from(this.buyOpportunities.values())
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 50);
        this.buyOpportunities = new Map(sorted.map(item => [item.address, item]));
        this.syncHot8hCandidateFromOpportunity(opportunity);
    }

    private recordClosedTrade(trade: ClosedTrade) {
        this.closedTrades.unshift(trade);
        if (this.closedTrades.length > this.maxTradeHistoryEntries) {
            this.closedTrades = this.closedTrades.slice(0, this.maxTradeHistoryEntries);
        }

        // Persist to SQLite
        BotDatabase.addClosedTrade(trade);

        if (this.maxConsecutiveLosses > 0 && this.consecutiveLossCooldownMs > 0) {
            const consecutiveLosses = this.getConsecutiveLossCount();
            if (consecutiveLosses >= this.maxConsecutiveLosses) {
                const nextPauseUntil = Date.now() + this.consecutiveLossCooldownMs;
                if (nextPauseUntil > this.tradingPausedUntil) {
                    this.tradingPausedUntil = nextPauseUntil;
                    this.addLog(
                        `[RISK-GUARD] Cooldown active for ${Math.round(this.consecutiveLossCooldownMs / 60_000)}m due to ${consecutiveLosses} consecutive losses.`
                    );
                }
            }
        }

        this.lastUpdate = Date.now();
    }

    private buildPnlSummary(): PnlSummary {
        return this.pnlCalculator.buildPnlSummary(this.closedTrades);
    }

    private getTodayRealizedPnlUsd(now: number = Date.now()): number {
        return calculateTodayRealizedPnlUsd(this.closedTrades, now);
    }

    private getConsecutiveLossCount(): number {
        return calculateConsecutiveLosses(this.closedTrades);
    }

    private getActiveRiskRestriction(now: number = Date.now()): string | null {
        if (this.tradingPausedUntil > now) {
            const minutesLeft = Math.max(1, Math.ceil((this.tradingPausedUntil - now) / 60_000));
            return `Trading cooldown still active for ${minutesLeft} minutes due to consecutive losses.`;
        }

        if (this.positionManager.getAllPositions().length >= this.maxOpenPositions) {
            return `Active position limit reached (${this.positionManager.getAllPositions().length}/${this.maxOpenPositions}).`;
        }

        if (this.maxDailyLossUsd > 0) {
            const todayPnlUsd = this.getTodayRealizedPnlUsd(now);
            if (todayPnlUsd <= -this.maxDailyLossUsd) {
                return `Daily loss limit reached: ${todayPnlUsd.toFixed(2)} USD (limit -${this.maxDailyLossUsd.toFixed(2)} USD).`;
            }
        }

        if (this.maxConsecutiveLosses > 0) {
            const consecutiveLosses = this.getConsecutiveLossCount();
            if (consecutiveLosses >= this.maxConsecutiveLosses) {
                return `Consecutive losses reached ${consecutiveLosses} trades (limit ${this.maxConsecutiveLosses}).`;
            }
        }

        return null;
    }

    private evaluateBuyOpportunity(
        walletStatus: Awaited<ReturnType<SolanaService['getWalletStatus']>>,
        requiredSol: number,
        tokenAddress: string,
        dexData: DexMarketData,
        source: string,
        score: number,
        riskLevel: string
    ): BuyOpportunityEvaluation {
        if (this.isClosingAllPositions) {
            return {
                status: 'TRADING_DISABLED',
                message: 'Closing all positions before entering monitoring-only mode.',
                availableSol: walletStatus.solBalance
            };
        }

        if (this.isSimulationModeEnabled()) {
            return {
                status: 'READY_TO_BUY',
                message: 'Simulation mode active: buy executed virtually and isolated from real trading rules.',
                availableSol: walletStatus.solBalance
            };
        }

        const riskRestriction = this.getActiveRiskRestriction();
        if (riskRestriction) {
            return {
                status: 'BUY_RESTRICTED',
                message: `Buy blocked by risk guard: ${riskRestriction}`,
                availableSol: walletStatus.solBalance
            };
        }

        const buyRestrictionMessage = this.getBuyRestrictionMessage(tokenAddress, dexData, source, score, riskLevel);
        if (buyRestrictionMessage) {
            return {
                status: 'BUY_RESTRICTED',
                message: buyRestrictionMessage,
                availableSol: walletStatus.solBalance
            };
        }

        if (!walletStatus.signerLoaded || !walletStatus.canTrade) {
            return {
                status: 'TRADING_DISABLED',
                message: walletStatus.signerLoaded
                    ? 'Trading active mode is not yet enabled.'
                    : 'Wallet signer is not yet active for on-chain transactions.',
                availableSol: walletStatus.solBalance
            };
        }

        if (walletStatus.solBalance < requiredSol) {
            return {
                status: 'INSUFFICIENT_BALANCE',
                message: `Insufficient balance for buy. Need ${requiredSol.toFixed(4)} SOL, available ${walletStatus.solBalance.toFixed(4)} SOL.`,
                availableSol: walletStatus.solBalance
            };
        }

        return {
            status: 'READY_TO_BUY',
            message: `Ready to Buy. Available balance ${walletStatus.solBalance.toFixed(4)} SOL.`,
            availableSol: walletStatus.solBalance
        };
    }

    private buildOpportunityMessage(
        evaluation: BuyOpportunityEvaluation,
        symbol: string,
        source: string,
        requiredSol: number
    ): string {
        if (evaluation.status === 'READY_TO_BUY') {
            if (this.isSimulationModeEnabled()) {
                return `Signal ${symbol} from ${source} will be executed as a simulation buy (without real trading rules).`;
            }
            return `AI signal for ${symbol} from ${source} passed. Wallet ready to execute buy.`;
        }

        if (evaluation.status === 'INSUFFICIENT_BALANCE') {
            const shortage = Math.max(0, requiredSol - evaluation.availableSol);
            return `AI signal for ${symbol} from ${source} passed, but balance is insufficient for buy. Short by ${shortage.toFixed(4)} SOL from required ${requiredSol.toFixed(4)} SOL.`;
        }

        if (evaluation.status === 'TRADING_DISABLED') {
            return `AI signal for ${symbol} from ${source} passed, but bot is not yet allowed to buy because active trading mode is off or signer is not ready.`;
        }

        if (evaluation.status === 'BUY_RESTRICTED') {
            return evaluation.message;
        }

        return evaluation.message;
    }

    private getBuyRestrictionMessage(tokenAddress: string, dexData: DexMarketData, source: string, score: number, riskLevel: string): string | null {
        const observedAt = this.liveLaunchObservedAt.get(this.buildLaunchTrackingKey(tokenAddress, source));
        const effectiveAgeHours = this.marketData.getEffectiveTokenAgeHours(dexData, observedAt);

        if (typeof effectiveAgeHours === 'number' && effectiveAgeHours > this.maxBuyTokenAgeHours) {
            return `AI signal for ${dexData.symbol} from ${source} passed, but buy blocked because coin age (${effectiveAgeHours.toFixed(2)}h) exceeds your BUY limit of ${this.maxBuyTokenAgeHours.toFixed(2)}h.`;
        }

        if (typeof effectiveAgeHours !== 'number' || Number.isNaN(effectiveAgeHours)) {
            if (this.marketData.isSnipingSource(source)) {
                const thresholds = this.getLaunchAwareSnipingThresholds(dexData, tokenAddress, source);
                const unknownAgeMomentumPass = score >= thresholds.minAiScore
                    && (dexData.momentumScore ?? 0) >= Math.max(50, this.hotTokenMinMomentumScore - 5)
                    && (dexData.volume5m ?? 0) >= Math.max(1000, this.hotLaunchMinVolume5mUsd * 0.5)
                    && (dexData.txns5m ?? 0) >= Math.max(5, Math.round(this.hotLaunchMinTxns5m * 0.5));
                if (unknownAgeMomentumPass) {
                    this.addLog(`[BUY-GATE] ${dexData.symbol}: unknown age tolerated due to strong momentum snapshot.`);
                    return null;
                }
            }
            return `AI signal for ${dexData.symbol} from ${source} passed, but buy blocked because coin age cannot be validated. Bot only buys if launch age is verified <= ${this.maxBuyTokenAgeHours} hours.`;
        }

        if (effectiveAgeHours > this.maxBuyTokenAgeHours) {
            return `AI signal for ${dexData.symbol} from ${source} passed, but buy blocked because coin age ${effectiveAgeHours.toFixed(1)} hours exceeds the limit of ${this.maxBuyTokenAgeHours} hours.`;
        }

        if (riskLevel === 'HIGH' && !this.config.highRiskEnabled && !this.marketData.isSnipingSource(source)) {
            return `AI signal for ${dexData.symbol} from ${source} blocked because it is classified as HIGH risk.`;
        }

        const capBasis = typeof dexData.marketCapUsd === 'number' && dexData.marketCapUsd > 0
            ? { label: 'market cap', value: dexData.marketCapUsd }
            : typeof dexData.fdvUsd === 'number' && dexData.fdvUsd > 0
                ? { label: 'FDV', value: dexData.fdvUsd }
                : null;

        if (capBasis && capBasis.value < this.minBuyCapUsd) {
            return `AI signal for ${dexData.symbol} from ${source} passed, but buy blocked because ${capBasis.label} $${Math.round(capBasis.value).toLocaleString()} is below the minimum limit of $${Math.round(this.minBuyCapUsd).toLocaleString()}.`;
        }

        if (capBasis && capBasis.value > this.maxBuyCapUsd) {
            return `AI signal for ${dexData.symbol} from ${source} passed, but buy blocked because ${capBasis.label} $${Math.round(capBasis.value).toLocaleString()} exceeds the limit of $${Math.round(this.maxBuyCapUsd).toLocaleString()}.`;
        }

        if (this.marketData.isSnipingSource(source)) {
            const thresholds = this.getLaunchAwareSnipingThresholds(dexData, tokenAddress, source);
            const scoreOk = score >= thresholds.minAiScore;
            const volume24hOk = (dexData.volume24h ?? 0) >= thresholds.minVolumeUsd;
            const txns24hOk = (dexData.txns24h ?? 0) >= thresholds.minTxns24h;
            const volume5mOk = (dexData.volume5m ?? 0) >= this.hotLaunchMinVolume5mUsd;
            const txns5mOk = (dexData.txns5m ?? 0) >= this.hotLaunchMinTxns5m;
            const buyPressureOk = (dexData.buySellRatio5m ?? 0) >= this.hotLaunchMinBuySellRatio;

            let gatePoints = 0;
            if (scoreOk) gatePoints += 2;
            if (volume24hOk) gatePoints += 1;
            if (txns24hOk) gatePoints += 1;
            if (volume5mOk) gatePoints += 1.5;
            if (txns5mOk) gatePoints += 1;
            if (buyPressureOk) gatePoints += 1.5;

            const minGatePoints = thresholds.profile === 'safety'
                ? 5
                : thresholds.profile === 'balanced'
                    ? 4
                    : 3.5;

            const riskRankTooHigh = this.getRiskRank(riskLevel) > this.getRiskRank(thresholds.maxRiskLevel);
            const strongMomentumOverride = score >= (thresholds.minAiScore + 8)
                && (dexData.momentumScore ?? 0) >= 68
                && (dexData.buySellRatio5m ?? 0) >= Math.max(this.hotLaunchMinBuySellRatio, 1.2);

            if (riskRankTooHigh && !strongMomentumOverride) {
                return `Sniping signal for ${dexData.symbol} blocked because risk ${riskLevel} exceeds the limit for ${thresholds.profile.toUpperCase()} mode (${thresholds.maxRiskLevel}). ${this.buildSnipingGateDebug(dexData, thresholds, score, riskLevel)}`;
            }

            if (gatePoints < minGatePoints) {
                return `Sniping signal for ${dexData.symbol} blocked because signal is not yet mature enough (${gatePoints.toFixed(1)}/${minGatePoints} points). ${this.buildSnipingGateDebug(dexData, thresholds, score, riskLevel)}`;
            }
        }

        return null;
    }

    public wasRecentlyDiscovered(discoveryKey: string): boolean {
        this.cleanupRecentDiscoveries();
        const timestamp = this.recentDiscoveries.get(discoveryKey);
        return typeof timestamp === 'number' && (Date.now() - timestamp) < this.discoveryCooldownMs;
    }

    public markDiscovery(discoveryKey: string) {
        this.cleanupRecentDiscoveries();
        this.recentDiscoveries.set(discoveryKey, Date.now());
    }

    private cleanupRecentDiscoveries() {
        const cutoff = Date.now() - this.discoveryCooldownMs;
        for (const [key, timestamp] of this.recentDiscoveries.entries()) {
            if (timestamp < cutoff) {
                this.recentDiscoveries.delete(key);
            }
        }
    }

    private isMomentumLikeSource(source: string): boolean {
        return source === 'Momentum' || source.startsWith('Hot (');
    }

    private isHotLaunchSource(source: string): boolean {
        return this.marketData.isSnipingSource(source) || source.startsWith('Hot (');
    }

    private getEffectiveMinAiScore(source: string): number {
        if (this.isHotLaunchSource(source)) {
            return Math.max(this.config.minAiScore, this.hotLaunchMinScoreFloor);
        }
        return this.config.minAiScore;
    }

    private getEffectiveStopLossPct(source?: string): number {
        if (!source) {
            return this.config.stopLoss;
        }
        if (this.isHotLaunchSource(source)) {
            return Math.min(this.config.stopLoss, this.hotLaunchHardStopLossPct);
        }
        return this.config.stopLoss;
    }

    private shouldUseSnipingAi(source: string): boolean {
        return this.marketData.isSnipingSource(source);
    }

    private buildTokenSafetyAssessment(dexData: DexMarketData, tokenAddress: string, source: string): {
        blocked: boolean;
        reason: string;
        dexData: DexMarketData;
    } {
        const observedAt = this.liveLaunchObservedAt.get(this.buildLaunchTrackingKey(tokenAddress, source));
        const ageHours = this.marketData.getEffectiveTokenAgeHours(dexData, observedAt);
        const txns24h = dexData.txns24h ?? 0;
        const volume24h = dexData.volume24h ?? 0;
        const liquidityUsd = dexData.liquidity;
        const fdvUsd = dexData.fdvUsd ?? 0;
        const priceChange24h = Math.abs(dexData.priceChange24h ?? 0);
        const priceChange5m = dexData.priceChange5m ?? 0;
        const socialLinks = dexData.socialLinks || {};
        const boostsActive = dexData.boostsActive ?? 0;
        const buys5m = dexData.buys5m ?? 0;
        const sells5m = dexData.sells5m ?? 0;
        const txns5m = dexData.txns5m ?? (buys5m + sells5m);
        const volume5m = dexData.volume5m ?? 0;
        const buySellRatio5m = dexData.buySellRatio5m ?? (sells5m > 0 ? buys5m / sells5m : buys5m > 0 ? buys5m : 0);
        const socialPresenceScore = dexData.socialPresenceScore ?? 0;
        const communityScore = Math.min(
            100,
            Math.round(
                (socialPresenceScore * 0.45)
                + Math.min(35, txns24h / 2)
                + Math.min(20, liquidityUsd / 500)
            )
        );

        const normalizedDexData: DexMarketData = {
            ...dexData,
            ...(ageHours !== null ? { ageHours } : {}),
            socialLinks,
            boostsActive,
            socialPresenceScore,
            communityScore,
            txns5m,
            buySellRatio5m
        };

        const block = (reason: string, securityValidationStatus: string) => ({
            blocked: true,
            reason,
            dexData: {
                ...normalizedDexData,
                securityValidationStatus
            }
        });

        // --- RUGPULL & SAFETY FILTERS ---
        
        // 1. Minimum Liquidity Check
        const absMinLiquidity = this.config.liquidityFilterMode === 'conservative' ? 1500 : 600;
        if (liquidityUsd < absMinLiquidity) {
            return block(`Signal ${dexData.symbol} blocked: Liquidity $${Math.round(liquidityUsd).toLocaleString()} is below limit of $${absMinLiquidity}.`, 'heuristic_risky');
        }

        // 2. High FDV/Liquidity Ratio (Classic Rugpull Indicator)
        // If FDV is 100x higher than Liquidity, the developer can easily drain the pool.
        if (fdvUsd > 0 && liquidityUsd > 0) {
            const ratio = fdvUsd / liquidityUsd;
            if (ratio > 100 && (ageHours ?? 0) > 0.05) {
                return block(`Signal ${dexData.symbol} blocked: Extremely high FDV/Liquidity ratio (${Math.round(ratio)}x). High rugpull risk.`, 'heuristic_risky');
            }
        }

        // 3. Social Presence Check (Anti-Ghost Token)
        // If a token has been around for >15 mins and has NO social links, it's very likely a rug.
        if ((ageHours ?? 0) > 0.25 && Object.keys(socialLinks).length === 0) {
            return block(`Signal ${dexData.symbol} blocked: No social presence found for established token. Likely a ghost/rug token.`, 'heuristic_ghost');
        }

        // 4. Wash Trading & Volume Manipulation
        // If 5m Volume is > 90% of total Liquidity, it's almost certainly wash-trading bots.
        if (volume5m > liquidityUsd * 0.9 && (ageHours ?? 0) < 1) {
            return block(`Signal ${dexData.symbol} blocked: Extreme Wash-Trading Risk (Vol/Liq ratio too high).`, 'heuristic_manipulated');
        }

        // 5. Ghost Trading (High Price Change, Low Txns)
        if (priceChange24h > 1000 && txns24h < 40) {
            return block(`Signal ${dexData.symbol} blocked: Suspicious price action with very low transaction volume.`, 'heuristic_risky');
        }

        // 6. Early Dump Detection
        if (txns5m >= 10 && buySellRatio5m < 0.3 && priceChange5m < -10) {
            return block(`Signal ${dexData.symbol} blocked: Sharp early dump detected (High sell pressure).`, 'heuristic_dump');
        }

        // 7. Holder Count Validation (if available)
        if (typeof normalizedDexData.holderCount === 'number' && normalizedDexData.holderCount > 0 && normalizedDexData.holderCount < 20 && txns24h > 50) {
            return block(`Signal ${dexData.symbol} blocked: Extremely low holder count (${normalizedDexData.holderCount}) relative to trading activity.`, 'heuristic_risky');
        }

        const securityValidationStatus = socialPresenceScore >= 40 && liquidityUsd >= 3000 && txns24h >= 20
            ? 'heuristic_supported'
            : 'unverified';

        return {
            blocked: false,
            reason: '',
            dexData: {
                ...normalizedDexData,
                securityValidationStatus
            }
        };
    }

    private buildDexDescription(dexData: DexMarketData): string {
        const parts: string[] = [`security_validation=${dexData.securityValidationStatus || 'unverified'}`];

        if (typeof dexData.ageHours === 'number') {
            parts.push(`age_hours=${dexData.ageHours.toFixed(2)}`);
        }

        if (typeof dexData.volume24h === 'number') {
            parts.push(`volume_24h_usd=${dexData.volume24h.toFixed(0)}`);
        }

        if (typeof dexData.volume5m === 'number') {
            parts.push(`volume_5m_usd=${dexData.volume5m.toFixed(0)}`);
        }

        if (typeof dexData.txns24h === 'number') {
            parts.push(`txns_24h=${dexData.txns24h}`);
        }

        if (typeof dexData.txns5m === 'number') {
            parts.push(`txns_5m=${dexData.txns5m}`);
        }

        if (typeof dexData.buySellRatio5m === 'number') {
            parts.push(`buy_sell_ratio_5m=${dexData.buySellRatio5m.toFixed(2)}`);
        }

        if (typeof dexData.momentumScore === 'number') {
            parts.push(`momentum_score=${dexData.momentumScore}`);
        }

        if (typeof dexData.priceChange24h === 'number') {
            parts.push(`price_change_24h_pct=${dexData.priceChange24h.toFixed(2)}`);
        }

        if (typeof dexData.socialPresenceScore === 'number') {
            parts.push(`social_presence_score=${dexData.socialPresenceScore}`);
        }

        if (typeof dexData.communityScore === 'number') {
            parts.push(`community_score=${dexData.communityScore}`);
        }

        if (typeof dexData.boostsActive === 'number') {
            parts.push(`boosts_active=${dexData.boostsActive}`);
        }

        if (dexData.socialLinks && Object.keys(dexData.socialLinks).length > 0) {
            parts.push(`socials=${Object.keys(dexData.socialLinks).join('|')}`);
        }

        return parts.join(', ');
    }

    private buildAiTokenContext(dexData: DexMarketData): Partial<TokenData> {
        return {
            ...(typeof dexData.volume24h === 'number' ? { volume_24h: dexData.volume24h } : {}),
            ...(typeof dexData.txns24h === 'number' ? { txns_24h: dexData.txns24h } : {}),
            ...(typeof dexData.volume5m === 'number' ? { volume_5m: dexData.volume5m } : {}),
            ...(typeof dexData.txns5m === 'number' ? { txns_5m: dexData.txns5m } : {}),
            ...(typeof dexData.buySellRatio5m === 'number' ? { buy_sell_ratio_5m: dexData.buySellRatio5m } : {}),
            ...(typeof dexData.momentumScore === 'number' ? { momentum_score: dexData.momentumScore } : {}),
            ...(typeof dexData.priceChange5m === 'number' ? { price_change_5m: dexData.priceChange5m } : {}),
            ...(typeof dexData.holderCount === 'number' ? { holder_count: dexData.holderCount } : {}),
            ...(typeof dexData.ageHours === 'number' ? { age_hours: dexData.ageHours } : {}),
            ...(typeof dexData.priceChange24h === 'number' ? { price_change_24h: dexData.priceChange24h } : {}),
            ...(typeof dexData.marketCapUsd === 'number' ? { market_cap_usd: dexData.marketCapUsd } : {}),
            ...(typeof dexData.fdvUsd === 'number' ? { fdv_usd: dexData.fdvUsd } : {}),
            ...(typeof dexData.communityScore === 'number' ? { community_score: dexData.communityScore } : {}),
            ...(typeof dexData.socialPresenceScore === 'number' ? { social_presence_score: dexData.socialPresenceScore } : {}),
            ...(typeof dexData.boostsActive === 'number' ? { boosts_active: dexData.boostsActive } : {})
        };
    }

    private buildOpportunityMetrics(dexData: DexMarketData): Partial<BuyOpportunity> {
        const isValid = (val: unknown): val is number => typeof val === 'number' && Number.isFinite(val);
        return {
            ...(isValid(dexData.volume24h) ? { volume24h: dexData.volume24h } : {}),
            ...(isValid(dexData.txns24h) ? { txns24h: dexData.txns24h } : {}),
            ...(isValid(dexData.volume5m) ? { volume5m: dexData.volume5m } : {}),
            ...(isValid(dexData.txns5m) ? { txns5m: dexData.txns5m } : {}),
            ...(isValid(dexData.buySellRatio5m) ? { buySellRatio5m: dexData.buySellRatio5m } : {}),
            ...(isValid(dexData.momentumScore) ? { momentumScore: dexData.momentumScore } : {}),
            ...(isValid(dexData.holderCount) ? { holderCount: dexData.holderCount } : {}),
            ...(isValid(dexData.marketCapUsd) ? { marketCapUsd: dexData.marketCapUsd } : {}),
            ...(isValid(dexData.fdvUsd) ? { fdvUsd: dexData.fdvUsd } : {}),
            ...(isValid(dexData.ageHours) ? { ageHours: dexData.ageHours } : {}),
            ...(Array.isArray(dexData.signalLabels) && dexData.signalLabels.length
                ? { signalLabels: dexData.signalLabels }
                : {})
        };
    }

    public extractObjectArrays(root: unknown, maxArrays: number = 30): any[][] {
        const arrays: any[][] = [];
        const stack: unknown[] = [root];

        while (stack.length && arrays.length < maxArrays) {
            const current = stack.pop();
            if (!current) {
                continue;
            }

            if (Array.isArray(current)) {
                if (current.length && current.some(item => item && typeof item === 'object')) {
                    arrays.push(current as any[]);
                }

                for (const item of current) {
                    if (item && typeof item === 'object') {
                        stack.push(item);
                    }
                }
                continue;
            }

            if (typeof current === 'object') {
                for (const value of Object.values(current as Record<string, unknown>)) {
                    if (value && typeof value === 'object') {
                        stack.push(value);
                    }
                }
            }
        }

        return arrays;
    }

    public mapAxiomRecordToCandidate(record: any): { address: string; dexData: DexMarketData } | null {
        if (!record || typeof record !== 'object') {
            return null;
        }

        const tokenObject = typeof record.token === 'object' && record.token ? record.token : {};
        const statsObject = typeof record.stats === 'object' && record.stats ? record.stats : {};
        const metricsObject = typeof record.metrics === 'object' && record.metrics ? record.metrics : {};

        const address = this.normalizeTokenAddress(
            record.address
            || record.tokenAddress
            || record.mint
            || record.ca
            || record.baseTokenAddress
            || (tokenObject as any).address
            || (tokenObject as any).tokenAddress
            || (tokenObject as any).mint
        );
        if (!address) {
            return null;
        }

        const symbol = String(
            record.symbol
            || (tokenObject as any).symbol
            || record.ticker
            || 'UNKNOWN'
        ).toUpperCase();
        const name = String(
            record.name
            || (tokenObject as any).name
            || symbol
        );

        const price = this.toNumber(
            record.price
            || record.priceUsd
            || metricsObject.price
            || statsObject.price
        ) || 0;
        const liquidity = this.toNumber(
            record.liquidity
            || record.liquidityUsd
            || statsObject.liquidity
            || metricsObject.liquidity
        ) || 0;
        const volume24h = this.toNumber(
            record.volume24h
            || record.volume
            || record.h24Volume
            || statsObject.volume24h
            || metricsObject.volume24h
            || (record.volumeObj?.h24)
        ) || 0;
        const txns24h = this.toNumber(
            record.txns24h
            || record.transactions24h
            || record.txCount24h
            || statsObject.txns24h
            || metricsObject.txns24h
        ) || 0;
        const volume5m = this.toNumber(
            record.volume5m
            || record.m5Volume
            || statsObject.volume5m
            || metricsObject.volume5m
            || (record.volumeObj?.m5)
        ) || 0;
        const txns5m = this.toNumber(
            record.txns5m
            || record.transactions5m
            || record.txCount5m
            || statsObject.txns5m
            || metricsObject.txns5m
        ) || 0;
        const buySellRatio5m = this.toNumber(
            record.buySellRatio5m
            || record.buy_sell_ratio_5m
            || statsObject.buySellRatio5m
            || metricsObject.buySellRatio5m
        ) || 0;
        const momentumScore = this.toNumber(
            record.momentumScore
            || record.momentum
            || statsObject.momentumScore
            || metricsObject.momentumScore
        ) || 0;
        const ageHours = this.parseAgeHours(
            record.ageHours
            || record.age
            || record.ageH
            || record.createdAt
            || record.launchAt
            || (tokenObject as any).createdAt
        );

        if (typeof ageHours !== 'number' || !Number.isFinite(ageHours) || ageHours > 8) {
            return null;
        }

        const candidateSignals = [
            volume24h >= Math.max(5000, this.hotTokenMinVolumeUsd * 0.2),
            txns24h >= Math.max(30, this.hotTokenMinTxns24h * 0.25),
            volume5m >= Math.max(1000, this.hotLaunchMinVolume5mUsd * 0.4),
            txns5m >= Math.max(6, this.hotLaunchMinTxns5m * 0.5),
            buySellRatio5m >= Math.max(1.01, this.hotLaunchMinBuySellRatio - 0.15),
            momentumScore >= Math.max(45, this.hotTokenMinMomentumScore - 5)
        ].filter(Boolean).length;

        if (candidateSignals < 3) {
            return null;
        }

        const dexData: DexMarketData = {
            symbol,
            name,
            price,
            liquidity,
            volume24h,
            txns24h,
            volume5m,
            txns5m,
            buySellRatio5m,
            momentumScore,
            ageHours,
            sourceLabel: 'Axiom Discover',
            signalLabels: ['Hot <=8h', 'Axiom Discover']
        };

        return { address, dexData };
    }

}

import readline from 'readline';

async function bootstrap() {
    let password = process.env.BOT_PASSWORD;
    
    // Check for direct private key first to allow bypass
    if (process.env.PRIVATE_KEY) {
        console.log('🔓 [SECURITY] Using direct PRIVATE_KEY from .env (No password required)');
        const bot = new TradingBot();
        bot.start().catch(console.error);
        return;
    }

    if (!password && process.env.ENCRYPTED_PRIVATE_KEY) {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
        
        password = await new Promise<string>((resolve) => {
            // Use a slight delay to ensure logs don't bury the prompt
            setTimeout(() => {
                rl.question('\n🔐 [SECURITY] Enter your password to unlock the Wallet: ', (answer) => {
                    rl.close();
                    resolve(answer);
                });
            }, 500);
        });
    }

    const bot = new TradingBot(password);
    bot.start().catch(console.error);
}

bootstrap();
