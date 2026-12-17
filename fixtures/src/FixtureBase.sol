// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Minimal ERC20 used by every CAScope fixture. NOT for production use.
/// Behaviour hooks go in `_update`. `_init` lets proxy implementations reuse it.
abstract contract FixtureERC20 {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function _init(string memory n, string memory s, uint256 supply, address to) internal {
        name = n;
        symbol = s;
        _mint(to, supply);
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) {
            require(a >= amount, "allowance");
            allowance[from][msg.sender] = a - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal virtual {
        require(to != address(0), "zero to");
        _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) internal {
        uint256 b = balanceOf[from];
        require(b >= amount, "balance");
        unchecked {
            balanceOf[from] = b - amount;
            balanceOf[to] += amount;
        }
        emit Transfer(from, to, amount);
    }

    function _mint(address to, uint256 amount) internal {
        totalSupply += amount;
        unchecked {
            balanceOf[to] += amount;
        }
        emit Transfer(address(0), to, amount);
    }

    function _burn(address from, uint256 amount) internal {
        uint256 b = balanceOf[from];
        require(b >= amount, "balance");
        unchecked {
            balanceOf[from] = b - amount;
            totalSupply -= amount;
        }
        emit Transfer(from, address(0), amount);
    }
}

/// @notice Ownable in the common OpenZeppelin shape (same selectors and event).
abstract contract FixtureOwned {
    address public owner;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    function _setOwner(address n) internal {
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    function transferOwnership(address n) external onlyOwner {
        require(n != address(0), "zero owner");
        _setOwner(n);
    }

    function renounceOwnership() external virtual onlyOwner {
        _setOwner(address(0));
    }
}

/// @notice Lets an owned fixture mark its DEX pair(s), so it can tell buys from sells.
abstract contract FixturePairs is FixtureOwned {
    mapping(address => bool) public isPair;

    function setPair(address pair, bool on) external onlyOwner {
        isPair[pair] = on;
    }
}
