import axios from 'axios';
import { TradingBot } from './bot.js';
import type { DexMarketData } from './market_data.js';

const DEXSCREENER_API_BASE_URL = 'https://api.dexscreener.com';

export class ScannerService {
    public isHunterScanRunning = false;
    private lastAxiomDiscoverSyncAt = 0;
    private axiomBackoffUntil = 0;
    private lastAxiomErrorLogAt = 0;
    private lastAxiomParseWarningAt = 0;
    private lastPumpFunDiscoveryAt = 0;
    private readonly tokenBurstCounter: Map<string, number[]> = new Map();

    constructor(private bot: TradingBot) {}

    public async handleNewDiscovery(tokenAddress: string, source: string, preloadedDexData?: DexMarketData) {
        if (!this.bot.botStarted) return;
        if (this.bot.positionManager.hasPosition(tokenAddress)) return;

        const now = Date.now();
        let timestamps = this.tokenBurstCounter.get(tokenAddress) || [];
        timestamps.push(now);
        timestamps = timestamps.filter((ts: number) => now - ts < this.bot.config.burstActivityWindowMs);
        this.tokenBurstCounter.set(tokenAddress, timestamps);

        const isBurst = timestamps.length >= this.bot.config.burstActivityThreshold;
        const sourceWithBurst = isBurst ? `${source} (BURST)` : source;

        if (this.shouldThrottleDiscovery(source) && !isBurst) {
            return;
        }

        const discoveryKey = tokenAddress;
        if ((this.bot as any).inFlightDiscoveries.has(discoveryKey) || (this.bot.wasRecentlyDiscovered(discoveryKey) && !isBurst)) {
            return;
        }

        if (isBurst) {
            this.bot.addLog(`[FOMO] High velocity for ${tokenAddress.substring(0,8)}... (${timestamps.length} tx in ${this.bot.config.burstActivityWindowMs/1000}s)`);
        }

        this.noteObservedLaunch(tokenAddress, source);
        this.clearScheduledLaunchRecheck(discoveryKey);
        this.bot.markDiscovery(discoveryKey);
        (this.bot as any).inFlightDiscoveries.add(discoveryKey);

        this.bot.addLog(`Discovery [${sourceWithBurst}]: ${tokenAddress.substring(0,8)}...`);
        try {
            await (this.bot as any).processToken(tokenAddress, sourceWithBurst, preloadedDexData);
        } finally {
            (this.bot as any).inFlightDiscoveries.delete(discoveryKey);
        }
    }

    private shouldThrottleDiscovery(source: string): boolean {
        if (source === 'Pump.fun') {
            const now = Date.now();
            const gap = now - this.lastPumpFunDiscoveryAt;
            if (gap < this.bot.config.pumpFunMinDiscoveryGapMs) {
                return true;
            }
            this.lastPumpFunDiscoveryAt = now;
        }
        return false;
    }

    private noteObservedLaunch(tokenAddress: string, source: string) {
        if ((this.bot as any).isHotLaunchSource(source)) {
            const key = (this.bot as any).buildLaunchTrackingKey(tokenAddress, source);
            if (!this.bot.liveLaunchObservedAt.has(key)) {
                this.bot.liveLaunchObservedAt.set(key, Date.now());
            }
        }
    }

    private clearScheduledLaunchRecheck(tokenAddress: string) {
        // We clear for all sources to be safe
        const sources = ['Pump.fun', 'Bags', 'BonkSwap', 'Raydium'];
        for (const s of sources) {
            const key = (this.bot as any).buildLaunchTrackingKey(tokenAddress, s);
            const timer = (this.bot as any).scheduledLaunchRechecks.get(key);
            if (timer) {
                clearTimeout(timer);
                (this.bot as any).scheduledLaunchRechecks.delete(key);
            }
        }
    }

    public async startMomentumHunter() {
        if (this.isHunterScanRunning) return;
        this.isHunterScanRunning = true;
        this.bot.addLog(`[HUNTER] Momentum Hunter active. Interval: ${this.bot.hunterScanIntervalMs / 1000}s`);

        while (this.bot.botStarted) {
            try {
                await this.runHunterScan();
            } catch (error) {
                this.bot.addLog(`[HUNTER-ERROR] Scan loop failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
            }
            await new Promise(resolve => setTimeout(resolve, this.bot.hunterScanIntervalMs));
        }
        this.isHunterScanRunning = false;
    }

    public async runHunterScan() {
        this.bot.addLog('[HUNTER] Starting market discovery scan...');
        const [axiom, dexscreen, hot24h] = await Promise.all([
            this.fetchAxiomDiscoverCandidates(),
            this.fetchDexScreenerBoosted(),
            this.fetchHotTokens24h()
        ]);

        const candidates = [
            ...axiom.map(c => ({ ...c, source: 'Axiom' })),
            ...dexscreen.map(c => ({ ...c, source: 'DexScreener Boost' })),
            ...hot24h.map(c => ({ ...c, source: 'Hot 24h' }))
        ];

        if (candidates.length > 0) {
            this.bot.addLog(`[HUNTER] Found ${candidates.length} potential candidates. Processing batch...`);
            await this.processDiscoveryBatch(candidates);
        } else {
            this.bot.addLog('[HUNTER] No new candidates found in this cycle.');
        }
    }

    public async processDiscoveryBatch(candidates: Array<{ address: string; source: string; dexData?: DexMarketData }>) {
        // Limit concurrency to avoid hitting rate limits too hard
        const batchSize = (this.bot as any).scanBatchConcurrency || 3;
        for (let i = 0; i < candidates.length; i += batchSize) {
            const batch = candidates.slice(i, i + batchSize);
            await Promise.all(batch.map(c => this.handleNewDiscovery(c.address, c.source, c.dexData)));
        }
    }

    public async fetchDexScreenerBoosted(): Promise<Array<{ address: string; dexData: DexMarketData }>> {
        try {
            const response = await axios.get(`${DEXSCREENER_API_BASE_URL}/token-boosts/latest/v1`, { timeout: 8000 });
            if (!Array.isArray(response.data)) return [];

            const candidates = response.data
                .filter((b: any) => b.chainId === 'solana')
                .slice(0, 15)
                .map((b: any) => ({ address: b.tokenAddress }));
            
            return candidates;
        } catch (error) {
            return [];
        }
    }

    public async fetchHotTokens24h(): Promise<Array<{ address: string; dexData: DexMarketData }>> {
        // Implementation for fetching trending tokens (placeholder or actual logic)
        return [];
    }

    public async fetchAxiomDiscoverCandidates(): Promise<Array<{ address: string; dexData: DexMarketData }>> {
        if (!this.bot.config.axiomDiscoverEnabled) return [];

        const now = Date.now();
        if (now < this.axiomBackoffUntil) return [];
        if ((now - this.lastAxiomDiscoverSyncAt) < this.bot.axiomDiscoverSyncIntervalMs) return [];
        this.lastAxiomDiscoverSyncAt = now;

        try {
            const response = await axios.get(this.bot.axiomDiscoverUrl, {
                timeout: 12000,
                headers: {
                    'accept': 'application/json',
                    'user-agent': 'Mozilla/5.0 (compatible; BotTrading-AI/1.0)'
                }
            });
            const html = String(response.data || '');
            const jsonMatches = [...html.matchAll(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/gi)];
            const firstMatch = jsonMatches[0];
            if (!firstMatch || !firstMatch[1]) return [];

            const parsed = JSON.parse(firstMatch[1] || '{}');
            const arrays = this.extractObjectArrays(parsed, 40);
            const candidates: Array<{ address: string; dexData: DexMarketData }> = [];

            for (const arr of arrays) {
                for (const item of arr) {
                    const mapped = this.mapAxiomRecordToCandidate(item);
                    if (mapped) candidates.push(mapped);
                }
            }
            return candidates.slice(0, this.bot.axiomMaxCandidates);
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 403) {
                this.axiomBackoffUntil = now + (this.bot as any).axiom403BackoffMs;
                this.bot.addLog(`[AXIOM] 403 Forbidden. Backing off for ${Math.round((this.bot as any).axiom403BackoffMs/60000)}m`);
            }
            return [];
        }
    }

    private extractObjectArrays(root: unknown, maxArrays: number = 30): any[][] {
        const arrays: any[][] = [];
        const stack: unknown[] = [root];

        while (stack.length && arrays.length < maxArrays) {
            const current = stack.pop();
            if (!current) continue;

            if (Array.isArray(current)) {
                if (current.length && current.some(item => item && typeof item === 'object')) {
                    arrays.push(current as any[]);
                }
                for (const item of current) {
                    if (item && typeof item === 'object') stack.push(item);
                }
                continue;
            }

            if (typeof current === 'object') {
                for (const value of Object.values(current as Record<string, unknown>)) {
                    if (value && typeof value === 'object') stack.push(value);
                }
            }
        }
        return arrays;
    }

    private mapAxiomRecordToCandidate(record: any): { address: string; dexData: DexMarketData } | null {
        if (!record || typeof record !== 'object') return null;

        const tokenObject = typeof record.token === 'object' && record.token ? record.token : {};
        const statsObject = typeof record.stats === 'object' && record.stats ? record.stats : {};
        const metricsObject = typeof record.metrics === 'object' && record.metrics ? record.metrics : {};

        const address = this.normalizeTokenAddress(
            record.address || record.tokenAddress || record.mint || record.ca || record.baseTokenAddress ||
            (tokenObject as any).address || (tokenObject as any).tokenAddress || (tokenObject as any).mint
        );
        if (!address) return null;

        const symbol = String(record.symbol || (tokenObject as any).symbol || record.ticker || 'UNKNOWN').toUpperCase();
        const name = String(record.name || (tokenObject as any).name || symbol);

        const price = this.toNumber(record.price || record.priceUsd || metricsObject.price || statsObject.price) || 0;
        const liquidity = this.toNumber(record.liquidity || record.liquidityUsd || statsObject.liquidity || metricsObject.liquidity) || 0;
        const volume24h = this.toNumber(record.volume24h || record.volume || record.h24Volume || statsObject.volume24h || metricsObject.volume24h || (record.volumeObj?.h24)) || 0;
        const txns24h = this.toNumber(record.txns24h || record.transactions24h || record.txCount24h || statsObject.txns24h || metricsObject.txns24h) || 0;
        const volume5m = this.toNumber(record.volume5m || record.m5Volume || statsObject.volume5m || metricsObject.volume5m || (record.volumeObj?.m5)) || 0;
        const txns5m = this.toNumber(record.txns5m || record.transactions5m || record.txCount5m || statsObject.txns5m || metricsObject.txns5m) || 0;
        const buySellRatio5m = this.toNumber(record.buySellRatio5m || record.buy_sell_ratio_5m || statsObject.buySellRatio5m || metricsObject.buySellRatio5m) || 0;
        const momentumScore = this.toNumber(record.momentumScore || record.momentum || statsObject.momentumScore || metricsObject.momentumScore) || 0;
        const ageHours = this.parseAgeHours(record.ageHours || record.age || record.ageH || record.createdAt || record.launchAt || (tokenObject as any).createdAt);

        if (typeof ageHours !== 'number' || !Number.isFinite(ageHours) || ageHours > 8) return null;

        const candidateSignals = [
            volume24h >= Math.max(5000, this.bot.hotTokenMinVolumeUsd * 0.2),
            txns24h >= Math.max(30, this.bot.hotTokenMinTxns24h * 0.25),
            volume5m >= Math.max(1000, this.bot.hotLaunchMinVolume5mUsd * 0.4),
            txns5m >= Math.max(6, this.bot.hotLaunchMinTxns5m * 0.5),
            buySellRatio5m >= Math.max(1.01, this.bot.hotLaunchMinBuySellRatio - 0.15),
            momentumScore >= Math.max(45, this.bot.hotTokenMinMomentumScore - 5)
        ].filter(Boolean).length;

        if (candidateSignals < 3) return null;

        const dexData: DexMarketData = {
            symbol, name, price, liquidity, volume24h, txns24h, volume5m, txns5m, buySellRatio5m, momentumScore, ageHours,
            sourceLabel: 'Axiom Discover',
            signalLabels: ['Hot <=8h', 'Axiom Discover']
        };

        return { address, dexData };
    }

    private normalizeTokenAddress(val: any): string | null {
        if (!val || typeof val !== 'string') return null;
        const trimmed = val.trim();
        if (trimmed.length < 32 || trimmed.length > 44) return null;
        return trimmed;
    }

    private toNumber(val: any): number | null {
        if (val === null || val === undefined) return null;
        const n = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^0-9.-]/g, ''));
        return Number.isFinite(n) ? n : null;
    }

    private parseAgeHours(val: any): number | null {
        if (val === null || val === undefined) return null;
        if (typeof val === 'number') return val > 1000000000 ? (Date.now() - val) / 3600000 : val;
        const s = String(val).toLowerCase();
        if (s.includes('h')) return parseFloat(s);
        if (s.includes('m')) return parseFloat(s) / 60;
        if (s.includes('d')) return parseFloat(s) * 24;
        const ts = Date.parse(s);
        if (!isNaN(ts)) return (Date.now() - ts) / 3600000;
        return null;
    }
}
