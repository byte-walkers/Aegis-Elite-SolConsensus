import { encrypt } from './src/crypto_utils.js';
import readline from 'readline';

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

console.log('\n--- BotTrading AI Security Setup ---\n');

rl.question('Enter your Solana PRIVATE_KEY (Base58): ', (pk) => {
    rl.question('Enter a Password to encrypt it (DO NOT FORGET THIS): ', (password) => {
        try {
            const encrypted = encrypt(pk.trim(), password);
            console.log('\n✅ ENCRYPTION SUCCESSFUL!');
            console.log('\nPlease copy the line below into your .env file:');
            console.log('--------------------------------------------------');
            console.log(`ENCRYPTED_PRIVATE_KEY=${encrypted}`);
            console.log('--------------------------------------------------');
            console.log('\nAfter copying, you can safely remove the raw PRIVATE_KEY from your .env.');
        } catch (e) {
            console.error('\nFailed to encrypt:', e);
        }
        rl.close();
    });
});
