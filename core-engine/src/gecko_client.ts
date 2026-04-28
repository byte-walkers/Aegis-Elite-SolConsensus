import axios from 'axios';

const GECKO_TERMINAL_API_BASE_URL = 'https://api.geckoterminal.com/api/v2';

export interface GeckoPoolData {
    poolAddress: string;
    name: string;
    baseTokenPriceUsd: string;
    quoteTokenPriceUsd: string;
    fdvUsd: string;
    marketCapUsd: string | null;
    reserveInUsd: string;
    volumeUsd: {
        m5: string;
        h1: string;
        h6: string;
        h24: string;
    };
    priceChangePercentage: {
        m5: string;
        h1: string;
        h6: string;
        h24: string;
    };
    transactions: {
        m5: { buys: number; sells: number; buyers: number; sellers: number };
        h1: { buys: number; sells: number; buyers: number; sellers: number };
        h6: { buys: number; sells: number; buyers: number; sellers: number };
        h24: { buys: number; sells: number; buyers: number; sellers: number };
    };
}

export interface GeckoTokenSecurity {
    gtScore: number;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    isHoneypot: boolean | null;
}

export interface GeckoData {
    pools: GeckoPoolData[];
    security: GeckoTokenSecurity | null;
}

export async function fetchGeckoData(tokenAddress: string): Promise<GeckoData | null> {
    try {
        // Fetch Pools
        const poolsResponse = await axios.get(`${GECKO_TERMINAL_API_BASE_URL}/networks/solana/tokens/${tokenAddress}/pools`, {
            timeout: 5000,
            headers: { 'Accept': 'application/json;version=20230302' }
        });

        const poolsData = poolsResponse.data?.data || [];
        const pools: GeckoPoolData[] = poolsData.map((p: any) => ({
            poolAddress: p.attributes.address,
            name: p.attributes.name,
            baseTokenPriceUsd: p.attributes.base_token_price_usd,
            quoteTokenPriceUsd: p.attributes.quote_token_price_usd,
            fdvUsd: p.attributes.fdv_usd,
            marketCapUsd: p.attributes.market_cap_usd,
            reserveInUsd: p.attributes.reserve_in_usd,
            volumeUsd: p.attributes.volume_usd,
            priceChangePercentage: p.attributes.price_change_percentage,
            transactions: p.attributes.transactions
        }));

        // Fetch Security Info
        let security: GeckoTokenSecurity | null = null;
        try {
            const infoResponse = await axios.get(`${GECKO_TERMINAL_API_BASE_URL}/networks/solana/tokens/${tokenAddress}/info`, {
                timeout: 5000,
                headers: { 'Accept': 'application/json;version=20230302' }
            });

            const attributes = infoResponse.data?.data?.attributes;
            if (attributes) {
                security = {
                    gtScore: attributes.gt_score || 0,
                    mintAuthority: attributes.mint_authority,
                    freezeAuthority: attributes.freeze_authority,
                    isHoneypot: attributes.gt_score_details?.pool?.honeypot_risk === 'high'
                };
            }
        } catch (e) {
            console.warn(`Failed to fetch Gecko security info for ${tokenAddress}:`, e instanceof Error ? e.message : e);
        }

        return { pools, security };
    } catch (error) {
        console.error(`Error fetching GeckoTerminal data for ${tokenAddress}:`, error instanceof Error ? error.message : error);
        return null;
    }
}
