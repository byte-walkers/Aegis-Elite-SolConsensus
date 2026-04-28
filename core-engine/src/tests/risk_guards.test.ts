import {
    calculateConsecutiveLosses,
    calculateTodayRealizedPnlUsd
} from '../risk_guards.js';

const assertEqual = (actual: number, expected: number, label: string) => {
    if (actual !== expected) {
        throw new Error(`[TEST-FAIL] ${label}: expected ${expected}, got ${actual}`);
    }
    console.log(`[TEST-PASS] ${label}`);
};

const run = () => {
    const nowConsecutive = Date.now();
    const consecutiveTrades = [
        { sellTimestamp: nowConsecutive - 1000, realizedPnlUsd: -1.2 },
        { sellTimestamp: nowConsecutive - 2000, realizedPnlUsd: -0.5 },
        { sellTimestamp: nowConsecutive - 3000, realizedPnlUsd: 0.8 },
        { sellTimestamp: nowConsecutive - 4000, realizedPnlUsd: -2.1 }
    ];

    assertEqual(calculateConsecutiveLosses(consecutiveTrades), 2, 'consecutive-loss-streak');

    const nowDaily = new Date(2026, 3, 22, 14, 30, 0, 0).getTime();
    const todayStart = new Date(2026, 3, 22, 0, 0, 0, 0).getTime();
    const yesterdayEnd = todayStart - 1;

    const dailyTrades = [
        { sellTimestamp: todayStart + 10_000, realizedPnlUsd: -5.25 },
        { sellTimestamp: todayStart + 20_000, realizedPnlUsd: 2.0 },
        { sellTimestamp: yesterdayEnd, realizedPnlUsd: -99 }
    ];

    assertEqual(calculateTodayRealizedPnlUsd(dailyTrades, nowDaily), -3.25, 'today-realized-pnl');
};

run();
