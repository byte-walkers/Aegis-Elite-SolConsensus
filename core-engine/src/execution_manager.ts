import { TradingBot } from './bot.js';
import type { Position, ClosedTrade, DexMarketData } from './types.js';
import { BotDatabase } from './database.js';

export class ExecutionManager {
    private inFlightSellAddresses = new Set<string>();

    constructor(private bot: TradingBot) {}

    public async executeBuy(
        address: string,
        dexData: DexMarketData,
        source: string = 'Unknown',
        score: number = 0,
        riskLevel: string = 'HIGH'
    ) {
        // Implementation moved from bot.ts
        // I will do this in a later step to avoid breaking bot.ts before it's ready
    }

    public async executeSell(address: string, percent: number = 100, closeReason: string = 'Manual') {
        if (this.inFlightSellAddresses.has(address)) return;
        this.inFlightSellAddresses.add(address);

        const pos = this.bot.positionManager.getPosition(address);
        if (!pos) {
            this.inFlightSellAddresses.delete(address);
            return;
        }

        try {
            this.bot.addLog(`[SELL-START] Selling ${percent}% of ${pos.symbol} (${pos.address.substring(0,8)}). Reason: ${closeReason}`);
            const execution = await this.bot.solana.sellToken(address, percent);
            
            // Re-fetch balance to see what's left
            const tokenBalance = await this.bot.solana.getTokenBalance(address);
            
            const solPrice = (this.bot as any).lastSolPriceUsd || 0;
            const proceedsUsd = execution.outputAmountUi * solPrice;
            const costBasisUsd = (pos.costBasisSol || 0) * solPrice;
            const realizedPnlSol = execution.outputAmountUi - (pos.costBasisSol || 0);
            const realizedPnlUsd = proceedsUsd - costBasisUsd;
            const profitPct = costBasisUsd > 0 ? (realizedPnlUsd / costBasisUsd) * 100 : 0;

            const trade: ClosedTrade = {
                id: `${pos.address}-${Date.now()}`,
                address: pos.address,
                symbol: pos.symbol,
                name: pos.name,
                source: pos.source || 'unknown',
                aiMode: pos.aiMode,
                walletAddress: (this.bot as any).walletAddress || null,
                buyPrice: pos.entryPrice,
                sellPrice: execution.outputAmountUi / pos.amount, // Approximate
                amountSold: pos.amount,
                costBasisUsd,
                proceedsUsd,
                realizedPnlUsd,
                realizedPnlPct: profitPct,
                costBasisSol: pos.costBasisSol,
                proceedsSol: execution.outputAmountUi,
                realizedPnlSol,
                buySolPriceUsd: pos.buySolPriceUsd,
                sellSolPriceUsd: solPrice,
                buyTimestamp: pos.timestamp,
                sellTimestamp: Date.now(),
                buyContextLabel: pos.buyContextLabel,
                buyTxSignature: pos.txSignature,
                sellTxSignature: execution.signature,
                closeReason,
                marketCapUsd: pos.marketCapUsd
            };

            await this.bot.stateManager.saveTradeState(trade);
            
            if (tokenBalance.amountUi <= 0) {
                this.bot.positionManager.removePosition(address);
            } else {
                this.bot.positionManager.updatePosition(address, {
                    amount: tokenBalance.amountUi,
                    costBasisSol: (pos.costBasisSol || 0) * (1 - percent/100) // Rough estimation
                });
            }
            
            this.bot.addLog(`[SELL] ${pos.symbol} sold ${percent}% | PNL ${profitPct.toFixed(2)}% | Tx: ${execution.signature.substring(0,8)}...`);
        } catch (error) {
            this.bot.addLog(`[SELL-FAILED] ${pos.symbol}: ${error instanceof Error ? error.message : 'Unknown error'}`);
        } finally {
            this.inFlightSellAddresses.delete(address);
        }
    }
}
