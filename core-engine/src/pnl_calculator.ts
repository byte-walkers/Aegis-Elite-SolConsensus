import type { ClosedTrade, PnlSummary, DailyPnlCalendar, DailyPnlCell, WalletPnlBreakdown, ModePnlBreakdown, PeriodPnlBreakdown, AiMode, SimulatedPreBuyClosedTrade, SimulatedPreBuyPosition, SimulatedPreBuyPnlSummary } from './bot.js';
import type { PositionManager } from './position_manager.js';
import { BotDatabase } from './database.js';

export class PnlCalculator {
    constructor(
        private positionManager: PositionManager,
        private lastSolPriceUsd: number | null
    ) {}

    public updateSolPrice(price: number | null) {
        this.lastSolPriceUsd = price;
    }

    public async getPnlSummary(): Promise<PnlSummary> {
        const closedTrades = await BotDatabase.getAllClosedTrades();
        return this.buildPnlSummary(closedTrades);
    }

    public async getSimulatedPreBuyPnlSummary(
        activePositions: SimulatedPreBuyPosition[] = [],
        closedTrades: SimulatedPreBuyClosedTrade[] = [],
        sessionStartedAt: number = Date.now(),
        virtualBalance: number = 0,
        config: any = {}
    ): Promise<SimulatedPreBuyPnlSummary> {
        // This is a simplified version, ideally it should be as robust as the main PNL
        const totalProfitUsd = closedTrades.filter(t => t.pnlUsd > 0).reduce((s, t) => s + t.pnlUsd, 0);
        const totalLossUsd = Math.abs(closedTrades.filter(t => t.pnlUsd < 0).reduce((s, t) => s + t.pnlUsd, 0));
        const realizedPnlUsd = totalProfitUsd - totalLossUsd;
        const realizedPnlSol = closedTrades.reduce((s, t) => s + t.pnlSol, 0);
        
        const unrealizedPnlUsd = activePositions.reduce((s, t) => s + t.pnlUsd, 0);
        const unrealizedPnlSol = activePositions.reduce((s, t) => s + t.pnlSol, 0);

        const wins = closedTrades.filter(t => t.pnlUsd >= 0).length;
        const losses = closedTrades.length - wins;

        return {
            activePositions: activePositions.length,
            closedTrades: closedTrades.length,
            totalTrades: activePositions.length + closedTrades.length,
            totalAllocatedSol: closedTrades.reduce((s, t) => s + t.requiredSol, 0) + activePositions.reduce((s, t) => s + t.requiredSol, 0),
            unrealizedPnlSol,
            unrealizedPnlUsd,
            unrealizedPnlPct: 0, // Simplified
            realizedPnlSol,
            realizedPnlUsd,
            totalPnlSol: realizedPnlSol + unrealizedPnlSol,
            totalPnlUsd: realizedPnlUsd + unrealizedPnlUsd,
            totalProfitSol: closedTrades.filter(t => t.pnlSol > 0).reduce((s, t) => s + t.pnlSol, 0),
            totalProfitUsd,
            totalLossSol: Math.abs(closedTrades.filter(t => t.pnlSol < 0).reduce((s, t) => s + t.pnlSol, 0)),
            totalLossUsd,
            wins,
            losses,
            winRatePct: closedTrades.length > 0 ? (wins / closedTrades.length) * 100 : 0,
            winLossRatio: losses > 0 ? wins / losses : wins,
            buyCount: closedTrades.length, // Simplified
            buyLimit: config.simulationMaxBuys || 5,
            remainingBuySlots: Math.max(0, (config.simulationMaxBuys || 5) - closedTrades.length),
            buyLimitReached: closedTrades.length >= (config.simulationMaxBuys || 5),
            monitoringOnly: false,
            cutLossPct: config.simulationStopLossPct || 15,
            maxTokenAgeHours: config.simulationMaxTokenAgeHours || 8,
            minVolume24hUsd: config.simulationMinVolumeUsd || 25000,
            minVolume5mUsd: config.simulationMinVolume5mUsd || 3500,
            startedAt: sessionStartedAt,
            updatedAt: Date.now()
        };
    }

    public computeSimulationPnl(
        requiredSol: number,
        entryPrice: number,
        currentPrice: number,
        entryMarketCapUsd?: number,
        currentMarketCapUsd?: number
    ): { profitPct: number; pnlSol: number; pnlUsd: number; basis: 'MARKET_CAP' | 'PRICE' } {
        const isValidMCap = (val: any) => typeof val === 'number' && val > 0;
        const canUseMarketCap = isValidMCap(entryMarketCapUsd) && isValidMCap(currentMarketCapUsd);
        const ratio = canUseMarketCap
            ? (currentMarketCapUsd! / entryMarketCapUsd!)
            : (currentPrice > 0 ? (currentPrice / Math.max(entryPrice, 1e-12)) : 1);
        
        // Fee deduction: 0.005 SOL per simulated trade (approx gas + priority fee)
        const feeSol = 0.005;
        const grossProfitPct = (ratio - 1) * 100;
        const grossPnlSol = requiredSol * (grossProfitPct / 100);
        const pnlSol = grossPnlSol - feeSol;
        const profitPct = (pnlSol / requiredSol) * 100;
        const pnlUsd = this.lastSolPriceUsd ? pnlSol * this.lastSolPriceUsd : 0;

        return {
            profitPct,
            pnlSol,
            pnlUsd,
            basis: canUseMarketCap ? 'MARKET_CAP' : 'PRICE'
        };
    }

    public buildPnlSummary(closedTrades: ClosedTrade[]): PnlSummary {
        const now = Date.now();
        const realizedCostBasisUsd = closedTrades.reduce((sum, trade) => sum + trade.costBasisUsd, 0);
        const realizedPnlUsd = closedTrades.reduce((sum, trade) => sum + trade.realizedPnlUsd, 0);
        const realizedPnlSol = closedTrades.reduce((sum, trade) => sum + (trade.realizedPnlSol || 0), 0);
        
        const activePositions = this.positionManager.getAllPositions();
        const unrealizedCostBasisUsd = activePositions.reduce((sum, pos) => sum + (pos.entryPrice * pos.amount), 0);
        const unrealizedPnlUsd = activePositions.reduce((sum, pos) => sum + (pos.pnlUsd || 0), 0);
        const unrealizedPnlSol = activePositions.reduce((sum, pos) => {
            if (!this.lastSolPriceUsd || this.lastSolPriceUsd <= 0 || typeof pos.marketValueUsd !== 'number') {
                return sum;
            }

            const currentValueSol = pos.marketValueUsd / this.lastSolPriceUsd;
            const costBasisSol = typeof pos.costBasisSol === 'number'
                ? pos.costBasisSol
                : (pos.entryPrice * pos.amount) / this.lastSolPriceUsd;
            return sum + (currentValueSol - costBasisSol);
        }, 0);

        const totalCostBasisUsd = realizedCostBasisUsd + unrealizedCostBasisUsd;
        const totalPnlUsd = realizedPnlUsd + unrealizedPnlUsd;
        const totalPnlSol = realizedPnlSol + unrealizedPnlSol;

        const walletStats = new Map<string, { realizedPnlUsd: number; costBasisUsd: number; closedTrades: number }>();
        for (const trade of closedTrades) {
            const walletAddress = trade.walletAddress || 'unknown';
            const current = walletStats.get(walletAddress) || { realizedPnlUsd: 0, costBasisUsd: 0, closedTrades: 0 };
            current.realizedPnlUsd += trade.realizedPnlUsd;
            current.costBasisUsd += trade.costBasisUsd;
            current.closedTrades += 1;
            walletStats.set(walletAddress, current);
        }

        const walletBreakdown: WalletPnlBreakdown[] = Array.from(walletStats.entries())
            .map(([walletAddress, stats]) => ({
                walletAddress,
                realizedPnlUsd: stats.realizedPnlUsd,
                realizedPnlPct: stats.costBasisUsd > 0 ? (stats.realizedPnlUsd / stats.costBasisUsd) * 100 : 0,
                closedTrades: stats.closedTrades
            }))
            .sort((a, b) => b.realizedPnlUsd - a.realizedPnlUsd);

        const modeStats = new Map<AiMode, any>();
        const ensureModeStats = (aiMode: AiMode) => {
            if (!modeStats.has(aiMode)) {
                modeStats.set(aiMode, { realizedPnlUsd: 0, realizedPnlSol: 0, costBasisUsd: 0, closedTrades: 0, wins: 0, losses: 0, activePositions: 0 });
            }
            return modeStats.get(aiMode);
        };

        for (const trade of closedTrades) {
            const stats = ensureModeStats(trade.aiMode || 'hybrid');
            stats.realizedPnlUsd += trade.realizedPnlUsd;
            stats.realizedPnlSol += trade.realizedPnlSol || 0;
            stats.costBasisUsd += trade.costBasisUsd;
            stats.closedTrades += 1;
            if (trade.realizedPnlUsd >= 0) stats.wins += 1; else stats.losses += 1;
        }

        for (const position of activePositions) {
            ensureModeStats(position.aiMode || 'hybrid').activePositions += 1;
        }

        const modeBreakdown: ModePnlBreakdown[] = Array.from(modeStats.entries())
            .map(([aiMode, stats]) => ({
                aiMode,
                realizedPnlUsd: stats.realizedPnlUsd,
                realizedPnlSol: stats.realizedPnlSol,
                realizedPnlPct: stats.costBasisUsd > 0 ? (stats.realizedPnlUsd / stats.costBasisUsd) * 100 : 0,
                closedTrades: stats.closedTrades,
                wins: stats.wins,
                losses: stats.losses,
                activePositions: stats.activePositions,
                winRate: stats.closedTrades > 0 ? (stats.wins / stats.closedTrades) * 100 : 0
            }))
            .sort((a, b) => b.realizedPnlUsd - a.realizedPnlUsd);

        return {
            realizedPnlUsd,
            realizedCostBasisUsd,
            realizedPnlPct: realizedCostBasisUsd > 0 ? (realizedPnlUsd / realizedCostBasisUsd) * 100 : 0,
            realizedPnlSol,
            unrealizedPnlUsd,
            unrealizedCostBasisUsd,
            unrealizedPnlPct: unrealizedCostBasisUsd > 0 ? (unrealizedPnlUsd / unrealizedCostBasisUsd) * 100 : 0,
            unrealizedPnlSol,
            totalPnlUsd,
            totalPnlPct: totalCostBasisUsd > 0 ? (totalPnlUsd / totalCostBasisUsd) * 100 : 0,
            totalPnlSol,
            solPriceUsd: this.lastSolPriceUsd,
            wins: closedTrades.filter(trade => trade.realizedPnlUsd >= 0).length,
            losses: closedTrades.filter(trade => trade.realizedPnlUsd < 0).length,
            closedTrades: closedTrades.length,
            activePositions: activePositions.length,
            modeBreakdown,
            periodBreakdown: this.buildPeriodPnlBreakdown(closedTrades, now),
            dailyCalendar: this.buildDailyPnlCalendar(closedTrades, now),
            updatedAt: now
        };
    }

    private buildPeriodPnlBreakdown(closedTrades: ClosedTrade[], now: number): PeriodPnlBreakdown[] {
        const nowDate = new Date(now);
        const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
        const startOfYesterday = startOfToday - (24 * 60 * 60 * 1000);
        const startOfLast7Days = now - (7 * 24 * 60 * 60 * 1000);

        const periods: Array<{ label: PeriodPnlBreakdown['label']; matches: (t: ClosedTrade) => boolean }> = [
            { label: 'today', matches: t => t.sellTimestamp >= startOfToday },
            { label: 'yesterday', matches: t => t.sellTimestamp >= startOfYesterday && t.sellTimestamp < startOfToday },
            { label: 'last7Days', matches: t => t.sellTimestamp >= startOfLast7Days }
        ];

        return periods.map(p => {
            const trades = closedTrades.filter(p.matches);
            const costBasisUsd = trades.reduce((s, t) => s + t.costBasisUsd, 0);
            const realizedPnlUsd = trades.reduce((s, t) => s + t.realizedPnlUsd, 0);
            return {
                label: p.label,
                realizedPnlUsd,
                realizedPnlPct: costBasisUsd > 0 ? (realizedPnlUsd / costBasisUsd) * 100 : 0,
                realizedPnlSol: trades.reduce((s, t) => s + (t.realizedPnlSol || 0), 0),
                costBasisUsd,
                closedTrades: trades.length,
                wins: trades.filter(t => t.realizedPnlUsd >= 0).length,
                losses: trades.filter(t => t.realizedPnlUsd < 0).length
            };
        });
    }

    private buildDailyPnlCalendar(closedTrades: ClosedTrade[], now: number): DailyPnlCalendar {
        const nowDate = new Date(now);
        const year = nowDate.getFullYear();
        const month = nowDate.getMonth();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const days: DailyPnlCell[] = [];

        for (let day = 1; day <= daysInMonth; day++) {
            const trades = closedTrades.filter(t => {
                const d = new Date(t.sellTimestamp);
                return d.getFullYear() === year && d.getMonth() === month && d.getDate() === day;
            });
            
            const netUsd = trades.reduce((s, t) => s + t.realizedPnlUsd, 0);
            const dailyCostBasis = trades.reduce((s, t) => s + (t.costBasisUsd || 0), 0);
            
            days.push({
                dateKey: `${year}-${month + 1}-${day}`,
                day,
                profitUsd: trades.filter(t => t.realizedPnlUsd >= 0).reduce((s, t) => s + t.realizedPnlUsd, 0),
                lossUsd: Math.abs(trades.filter(t => t.realizedPnlUsd < 0).reduce((s, t) => s + t.realizedPnlUsd, 0)),
                netUsd,
                netSol: trades.reduce((s, t) => s + (t.realizedPnlSol || 0), 0),
                netPct: dailyCostBasis > 0 ? (netUsd / dailyCostBasis) * 100 : 0,
                wins: trades.filter(t => t.realizedPnlUsd >= 0).length,
                losses: trades.filter(t => t.realizedPnlUsd < 0).length,
                trades: trades.length
            });
        }

        return {
            monthLabel: new Date(year, month).toLocaleString('en-US', { month: 'long', year: 'numeric' }),
            month,
            year,
            firstWeekday: new Date(year, month, 1).getDay(),
            daysInMonth,
            days
        };
    }
}
