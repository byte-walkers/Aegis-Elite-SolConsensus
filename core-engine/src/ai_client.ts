import axios from 'axios';
import dotenv from 'dotenv';

dotenv.config();

const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://localhost:8000';
export type AiMode = 'old' | 'new' | 'hybrid' | 'validator' | 'deepseek';

export interface TokenData {
    address: string;
    symbol: string;
    name: string;
    decimals: number;
    initial_liquidity: number;
    total_supply: number;
    is_mint_revoked: boolean;
    is_freeze_revoked: boolean;
    is_lp_burned: boolean;
    top_holders: any[];
    source?: string;
    social_links?: { [key: string]: string };
    description?: string;
    volume_24h?: number;
    volume_5m?: number;
    txns_24h?: number;
    txns_5m?: number;
    buy_sell_ratio_5m?: number;
    momentum_score?: number;
    price_change_5m?: number;
    holder_count?: number;
    age_hours?: number;
    price_change_24h?: number;
    market_cap_usd?: number;
    fdv_usd?: number;
    security_validation_status?: string;
    community_score?: number;
    social_presence_score?: number;
    boosts_active?: number;
    gecko_data?: any;
    smart_money_count?: number;
    smart_money_inflow?: number;
}

export interface WalletData {
    address: string;
    total_trades: number;
    win_rate: number;
    pnl_usd: number;
    avg_holding_time: number;
    recent_transactions: any[];
}

export interface AnalysisResult {
    score: number;
    decision: 'BUY' | 'SKIP' | 'FLAG' | 'FOLLOW' | 'IGNORE';
    risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'SCAM';
    summary: any;
    reasoning: string;
    model_details?: any[];
}

export interface AIRuntimeStatus {
    status: 'ok' | 'offline';
    current_mode: AiMode;
    available_modes: AiMode[];
    profiles: Record<string, Record<string, string[]>>;
    current_profile: Record<string, string[]>;
    active_models: string[];
    model_catalog: Record<string, { role: string; weight: number; family: string }>;
}

export class AIClient {
    private buildRequestConfig(aiMode?: AiMode) {
        return aiMode
            ? { headers: { 'X-AI-Mode': aiMode } }
            : {};
    }

    private getErrorMessage(error: unknown): string {
        if (axios.isAxiosError(error)) {
            if (error.response) {
                return `HTTP ${error.response.status}: ${JSON.stringify(error.response.data)}`;
            }

            if (error.request) {
                return `No response from AI engine at ${AI_ENGINE_URL}`;
            }
        }

        if (error instanceof Error && error.message) {
            return error.message;
        }

        return 'Unknown error';
    }

    async analyzeToken(data: TokenData, aiMode?: AiMode): Promise<AnalysisResult> {
        return this.withRetry(() => axios.post(`${AI_ENGINE_URL}/analyze`, data, this.buildRequestConfig(aiMode)));
    }

    async analyzeMomentum(data: TokenData, aiMode?: AiMode): Promise<AnalysisResult> {
        return this.withRetry(() => axios.post(`${AI_ENGINE_URL}/analyze-momentum`, data, this.buildRequestConfig(aiMode)));
    }

    async analyzeSniping(data: TokenData, aiMode?: AiMode): Promise<AnalysisResult> {
        return this.withRetry(() => axios.post(`${AI_ENGINE_URL}/analyze-sniping`, data, this.buildRequestConfig(aiMode)));
    }

    async analyzeWallet(data: WalletData, aiMode?: AiMode): Promise<AnalysisResult> {
        try {
            const response = await this.withRetryRaw(() => axios.post(`${AI_ENGINE_URL}/analyze-wallet`, data, this.buildRequestConfig(aiMode)));
            return response.data;
        } catch (error: unknown) {
            const message = this.getErrorMessage(error);
            console.error('Wallet analysis failed:', message);
            return { score: 0, decision: 'IGNORE', risk_level: 'HIGH', summary: {}, reasoning: message };
        }
    }

    private async withRetry<T>(fn: () => Promise<{ data: T }>, maxRetries = 3): Promise<T | any> {
        try {
            const response = await this.withRetryRaw(fn, maxRetries);
            return response.data;
        } catch (error: unknown) {
            const message = this.getErrorMessage(error);
            console.error('AI Analysis request failed after retries:', message);
            return {
                score: 0,
                decision: 'SKIP',
                risk_level: 'HIGH',
                summary: {},
                reasoning: `Request error: ${message}`
            };
        }
    }

    private async withRetryRaw<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
        let lastError: any;
        for (let i = 0; i <= maxRetries; i++) {
            try {
                return await fn();
            } catch (error: any) {
                lastError = error;
                const status = error.response?.status;
                const isRetryable = status === 503 || status === 429 || !status; // 503 Busy, 429 Rate Limit, or Network Error
                
                if (isRetryable && i < maxRetries) {
                    const delay = Math.pow(2, i) * 1000 + Math.random() * 1000;
                    console.warn(`AI Engine busy or network error (Status ${status}). Retrying in ${Math.round(delay)}ms... (Attempt ${i + 1}/${maxRetries})`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                    continue;
                }
                throw error;
            }
        }
        throw lastError;
    }

    async setMode(aiMode: AiMode): Promise<AIRuntimeStatus | null> {
        try {
            const response = await axios.post(`${AI_ENGINE_URL}/config`, { ai_mode: aiMode });
            return response.data;
        } catch (error: unknown) {
            const message = this.getErrorMessage(error);
            console.error('AI mode update failed:', message);
            return null;
        }
    }

    async getRuntimeStatus(): Promise<AIRuntimeStatus> {
        try {
            const response = await axios.get(`${AI_ENGINE_URL}/health`);
            return response.data;
        } catch {
            return {
                status: 'offline',
                current_mode: 'hybrid',
                available_modes: ['old', 'new', 'hybrid', 'validator'],
                profiles: {},
                current_profile: {},
                active_models: [],
                model_catalog: {}
            };
        }
    }

    async checkHealth(): Promise<boolean> {
        try {
            const response = await axios.get(`${AI_ENGINE_URL}/health`);
            return response.data.status === 'ok';
        } catch {
            return false;
        }
    }
}
