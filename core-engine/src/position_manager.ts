import type { Position } from './types.js';
import { BotDatabase } from './database.js';

export class PositionManager {
    private activePositions: Map<string, Position> = new Map();

    constructor() {}

    async loadPositions(): Promise<Map<string, Position>> {
        try {
            const dbPositions = BotDatabase.getAllPositions();
            this.activePositions = new Map(dbPositions.map((p: Position) => [p.address, p]));
        } catch (error) {
            console.error('[STATE] Error loading positions from database:', error);
            this.activePositions = new Map();
        }
        return this.activePositions;
    }

    async savePositions(): Promise<void> {
        // SQLite upserts individually in addPosition/updatePosition, 
        // but we can provide a batch method if needed for high frequency.
    }

    getPosition(address: string): Position | undefined {
        return this.activePositions.get(address);
    }

    addPosition(position: Position) {
        const existing = this.activePositions.get(position.address);
        if (existing) {
            // Merge: Keep older timestamp, sum amount, update entryPrice (weighted average)
            const totalAmount = existing.amount + position.amount;
            const weightedEntryPrice = ((existing.entryPrice * existing.amount) + (position.entryPrice * position.amount)) / totalAmount;
            
            const merged: Position = {
                ...existing,
                ...position,
                amount: totalAmount,
                entryPrice: weightedEntryPrice,
                timestamp: existing.timestamp, // Keep original entry time for duration logic
                costBasisSol: (existing.costBasisSol || 0) + (position.costBasisSol || 0)
            };
            this.activePositions.set(position.address, merged);
            BotDatabase.upsertPosition(merged);
        } else {
            this.activePositions.set(position.address, position);
            BotDatabase.upsertPosition(position);
        }
    }

    removePosition(address: string) {
        this.activePositions.delete(address);
        BotDatabase.deletePosition(address);
    }

    hasPosition(address: string): boolean {
        return this.activePositions.has(address);
    }

    getAllPositions(): Position[] {
        return Array.from(this.activePositions.values());
    }

    updatePosition(address: string, updates: Partial<Position>) {
        const existing = this.activePositions.get(address);
        if (existing) {
            const updated = { ...existing, ...updates };
            this.activePositions.set(address, updated);
            BotDatabase.upsertPosition(updated);
        }
    }

    clear() {
        this.activePositions.clear();
        BotDatabase.clearPositions();
    }
}
