import {
    Connection,
    Keypair,
    LAMPORTS_PER_SOL,
    PublicKey,
    SystemProgram,
    TransactionInstruction,
    VersionedTransaction
} from '@solana/web3.js';
import dotenv from 'dotenv';
import axios from 'axios';
import bs58 from 'bs58';
import { decrypt } from './crypto_utils.js';

dotenv.config();

const JITO_TIP_ADDRESSES = [
    '96gYZGLnJYVFmbjzREpQ7v3R3W6dcz3u3jGToAQCvByC',
    'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
    'Cw8CFyMvRWqyUvT9SUDC4dWfg77R389rRscKieyXdUqG',
    'ADu3HjUuUnM6z2hbVLaFF3iDNkaS75i8t4CX7S589rJ3',
    'DfXygSm4jCyvG8UMEXrS8vfeWpL9Wwp6i72K9A7GqKPG',
    'DttWaMuVvS6B8pfH7y9D6Uu5rnoTBeoG7m3A8yUBNZqy',
    'AD98836mvUre9S9G8v6Rauv99Z7Z4Q8XG6vVAdyC9A3'
];
const JITO_BLOCK_ENGINE_URL = process.env.JITO_BLOCK_ENGINE_URL || 'https://mainnet.block-engine.jito.wtf/api/v1/bundles';
const JITO_ENABLED = process.env.JITO_ENABLED === 'true';
const JITO_TIP_AMOUNT_SOL = Number(process.env.JITO_TIP_AMOUNT_SOL || 0.0001);

const RAYDIUM_LIQUIDITY_PROGRAM_ID_V4 = new PublicKey('675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8');
const PUMP_FUN_PROGRAM_ID = new PublicKey('6EF8rrecthRUKp6vGvUf3K2Mvj9VbFdfDNG7P85z7F2');
const BAGS_DBC_PROGRAM_ID = new PublicKey('dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN');
const BONKSWAP_PROGRAM_ID = new PublicKey('BSwp6bEBihVLdqJRKGgzjcGLHkcTuzmSo1TQkHepzH8p');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const KNOWN_QUOTE_MINTS = new Set([
    SOL_MINT,
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
    'Es9vMFrzaCERmJfrF4H2Q8S3FoZT3zh7TBTtJUqvGjNF', // USDT
]);
const JUPITER_API_BASE_URL = (process.env.JUPITER_API_BASE_URL || 'https://lite-api.jup.ag/ultra/v1').replace(/\/+$/, '');
const PUMP_FUN_WS_URL = (process.env.PUMP_FUN_WS_URL || 'wss://pumpportal.fun/api/data').trim();
const PUMP_FUN_WS_ENABLED = process.env.PUMP_FUN_WS_ENABLED !== 'false';
const SNIPING_TX_LOOKUP_RETRY_MS = Math.max(150, Number(process.env.SNIPING_TX_LOOKUP_RETRY_MS || 300));
const SNIPING_TX_LOOKUP_RETRY_COUNT = Math.max(3, Number(process.env.SNIPING_TX_LOOKUP_RETRY_COUNT || 8));
const SOURCE_FALLBACK_POLL_ENABLED = process.env.SOURCE_FALLBACK_POLL_ENABLED !== 'false';
const SOURCE_FALLBACK_POLL_INTERVAL_MS = Math.max(5000, Number(process.env.SOURCE_FALLBACK_POLL_INTERVAL_MS || 15000));
const SOURCE_FALLBACK_POLL_LIMIT = Math.max(3, Number(process.env.SOURCE_FALLBACK_POLL_LIMIT || 6));
const ULTRA_SLIPPAGE_BPS_RAW = Number(process.env.ULTRA_SLIPPAGE_BPS || '');
const ULTRA_SLIPPAGE_BPS = Number.isFinite(ULTRA_SLIPPAGE_BPS_RAW) && ULTRA_SLIPPAGE_BPS_RAW > 0
    ? Math.round(Math.max(1, Math.min(5000, ULTRA_SLIPPAGE_BPS_RAW)))
    : null;

interface OrderResponse {
    inputMint: string;
    outputMint: string;
    inAmount: string;
    outAmount: string;
    requestId: string;
    transaction: string | null;
    errorCode?: number;
    error?: string;
}

interface ExecuteResponse {
    status: 'Success' | 'Failed';
    signature?: string;
    error?: string;
    code?: number;
    totalInputAmount?: string;
    totalOutputAmount?: string;
    inputAmountResult?: string;
    outputAmountResult?: string;
}

export interface SwapExecutionResult {
    signature: string;
    inputMint: string;
    outputMint: string;
    inputAmountUi: number;
    outputAmountUi: number;
}

export interface WalletStatus {
    address: string | null;
    solBalance: number;
    mode: 'ACTIVE_TRADING' | 'SIGNER_READY' | 'WATCH_ONLY';
    signerLoaded: boolean;
    canTrade: boolean;
}

export interface RpcDiagnostics {
    httpEndpoint: string;
    wsEndpoint: string | null;
    configuredHttpEndpoints: string[];
    requests: number;
    successes: number;
    errors: number;
    lastMethod: string | null;
    lastRequestAt: number | null;
    lastSuccessAt: number | null;
    lastErrorAt: number | null;
    lastError: string | null;
    lastLatencyMs: number | null;
    healthy: boolean | null;
    lastHealthCheckAt: number | null;
    lastHealthCheckSlot: number | null;
}

export class SolanaService {
    private connection: Connection;
    private wallet: Keypair;
    public signerLoaded = false;
    private tradingEnabled = process.env.REAL_TRADING_ENABLED === 'true';
    private readonly jupiterApiKey = process.env.JUPITER_API_KEY?.trim() || undefined;
    private readonly discoverySignatureTtlMs = Number(process.env.DISCOVERY_SIGNATURE_TTL_MS || 300000);
    private readonly discoveryTokenTtlMs = Number(process.env.DISCOVERY_TOKEN_TTL_MS || 120000);
    private readonly discoveryRpcMinIntervalMs = Number(process.env.DISCOVERY_RPC_MIN_INTERVAL_MS || 500);
    private onPumpFunCallback?: (tokenAddress: string) => void;
    private onBagsCallback?: (tokenAddress: string) => void;
    private onBonkSwapCallback?: (tokenAddress: string) => void;
    private onNewPoolCallback?: (tokenAddress: string) => void;
    private readonly recentDiscoverySignatures = new Map<string, number>();
    private readonly recentDiscoveryTokens = new Map<string, number>();
    private parsedTransactionQueue: Promise<void> = Promise.resolve();
    private lastParsedTransactionLookupAt = 0;
    private pumpFunSocket: any = null;
    private pumpFunReconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private pumpFunReconnectAttempts = 0;
    private pumpFunFallbackListening = false;
    private activeLogListenerIds: number[] = [];
    private readonly sourcePollTimers = new Map<string, ReturnType<typeof setInterval>>();
    private readonly rpcDebugLogs = process.env.RPC_DEBUG_LOGS === 'true';
    private readonly rpcRetryCount = Math.max(0, Number(process.env.RPC_RETRY_COUNT || 2));
    private readonly rpcRetryBaseDelayMs = Math.max(100, Number(process.env.RPC_RETRY_BASE_DELAY_MS || 600));
    private rpcDiagnostics: RpcDiagnostics;
    private readonly configuredHttpRpcEndpoints: string[];
    private readonly configuredWssRpcEndpoints: string[];
    private activeRpcEndpointIndex = 0;

    constructor(customPassword?: string) {
        const primaryInput = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
        const primaryUrls = primaryInput.split(',').map(s => s.trim()).filter(s => s.length > 0);
        
        const wssInput = process.env.SOLANA_WSS_URL || '';
        this.configuredWssRpcEndpoints = wssInput.split(',').map(u => u.trim()).filter(u => u.length > 0);

        const fallbackRpcUrls = (process.env.SOLANA_RPC_FALLBACK_URLS || '')
            .split(',')
            .map(url => url.trim())
            .filter(url => url.length > 0);
            
        this.configuredHttpRpcEndpoints = Array.from(new Set([...primaryUrls, ...fallbackRpcUrls]));
        this.activeRpcEndpointIndex = 0;
        
        const rpcUrl = this.configuredHttpRpcEndpoints[0] || 'https://api.mainnet-beta.solana.com';
        const wssUrl = this.configuredWssRpcEndpoints[0];
        
        const connectionConfig = wssUrl
            ? { commitment: 'confirmed' as const, wsEndpoint: wssUrl }
            : { commitment: 'confirmed' as const };

        this.connection = new Connection(rpcUrl, connectionConfig);
        this.rpcDiagnostics = {
            httpEndpoint: this.sanitizeRpcEndpoint(rpcUrl),
            wsEndpoint: wssUrl ? this.sanitizeRpcEndpoint(wssUrl) : null,
            configuredHttpEndpoints: this.configuredHttpRpcEndpoints.map(url => this.sanitizeRpcEndpoint(url)),
            requests: 0,
            successes: 0,
            errors: 0,
            lastMethod: null,
            lastRequestAt: null,
            lastSuccessAt: null,
            lastErrorAt: null,
            lastError: null,
            lastLatencyMs: null,
            healthy: null,
            lastHealthCheckAt: null,
            lastHealthCheckSlot: null
        };

        const encryptedKey = process.env.ENCRYPTED_PRIVATE_KEY;
        const rawPrivateKey = process.env.PRIVATE_KEY;

        if (encryptedKey && customPassword) {
            try {
                const decrypted = decrypt(encryptedKey, customPassword);
                this.wallet = Keypair.fromSecretKey(bs58.decode(decrypted));
                this.signerLoaded = true;
                console.log('[SECURITY] Wallet loaded successfully from encrypted memory.');
                // Clear password from local scope (not possible to fully wipe in JS, but we null it)
                customPassword = '';
            } catch (e) {
                console.error('[SECURITY] Failed to decrypt wallet. Invalid password.');
                this.wallet = Keypair.generate();
            }
        } else if (rawPrivateKey && rawPrivateKey !== 'your_private_key_here' && rawPrivateKey !== '') {
            try {
                this.wallet = Keypair.fromSecretKey(bs58.decode(rawPrivateKey));
                this.signerLoaded = true;
                console.warn('[SECURITY] Using raw PRIVATE_KEY. Highly recommended to use setup_security.ts and ENCRYPTED_PRIVATE_KEY.');
            } catch {
                console.error('Invalid Private Key format. Using watch-only mode.');
                this.wallet = Keypair.generate();
            }
        } else {
            console.warn('Running in watch-only mode (No signer).');
            this.wallet = Keypair.generate();
        }

        if (this.tradingEnabled && !this.signerLoaded) {
            console.warn('Trading is enabled, but PRIVATE_KEY is missing or invalid. Real execution is disabled until a valid key is configured.');
        }

        if (ULTRA_SLIPPAGE_BPS) {
            console.log(`[JUPITER] Ultra slippage guard active at ${ULTRA_SLIPPAGE_BPS} bps.`);
        }
    }

    async listenForPumpFun(callback: (tokenAddress: string) => void) {
        this.onPumpFunCallback = callback;
        console.log('Listening for new launches on Pump.fun...');
        const websocketStarted = PUMP_FUN_WS_ENABLED && this.startPumpFunWebSocket(callback);

        if (!websocketStarted) {
            console.warn('[PUMP.FUN] PumpPortal websocket is unavailable. Falling back to on-chain program logs.');
            this.ensurePumpFunFallback(callback);
        }
    }

    async listenForBags(callback: (tokenAddress: string) => void) {
        this.onBagsCallback = callback;
        console.log('Listening for new launches on Bags (Meteora DBC)...');
        const id = this.connection.onLogs(BAGS_DBC_PROGRAM_ID, ({ logs, err, signature }) => {
            if (err) return;
            if (this.matchesLaunchLog('BAGS', logs)) {
                console.log(`[BAGS] Candidate launch log detected. Sig: ${signature}`);
                void this.extractTokenWithRetry(signature, 'BAGS', callback);
            }
        }, 'processed');
        this.activeLogListenerIds.push(id);
        this.startProgramSignatureFallbackPoll(BAGS_DBC_PROGRAM_ID, 'BAGS', callback);
    }

    async listenForBonkSwap(callback: (tokenAddress: string) => void) {
        this.onBonkSwapCallback = callback;
        console.log('Listening for new pools on BonkSwap...');
        const id = this.connection.onLogs(BONKSWAP_PROGRAM_ID, ({ logs, err, signature }) => {
            if (err) return;
            if (this.matchesLaunchLog('BONKSWAP', logs)) {
                console.log(`[BONKSWAP] Candidate launch log detected. Sig: ${signature}`);
                void this.extractTokenWithRetry(signature, 'BONKSWAP', callback);
            }
        }, 'processed');
        this.activeLogListenerIds.push(id);
        this.startProgramSignatureFallbackPoll(BONKSWAP_PROGRAM_ID, 'BONKSWAP', callback);
    }

    async listenForNewPools(callback: (tokenAddress: string) => void) {
        this.onNewPoolCallback = callback;
        console.log('Listening for new pools on Raydium...');
        const id = this.connection.onLogs(RAYDIUM_LIQUIDITY_PROGRAM_ID_V4, ({ logs, err, signature }) => {
            if (err) return;
            if (logs.some(log => log.includes('initialize2'))) {
                void this.extractTokenWithRetry(signature, 'RAYDIUM', callback);
            }
        }, 'confirmed');
        this.activeLogListenerIds.push(id);
    }

    async getWalletStatus(): Promise<WalletStatus> {
        if (!this.signerLoaded) {
            return {
                address: null,
                solBalance: 0,
                mode: 'WATCH_ONLY',
                signerLoaded: false,
                canTrade: false
            };
        }

        const lamports = await this.trackRpcCall('getBalance', async () =>
            this.connection.getBalance(this.wallet.publicKey, 'confirmed')
        );
        const canTrade = this.canTradeReal();
        return {
            address: this.wallet.publicKey.toBase58(),
            solBalance: lamports / LAMPORTS_PER_SOL,
            mode: canTrade ? 'ACTIVE_TRADING' : 'SIGNER_READY',
            signerLoaded: true,
            canTrade
        };
    }

    async getTokenBalance(mintAddress: string): Promise<{ amountRaw: bigint; amountUi: number; decimals: number }> {
        if (!this.signerLoaded) {
            return { amountRaw: 0n, amountUi: 0, decimals: mintAddress === SOL_MINT ? 9 : 0 };
        }

        if (mintAddress === SOL_MINT) {
            const lamports = await this.trackRpcCall('getBalance', async () =>
                this.connection.getBalance(this.wallet.publicKey, 'confirmed')
            );
            return {
                amountRaw: BigInt(lamports),
                amountUi: lamports / LAMPORTS_PER_SOL,
                decimals: 9
            };
        }

        const response = await this.trackRpcCall('getParsedTokenAccountsByOwner', async () =>
            this.connection.getParsedTokenAccountsByOwner(
                this.wallet.publicKey,
                { mint: new PublicKey(mintAddress) },
                'confirmed'
            )
        );

        let amountRaw = 0n;
        let decimals = 0;

        for (const account of response.value) {
            const parsed = account.account.data.parsed;
            if (!parsed || typeof parsed !== 'object' || !('info' in parsed)) {
                continue;
            }

            const info = parsed.info as {
                tokenAmount?: {
                    amount?: string;
                    decimals?: number;
                };
            };

            if (!info.tokenAmount?.amount) {
                continue;
            }

            amountRaw += BigInt(info.tokenAmount.amount);
            decimals = info.tokenAmount.decimals ?? decimals;
        }

        return {
            amountRaw,
            amountUi: this.toUiAmount(amountRaw, decimals),
            decimals
        };
    }

    canTradeReal(): boolean {
        return this.tradingEnabled && this.signerLoaded;
    }

    hasSigner(): boolean {
        return this.signerLoaded;
    }

    isTradingEnabled(): boolean {
        return this.tradingEnabled;
    }

    setTradingEnabled(enabled: boolean): boolean {
        this.tradingEnabled = enabled;
        if (enabled && !this.signerLoaded) {
            console.warn('Trading was enabled from the dashboard, but a valid signer is not loaded yet.');
        }
        return this.canTradeReal();
    }

    getModeLabel(): string {
        if (this.canTradeReal()) {
            return 'ACTIVE TRADING MODE';
        }

        if (this.signerLoaded) {
            return 'SIGNER READY - SAFE MODE';
        }

        return 'WATCH-ONLY MODE';
    }

    getConnection(): Connection {
        return this.connection;
    }

    getRpcDiagnostics(): RpcDiagnostics {
        return { ...this.rpcDiagnostics };
    }

    async probeRpcHealth(): Promise<{ ok: boolean; slot?: number; error?: string }> {
        try {
            const slot = await this.trackRpcCall('getSlot', async () => this.connection.getSlot('processed'));
            this.rpcDiagnostics.healthy = true;
            this.rpcDiagnostics.lastHealthCheckAt = Date.now();
            this.rpcDiagnostics.lastHealthCheckSlot = slot;
            return { ok: true, slot };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.rpcDiagnostics.healthy = false;
            this.rpcDiagnostics.lastHealthCheckAt = Date.now();
            return { ok: false, error: message };
        }
    }

    async buyToken(address: string, amountSol: number): Promise<SwapExecutionResult> {
        if (!this.canTradeReal()) {
            throw new Error('Real trading is disabled. Enable trading from the dashboard and ensure PRIVATE_KEY is valid.');
        }

        const inputAmountRaw = this.toRawAmount(amountSol, 9);
        if (inputAmountRaw <= 0n) {
            throw new Error('Buy amount must be greater than 0.');
        }

        return await this.swapExactIn(SOL_MINT, address, inputAmountRaw, 9);
    }

    async sellToken(address: string, percent: number): Promise<SwapExecutionResult> {
        if (!this.canTradeReal()) {
            throw new Error('Real trading is disabled. Enable trading from the dashboard and ensure PRIVATE_KEY is valid.');
        }

        const tokenBalance = await this.getTokenBalance(address);
        if (tokenBalance.amountRaw <= 0n) {
            throw new Error(`No token balance available for ${address}.`);
        }

        const boundedPercent = Math.max(0, Math.min(percent, 100));
        const percentBps = BigInt(Math.round(boundedPercent * 100));
        const inputAmountRaw = (tokenBalance.amountRaw * percentBps) / 10000n;
        if (inputAmountRaw <= 0n) {
            throw new Error(`Calculated sell amount is 0 for ${address}.`);
        }

        return await this.swapExactIn(address, SOL_MINT, inputAmountRaw, tokenBalance.decimals);
    }

    private async swapExactIn(
        inputMint: string,
        outputMint: string,
        inputAmountRaw: bigint,
        inputDecimals: number
    ): Promise<SwapExecutionResult> {
        const order = await this.getUltraOrder(inputMint, outputMint, inputAmountRaw);
        if (!order.transaction) {
            throw new Error('Jupiter returned no signable transaction for this order.');
        }

        const signedTransaction = this.signOrderTransaction(order.transaction);
        const executeResult = await this.executeUltraOrder(signedTransaction, order.requestId);
        if (executeResult.status !== 'Success' || !executeResult.signature) {
            throw new Error(executeResult.error || 'Swap execution failed.');
        }

        const confirmedSignature = executeResult.signature;
        await this.trackRpcCall('confirmTransaction', async () =>
            this.connection.confirmTransaction(confirmedSignature, 'confirmed')
        );

        const outputDecimals = outputMint === SOL_MINT ? 9 : (await this.getTokenBalance(outputMint)).decimals;

        return {
            signature: executeResult.signature,
            inputMint,
            outputMint,
            inputAmountUi: this.toUiAmount(BigInt(executeResult.inputAmountResult || order.inAmount), inputDecimals),
            outputAmountUi: this.toUiAmount(BigInt(executeResult.outputAmountResult || order.outAmount), outputDecimals)
        };
    }

    private async getUltraOrder(inputMint: string, outputMint: string, inputAmountRaw: bigint): Promise<OrderResponse> {
        const headers: Record<string, string> = {};
        if (this.jupiterApiKey) {
            headers['x-api-key'] = this.jupiterApiKey;
        }

        const response = await axios.get<OrderResponse>(`${JUPITER_API_BASE_URL}/order`, {
            headers,
            params: {
                inputMint,
                outputMint,
                amount: inputAmountRaw.toString(),
                taker: this.wallet.publicKey.toBase58(),
                ...(ULTRA_SLIPPAGE_BPS ? { slippageBps: ULTRA_SLIPPAGE_BPS } : {})
            },
            timeout: 15000
        });

        if (response.data.error) {
            throw new Error(response.data.error);
        }

        return response.data;
    }

    private signOrderTransaction(transactionBase64: string): string {
        const transaction = VersionedTransaction.deserialize(Buffer.from(transactionBase64, 'base64'));
        transaction.sign([this.wallet]);
        return Buffer.from(transaction.serialize()).toString('base64');
    }

    private async executeUltraOrder(signedTransaction: string, requestId: string): Promise<ExecuteResponse> {
        if (JITO_ENABLED) {
            try {
                console.log('[JITO] Sending transaction via Jito Bundle...');
                const signature = await this.sendJitoBundle(signedTransaction);
                return { status: 'Success', signature };
            } catch (e) {
                console.warn(`[JITO] Bundle failed: ${e instanceof Error ? e.message : String(e)}. Falling back to Jupiter Execute.`);
            }
        }

        const headers: Record<string, string> = {
            'Content-Type': 'application/json'
        };

        if (this.jupiterApiKey) {
            headers['x-api-key'] = this.jupiterApiKey;
        }

        const response = await axios.post<ExecuteResponse>(`${JUPITER_API_BASE_URL}/execute`, {
            signedTransaction,
            requestId
        }, {
            headers,
            timeout: 30000
        });

        return response.data;
    }

    private async sendJitoBundle(signedSwapTx: string): Promise<string> {
        // 1. Create a tip transaction
        const tipAddress = JITO_TIP_ADDRESSES[Math.floor(Math.random() * JITO_TIP_ADDRESSES.length)] || JITO_TIP_ADDRESSES[0];
        const { blockhash } = await this.connection.getLatestBlockhash('confirmed');
        
        // We use a simple transfer for the tip
        const tipInstruction = SystemProgram.transfer({
            fromPubkey: this.wallet.publicKey,
            toPubkey: new PublicKey(tipAddress as string),
            lamports: Math.floor(JITO_TIP_AMOUNT_SOL * LAMPORTS_PER_SOL),
        });

        // Create a legacy transaction for the tip (Jito accepts mix of legacy/versioned)
        const { Transaction } = await import('@solana/web3.js');
        const tipTx = new Transaction().add(tipInstruction);
        tipTx.recentBlockhash = blockhash;
        tipTx.feePayer = this.wallet.publicKey;
        tipTx.sign(this.wallet);
        
        const signedTipTx = tipTx.serialize().toString('base64');

        // 2. Send bundle to Jito
        const response = await axios.post(JITO_BLOCK_ENGINE_URL, {
            jsonrpc: "2.0",
            id: 1,
            method: "sendBundle",
            params: [[signedSwapTx, signedTipTx]]
        });

        if (response.data.error) {
            throw new Error(`Jito Bundle Error: ${JSON.stringify(response.data.error)}`);
        }

        // The result is the bundle ID, but for our purposes, we return the swap signature
        // Extracting signature from the signedSwapTx
        const swapTx = VersionedTransaction.deserialize(Buffer.from(signedSwapTx, 'base64'));
        return bs58.encode(swapTx.signatures[0]);
    }

    private toRawAmount(uiAmount: number, decimals: number): bigint {
        return BigInt(Math.floor(uiAmount * Math.pow(10, decimals)));
    }

    private toUiAmount(rawAmount: bigint, decimals: number): number {
        return Number(rawAmount) / Math.pow(10, decimals);
    }

    private async extractTokenWithRetry(
        sig: string,
        sourceLabel: string,
        callback: (addr: string) => void,
        retries = 5
    ) {
        const fastLaunchSource = ['PUMP.FUN', 'BAGS', 'BONKSWAP'].includes(sourceLabel);
        const maxRetries = fastLaunchSource ? Math.max(retries, SNIPING_TX_LOOKUP_RETRY_COUNT) : retries;
        const retryDelayMs = fastLaunchSource ? SNIPING_TX_LOOKUP_RETRY_MS : 2000;
        const rateLimitedDelayMs = fastLaunchSource ? Math.max(retryDelayMs * 2, 800) : 4000;

        if (!this.markRecentSignature(sig)) {
            return;
        }

        for (let i = 0; i < maxRetries; i += 1) {
            try {
                const tx = await this.getParsedTransactionRateLimited(sig, fastLaunchSource ? 'processed' : 'confirmed');
                const resolvedMint = this.extractCandidateMintFromTransaction(tx);
                if (resolvedMint) {
                    if (!this.markRecentToken(resolvedMint)) {
                        return;
                    }

                    console.log(`[${sourceLabel}] Potential new token! Sig: ${sig} Mint: ${resolvedMint}`);
                    callback(resolvedMint);
                    return;
                }

                if (tx) {
                    console.warn(`[${sourceLabel}] transaction parsed but no candidate mint found for ${sig.substring(0, 8)}...`);
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : '';
                console.warn(`[${sourceLabel}] launch lookup retry ${i + 1}/${maxRetries} for ${sig.substring(0, 8)}... (${message || 'lookup pending'})`);
                const delayMs = message.includes('429') ? rateLimitedDelayMs : retryDelayMs;
                await new Promise(resolve => setTimeout(resolve, delayMs));
                continue;
            }

            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
        }

        if (fastLaunchSource) {
            console.warn(`[${sourceLabel}] token mint not resolved after ${maxRetries} retries for ${sig.substring(0, 8)}...`);
        }
    }

    private matchesLaunchLog(sourceLabel: 'BAGS' | 'BONKSWAP', logs: string[]): boolean {
        const normalized = logs.map(log => log.toLowerCase());
        const patterns = sourceLabel === 'BAGS'
            ? ['initialize', 'create', 'launch', 'mintto', 'createmetadata', 'pool']
            : ['initialize', 'create', 'pool', 'addliquidity', 'mintto', 'swap'];

        return normalized.some(log => patterns.some(pattern => log.includes(pattern)));
    }

    private extractCandidateMintFromTransaction(tx: any): string | null {
        const postTokenBalances = Array.isArray(tx?.meta?.postTokenBalances) ? tx.meta.postTokenBalances : [];
        const preTokenBalances = Array.isArray(tx?.meta?.preTokenBalances) ? tx.meta.preTokenBalances : [];
        const preAmounts = new Map<string, number>();

        for (const balance of preTokenBalances) {
            const mint = typeof balance?.mint === 'string' ? balance.mint : null;
            if (!mint) {
                continue;
            }
            preAmounts.set(mint, Number(balance?.uiTokenAmount?.uiAmount || 0));
        }

        const candidates = new Map<string, number>();

        for (const balance of postTokenBalances) {
            const mint = typeof balance?.mint === 'string' ? balance.mint : null;
            if (!mint || KNOWN_QUOTE_MINTS.has(mint)) {
                continue;
            }

            const postAmount = Number(balance?.uiTokenAmount?.uiAmount || 0);
            const preAmount = preAmounts.get(mint) || 0;
            const delta = postAmount - preAmount;
            const isNewMint = !preAmounts.has(mint);
            let score = 0;

            if (isNewMint) score += 100;
            if (delta > 0) score += 50;
            if (postAmount > 0) score += 20;
            score += Math.min(20, Math.round(Math.abs(delta)));

            candidates.set(mint, Math.max(candidates.get(mint) || 0, score));
        }

        if (!candidates.size) {
            return null;
        }

        return Array.from(candidates.entries())
            .sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    }

    private startProgramSignatureFallbackPoll(
        programId: PublicKey,
        sourceLabel: 'BAGS' | 'BONKSWAP',
        callback: (addr: string) => void
    ) {
        if (!SOURCE_FALLBACK_POLL_ENABLED || this.sourcePollTimers.has(sourceLabel)) {
            return;
        }

        console.log(`[${sourceLabel}] Fallback signature polling active every ${SOURCE_FALLBACK_POLL_INTERVAL_MS}ms.`);

        const poll = async () => {
            try {
                const signatures = await this.trackRpcCall('getSignaturesForAddress', async () =>
                    this.connection.getSignaturesForAddress(
                        programId,
                        { limit: SOURCE_FALLBACK_POLL_LIMIT },
                        'confirmed'
                    )
                );

                let matchedLaunchCount = 0;
                for (const record of [...signatures].reverse()) {
                    const signature = record?.signature;
                    if (!signature || !this.markRecentSignature(`${sourceLabel}:poll:${signature}`)) {
                        continue;
                    }

                    const tx = await this.getParsedTransactionRateLimited(signature, 'confirmed');
                    const logMessages = Array.isArray(tx?.meta?.logMessages) ? tx.meta.logMessages : [];
                    if (!this.matchesLaunchLog(sourceLabel, logMessages)) {
                        continue;
                    }

                    matchedLaunchCount += 1;
                    console.log(`[${sourceLabel}] Fallback poll matched launch signature ${signature.substring(0, 8)}...`);
                    const resolvedMint = this.extractCandidateMintFromTransaction(tx);
                    if (!resolvedMint) {
                        console.warn(`[${sourceLabel}] fallback poll parsed launch signature but no candidate mint found for ${signature.substring(0, 8)}...`);
                        continue;
                    }

                    if (!this.markRecentToken(resolvedMint)) {
                        continue;
                    }

                    console.log(`[${sourceLabel}] Potential new token via fallback poll! Sig: ${signature} Mint: ${resolvedMint}`);
                    callback(resolvedMint);
                }

                if (matchedLaunchCount > 0) {
                    console.log(`[${sourceLabel}] Fallback poll forwarded ${matchedLaunchCount} launch candidate(s) to the scanner.`);
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Unknown error';
                console.warn(`[${sourceLabel}] Fallback poll failed: ${message}`);
            }
        };

        void poll();
        const timer = setInterval(() => {
            void poll();
        }, SOURCE_FALLBACK_POLL_INTERVAL_MS);
        this.sourcePollTimers.set(sourceLabel, timer);
    }

    private async getParsedTransactionRateLimited(sig: string, commitment: 'processed' | 'confirmed' = 'confirmed') {
        let releaseCurrentLookup: (() => void) | undefined;
        const previousLookup = this.parsedTransactionQueue;
        this.parsedTransactionQueue = new Promise<void>(resolve => {
            releaseCurrentLookup = resolve;
        });

        await previousLookup;

        try {
            const elapsedSinceLastLookup = Date.now() - this.lastParsedTransactionLookupAt;
            if (elapsedSinceLastLookup < this.discoveryRpcMinIntervalMs) {
                await new Promise(resolve => setTimeout(resolve, this.discoveryRpcMinIntervalMs - elapsedSinceLastLookup));
            }

            this.lastParsedTransactionLookupAt = Date.now();
            const effectiveCommitment = commitment === 'processed' ? 'confirmed' : commitment;
            return await this.trackRpcCall('getParsedTransaction', async () =>
                this.connection.getParsedTransaction(sig, {
                    maxSupportedTransactionVersion: 0,
                    commitment: effectiveCommitment as any
                })
            );
        } finally {
            releaseCurrentLookup?.();
        }
    }

    private markRecentSignature(signature: string): boolean {
        return this.markRecentValue(signature, this.recentDiscoverySignatures, this.discoverySignatureTtlMs);
    }

    private markRecentToken(tokenAddress: string): boolean {
        return this.markRecentValue(tokenAddress, this.recentDiscoveryTokens, this.discoveryTokenTtlMs);
    }

    private markRecentValue(key: string, cache: Map<string, number>, ttlMs: number): boolean {
        this.cleanupRecentEntries(cache, ttlMs);

        const now = Date.now();
        const existingTimestamp = cache.get(key);
        if (existingTimestamp && now - existingTimestamp < ttlMs) {
            return false;
        }

        cache.set(key, now);
        return true;
    }

    private cleanupRecentEntries(cache: Map<string, number>, ttlMs: number) {
        const cutoff = Date.now() - ttlMs;
        for (const [key, timestamp] of cache.entries()) {
            if (timestamp < cutoff) {
                cache.delete(key);
            }
        }
    }

    private startPumpFunWebSocket(callback: (tokenAddress: string) => void): boolean {
        this.onPumpFunCallback = callback;
        const WebSocketCtor = (globalThis as typeof globalThis & { WebSocket?: any }).WebSocket;
        if (!WebSocketCtor) {
            return false;
        }

        // Cleanup old socket if exists
        if (this.pumpFunSocket) {
            try {
                this.pumpFunSocket.onopen = null;
                this.pumpFunSocket.onmessage = null;
                this.pumpFunSocket.onerror = null;
                this.pumpFunSocket.onclose = null;
                this.pumpFunSocket.close();
            } catch {}
        }

        try {
            const ws = new WebSocketCtor(PUMP_FUN_WS_URL);
            this.pumpFunSocket = ws;

            const handleOpen = () => {
                this.pumpFunReconnectAttempts = 0; // Reset backoff on success
                console.log(`[PUMP.FUN] Connected to PumpPortal stream at ${PUMP_FUN_WS_URL}.`);
                try {
                    ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
                    console.log('[PUMP.FUN] Subscribed to subscribeNewToken feed.');
                } catch (error) {
                    console.error('[PUMP.FUN] Failed to send subscribeNewToken payload:', error);
                }
            };

            const handleMessage = (event: { data?: unknown } | unknown) => {
                const rawPayload = this.extractWebSocketMessageData(event);
                if (!rawPayload) {
                    return;
                }

                try {
                    const payload = JSON.parse(rawPayload);
                    const mintAddress = this.extractPumpFunMint(payload);
                    if (!mintAddress) {
                        return;
                    }

                    if (!this.markRecentToken(mintAddress)) {
                        return;
                    }

                    console.log(`[PUMP.FUN] New token stream: ${mintAddress.substring(0, 8)}...`);
                    callback(mintAddress);
                } catch (error) {
                    console.error('[PUMP.FUN] Failed to parse websocket payload:', error);
                }
            };

            const handleError = (error: unknown) => {
                console.error('[PUMP.FUN] Websocket error:', error);
            };

            const handleClose = (event?: { code?: number; reason?: string }) => {
                const code = event?.code ?? 'unknown';
                const reason = event?.reason ? ` (${event.reason})` : '';
                console.warn(`[PUMP.FUN] Websocket closed with code ${code}${reason}.`);
                this.pumpFunSocket = null;
                this.ensurePumpFunFallback(callback);
                this.schedulePumpFunReconnect(callback);
            };

            if (typeof ws.addEventListener === 'function') {
                ws.addEventListener('open', handleOpen);
                ws.addEventListener('message', handleMessage);
                ws.addEventListener('error', handleError);
                ws.addEventListener('close', handleClose);
            } else {
                ws.onopen = handleOpen;
                ws.onmessage = handleMessage;
                ws.onerror = handleError;
                ws.onclose = handleClose;
            }

            return true;
        } catch (error) {
            console.error('[PUMP.FUN] Failed to initialize websocket:', error);
            return false;
        }
    }

    private ensurePumpFunFallback(callback: (tokenAddress: string) => void) {
        if (this.pumpFunFallbackListening) {
            return;
        }

        this.pumpFunFallbackListening = true;
        this.listenForPumpFunProgramLogs(callback);
    }

    private listenForPumpFunProgramLogs(callback: (tokenAddress: string) => void) {
        const id = this.connection.onLogs(PUMP_FUN_PROGRAM_ID, ({ logs, err, signature }) => {
            if (err) {
                return;
            }

            if (logs.some(log => log.toLowerCase().includes('create'))) {
                console.log(`[PUMP.FUN] Fallback program-log candidate. Sig: ${signature}`);
                void this.extractTokenWithRetry(signature, 'PUMP.FUN', callback);
            }
        }, 'processed');
        this.activeLogListenerIds.push(id);
    }

    private schedulePumpFunReconnect(callback: (tokenAddress: string) => void) {
        if (this.pumpFunReconnectTimer) {
            return;
        }

        this.pumpFunReconnectAttempts++;
        const backoffMs = Math.min(30000, Math.pow(2, this.pumpFunReconnectAttempts) * 1000 + Math.random() * 1000);

        this.pumpFunReconnectTimer = setTimeout(() => {
            this.pumpFunReconnectTimer = null;
            console.log(`[PUMP.FUN] Attempting websocket reconnect (Attempt ${this.pumpFunReconnectAttempts})...`);
            if (!this.startPumpFunWebSocket(callback)) {
                this.ensurePumpFunFallback(callback);
                this.schedulePumpFunReconnect(callback);
            }
        }, backoffMs);
    }

    private extractWebSocketMessageData(event: { data?: unknown } | unknown): string | null {
        const payload = typeof event === 'object' && event !== null && 'data' in event
            ? (event as { data?: unknown }).data
            : event;

        if (typeof payload === 'string') {
            return payload;
        }

        if (payload instanceof ArrayBuffer) {
            return Buffer.from(payload).toString('utf8');
        }

        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(payload)) {
            return payload.toString('utf8');
        }

        return null;
    }

    private extractPumpFunMint(payload: unknown): string | null {
        if (!payload || typeof payload !== 'object') {
            return null;
        }

        const record = payload as Record<string, unknown>;
        const candidateKeys = ['mint', 'tokenAddress', 'address', 'ca', 'contractAddress'];

        for (const key of candidateKeys) {
            const value = record[key];
            if (typeof value !== 'string' || !value.trim()) {
                continue;
            }

            try {
                return new PublicKey(value.trim()).toBase58();
            } catch {
                continue;
            }
        }

        return null;
    }

    private sanitizeRpcEndpoint(endpoint: string): string {
        try {
            const parsedUrl = new URL(endpoint);
            const sensitiveKeys = ['api-key', 'apikey', 'key', 'token'];
            for (const key of sensitiveKeys) {
                if (parsedUrl.searchParams.has(key)) {
                    parsedUrl.searchParams.set(key, '***');
                }
            }

            return parsedUrl.toString();
        } catch {
            return endpoint;
        }
    }

    private async trackRpcCall<T>(method: string, fn: () => Promise<T>): Promise<T> {
        let lastError: unknown = null;

        for (let attempt = 0; attempt <= this.rpcRetryCount; attempt += 1) {
            const startedAt = Date.now();
            this.rpcDiagnostics.requests += 1;
            this.rpcDiagnostics.lastMethod = method;
            this.rpcDiagnostics.lastRequestAt = startedAt;

            try {
                const result = await fn();
                const elapsedMs = Date.now() - startedAt;
                this.rpcDiagnostics.successes += 1;
                this.rpcDiagnostics.lastSuccessAt = Date.now();
                this.rpcDiagnostics.lastLatencyMs = elapsedMs;
                this.rpcDiagnostics.healthy = true;
                this.rpcDiagnostics.lastError = null;
                if (this.rpcDebugLogs) {
                    console.log(`[RPC] ${method} OK in ${elapsedMs}ms`);
                }
                return result;
            } catch (error) {
                lastError = error;
                const message = error instanceof Error ? error.message : String(error);
                const elapsedMs = Date.now() - startedAt;
                this.rpcDiagnostics.errors += 1;
                this.rpcDiagnostics.lastErrorAt = Date.now();
                this.rpcDiagnostics.lastLatencyMs = elapsedMs;
                this.rpcDiagnostics.lastError = message;
                this.rpcDiagnostics.healthy = false;

                const retryable = this.shouldRetryRpcError(message);
                const hasRetryAttempt = attempt < this.rpcRetryCount;
                const switched = retryable ? this.switchToNextRpcEndpoint(method, attempt + 1, message) : false;

                if (!retryable || !hasRetryAttempt) {
                    console.warn(`[RPC] ${method} failed in ${elapsedMs}ms: ${message}`);
                    throw error;
                }

                const retryDelayMs = this.getRpcRetryDelayMs(attempt);
                console.warn(
                    `[RPC] ${method} failed in ${elapsedMs}ms: ${message}. Retrying in ${retryDelayMs}ms${switched ? ' with fallback RPC' : ''}...`
                );
                await this.sleep(retryDelayMs);
            }
        }

        throw lastError;
    }

    private shouldRetryRpcError(message: string): boolean {
        const normalized = String(message || '').toLowerCase();
        return normalized.includes('fetch failed')
            || normalized.includes('timed out')
            || normalized.includes('timeout')
            || normalized.includes('econnreset')
            || normalized.includes('enotfound')
            || normalized.includes('eai_again')
            || normalized.includes('503')
            || normalized.includes('502')
            || normalized.includes('429');
    }

    private getRpcRetryDelayMs(attempt: number): number {
        const exponentialDelay = this.rpcRetryBaseDelayMs * Math.pow(2, attempt);
        const jitterMs = Math.floor(Math.random() * 200);
        return exponentialDelay + jitterMs;
    }

    private switchToNextRpcEndpoint(method: string, retryAttempt: number, reason: string): boolean {
        if (this.configuredHttpRpcEndpoints.length <= 1) {
            return false;
        }

        const nextIndex = (this.activeRpcEndpointIndex + 1) % this.configuredHttpRpcEndpoints.length;
        if (nextIndex === this.activeRpcEndpointIndex) {
            return false;
        }

        const nextEndpoint = this.configuredHttpRpcEndpoints[nextIndex];
        const nextWssEndpoint = this.configuredWssRpcEndpoints[nextIndex] || this.configuredWssRpcEndpoints[0];
        
        if (!nextEndpoint) {
            return false;
        }

        this.activeRpcEndpointIndex = nextIndex;
        
        // CRITICAL: Cleanup old listeners before switching connection
        for (const id of this.activeLogListenerIds) {
            try { this.connection.removeOnLogsListener(id); } catch {}
        }
        this.activeLogListenerIds = [];

        const connectionConfig = nextWssEndpoint
            ? { commitment: 'confirmed' as const, wsEndpoint: nextWssEndpoint }
            : { commitment: 'confirmed' as const };

        this.connection = new Connection(nextEndpoint, connectionConfig);
        this.rpcDiagnostics.httpEndpoint = this.sanitizeRpcEndpoint(nextEndpoint);
        this.rpcDiagnostics.wsEndpoint = nextWssEndpoint ? this.sanitizeRpcEndpoint(nextWssEndpoint) : null;

        // CRITICAL: Re-establish all listeners on the new connection
        if (this.onNewPoolCallback) this.listenForNewPools(this.onNewPoolCallback);
        if (this.onBagsCallback) this.listenForBags(this.onBagsCallback);
        if (this.onBonkSwapCallback) this.listenForBonkSwap(this.onBonkSwapCallback);
        if (this.onPumpFunCallback) this.listenForPumpFun(this.onPumpFunCallback);

        console.warn(
            `[RPC-SWITCH] Rotating endpoint for ${method} attempt #${retryAttempt} due to ${reason}. HTTP: ${this.getMaskedUrl(nextEndpoint)} | WSS: ${nextWssEndpoint ? this.getMaskedUrl(nextWssEndpoint) : 'N/A'}`
        );
        return true;
    }

    private getMaskedUrl(url: string): string {
        try {
            const parsed = new URL(url);
            return `${parsed.protocol}//${parsed.host}${parsed.pathname}?api-key=***`;
        } catch {
            return 'HIDDEN_RPC_URL';
        }
    }

    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
