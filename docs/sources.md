# Radar launch sources (gate G6)

Checked on BSC mainnet **2026-12-17**. Every contract has code, and each emitted the listed event in recent blocks. Code: `packages/core/src/sources.ts`.

| Source | Address | Event | topic0 | Seen (last 2,000 blocks ≈ 15 min) |
|---|---|---|---|---|
| Flap Portal | `0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0` | `TokenCreated(uint256 ts, address creator, uint256 nonce, address token, string name, string symbol, string meta)` | computed in code | 66 |
| four.meme TokenManager2 (proxy, 170-byte code) | `0x5c952063c7fc8610FFDB798152D69F0B9550762b` | `TokenCreate(address creator, address token, uint256 requestId, string name, string symbol, uint256 totalSupply, uint256 launchTime, uint256 launchFee)` | `0x396d5e90…cad20` | 4 in 500 blocks |
| PancakeSwap V2 Factory | `0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73` | `PairCreated(address indexed token0, address indexed token1, address pair, uint256)` | `0x0d3648bd…8d0e9` | 84 |
| PancakeSwap V3 Factory | `0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865` | `PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)` | computed in code | 3 |

Other contracts used by the simulator: WBNB `0xbb4C…095c`, PancakeSwap V2 Router `0x10ED…024E`, V3 SwapRouter `0x13f4…8Dd4` (all have code).

Notes
- Flap and four.meme also emit trade events (four.meme: `TokenPurchase` `0x7db52723…`, `TokenSale` `0x0a5575b3…`) from the same address. The Radar filters by topic0, so these never get treated as new tokens.
- The four.meme address is a proxy. If four.meme upgrades its manager, the event shape may change. The indexer logs a decode failure instead of crashing (Day 7, smoke G1).
- Flap's ABI comes from `/root/flap-launcher/src/flap.ts` (already used for real launches).
