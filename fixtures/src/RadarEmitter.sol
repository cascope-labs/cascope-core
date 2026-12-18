// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Test-only: emits the same events (same signatures, same topic0) as the real launch sources
/// on BSC, so the Radar indexer can be tested on a local chain. Point the indexer's sources at
/// this contract's address.
contract RadarEmitter {
    // Flap Portal
    event TokenCreated(uint256 ts, address creator, uint256 nonce, address token, string name, string symbol, string meta);
    // four.meme TokenManager2
    event TokenCreate(address creator, address token, uint256 requestId, string name, string symbol, uint256 totalSupply, uint256 launchTime, uint256 launchFee);
    // PancakeSwap V2 / V3 factories
    event PairCreated(address indexed token0, address indexed token1, address pair, uint256);
    event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool);

    uint256 public nonce;

    function flap(address token, string calldata name, string calldata symbol) external {
        emit TokenCreated(block.timestamp, msg.sender, nonce++, token, name, symbol, "");
    }

    function four(address token, string calldata name, string calldata symbol) external {
        emit TokenCreate(msg.sender, token, nonce++, name, symbol, 1e27, block.timestamp, 0);
    }

    function pairV2(address token0, address token1, address pair) external {
        emit PairCreated(token0, token1, pair, nonce++);
    }

    function poolV3(address token0, address token1, address pool) external {
        emit PoolCreated(token0, token1, 2500, 50, pool);
    }

    /// Token-spam burst: n Flap-style launches in one transaction (tokens are bare addresses).
    function burst(uint256 n, uint160 firstToken) external {
        for (uint256 i = 0; i < n; i++) {
            emit TokenCreated(block.timestamp, msg.sender, nonce++, address(firstToken + uint160(i)), "Spam", "SPAM", "");
        }
    }
}
