// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.28;

import {IERC20} from "./IERC20.sol";

/// @title Stake bORE, earn 10% of every buyback. No owner, nobody else can move a deposit.
contract BoreStake {
    IERC20 public immutable token;
    address public immutable mine;
    /// @notice A deposit is held this long, so nobody can stake for one block around a buyback.
    uint256 public constant HOLD = 1 hours;

    uint256 public totalStaked;
    uint256 public acc; // yield per staked token, scaled 1e24
    uint256 public totalYield;
    uint256 public held; // bORE this contract owes to stakers

    struct Account {
        uint256 staked;
        uint256 debt;
        uint256 owed;
        uint256 unlockAt;
    }
    mapping(address => Account) public accounts;

    event Deposit(address indexed who, uint256 amount);
    event Withdraw(address indexed who, uint256 amount);
    event ClaimYield(address indexed who, uint256 amount);
    event Distribute(uint256 amount);

    error OnlyMine();
    error Held();
    error Insufficient();
    error Zero();
    error TransferFailed();

    constructor(IERC20 t, address m) {
        token = t;
        mine = m;
    }

    /// @dev The mine transfers bORE here first. Anything above what is owed counts as yield. It never calls this while nothing is staked.
    function distribute() external {
        if (msg.sender != mine) revert OnlyMine();
        uint256 amount = token.balanceOf(address(this)) - held;
        held += amount;
        acc += amount * 1e24 / totalStaked;
        totalYield += amount;
        emit Distribute(amount);
    }

    function _sync(Account storage a) private {
        a.owed += a.staked * (acc - a.debt) / 1e24;
        a.debt = acc;
    }

    function deposit(uint256 v) external {
        if (v == 0) revert Zero();
        Account storage a = accounts[msg.sender];
        _sync(a);
        uint256 before = token.balanceOf(address(this));
        if (!token.transferFrom(msg.sender, address(this), v)) revert TransferFailed();
        v = token.balanceOf(address(this)) - before;
        held += v;
        a.staked += v;
        a.unlockAt = block.timestamp + HOLD;
        totalStaked += v;
        emit Deposit(msg.sender, v);
    }

    function withdraw(uint256 v) external {
        Account storage a = accounts[msg.sender];
        if (v == 0) revert Zero();
        if (block.timestamp < a.unlockAt) revert Held();
        if (a.staked < v) revert Insufficient();
        _sync(a);
        a.staked -= v;
        totalStaked -= v;
        _pay(v);
        emit Withdraw(msg.sender, v);
    }

    function claim() external {
        Account storage a = accounts[msg.sender];
        _sync(a);
        uint256 v = a.owed;
        a.owed = 0;
        _pay(v);
        emit ClaimYield(msg.sender, v);
    }

    function _pay(uint256 v) private {
        held -= v;
        if (!token.transfer(msg.sender, v)) revert TransferFailed();
    }

    function yieldOf(address who) external view returns (uint256) {
        Account storage a = accounts[who];
        return a.owed + a.staked * (acc - a.debt) / 1e24;
    }
}
