// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.28;

import {IERC20} from "./IERC20.sol";
import {BoreStake} from "./BoreStake.sol";

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata p) external payable returns (uint256);
}

interface IWETH {
    function deposit() external payable;
    function transfer(address, uint256) external returns (bool);
}

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

interface IPoolManager {
    struct SwapParams {
        bool zeroForOne;
        int256 amountSpecified;
        uint160 sqrtPriceLimitX96;
    }
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey calldata key, SwapParams calldata p, bytes calldata hookData) external returns (int256);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

/// @title The bORE mine: ORE's 5x5 virtual mining protocol (regolith-labs/ore), written for Base.
/// @notice Miners deploy ETH on tiles. One tile wins. Miners there get 99% of their ETH back plus the
/// round's bORE. Miners elsewhere get 89.1% back. What the protocol keeps can only buy bORE.
/// bORE is a fixed supply token. Rewards come from a pool held here that nobody can withdraw.
contract BoreMine {
    // ── ORE constants ──────────────────────────────────────────────
    uint256 public constant TILES = 25;
    uint256 public constant SOLO_TILES = 10;
    uint256 public constant LODE_ODDS = 500;
    uint256 public constant MIN_PER_TILE = 1e12;
    /// @notice Each round pays 1/60,000 of the reward pool to the winning tile and a fifth of that to the Motherlode.
    uint256 public constant EMISSION_DIVISOR = 60_000;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 private constant ALL = (1 << 25) - 1;

    // ── Base timing (2 second blocks) ──────────────────────────────
    uint256 public constant ROUND_BLOCKS = 30;
    uint256 public constant INTERMISSION = 4;

    IERC20 public immutable token;
    BoreStake public immutable stake;
    ISwapRouter02 public immutable router;
    IPoolManager public immutable manager;
    address public immutable weth;

    address public owner;
    address public pendingOwner;
    address public keeper;
    address public feeRecipient;
    uint8 public poolKind; // 0 not set, 3 or 4 = Uniswap version. Set once.
    uint24 public poolFee; // V3
    PoolKey public poolKey; // V4
    bytes32 public tip; // keccak256(next secret) == tip

    struct Round {
        uint64 startBlock;
        uint64 endBlock; // 0 until the first deploy
        uint32 soloMask;
        uint8 state; // 0 open, 1 settled, 2 refunded
        uint8 tile;
        bool solo;
        bool lodeHit;
        uint128 reward;
        uint128 lode;
        uint128 sample;
        uint128 deployed;
        bytes32 rng;
        uint128[25] tiles;
    }

    struct Miner {
        uint32 round; // round with an unsettled position, 0 = none
        uint32 mask;
        uint128 eth; // claimable
        uint256 unrefined;
        uint256 refined;
        uint256 factor;
    }

    struct Auto {
        uint128 balance;
        uint96 perTile;
        uint32 mask;
        uint32 lastRound;
        uint96 fee;
        uint64 minLode; // whole bORE
        uint64 maxLode; // whole bORE, 0 = no limit
        uint8 count; // tiles per round when random
        uint8 soloCount; // of which solo; 255 = any mix
        bool random;
        bool reload;
        uint32 index; // position in autos + 1, 0 = inactive
    }

    uint256 public roundId;
    mapping(uint256 => Round) private _rounds;
    mapping(address => Miner) private _miners;
    mapping(address => uint256[25]) private _pos; // amount << 128 | cumulative before
    mapping(address => Auto) public autoOf;
    address[] public autos;

    uint256 public rewardPool; // bORE still to be mined
    uint256 public held; // all bORE this contract accounts for
    uint256 public totalMined;
    uint256 public motherlode;
    uint256 public treasury; // ETH that can only buy back bORE
    uint256 public adminFees;
    uint256 public totalUnrefined;
    uint256 public totalRefined;
    uint256 public factor; // refining yield per unrefined bORE, scaled 1e24
    uint256 public totalBuried;
    uint256 public totalRevenue;
    uint256 public costEma; // wei of protocol revenue per bORE mined, 20 round average
    uint256 private _lock = 1;
    bool private _swapping;

    event RoundStarted(uint256 indexed id, uint256 endBlock);
    event Deployed(uint256 indexed id, address indexed miner, uint256 perTile, uint256 mask, bool auto_);
    event RoundSettled(uint256 indexed id, uint8 tile, bool solo, uint256 deployed, uint256 vaulted, uint256 reward, uint256 lode, bytes32 secret);
    event RoundRefunded(uint256 indexed id, uint256 deployed);
    event Settled(uint256 indexed id, address indexed miner, uint256 eth, uint256 ore, bool soloWin);
    event AutoSet(address indexed miner, uint256 balance, uint256 perTile);
    event AutoStopped(address indexed miner, uint256 returned);
    event ClaimedEth(address indexed miner, uint256 amount);
    event ClaimedOre(address indexed miner, uint256 received, uint256 fee);
    event Buyback(uint256 ethIn, uint256 oreOut);
    event Buried(address indexed from, uint256 burned, uint256 toStakers);
    event Committed(bytes32 tip);
    event Funded(uint256 amount, uint256 rewardPool);
    event Donated(address indexed from, uint256 amount);
    event PoolSet(uint8 kind);

    error Closed();
    error BadTiles();
    error BadAmount();
    error BadSecret();
    error TooEarly();
    error TooLate();
    error Denied();
    error Locked();
    error SendFailed();
    error Nothing();
    error Unfunded();
    error TransferFailed();

    modifier nonReentrant() {
        if (_lock != 1) revert Locked();
        _lock = 2;
        _;
        _lock = 1;
    }
    modifier onlyOwner() {
        if (msg.sender != owner) revert Denied();
        _;
    }

    constructor(address keeper_, address feeRecipient_, bytes32 tip_, IERC20 token_, address router_, address manager_, address weth_) {
        owner = msg.sender;
        keeper = keeper_;
        feeRecipient = feeRecipient_;
        tip = tip_;
        router = ISwapRouter02(router_);
        weth = weth_;
        manager = IPoolManager(manager_);
        token = token_;
        stake = new BoreStake(token, address(this));
        _open(1, block.number);
    }

    // ═════════════════════════ Mining ═════════════════════════════

    /// @notice Deploy msg.value evenly over the tiles in `mask`. Tiles you already hold this round are refused.
    function deploy(uint256 mask) external payable nonReentrant {
        uint256 n = _count(mask);
        if (mask == 0 || mask > ALL) revert BadTiles();
        uint256 per = msg.value / n;
        if (per * n != msg.value) revert BadAmount();
        _settle(msg.sender);
        if (_miners[msg.sender].round == roundId && _miners[msg.sender].mask & mask != 0) revert BadTiles();
        _deploy(msg.sender, per, mask, false);
    }

    function _deploy(address who, uint256 per, uint256 mask, bool auto_) private {
        uint256 id = roundId;
        Round storage r = _rounds[id];
        if (block.number < r.startBlock || (r.endBlock != 0 && block.number >= r.endBlock)) revert Closed();
        if (per < MIN_PER_TILE || per > type(uint96).max) revert BadAmount();
        if (rewardPool == 0) revert Unfunded();
        if (r.endBlock == 0) {
            r.endBlock = uint64(block.number + ROUND_BLOCKS);
            emit RoundStarted(id, r.endBlock);
        }
        Miner storage m = _miners[who];
        uint256[25] storage pos = _pos[who];
        uint256 n;
        for (uint256 i; i < 25; ++i) {
            if (mask >> i & 1 == 0) continue;
            uint128 before = r.tiles[i];
            pos[i] = per << 128 | before;
            r.tiles[i] = before + uint128(per);
            ++n;
        }
        m.mask = (m.round == id ? m.mask : 0) | uint32(mask);
        m.round = uint32(id);
        r.deployed += uint128(per * n);
        emit Deployed(id, who, per, mask, auto_);
    }

    /// @notice Settle the round. The secret was fixed before the round opened, and the block hash did not
    /// exist until deploys had closed, so neither side can steer the result.
    function reveal(bytes32 secret) external nonReentrant {
        uint256 id = roundId;
        Round storage r = _rounds[id];
        if (r.endBlock == 0 || block.number <= r.endBlock) revert TooEarly();
        if (keccak256(abi.encodePacked(secret)) != tip) revert BadSecret();
        bytes32 h = blockhash(r.endBlock);
        if (h == 0) revert TooLate();
        tip = secret;

        bytes32 rng = keccak256(abi.encodePacked(secret, h, id));
        uint256 w = uint256(rng) % 25;
        uint256 onTile = r.tiles[w];
        r.rng = rng;
        r.tile = uint8(w);
        r.solo = r.soloMask >> w & 1 == 1;
        r.state = 1;

        // 1% admin on every tile, then 10% of what is left on losing tiles.
        uint256 admin;
        uint256 vault;
        for (uint256 i; i < 25; ++i) {
            uint256 t = r.tiles[i];
            if (t == 0) continue;
            admin += t / 100;
            if (i != w) vault += (t - t / 100) / 10;
        }
        adminFees += admin;
        treasury += vault;
        totalRevenue += vault;

        (uint256 main, uint256 lodeAdd) = emission();
        if (onTile == 0) main = 0;
        if (onTile != 0) {
            r.reward = uint128(main);
            r.sample = uint128(uint256(keccak256(abi.encodePacked(rng, "solo"))) % onTile);
            if (motherlode != 0 && uint256(keccak256(abi.encodePacked(rng, "lode"))) % LODE_ODDS == 0) {
                r.lodeHit = true;
                r.lode = uint128(motherlode);
                motherlode = 0;
            }
        }
        motherlode += lodeAdd;
        uint256 minted = main + lodeAdd;
        if (minted != 0) {
            rewardPool -= minted;
            totalMined += minted;
            uint256 cost = vault * 1e18 / minted;
            costEma = costEma == 0 ? cost : (cost + 19 * costEma) / 20;
        }
        emit RoundSettled(id, uint8(w), r.solo, r.deployed, vault, main, r.lode, secret);
        _open(id + 1, block.number + INTERMISSION);
    }

    /// @notice If no secret arrives while the block hash is readable, anyone can void the round: every miner
    /// gets 100% back and no bORE is paid.
    function voidRound() external nonReentrant {
        uint256 id = roundId;
        Round storage r = _rounds[id];
        if (r.endBlock == 0 || block.number <= uint256(r.endBlock) + 256) revert TooEarly();
        r.state = 2;
        emit RoundRefunded(id, r.deployed);
        _open(id + 1, block.number + 1);
    }

    function _open(uint256 id, uint256 startBlock) private {
        roundId = id;
        _rounds[id].startBlock = uint64(startBlock);
        _rounds[id].soloMask = uint32(soloMaskOf(id));
    }

    /// @notice The 10 solo tiles of a round, known before anyone deploys.
    function soloMaskOf(uint256 id) public pure returns (uint256 mask) {
        uint256 seed = uint256(keccak256(abi.encodePacked("bore.solo", id)));
        uint256 need = SOLO_TILES;
        for (uint256 i; i < 25 && need != 0; ++i) {
            if (uint256(keccak256(abi.encodePacked(seed, i))) % (25 - i) < need) {
                mask |= 1 << i;
                --need;
            }
        }
    }

    /// @notice bORE paid in the current round to the winning tile and to the motherlode.
    function emission() public view returns (uint256 main, uint256 lode) {
        main = rewardPool / EMISSION_DIVISOR;
        lode = main / 5;
    }

    /// @notice Add bORE to the reward pool. There is no way to take it out again.
    function fund(uint256 amount) external nonReentrant {
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        _absorb();
    }

    /// @notice Count bORE that was sent here with a plain transfer. Open to everyone.
    function sync() external nonReentrant {
        _absorb();
    }

    function _absorb() private {
        uint256 extra = token.balanceOf(address(this)) - held;
        if (extra == 0) revert Nothing();
        held += extra;
        rewardPool += extra;
        emit Funded(extra, rewardPool);
    }

    /// @notice Add ETH, such as creator fees, to the buyback treasury.
    function donate() external payable {
        _donate();
    }

    /// @dev Plain ETH counts too, so a launchpad can pay creator fees straight to this address.
    receive() external payable {
        _donate();
    }

    function _donate() private {
        if (msg.value == 0) revert BadAmount();
        treasury += msg.value;
        emit Donated(msg.sender, msg.value);
    }

    // ═════════════════════════ Settlement ═════════════════════════

    function _outcome(address who) private view returns (uint256 eth, uint256 ore, bool soloWin) {
        Miner storage m = _miners[who];
        if (m.round == 0) return (0, 0, false);
        Round storage r = _rounds[m.round];
        if (r.state == 0) return (0, 0, false);
        uint256 mask = m.mask;
        for (uint256 i; i < 25; ++i) {
            if (mask >> i & 1 == 0) continue;
            uint256 p = _pos[who][i];
            uint256 amt = p >> 128;
            if (r.state == 2) {
                eth += amt;
                continue;
            }
            uint256 t = r.tiles[i];
            uint256 left = t - t / 100;
            if (i != r.tile) {
                left -= left / 10;
            } else {
                if (r.solo) {
                    uint256 cum = uint128(p);
                    if (r.sample >= cum && r.sample < cum + amt) {
                        ore += r.reward;
                        soloWin = true;
                    }
                } else {
                    ore += uint256(r.reward) * amt / t;
                }
                ore += uint256(r.lode) * amt / t;
            }
            eth += left * amt / t;
        }
    }

    function _settle(address who) private {
        Miner storage m = _miners[who];
        uint256 id = m.round;
        if (id == 0 || _rounds[id].state == 0) return;
        (uint256 eth, uint256 ore, bool soloWin) = _outcome(who);
        m.round = 0;
        m.mask = 0;
        Auto storage a = autoOf[who];
        if (a.index != 0 && a.reload) a.balance += uint128(eth);
        else m.eth += uint128(eth);
        _refine(m);
        m.unrefined += ore;
        totalUnrefined += ore;
        emit Settled(id, who, eth, ore, soloWin);
    }

    function _refine(Miner storage m) private {
        uint256 y = m.unrefined * (factor - m.factor) / 1e24;
        m.refined += y;
        totalRefined += y;
        m.factor = factor;
    }

    /// @notice Settle finished positions for any list of miners. Pays them, never the caller.
    function settle(address[] calldata who) external nonReentrant {
        for (uint256 i; i < who.length; ++i) _settle(who[i]);
    }

    function claimEth() external nonReentrant {
        _settle(msg.sender);
        uint256 v = _miners[msg.sender].eth;
        if (v == 0) revert Nothing();
        _miners[msg.sender].eth = 0;
        _send(msg.sender, v);
        emit ClaimedEth(msg.sender, v);
    }

    /// @notice Claim a share of mined bORE. Unrefined bORE pays a 10% refining fee to everyone still holding.
    function claimOre(uint256 bps) external nonReentrant {
        if (bps == 0 || bps > 10_000) revert BadAmount();
        _settle(msg.sender);
        Miner storage m = _miners[msg.sender];
        _refine(m);
        uint256 raw = m.unrefined * bps / 10_000;
        uint256 done = m.refined * bps / 10_000;
        if (raw + done == 0) revert Nothing();
        uint256 fee = raw / 10;
        m.unrefined -= raw;
        m.refined -= done;
        totalUnrefined -= raw;
        totalRefined -= done;
        if (totalUnrefined != 0) factor += fee * 1e24 / totalUnrefined;
        else motherlode += fee; // nobody left to earn it
        uint256 out = raw - fee + done;
        held -= out;
        if (!token.transfer(msg.sender, out)) revert TransferFailed();
        emit ClaimedOre(msg.sender, out, fee);
    }

    // ═════════════════════════ Autominer ══════════════════════════

    struct AutoParams {
        uint96 perTile;
        uint32 mask;
        uint96 fee;
        uint64 minLode;
        uint64 maxLode;
        uint8 count;
        uint8 soloCount;
        bool random;
        bool reload;
    }

    /// @notice Fund a miner that deploys every round. `mask` is used now, and every round unless random.
    function startAuto(AutoParams calldata p) external payable nonReentrant {
        if (p.mask == 0 || p.mask > ALL) revert BadTiles();
        if (p.perTile < MIN_PER_TILE) revert BadAmount();
        if (p.random) {
            if (p.count == 0 || p.count > 25) revert BadTiles();
            if (p.soloCount != 255 && (p.soloCount > 10 || p.soloCount > p.count || p.count - p.soloCount > 15)) revert BadTiles();
        }
        _settle(msg.sender);
        Auto storage a = autoOf[msg.sender];
        if (a.index == 0) {
            autos.push(msg.sender);
            a.index = uint32(autos.length);
        }
        a.balance += uint128(msg.value);
        a.perTile = p.perTile;
        a.mask = p.mask;
        a.fee = p.fee;
        a.minLode = p.minLode;
        a.maxLode = p.maxLode;
        a.count = p.count;
        a.soloCount = p.soloCount;
        a.random = p.random;
        a.reload = p.reload;
        emit AutoSet(msg.sender, a.balance, p.perTile);

        // First round runs in this transaction, with no executor and no executor fee.
        Round storage r = _rounds[roundId];
        uint256 cost = uint256(p.perTile) * _count(p.mask);
        if (a.balance < cost) revert BadAmount();
        if (
            block.number >= r.startBlock && (r.endBlock == 0 || block.number < r.endBlock)
                && _miners[msg.sender].round != roundId && _lodeOk(a)
        ) {
            a.balance -= uint128(cost);
            a.lastRound = uint32(roundId);
            _deploy(msg.sender, p.perTile, p.mask, true);
        }
    }

    function topUp() external payable nonReentrant {
        Auto storage a = autoOf[msg.sender];
        if (a.index == 0) revert Nothing();
        a.balance += uint128(msg.value);
        emit AutoSet(msg.sender, a.balance, a.perTile);
    }

    function stopAuto() external nonReentrant {
        if (autoOf[msg.sender].index == 0) revert Nothing();
        _settle(msg.sender);
        uint256 v = _closeAuto(msg.sender);
        if (v != 0) _send(msg.sender, v);
    }

    /// @notice Run any list of autominers for this round. Open to everyone; the caller earns each miner's fee.
    function runAutos(address[] calldata who) external nonReentrant {
        uint256 id = roundId;
        Round storage r = _rounds[id];
        if (block.number < r.startBlock || (r.endBlock != 0 && block.number >= r.endBlock)) revert Closed();
        uint256 earned;
        for (uint256 i; i < who.length; ++i) {
            address w = who[i];
            Auto storage a = autoOf[w];
            if (a.index == 0 || a.lastRound == id || _miners[w].round == id) continue;
            _settle(w);
            if (!_lodeOk(a)) continue;
            uint256 mask = tilesFor(w, id);
            uint256 cost = uint256(a.perTile) * _count(mask);
            if (a.balance < cost + a.fee) {
                _miners[w].eth += uint128(_closeAuto(w));
                continue;
            }
            a.balance -= uint128(cost + a.fee);
            a.lastRound = uint32(id);
            earned += a.fee;
            _deploy(w, a.perTile, mask, true);
        }
        if (earned != 0) _send(msg.sender, earned);
    }

    /// @notice The tiles an autominer plays in a round. Deterministic, so an executor cannot choose them.
    function tilesFor(address who, uint256 id) public view returns (uint256 mask) {
        Auto storage a = autoOf[who];
        if (!a.random) return a.mask;
        uint256 seed = uint256(keccak256(abi.encodePacked(who, id)));
        if (a.soloCount == 255) return _pick(seed, ALL, a.count);
        uint256 solo = soloMaskOf(id);
        return _pick(seed, solo, a.soloCount) | _pick(seed, ALL ^ solo, a.count - a.soloCount);
    }

    function _pick(uint256 seed, uint256 from, uint256 need) private pure returns (uint256 mask) {
        uint256 left = _count(from);
        for (uint256 i; i < 25 && need != 0; ++i) {
            if (from >> i & 1 == 0) continue;
            if (uint256(keccak256(abi.encodePacked(seed, i))) % left < need) {
                mask |= 1 << i;
                --need;
            }
            --left;
        }
    }

    function _lodeOk(Auto storage a) private view returns (bool) {
        return motherlode >= uint256(a.minLode) * 1e18 && (a.maxLode == 0 || motherlode <= uint256(a.maxLode) * 1e18);
    }

    function _closeAuto(address who) private returns (uint256 v) {
        Auto storage a = autoOf[who];
        v = a.balance;
        uint256 last = autos.length;
        if (a.index != last) {
            address moved = autos[last - 1];
            autos[a.index - 1] = moved;
            autoOf[moved].index = a.index;
        }
        autos.pop();
        delete autoOf[who];
        emit AutoStopped(who, v);
    }

    // ═════════════════════ Buyback and bury ═══════════════════════

    /// @notice Spend treasury ETH on bORE and bury it. The only way treasury ETH can leave this contract.
    function buyback(uint256 ethIn, uint256 minOut) external nonReentrant returns (uint256 got) {
        if (msg.sender != keeper) revert Denied();
        if (poolKind == 0 || ethIn == 0 || ethIn > treasury || minOut == 0) revert BadAmount();
        uint256 before = token.balanceOf(address(this));
        uint256 spent = ethIn;
        if (poolKind == 3) {
            router.exactInputSingle{value: ethIn}(
                ISwapRouter02.ExactInputSingleParams(weth, address(token), poolFee, address(this), ethIn, minOut, 0)
            );
        } else {
            _swapping = true;
            spent = abi.decode(manager.unlock(abi.encode(ethIn)), (uint256));
            _swapping = false;
        }
        treasury -= spent;
        got = token.balanceOf(address(this)) - before;
        if (got < minOut) revert BadAmount();
        emit Buyback(spent, got);
        _bury(address(this), got);
    }

    /// @dev Uniswap V4 calls back here while the swap in buyback() is open.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager) || !_swapping) revert Denied();
        uint256 ethIn = abi.decode(data, (uint256));
        PoolKey memory k = poolKey;
        bool zeroForOne = k.currency1 == address(token);
        int256 d = manager.swap(
            k,
            IPoolManager.SwapParams(zeroForOne, -int256(ethIn), zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341),
            ""
        );
        int256 d0 = d >> 128;
        int256 d1 = int256(int128(d));
        (int256 dEth, int256 dOre) = zeroForOne ? (d0, d1) : (d1, d0);
        if (dEth >= 0 || dOre <= 0) revert BadAmount();
        uint256 owed = uint256(-dEth);
        if (owed > ethIn) revert BadAmount();
        address pay = zeroForOne ? k.currency0 : k.currency1;
        if (pay == address(0)) {
            manager.settle{value: owed}();
        } else {
            manager.sync(weth);
            IWETH(weth).deposit{value: owed}();
            if (!IWETH(weth).transfer(address(manager), owed)) revert TransferFailed();
            manager.settle();
        }
        manager.take(address(token), address(this), uint256(dOre));
        return abi.encode(owed);
    }

    /// @notice Bury your own bORE: 90% is destroyed, 10% goes to stakers.
    function bury(uint256 amount) external nonReentrant {
        uint256 before = token.balanceOf(address(this));
        if (amount == 0 || !token.transferFrom(msg.sender, address(this), amount)) revert BadAmount();
        _bury(msg.sender, token.balanceOf(address(this)) - before);
    }

    function _bury(address from, uint256 amount) private {
        uint256 share = stake.totalStaked() == 0 ? 0 : amount / 10;
        if (share != 0) {
            if (!token.transfer(address(stake), share)) revert TransferFailed();
            stake.distribute();
        }
        if (!token.transfer(DEAD, amount - share)) revert TransferFailed();
        totalBuried += amount - share;
        emit Buried(from, amount - share, share);
    }

    // ═════════════════════════ Admin ══════════════════════════════

    function withdrawAdminFees() external nonReentrant {
        uint256 v = adminFees;
        adminFees = 0;
        _send(feeRecipient, v);
    }

    /// @notice Replace the commitment chain. Only between rounds, before anyone has deployed.
    function commit(bytes32 newTip) external {
        if (msg.sender != keeper) revert Denied();
        if (_rounds[roundId].endBlock != 0) revert TooLate();
        tip = newTip;
        emit Committed(newTip);
    }

    /// @notice Choose the Uniswap V3 pool for buybacks. A pool can be chosen once and never changed.
    function setPoolV3(uint24 fee) external onlyOwner {
        if (poolKind != 0 || fee == 0) revert Denied();
        poolKind = 3;
        poolFee = fee;
        emit PoolSet(3);
    }

    /// @notice Choose the Uniswap V4 pool for buybacks. A pool can be chosen once and never changed.
    function setPoolV4(PoolKey calldata k) external onlyOwner {
        if (poolKind != 0) revert Denied();
        bool ok = k.currency1 == address(token)
            ? k.currency0 == address(0) || k.currency0 == weth
            : k.currency0 == address(token) && k.currency1 == weth;
        if (!ok) revert Denied();
        poolKind = 4;
        poolKey = k;
        emit PoolSet(4);
    }

    function setKeeper(address k) external onlyOwner {
        keeper = k;
    }

    function setFeeRecipient(address f) external onlyOwner {
        feeRecipient = f;
    }

    function transferOwnership(address o) external onlyOwner {
        pendingOwner = o;
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert Denied();
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ═════════════════════════ Views ══════════════════════════════

    function round(uint256 id) external view returns (Round memory) {
        return _rounds[id];
    }

    function autoCount() external view returns (uint256) {
        return autos.length;
    }

    /// @notice Everything a miner is owed, including a finished round that has not been settled yet.
    function minerOf(address who)
        external
        view
        returns (uint256 eth, uint256 unrefined, uint256 refined, uint256 activeRound, uint256 mask, uint256[25] memory amounts, uint256 autoReturn)
    {
        Miner storage m = _miners[who];
        (uint256 e, uint256 o,) = _outcome(who);
        bool toAuto = autoOf[who].index != 0 && autoOf[who].reload;
        eth = m.eth + (toAuto ? 0 : e);
        autoReturn = toAuto ? e : 0;
        unrefined = m.unrefined + o;
        refined = m.refined + m.unrefined * (factor - m.factor) / 1e24;
        if (m.round == roundId) {
            activeRound = m.round;
            mask = m.mask;
            for (uint256 i; i < 25; ++i) if (mask >> i & 1 == 1) amounts[i] = _pos[who][i] >> 128;
        }
    }

    function _count(uint256 x) private pure returns (uint256 n) {
        while (x != 0) {
            x &= x - 1;
            ++n;
        }
    }

    function _send(address to, uint256 v) private {
        (bool ok,) = to.call{value: v}("");
        if (!ok) revert SendFailed();
    }
}
