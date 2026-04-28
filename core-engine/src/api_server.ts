import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import type { TradingBot } from './bot.js';
import { BotDatabase } from './database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class BotApiServer {
    private bot: TradingBot;

    constructor(bot: TradingBot) {
        this.bot = bot;
    }

    public start() {
        const app = express();
        app.use(cors());
        app.use(express.json());

        // --- STATUS ENDPOINT ---
        app.get('/api/status', async (req, res) => {
            try {
                await this.bot.refreshRuntimeState(true);
                const pnlSummary = await this.bot.pnlCalculator.getPnlSummary();
                // Ensure dailyCalendar is present
                if (!pnlSummary.dailyCalendar) {
                    (this.bot as any).addLog('[API-WARN] PNL Summary missing daily calendar data.');
                }
                const simPnlSummary = await this.bot.pnlCalculator.getSimulatedPreBuyPnlSummary(
                    Array.from(this.bot.simulatedPreBuyPositions.values()),
                    (this.bot as any).simulatedPreBuyClosedTrades || [],
                    (this.bot as any).simulationSessionStartedAt || Date.now(),
                    this.bot.config.virtualBalance,
                    this.bot.config
                );

                const rpcDiag = this.bot.solana.getRpcDiagnostics();

                res.json({
                    success: true,
                    config: this.bot.config,
                    runtime: {
                        botStarted: this.bot.botStarted,
                        tradingEnabled: this.bot.solana.isTradingEnabled(),
                        canTradeReal: Boolean(this.bot.solana.signerLoaded),
                        solBalance: this.bot.solBalance || 0,
                        solPriceUsd: this.bot.lastSolPriceUsd,
                        rpcLatency: rpcDiag.lastLatencyMs || 0,
                        closingAllPositions: this.bot.isClosingAllPositions
                    },
                    aiRuntime: this.bot.aiRuntimeStatus,
                    positions: this.bot.positionManager.getAllPositions().map(p => ({
                        address: p.address,
                        symbol: p.symbol,
                        amount: p.amount,
                        entryPrice: p.entryPrice,
                        currentPrice: p.currentPrice,
                        pnlUsd: p.pnlUsd,
                        profitPct: p.profitPct,
                        aiMode: p.aiMode
                    })),
                    tradeHistory: this.bot.closedTrades.map(t => ({
                        address: t.address,
                        symbol: t.symbol,
                        closeReason: t.closeReason,
                        realizedPnlUsd: t.realizedPnlUsd,
                        realizedPnlSol: t.realizedPnlSol,
                        realizedPnlPct: t.realizedPnlPct,
                        sellTimestamp: t.sellTimestamp
                    })),
                    simulatedPreBuyPositions: Array.from(this.bot.simulatedPreBuyPositions.values()),
                    simulatedPreBuyClosedTrades: this.bot.simulatedPreBuyClosedTrades,
                    pnlSummary,
                    simulatedPreBuyPnlSummary: simPnlSummary,
                    opportunities: this.bot.getRecentOpportunities(),
                    logs: this.bot.getDashboardLogs(),
                    latestAnalysis: this.bot.latestAnalysis
                });
            } catch (error) {
                console.error('[API] Error in /api/status:', error);
                res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown' });
            }
        });

        // --- CONFIG ENDPOINT (THE BRAIN) ---
        app.post('/api/config', async (req, res) => {
            const nextConfig = req.body || {};
            (this.bot as any).addLog(`[API] Received config update: ${JSON.stringify(nextConfig)}`);

            try {
                // 1. Core Toggles
                if (typeof nextConfig.tradingEnabled === 'boolean') {
                    this.bot.solana.setTradingEnabled(nextConfig.tradingEnabled);
                    this.bot.botStarted = nextConfig.tradingEnabled;
                    this.bot.config.tradingEnabled = nextConfig.tradingEnabled;
                    (this.bot as any).addLog(`[ENGINE] Bot ${this.bot.botStarted ? 'STARTED' : 'STOPPED'} from dashboard.`);
                }
                if (typeof nextConfig.simulationMode === 'boolean') {
                    this.bot.config.simulationMode = nextConfig.simulationMode;
                }
                if (typeof nextConfig.highRiskEnabled === 'boolean') {
                    this.bot.config.highRiskEnabled = nextConfig.highRiskEnabled;
                }
                if (typeof nextConfig.snipingEnabled === 'boolean') {
                    this.bot.config.snipingEnabled = nextConfig.snipingEnabled;
                }

                // 2. Real Execution Params (Real Trade Desk)
                if (nextConfig.buyAmount !== undefined) this.bot.config.buyAmount = Number(nextConfig.buyAmount);
                if (nextConfig.takeProfit !== undefined) this.bot.config.takeProfit = Number(nextConfig.takeProfit);
                if (nextConfig.stopLoss !== undefined) this.bot.config.stopLoss = Number(nextConfig.stopLoss);
                if (nextConfig.trailingBufferPct !== undefined) this.bot.config.trailingBufferPct = Number(nextConfig.trailingBufferPct);
                if (nextConfig.liveDurationMinutes !== undefined) this.bot.config.liveDurationMinutes = Number(nextConfig.liveDurationMinutes);

                // 3. Sim Lab Params (Sim Configuration)
                if (nextConfig.virtualBalance !== undefined) this.bot.config.virtualBalance = Number(nextConfig.virtualBalance);
                if (nextConfig.simulationBuyAmount !== undefined) this.bot.config.simulationBuyAmount = Number(nextConfig.simulationBuyAmount);
                if (nextConfig.simulationTakeProfitPct !== undefined) this.bot.config.simulationTakeProfitPct = Number(nextConfig.simulationTakeProfitPct);
                if (nextConfig.simulationStopLossPct !== undefined) this.bot.config.simulationStopLossPct = Number(nextConfig.simulationStopLossPct);
                if (nextConfig.simulationDurationMinutes !== undefined) this.bot.config.simulationDurationMinutes = Number(nextConfig.simulationDurationMinutes);
                
                // Dashboard sends 'simulationCutLossPct' sometimes based on older versions
                if (nextConfig.simulationCutLossPct !== undefined) this.bot.config.simulationStopLossPct = Number(nextConfig.simulationCutLossPct);

                // 4. Scanning & FOMO Filters
                if (nextConfig.hotLaunchMinBuySellRatio !== undefined) this.bot.config.hotLaunchMinBuySellRatio = Number(nextConfig.hotLaunchMinBuySellRatio);
                if (nextConfig.burstActivityThreshold !== undefined) this.bot.config.burstActivityThreshold = Number(nextConfig.burstActivityThreshold);
                if (nextConfig.burstActivityWindowMs !== undefined) this.bot.config.burstActivityWindowMs = Number(nextConfig.burstActivityWindowMs);
                if (nextConfig.maxTokenAgeHours !== undefined) this.bot.config.maxTokenAgeHours = Number(nextConfig.maxTokenAgeHours);
                if (nextConfig.minLiquidityUsd !== undefined) this.bot.config.minLiquidityUsd = Number(nextConfig.minLiquidityUsd);
                if (nextConfig.minVolume5mUsd !== undefined) this.bot.config.minVolume5mUsd = Number(nextConfig.minVolume5mUsd);
                if (nextConfig.minMCap !== undefined) this.bot.config.minMarketCapUsd = Number(nextConfig.minMCap);
                if (nextConfig.maxMCap !== undefined) this.bot.config.maxMarketCapUsd = Number(nextConfig.maxMCap);
                
                if (nextConfig.minAiScore !== undefined || nextConfig.minScore !== undefined) {
                    this.bot.config.minAiScore = Number(nextConfig.minAiScore ?? nextConfig.minScore);
                }

                // 5. AI Mode Sync
                if (nextConfig.aiMode) {
                    this.bot.config.aiMode = (this.bot as any).normalizeAiMode(nextConfig.aiMode);
                    await this.bot.syncAiMode(true);
                }

                // 6. Emergency Sell
                if (nextConfig.emergencySellAll) {
                    (this.bot as any).addLog('[EMERGENCY] Sell All triggered from Dashboard');
                    (this.bot as any).startCloseAllPositionsSequence();
                }

                await (this.bot as any).persistConfig();
                res.json({ success: true, config: this.bot.config });
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                (this.bot as any).addLog(`[API-ERROR] Failed to update config: ${msg}`);
                res.status(500).json({ success: false, error: msg });
            }
        });

        app.use(express.static(path.join(__dirname, '../../dashboard')));
        app.listen(3000, () => (this.bot as any).addLog('Dashboard: http://localhost:3000'));
    }
}
