import type { AiMode } from './ai_client.js';

export type SnipingProfile = 'safety' | 'balanced' | 'aggressive';
export type LiquidityFilterMode = 'conservative' | 'aggressive';

export interface BotConfig {
    tradingEnabled: boolean;
    simulationMode: boolean;
    buyAmount: number;
    takeProfit: number;
    stopLoss: number;
    liveDurationMinutes: number;
    virtualBalance: number;
    simulationBuyAmount: number;
    simulationTakeProfitPct: number;
    simulationStopLossPct: number;
    simulationDurationMinutes: number;
    trailingBufferPct: number;
    preBuySimulationMinutes: number;
    simulationMaxBuys: number;
    simulationMaxTokenAgeHours: number;
    simulationMinVolumeUsd: number;
    simulationMinVolume5mUsd: number;
    simulationPreviousBuysOnly: boolean;
    highRiskEnabled: boolean;
    aiMode: AiMode;
    snipingProfile: SnipingProfile;
    liquidityFilterMode: LiquidityFilterMode;
    minAiScore: number;
    minLiquidityUsd: number;
    minVolume24hUsd: number;
    minVolume5mUsd: number;
    maxTokenAgeHours: number;
    minMarketCapUsd: number;
    maxMarketCapUsd: number;
    snipingEnabled: boolean;
    axiomDiscoverEnabled: boolean;
    hotLaunchMinBuySellRatio: number;
    burstActivityThreshold: number;
    burstActivityWindowMs: number;
    hotLaunchMinTxns5m: number;
    hotLaunchMinScoreFloor: number;
    hotLaunchMaxAgeMinutes: number;
    pumpFunMinDiscoveryGapMs: number;
    consecutiveLossCooldownMs: number;
    strictAiDecision: boolean;
    hyperScalperMode: boolean;
    maxOpenPositions: number;
    maxConsecutiveLosses: number;
    maxDailyLossUsd: number;
}

export interface Position {
    address: string;
    symbol: string;
    name: string;
    entryPrice: number;
    amount: number;
    costBasisSol: number;
    timestamp: number;
    profitPct: number;
    source: string;
    riskLevel: string;
    aiMode: AiMode;
    buySolPriceUsd?: number;
    buyContextLabel?: string;
    txSignature?: string;
    marketValueUsd?: number;
    pnlUsd?: number;
    lastSyncedAt?: number;
    maxObservedAbsMovePct?: number;
    pairAddress?: string;
    marketCapUsd?: number;
    trailingStopActive?: boolean;
    trailingStopPrice?: number;
    highestPrice?: number;
}

export interface ClosedTrade {
    id: string;
    address: string;
    symbol: string;
    name: string;
    source: string;
    aiMode?: AiMode;
    walletAddress: string | null;
    buyPrice: number;
    sellPrice: number;
    amountSold: number;
    costBasisUsd: number;
    proceedsUsd: number;
    realizedPnlUsd: number;
    realizedPnlPct: number;
    costBasisSol?: number;
    proceedsSol?: number;
    realizedPnlSol?: number;
    buySolPriceUsd?: number;
    sellSolPriceUsd?: number;
    buyTimestamp: number;
    sellTimestamp: number;
    buyContextLabel?: string;
    buyTxSignature?: string;
    sellTxSignature?: string;
    closeReason?: string;
    marketCapUsd?: number;
    buyMarketCapUsd?: number;
    sellMarketCapUsd?: number;
}

export type OpportunityStatus = 'READY_TO_BUY' | 'INSUFFICIENT_BALANCE' | 'TRADING_DISABLED' | 'BUY_RESTRICTED' | 'AI_SKIPPED' | 'BOUGHT' | 'BUY_FAILED';
export type OpportunityDirection = 'BULLISH' | 'CAUTIOUS' | 'BEARISH';
export type RiskGateLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface BuyOpportunity {
    address: string;
    symbol: string;
    name: string;
    source: string;
    aiMode: AiMode;
    price: number;
    score: number;
    riskLevel: string;
    status: OpportunityStatus;
    message: string;
    timestamp: number;
    requiredSol: number;
    availableSol: number;
    direction: OpportunityDirection;
    analysisReasoning?: string;
    volume24h?: number;
    txns24h?: number;
    volume5m?: number;
    txns5m?: number;
    buySellRatio5m?: number;
    momentumScore?: number;
    holderCount?: number;
    marketCapUsd?: number;
    fdvUsd?: number;
    ageHours?: number;
    signalLabels?: string[];
    txSignature?: string;
    preBuySimulationMinutes?: number;
    preBuySimulationRemainingMs?: number;
    preBuySimulationStartedAt?: number;
    preBuySimulationStatus?: 'PENDING' | 'PASSED' | 'FAILED';
}
