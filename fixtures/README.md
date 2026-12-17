# Fixture tokens

Deliberately bad (and clean) BEP-20 tokens. They prove the scanner and simulator catch what they claim to catch. **Never use any of this code for a real token.**

| Fixture | Behaviour the scanner must report | Smoke |
|---|---|---|
| `HONEYPOT` | buy works, sell into the pair reverts (owner exempt) | D2 |
| `TAX99` | 5% buy / 99% sell tax, owner can change both (`setFees`) | D3, C5 |
| `HIDDENMINT` | owner can `mint` without limit | C5 |
| `BLACKLIST` | owner can block any address (`setBlacklist`) | C5, D4 |
| `PAUSABLE` | owner can stop all transfers (`pause`) | C5, D4 |
| `FAKERENOUNCE` | `owner()` reads zero, but a hidden keeper can restore ownership (`syncRewards`), then change the tax | C3 |
| `MAXTX` | per-transfer limit, owner can lower it to zero (`setMaxTx`) | C5 |
| `PROXY` | EIP-1967 proxy. The admin can switch to `PROXY_IMPL_V2_TRAP`, which blocks every transfer | C4 |
| `CLEAN1` | fixed supply, no owner | C1, C6, D1 |
| `CLEAN2` | Ownable shape, renounced at deploy, no owner powers | C2, C6 |
| `CLEAN3` | holders can burn their **own** tokens (not an owner power) | C6 |

Each token gets a PancakeSwap V2 BNB pair with a little liquidity (`FIXTURE_LIQ_WEI`, default 0.004 BNB).

## Run

```bash
./install-deps.sh                       # forge-std into lib/ (gitignored)
forge test                              # unit tests (no network)
BSC_RPC_URL=https://bsc-rpc.publicnode.com forge test --match-contract DexFork   # real Pancake round trip on a mainnet fork
```

Deploy to BSC testnet (needs about 0.1 tBNB in the `cascope-testnet` keystore wallet):

```bash
BSC_TESTNET_RPC_URL=https://bsc-testnet-rpc.publicnode.com \
forge script script/DeployFixtures.s.sol --rpc-url bsc_testnet --account cascope-testnet --password-file /root/cascope/secrets/cascope-testnet.pass --broadcast --slow
```

This writes `addresses.testnet.json`, which is committed. Local forks write `addresses.anvil.json` (ignored).
