# Aegis-Elite SolConsensus - V1.0 ELITE MASTER

Aegis-Elite SolConsensus is an automated trading system for the Solana network, integrated with local AI (Ollama) for real-time risk analysis and profit potential assessment. It features a sophisticated Multi-Model Consensus Brain that leverages multiple AI models to validate trading signals before execution.

## 🚀 Key Features

- **Multi-Model Consensus Brain:** Uses a combination of models (Qwen, DeepSeek, Phi-4, Gemma) to validate signals.
- **Advanced Scanning Engine:** Real-time monitoring of Solana tokens with filters for liquidity, volume, market cap, and token age.
- **Smart Execution:** Integrated with Jupiter for optimized swaps and trailing stop-loss management.
- **Dual Engine Architecture:** Separated AI analysis and trade execution for maximum stability.
- **Simulation Lab:** Test your strategies in a virtual environment with real-time market data without risking real SOL.
- **Interactive Dashboard:** Modern, high-performance HUD for monitoring positions, signal radar, and AI reasoning.

## 💻 Hardware Requirements (AI Mode Guide)

To run the AI Consensus Engine effectively, we recommend the following hardware specifications based on your selected mode:

| AI Mode | Recommended Model(s) | Min. RAM / VRAM | Performance Note |
| :--- | :--- | :--- | :--- |
| **Standard** | Qwen 2.5 (3B/7B) | 8GB RAM / 4GB VRAM | Lightweight, fast response. |
| **Advanced** | Qwen + DeepSeek | 16GB RAM / 8GB VRAM | Deep reasoning, balanced speed. |
| **Hybrid** | Multi-Model Stack | 32GB RAM / 12GB VRAM | High accuracy for experienced traders. |
| **Consensus Brain** | Primary + 2 Validators | 32GB+ RAM / 16GB+ VRAM | Maximum safety, requires high GPU power. |

*Note: For lower specs, the engine will fallback to CPU, which significantly increases analysis time.*

## 🛠️ Installation

### 1. Prerequisites
- [Ollama](https://ollama.com/) (Installed and running)
- [Node.js](https://nodejs.org/) (v18 or higher)
- [Python](https://www.python.org/) (v3.10 or higher)

### 2. Setup AI Models
Pull the required models via Ollama:
```bash
ollama pull qwen2.5:3b
ollama pull qwen2.5:7b
ollama pull deepseek-r1:7b
ollama pull phi4:latest
```

### 3. Automated Installation
Run the provided installation script in the root directory:
```powershell
.\install-all.bat
```

### 4. Configuration
1. Rename `.env.example` to `.env` in both `ai-engine/` and `core-engine/`.
2. Update your RPC URLs and Private Key in `core-engine/.env`.
3. Set `SIMULATION_MODE=true` for your first run.

## 🚦 How to Start

Double-click the **`start-all.bat`** file in the root folder. This will automatically:
1. Initialize the AI Engine Server (Port 8000).
2. Start the Trading Core Engine (Port 3000).
3. Check for Ollama background processes.

Access your dashboard at: **`http://localhost:3000`**

## ⚖️ Disclaimer

Trading cryptocurrencies, especially memecoins on Solana, involves extremely high risk. This bot is provided for educational and analytical purposes only. The developers are not responsible for any financial losses incurred through the use of this software. **Trade at your own risk.**

---
© 2026 Aegis-Elite SolConsensus Project.
