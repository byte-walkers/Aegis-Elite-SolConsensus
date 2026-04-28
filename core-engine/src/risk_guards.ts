import type { Position, DexMarketData } from './types.js';

export const startOfLocalDay = (timestamp: number): number => {
    const date = new Date(timestamp);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

export const calculateTodayRealizedPnlUsd = (
    trades: any[],
    now: number = Date.now()
): number => {
    const start = startOfLocalDay(now);
    const end = start + (24 * 60 * 60 * 1000);
    return trades.reduce((sum, trade) => {
        if (trade.sellTimestamp >= start && trade.sellTimestamp < end) {
            return sum + Number(trade.realizedPnlUsd || 0);
        }
        return sum;
    }, 0);
};

export const calculateConsecutiveLosses = (
    trades: any[]
): number => {
    if (!trades.length) {
        return 0;
    }

    const sorted = [...trades].sort((a, b) => b.sellTimestamp - a.sellTimestamp);
    let losses = 0;
    for (const trade of sorted) {
        const pnl = Number(trade.realizedPnlUsd || 0);
        if (pnl < 0) {
            losses += 1;
            continue;
        }
        break;
    }
    return losses;
};

export class ScoringService {
    static calculateFinalScore(
        baseScore: number, 
        riskLevel: string, 
        dexData: DexMarketData, 
        source: string, 
        isHyperScalper: boolean,
        hotTokenMinVolumeUsd: number,
        hotLaunchMinVolume5mUsd: number,
        hotLaunchMinTxns5m: number,
        hotLaunchMinBuySellRatio: number,
        maxBuyTokenAgeHours: number,
        effectiveAgeHours: number | null
    ): number {
        let finalScore = baseScore;
        const priorityPlatforms = ['Pump.fun', 'Bags', 'BonkSwap'];
        
        // Boosts
        if ((priorityPlatforms.includes(source) || source.startsWith('Hot (')) && riskLevel === 'LOW') {
            finalScore += 5;
        }

        if ((dexData.volume24h ?? 0) >= hotTokenMinVolumeUsd * 2 && riskLevel !== 'HIGH') {
            finalScore += 3;
        }

        if ((dexData.volume5m ?? 0) >= hotLaunchMinVolume5mUsd * 2) {
            finalScore += 4;
        }

        if ((dexData.txns5m ?? 0) >= hotLaunchMinTxns5m) {
            finalScore += 3;
        }

        if ((dexData.buySellRatio5m ?? 0) >= hotLaunchMinBuySellRatio) {
            finalScore += 2;
        }

        if ((dexData.momentumScore ?? 0) >= 65) {
            finalScore += isHyperScalper ? 8 : 4;
        }

        if (isHyperScalper) {
            if ((dexData.txns5m ?? 0) >= hotLaunchMinTxns5m * 2) finalScore += 5;
            if ((dexData.volume5m ?? 0) >= hotLaunchMinVolume5mUsd * 3) finalScore += 5;
        }

        // Penalties
        if (riskLevel === 'MEDIUM') finalScore -= 2;
        if ((dexData.txns24h ?? 0) < 20) finalScore -= 2;
        if ((dexData.txns5m ?? 0) < Math.max(4, Math.round(hotLaunchMinTxns5m * 0.5))) finalScore -= 2;
        if ((dexData.volume5m ?? 0) < Math.max(500, hotLaunchMinVolume5mUsd * 0.5)) finalScore -= 2;
        if ((dexData.buySellRatio5m ?? 0) < 1) finalScore -= 2;
        if ((dexData.volume24h ?? 0) < Math.max(1500, (dexData.liquidity || 0) * 0.75)) finalScore -= 2;
        
        if (typeof effectiveAgeHours === 'number' && effectiveAgeHours > maxBuyTokenAgeHours) {
            finalScore -= 6;
        }

        return Math.max(0, Math.round(finalScore));
    }
}
