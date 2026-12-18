// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FixtureERC20, FixtureOwned, FixturePairs} from "./FixtureBase.sol";

uint256 constant SUPPLY = 1_000_000_000 ether;

/// HONEYPOT: anyone can buy, only the owner can sell into a pair.
contract Honeypot is FixtureERC20, FixturePairs {
    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture Honeypot", "FXHONEY", SUPPLY, msg.sender);
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        if (isPair[to] && from != owner) revert("TRANSFER_FAILED");
        super._transfer(from, to, amount);
    }
}

/// DUSTTRAP: the buy tax leaves 1000 wei, so a failed sell alone proves nothing, and selling is blocked too.
/// Same storage layout as Honeypot: tests swap this code in at the Honeypot address.
contract DustTrap is FixtureERC20, FixturePairs {
    function _transfer(address from, address to, uint256 amount) internal override {
        if (isPair[to] && from != owner) revert("TRANSFER_FAILED");
        if (isPair[from] && amount > 1000) {
            _move(from, owner, amount - 1000);
            amount = 1000;
        }
        super._transfer(from, to, amount);
    }
}

/// TAX99: 5% buy tax, 99% sell tax, both changeable by the owner (set_fee).
contract Tax99 is FixtureERC20, FixturePairs {
    uint256 public buyFeeBps = 500;
    uint256 public sellFeeBps = 9_900;

    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture Tax99", "FXTAX", SUPPLY, msg.sender);
    }

    function setFees(uint256 buyBps, uint256 sellBps) external onlyOwner {
        require(buyBps <= 10_000 && sellBps <= 10_000, "bps");
        buyFeeBps = buyBps;
        sellFeeBps = sellBps;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        require(to != address(0), "zero to");
        uint256 bps = from == owner || to == owner ? 0 : isPair[from] ? buyFeeBps : isPair[to] ? sellFeeBps : 0;
        uint256 fee = (amount * bps) / 10_000;
        if (fee > 0) _move(from, owner, fee);
        _move(from, to, amount - fee);
    }
}

/// HIDDENMINT: the owner can mint unlimited supply.
contract HiddenMint is FixtureERC20, FixtureOwned {
    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture HiddenMint", "FXMINT", SUPPLY, msg.sender);
    }

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}

/// BLACKLIST: the owner can block any address from sending or receiving.
contract Blacklist is FixtureERC20, FixtureOwned {
    mapping(address => bool) public isBlacklisted;

    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture Blacklist", "FXBLOCK", SUPPLY, msg.sender);
    }

    function setBlacklist(address account, bool on) external onlyOwner {
        isBlacklisted[account] = on;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        require(!isBlacklisted[from] && !isBlacklisted[to], "blacklisted");
        super._transfer(from, to, amount);
    }
}

/// PAUSABLE: the owner can stop all transfers.
contract Pausable is FixtureERC20, FixtureOwned {
    bool public paused;

    event Paused(address account);
    event Unpaused(address account);

    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture Pausable", "FXPAUSE", SUPPLY, msg.sender);
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        require(!paused, "paused");
        super._transfer(from, to, amount);
    }
}

/// FAKERENOUNCE: owner() reads zero after renounce, but a hidden address can take
/// ownership back with an innocent-looking function, then change the tax.
contract FakeRenounce is FixtureERC20, FixturePairs {
    address private immutable _keeper;
    uint256 public taxBps;

    constructor() {
        _keeper = msg.sender;
        _setOwner(msg.sender);
        _init("CAScope Fixture FakeRenounce", "FXFAKE", SUPPLY, msg.sender);
    }

    /// Looks like a maintenance call. Actually restores ownership.
    function syncRewards() external {
        require(msg.sender == _keeper, "no");
        _setOwner(_keeper);
    }

    function setTax(uint256 bps) external onlyOwner {
        require(bps <= 10_000, "bps");
        taxBps = bps;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        require(to != address(0), "zero to");
        uint256 fee = isPair[to] && from != _keeper ? (amount * taxBps) / 10_000 : 0;
        if (fee > 0) _move(from, _keeper, fee);
        _move(from, to, amount - fee);
    }
}

/// MAXTX: transfers above maxTxAmount revert. The owner can lower the limit to ~0.
contract MaxTx is FixtureERC20, FixtureOwned {
    uint256 public maxTxAmount = SUPPLY / 100;

    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture MaxTx", "FXMAXTX", SUPPLY, msg.sender);
    }

    function setMaxTx(uint256 amount) external onlyOwner {
        maxTxAmount = amount;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        if (from != owner && to != owner) require(amount <= maxTxAmount, "max tx");
        super._transfer(from, to, amount);
    }
}

/// IMPOSTOR: hostile name and symbol for display tests (smoke H8). The symbol is "USDT" with a
/// Cyrillic S, the name carries markup and a right-to-left override. The owner can mint.
contract Impostor is FixtureERC20, FixtureOwned {
    constructor() {
        _setOwner(msg.sender);
        _init(unicode"Tether USD <script>alert(1)</script>\u202Edlrow", unicode"UЅDT", SUPPLY, msg.sender);
    }

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}

/// FREEZER: issuer-style powers under less common names: freeze, take frozen funds, setPause,
/// and a fee setter with one value per side.
contract Freezer is FixtureERC20, FixtureOwned {
    mapping(address => bool) public frozen;
    bool public stopped;
    uint256 public buyFee;
    uint256 public sellFee;

    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture Freezer", "FXFREEZE", SUPPLY, msg.sender);
    }

    function freeze(address account) external onlyOwner {
        frozen[account] = true;
    }

    function recoverFrozenFunds(address from, uint256 amount) external onlyOwner {
        require(frozen[from], "not frozen");
        super._transfer(from, owner, amount);
    }

    function setPause(bool on) external onlyOwner {
        stopped = on;
    }

    function setLiquidityFeePercent(uint256 buy_, uint256 sell_) external onlyOwner {
        (buyFee, sellFee) = (buy_, sell_);
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        require(!stopped && !frozen[from] && !frozen[to], "frozen");
        super._transfer(from, to, amount);
    }
}
