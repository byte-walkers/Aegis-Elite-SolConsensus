import axios from 'axios';
import { fetchGeckoData } from './gecko_client.js';
import type { GeckoData } from './gecko_client.js';

export const DEXSCREENER_API_BASE_URL = 'https://api.dexscreener.com';

export interface DexMarketData {
    symbol: string;
    name: string;
    price: number;
    liquidity: number;
    volume24h?: number;
    txns24h?: number;
    marketCapUsd?: number;
    fdvUsd?: number;
    pairCreatedAt?: number;
    ageHours?: number;
    priceChange24h?: number;
    pairAddress?: string;
    sourceLabel?: string;
    signalLabels?: string[];
    socialLinks?: Record<string, string>;
    socialPresenceScore?: number;
    communityScore?: number;
    boostsActive?: number;
    securityValidationStatus?: string;
    holderCount?: number;
    volume5m?: number;
    txns5m?: number;
    buys5m?: number;
    sells5m?: number;
    buySellRatio5m?: number;
    momentumScore?: number;
    priceChange5m?: number;
}

export class MarketDataService {
    private snipingEnabled: boolean;
    private hotLaunchMaxAgeMinutes: number;

    constructor(snipingEnabled: boolean = true, hotLaunchMaxAgeMinutes: number = 5) {
        this.snipingEnabled = snipingEnabled;
        this.hotLaunchMaxAgeMinutes = hotLaunchMaxAgeMinutes;
    }

    setSnipingEnabled(enabled: boolean) {
        this.snipingEnabled = enabled;
    }

    setHotLaunchMaxAgeMinutes(minutes: number) {
        this.hotLaunchMaxAgeMinutes = minutes;
    }

    async getDexData(address: string, sourceHint?: string, pairAddressHint?: string): Promise<DexMarketData | null> {
        try {
            const res = await axios.get(`${DEXSCREENER_API_BASE_URL}/latest/dex/tokens/${address}`, { timeout: 5000 });
            const pair = this.selectTrackedDexPair(res.data.pairs || [], sourceHint, pairAddressHint);
            if (!pair) return null;
            return this.mapPairToDexMarketData(pair, sourceHint);
        } catch { return null; }
    }

    async getDexDataWithRetry(address: string, source: string, addLog: (msg: string) => void): Promise<DexMarketData | null> {
        const retryDelaysMs = this.getMarketDataRetryDelaysMs(source);

        for (let attempt = 0; attempt < retryDelaysMs.length; attempt += 1) {
            const retryDelayMs = retryDelaysMs[attempt] ?? 0;
            if (retryDelayMs > 0) {
                await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            }

            const dexData = await this.getDexData(address, source);
            if (dexData) {
                return dexData;
            }

            if (attempt === 0 && retryDelaysMs.length > 1) {
                addLog(`[WAIT] ${address.substring(0, 8)}... does not have market data yet. Waiting for ${source} indexing...`);
            }
        }

        return null;
    }

    getMarketDataRetryDelaysMs(source: string): number[] {
        if (this.isSnipingSource(source)) {
            // Sniping sources need enough time for DexScreener indexing (usually 15-45s)
            return [0, 2000, 5000, 8000, 12000, 15000];
        }

        const retryable = ['raydium', 'axiom discover', 'momentum', 'bags', 'pump.fun', 'bonkswap'].includes(source.toLowerCase()) || source.toLowerCase().startsWith('hot (');
        return retryable ? [0, 500, 2000, 5000] : [0];
    }

    isSnipingSource(source: string): boolean {
        const s = source.toLowerCase();
        return this.snipingEnabled && (s === 'pump.fun' || s === 'bags' || s === 'bonkswap');
    }

    hydrateLiveLaunchMetadata(tokenAddress: string, source: string, dexData: DexMarketData, observedAt: number | undefined): DexMarketData {
        if (!this.isSnipingSource(source)) {
            return dexData;
        }

        if (observedAt === undefined) {
            return dexData;
        }

        const observedAgeHours = Math.max(0, (Date.now() - observedAt) / (1000 * 60 * 60));
        const nextSignalLabels = Array.isArray(dexData.signalLabels)
            ? Array.from(new Set([...dexData.signalLabels, 'Live Launch']))
            : ['Live Launch'];

        return {
            ...dexData,
            ageHours: typeof dexData.ageHours === 'number' && Number.isFinite(dexData.ageHours)
                ? Math.min(dexData.ageHours, observedAgeHours)
                : observedAgeHours,
            signalLabels: nextSignalLabels
        };
    }

    getEffectiveTokenAgeHours(dexData: DexMarketData, observedAt: number | undefined): number | null {
        if (typeof dexData.ageHours === 'number' && Number.isFinite(dexData.ageHours)) {
            return dexData.ageHours;
        }

        if (observedAt === undefined) return null;
        return Math.max(0, (Date.now() - observedAt) / (1000 * 60 * 60));
    }

    getScanWindowLabel(ageHours: number | null, maxScanTokenAgeHours: number): string | null {
        if (typeof ageHours !== 'number' || Number.isNaN(ageHours)) {
            return null;
        }

        if (ageHours > maxScanTokenAgeHours) {
            return null;
        }

        if (ageHours <= (5 / 60)) return 'Hot <=5m';
        if (ageHours <= 1) return 'Hot <=1h';
        if (ageHours <= 6) return 'Hot <=6h';
        if (ageHours <= 8) return 'Hot <=8h';
        return 'Hot <=24h';
    }

    attachSignalLabels(dexData: DexMarketData, labels: string[]): DexMarketData {
        if (!labels.length) {
            return dexData;
        }

        const current = Array.isArray(dexData.signalLabels) ? dexData.signalLabels : [];
        return {
            ...dexData,
            signalLabels: Array.from(new Set([...current, ...labels]))
        };
    }

    selectTrackedDexPair(pairs: any[], sourceHint?: string, pairAddressHint?: string): any | null {
        if (!Array.isArray(pairs) || pairs.length === 0) {
            return null;
        }

        // --- SOL-ONLY Pair Filter ---
        const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
        const filteredPairs = pairs.filter(pair => {
            const baseMint = pair?.baseToken?.address;
            const quoteMint = pair?.quoteToken?.address;
            // Ensure either base or quote is Wrapped SOL
            return baseMint === WRAPPED_SOL || quoteMint === WRAPPED_SOL;
        });

        if (filteredPairs.length === 0) {
            return null;
        }

        if (pairAddressHint) {
            const matchedPair = filteredPairs.find(pair =>
                typeof pair?.pairAddress === 'string'
                && pair.pairAddress.toLowerCase() === pairAddressHint.toLowerCase()
                && Number.parseFloat(pair?.priceUsd || '0') > 0
            );
            if (matchedPair) {
                return matchedPair;
            }
        }

        return this.selectBestDexPair(filteredPairs, sourceHint);
    }

    private selectBestDexPair(pairs: any[], sourceHint?: string): any | null {
        const sortedPairs = [...pairs].sort((a, b) => {
            return this.getDexPairScore(b, sourceHint) - this.getDexPairScore(a, sourceHint);
        });

        return sortedPairs[0] ?? null;
    }

    private getDexPairScore(pair: any, sourceHint?: string): number {
        const liquidityUsd = Number(pair?.liquidity?.usd || 0);
        if (liquidityUsd < 100) return 0;

        const volume24h = Number(pair?.volume?.h24 || 0);
        const volume5m = Number(pair?.volume?.m5 || 0);
        const txns24h = Number(pair?.txns?.h24?.buys || 0) + Number(pair?.txns?.h24?.sells || 0);
        const txns5m = Number(pair?.txns?.m5?.buys || 0) + Number(pair?.txns?.m5?.sells || 0);
        const momentumScore = Math.min(100, (volume5m / 500) * 20 + (txns5m / 10) * 10);

        const pairCreatedAt = typeof pair?.pairCreatedAt === 'number' ? pair.pairCreatedAt : null;
        const ageHours = typeof pairCreatedAt === 'number'
            ? Math.max(0, (Date.now() - pairCreatedAt) / (1000 * 60 * 60))
            : null;

        const sourceMatchBonus = this.getDexSourceMatchBonus(pair, sourceHint);
        const isSniping = this.isSnipingSource(sourceHint || '');
        const recencyBonus = isSniping && typeof ageHours === 'number'
            ? Math.max(0, 2 - ageHours) * 75_000
            : 0;

        return sourceMatchBonus
            + recencyBonus
            + (volume24h * 0.8)
            + (volume5m * 5)
            + (txns24h * 100)
            + (txns5m * 900)
            + (momentumScore * 500)
            + (liquidityUsd * 0.3);
    }

    private getDexSourceMatchBonus(pair: any, sourceHint?: string): number {
        if (!sourceHint) return 0;
        const dexId = String(pair?.dexId || '').toLowerCase();
        const sourceLower = sourceHint.toLowerCase();
        if (sourceLower.includes('raydium') && dexId.includes('raydium')) return 5000;
        if (sourceLower.includes('pump') && dexId.includes('pump')) return 10000;
        if (sourceLower.includes('meteora') && dexId.includes('meteora')) return 5000;
        if (sourceLower.includes('orca') && dexId.includes('orca')) return 5000;
        return 0;
    }

    mapPairToDexMarketData(pair: any, sourceLabel?: string, signalLabels?: string[]): DexMarketData {
        const pairCreatedAt = typeof pair?.pairCreatedAt === 'number' ? pair.pairCreatedAt : undefined;
        const ageHours = typeof pairCreatedAt === 'number'
            ? (Date.now() - pairCreatedAt) / (1000 * 60 * 60)
            : undefined;
        const buys5m = Number(pair?.txns?.m5?.buys || 0);
        const sells5m = Number(pair?.txns?.m5?.sells || 0);
        const txns5m = buys5m + sells5m;
        const txns24h = Number(pair?.txns?.h24?.buys || 0) + Number(pair?.txns?.h24?.sells || 0);
        const volume5m = Number(pair?.volume?.m5 || 0);
        const holderCountRaw = Number(pair?.info?.holders || 0);
        const buySellRatio5m = sells5m <= 0
            ? (buys5m > 0 ? buys5m : 0)
            : buys5m / sells5m;
        const priceChange5m = Number(pair?.priceChange?.m5 || 0);
        const momentumScore = Math.min(
            100,
            Math.round(
                Math.min(40, volume5m / 250)
                + Math.min(30, txns5m * 1.5)
                + Math.max(0, Math.min(20, (buySellRatio5m - 1) * 20))
                + Math.max(0, Math.min(10, priceChange5m))
            )
        );
        const boostsActive = Number(pair?.boosts?.active || 0);
        const socialLinks = this.extractDexSocialLinks(pair);
        const socialPresenceScore = this.calculateSocialPresenceScore(socialLinks, boostsActive);

        return {
            symbol: pair?.baseToken?.symbol || 'UNKNOWN',
            name: pair?.baseToken?.name || 'Unknown Token',
            price: parseFloat(pair?.priceUsd || '0'),
            liquidity: Number(pair?.liquidity?.usd || 0),
            volume24h: Number(pair?.volume?.h24 || 0),
            volume5m,
            txns5m,
            buys5m,
            sells5m,
            buySellRatio5m,
            momentumScore,
            txns24h,
            marketCapUsd: Number(pair?.marketCap || 0),
            fdvUsd: Number(pair?.fdv || 0),
            priceChange5m: Number(pair?.priceChange?.m5 || 0),
            priceChange24h: Number(pair?.priceChange?.h24 || 0),
            ...(typeof pairCreatedAt === 'number' ? { pairCreatedAt } : {}),
            ...(typeof ageHours === 'number' ? { ageHours } : {}),
            ...(typeof pair?.pairAddress === 'string' ? { pairAddress: pair.pairAddress } : {}),
            ...(holderCountRaw > 0 ? { holderCount: holderCountRaw } : {}),
            ...(Object.keys(socialLinks).length ? { socialLinks } : {}),
            ...(Number.isFinite(boostsActive) ? { boostsActive } : {}),
            ...(Number.isFinite(socialPresenceScore) ? { socialPresenceScore } : {}),
            ...(sourceLabel ? { sourceLabel } : {}),
            ...(Array.isArray(signalLabels) && signalLabels.length ? { signalLabels } : {})
        };
    }

    private extractDexSocialLinks(pair: any): Record<string, string> {
        const links: Record<string, string> = {};
        const socials = Array.isArray(pair?.info?.socials) ? pair.info.socials : [];
        const websites = Array.isArray(pair?.info?.websites) ? pair.info.websites : [];

        for (const social of socials) {
            const type = typeof social?.type === 'string' ? social.type.trim().toLowerCase() : '';
            const url = typeof social?.url === 'string' ? social.url.trim() : '';
            if (!type || !url) continue;
            links[type] = url;
        }
        for (const site of websites) {
            const label = typeof site?.label === 'string' ? site.label.trim().toLowerCase() : 'website';
            const url = typeof site?.url === 'string' ? site.url.trim() : '';
            if (!url) continue;
            if (!links[label]) links[label] = url;
        }
        return links;
    }

    private calculateSocialPresenceScore(socialLinks: Record<string, string>, boostsActive: number): number {
        let score = 0;
        if (socialLinks.website) score += 20;
        if (socialLinks.twitter || socialLinks.x) score += 20;
        if (socialLinks.telegram) score += 20;
        if (socialLinks.discord) score += 10;
        const otherLinks = Object.keys(socialLinks).filter(key => !['website', 'twitter', 'x', 'telegram', 'discord'].includes(key)).length;
        score += Math.min(20, otherLinks * 5);
        score += Math.min(10, (boostsActive || 0) * 2);
        return Math.min(100, score);
    }

    async fetchGeckoData(tokenAddress: string): Promise<GeckoData | null> {
        return await fetchGeckoData(tokenAddress);
    }
}
