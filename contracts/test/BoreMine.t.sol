// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.28;

import {BoreMine, ISwapRouter02} from "../src/BoreMine.sol";
import {MockToken} from "./MockToken.sol";
import {BoreStake} from "../src/BoreStake.sol";

interface Vm {
    function roll(uint256) external;
    function warp(uint256) external;
    function prank(address) external;
    function deal(address, uint256) external;
    function expectRevert() external;
    function expectRevert(bytes4) external;
    function setBlockhash(uint256, bytes32) external;
    function store(address, bytes32, bytes32) external;
}

/// Stands in for Uniswap: pays out bORE it holds at a fixed rate.
contract MockRouter {
    uint256 public rate = 100;
    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        require(msg.value == p.amountIn);
        out = msg.value * rate;
        require(out >= p.amountOutMinimum, "slippage");
        MockToken(p.tokenOut).transfer(p.recipient, out);
    }
}

contract Reenter {
    BoreMine m;
    constructor(BoreMine m_) payable { m = m_; }
    function go() external { m.deploy{value: 25e12}((1 << 25) - 1); }
    function claim() external { m.claimEth(); }
    receive() external payable { m.claimEth(); }
}

contract BoreMineTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    BoreMine m;
    MockToken t;
    BoreStake s;
    MockRouter router;
    bytes32[] chain;
    uint256 next;
    address A = address(0xA1);
    address B = address(0xB2);
    address C = address(0xC3);
    address EX = address(0xE4);
    address FEE = address(0xFE);
    uint256 constant ALL = (1 << 25) - 1;

    receive() external payable {}

    function setUp() public {
        bytes32 h = keccak256("seed");
        for (uint256 i; i < 700; ++i) { chain.push(h); h = keccak256(abi.encodePacked(h)); }
        next = 700;
        router = new MockRouter();
        vm.roll(1000);
        t = new MockToken(1_000_000_000e18);
        m = new BoreMine(address(this), FEE, h, t, address(router), address(0x44), address(0x4200000000000000000000000000000000000006));
        t.approve(address(m), type(uint256).max);
        m.fund(60_000e18); // so the first round pays exactly 1 bORE
        s = m.stake();
        vm.deal(A, 1000 ether); vm.deal(B, 1000 ether); vm.deal(C, 1000 ether);
    }

    function draw(bytes32 bh) internal returns (BoreMine.Round memory r) {
        uint256 id = m.roundId();
        uint256 e = m.round(id).endBlock;
        vm.roll(e + 1);
        vm.setBlockhash(e, bh);
        m.reveal(chain[--next]);
        r = m.round(id);
        vm.roll(m.round(id + 1).startBlock);
    }
    function go(address w, uint256 mask, uint256 v) internal { vm.prank(w); m.deploy{value: v}(mask); }
    function eq(uint256 a, uint256 b) internal pure { require(a == b, "not equal"); }
    function near(uint256 a, uint256 b, uint256 d) internal pure { require(a > b ? a - b <= d : b - a <= d, "not near"); }
    function ethOf(address w) internal view returns (uint256 e) { (e,,,,,,) = m.minerOf(w); }
    function rawOf(address w) internal view returns (uint256 u) { (, u,,,,,) = m.minerOf(w); }
    function refOf(address w) internal view returns (uint256 u) { (,, u,,,,) = m.minerOf(w); }
    function one(address w) internal pure returns (address[] memory l) { l = new address[](1); l[0] = w; }

    function testEthReturnsMatchORE() public {
        go(A, ALL, 25 ether);
        BoreMine.Round memory r = draw("x");
        eq(ethOf(A), 0.99 ether + 24 * 0.891 ether);
        eq(m.adminFees(), 0.25 ether);
        eq(m.treasury(), 24 * 0.099 ether);
        eq(rawOf(A), 1e18);
        eq(r.reward, 1e18);
        eq(m.rewardPool(), 60_000e18 - 1.2e18);
        eq(m.motherlode(), 0.2e18);
        uint256 b = A.balance;
        vm.prank(A); m.claimEth();
        eq(A.balance - b, 22.374 ether);
        m.withdrawAdminFees();
        eq(FEE.balance, 0.25 ether);
        eq(address(m).balance, m.treasury());
    }

    function testSplitAndSolo() public {
        bool sawSplit; bool sawSolo;
        for (uint256 i; i < 40 && !(sawSplit && sawSolo); ++i) {
            uint256 a0 = rawOf(A); uint256 b0 = rawOf(B);
            go(A, ALL, 25e15); go(B, ALL, 75e15);
            BoreMine.Round memory r = draw(keccak256(abi.encode(i)));
            uint256 da = rawOf(A) - a0; uint256 db = rawOf(B) - b0;
            if (r.solo) { sawSolo = true; require((da == r.reward && db == 0) || (da == 0 && db == r.reward), "solo"); }
            else { sawSplit = true; near(da, uint256(r.reward) / 4, 1); near(db, uint256(r.reward) * 3 / 4, 1); }
        }
        require(sawSplit && sawSolo, "both");
    }

    function testSoloMaskAlwaysTen() public view {
        for (uint256 id = 1; id < 300; ++id) {
            uint256 x = m.soloMaskOf(id); uint256 n;
            for (uint256 i; i < 25; ++i) n += x >> i & 1;
            eq(n, 10);
        }
    }

    function testRewardPool() public {
        (uint256 x, uint256 y) = m.emission(); eq(x, 1e18); eq(y, 0.2e18);
        t.transfer(address(m), 60_000e18); // plain transfer, then counted by anyone
        vm.prank(C); m.sync();
        (x, y) = m.emission(); eq(x, 2e18); eq(y, 0.4e18);
        vm.expectRevert(BoreMine.Nothing.selector); m.sync();
        BoreMine e = new BoreMine(address(this), FEE, "x", t, address(router), address(0x44), address(0x42));
        vm.prank(A); vm.expectRevert(BoreMine.Unfunded.selector); e.deploy{value: 1 ether}(1);
        uint256 tr = m.treasury();
        vm.prank(B); m.donate{value: 1 ether}(); eq(m.treasury(), tr + 1 ether);
        vm.prank(B); (bool sent,) = address(m).call{value: 1 ether}(""); require(sent); eq(m.treasury(), tr + 2 ether);
    }

    function testMotherlodePays() public {
        uint256 hits;
        for (uint256 i; i < 690 && hits == 0; ++i) {
            uint256 pool = m.motherlode(); uint256 a0 = rawOf(A); uint256 b0 = rawOf(B);
            go(A, ALL, 25e12); go(B, ALL, 75e12);
            BoreMine.Round memory r = draw(bytes32(i + 1));
            if (r.lodeHit) {
                ++hits;
                eq(r.lode, pool);
                eq(m.motherlode(), uint256(r.reward) / 5);
                near(rawOf(A) + rawOf(B) - a0 - b0, uint256(r.reward) + pool, 4);
                require(rawOf(A) - a0 >= pool / 4 - 1, "share");
            }
        }
        require(hits == 1, "no hit in the sample");
    }

    function testRefining() public {
        go(A, ALL, 25e15); draw("1");
        go(B, ALL, 25e15); uint256 b1 = draw("2").reward;
        m.settle(one(B)); // a finished round starts earning refining yield once it is settled
        vm.prank(A); m.claimOre(10_000);
        eq(t.balanceOf(A), 0.9e18);
        near(refOf(B), 0.1e18, 2);
        vm.prank(B); m.claimOre(5_000);
        near(t.balanceOf(B), b1 / 2 - b1 / 20 + 0.05e18, 4);
        near(refOf(B), 0.05e18 + b1 / 20, 4);
        uint256 lode = m.motherlode();
        vm.prank(B); m.claimOre(10_000);
        near(m.motherlode(), lode + b1 / 20, 2);
        near(t.balanceOf(address(m)), m.motherlode() + m.rewardPool(), 10);
        eq(t.balanceOf(address(m)), m.held());
    }

    function testVoidRefundsEverything() public {
        go(A, 7, 3 ether); go(B, ALL, 25 ether);
        uint256 e = m.round(1).endBlock;
        vm.roll(e + 256);
        vm.expectRevert(BoreMine.TooEarly.selector); m.voidRound();
        vm.roll(e + 257);
        vm.expectRevert(BoreMine.TooLate.selector); m.reveal(chain[699]);
        m.voidRound();
        eq(ethOf(A), 3 ether); eq(ethOf(B), 25 ether); eq(m.rewardPool(), 60_000e18);
        eq(m.treasury() + m.adminFees(), 0);
    }

    function testTimingAndSecrets() public {
        vm.expectRevert(BoreMine.TooEarly.selector); m.reveal(chain[699]);
        go(A, 1, 1 ether);
        uint256 e = m.round(1).endBlock;
        vm.expectRevert(BoreMine.TooLate.selector); m.commit("z");
        vm.prank(A); vm.expectRevert(BoreMine.BadTiles.selector); m.deploy{value: 1 ether}(1);
        go(A, 2, 1 ether);
        vm.roll(e);
        vm.prank(B); vm.expectRevert(BoreMine.Closed.selector); m.deploy{value: 1 ether}(1);
        vm.expectRevert(BoreMine.TooEarly.selector); m.reveal(chain[699]);
        vm.roll(e + 1); vm.setBlockhash(e, "q");
        vm.expectRevert(BoreMine.BadSecret.selector); m.reveal("wrong");
        m.reveal(chain[699]);
        vm.prank(B); vm.expectRevert(BoreMine.Closed.selector); m.deploy{value: 1 ether}(1);
        vm.expectRevert(BoreMine.TooEarly.selector); m.reveal(chain[698]);
    }

    function params(uint96 per, uint32 mask) internal pure returns (BoreMine.AutoParams memory p) {
        p.perTile = per; p.mask = mask; p.fee = 1e12; p.count = 25; p.soloCount = 255; p.random = true; p.reload = true;
    }

    function testAutominerRunsReloadsAndStops() public {
        vm.prank(A); m.startAuto{value: 1 ether}(params(4e15, uint32(ALL)));
        eq(m.autoCount(), 1);
        draw("1");
        vm.prank(EX); m.runAutos(one(A));
        eq(EX.balance, 1e12);
        vm.prank(EX); m.runAutos(one(A)); // same round again: nothing happens
        eq(EX.balance, 1e12);
        (uint128 bal,,,,,,,,,,,) = m.autoOf(A);
        eq(bal, 1 ether - 0.2 ether + (4e15 * 99 / 100 + 24 * (4e15 * 891 / 1000)) - 1e12);
        draw("2");
        uint256 b = A.balance;
        vm.prank(A); m.stopAuto();
        eq(m.autoCount(), 0);
        eq(A.balance - b, 1 ether - 1e12 - 2 * (4e15 / 100 + 24 * (4e15 * 109 / 1000)));
        eq(rawOf(A), uint256(m.round(1).reward) + m.round(2).reward);
    }

    function testAutominerDepletes() public {
        BoreMine.AutoParams memory p = params(4e15, uint32(ALL)); p.reload = false;
        vm.prank(A); m.startAuto{value: 0.15 ether}(p);
        vm.prank(B); m.startAuto{value: 1 ether}(p);
        draw("1");
        m.runAutos(one(A));
        eq(m.autoCount(), 1); eq(uint160(m.autos(0)), uint160(B));
        eq(ethOf(A), 0.15 ether - (4e15 / 100 + 24 * (4e15 * 109 / 1000)));
        m.runAutos(one(B));
        vm.prank(B); m.stopAuto();
        eq(m.autoCount(), 0);
    }

    function testAutoTileChoiceAndLodeRange() public {
        BoreMine.AutoParams memory p = params(1e13, 1); p.count = 7; p.soloCount = 3;
        vm.prank(A); m.startAuto{value: 1 ether}(p);
        for (uint256 id = 2; id < 60; ++id) {
            uint256 x = m.tilesFor(A, id); uint256 solo = m.soloMaskOf(id); uint256 n; uint256 k;
            for (uint256 i; i < 25; ++i) { n += x >> i & 1; k += (x & solo) >> i & 1; }
            eq(n, 7); eq(k, 3);
        }
        p.minLode = 1;
        vm.prank(B); m.startAuto{value: 1 ether}(p);
        (uint128 bal,,,,,,,,,,,) = m.autoOf(B); eq(bal, 1 ether);
        p.count = 20; p.soloCount = 2;
        vm.prank(C); vm.expectRevert(BoreMine.BadTiles.selector); m.startAuto{value: 1 ether}(p);
    }

    function testBuybackBuryAndStake() public {
        for (uint256 i; i < 5; ++i) { go(A, ALL, 25e15); draw(bytes32(i + 1)); }
        vm.prank(A); m.claimOre(10_000);
        uint256 have = t.balanceOf(A);
        require(have > 4e18); t.transfer(address(router), 2e18);
        vm.prank(A); t.approve(address(s), type(uint256).max);
        vm.prank(A); s.deposit(1e18);
        uint256 tr = m.treasury();
        vm.expectRevert(BoreMine.BadAmount.selector); m.buyback(tr, 1);
        m.setPoolV3(10_000);
        vm.expectRevert(BoreMine.Denied.selector); m.setPoolV3(3_000);
        vm.expectRevert(BoreMine.Denied.selector); m.unlockCallback("");
        vm.prank(A); vm.expectRevert(BoreMine.Denied.selector); m.buyback(1e15, 1);
        vm.expectRevert(); m.buyback(1e15, 1e18);
        uint256 gone = t.balanceOf(m.DEAD());
        eq(m.buyback(1e15, 1e17), 1e17);
        eq(t.balanceOf(m.DEAD()) - gone, 0.09e18);
        eq(s.yieldOf(A), 0.01e18);
        eq(m.treasury(), tr - 1e15);
        vm.prank(A); vm.expectRevert(BoreStake.Held.selector); s.withdraw(1e18);
        vm.warp(block.timestamp + 1 hours);
        uint256 b = t.balanceOf(A);
        vm.prank(A); s.withdraw(1e18);
        vm.prank(A); s.claim();
        eq(t.balanceOf(A) - b, 1.01e18);
        vm.expectRevert(BoreStake.OnlyMine.selector); s.distribute();
        vm.prank(A); t.approve(address(m), 1e18);
        gone = t.balanceOf(m.DEAD());
        vm.prank(A); m.bury(1e18);
        eq(t.balanceOf(m.DEAD()) - gone, 1e18); // no stakers: all of it is destroyed
        eq(m.held(), t.balanceOf(address(m)));
    }

    function testReentrancyBlocked() public {
        Reenter x = new Reenter{value: 1 ether}(m);
        x.go(); draw("1");
        vm.expectRevert(BoreMine.SendFailed.selector); x.claim();
    }

    /// The contract always holds enough ETH and bORE to pay everyone.
    function testFuzzSolvent(uint256 seed) public {
        address[3] memory w = [A, B, C];
        BoreMine.AutoParams memory p = params(3e13 + 7, uint32(ALL)); p.count = 9;
        vm.prank(C); m.startAuto{value: 0.01 ether}(p);
        for (uint256 i; i < 12; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            m.runAutos(one(C));
            for (uint256 j; j < 2; ++j) {
                uint256 mask = (seed >> (j * 25)) & ALL; if (mask == 0) mask = 1;
                uint256 n; for (uint256 k; k < 25; ++k) n += mask >> k & 1;
                go(w[j], mask, n * (1e12 + (seed >> (60 + j * 40)) % 1e17));
            }
            if (seed >> 200 & 7 == 0) { vm.roll(uint256(m.round(m.roundId()).endBlock) + 257); m.voidRound(); vm.roll(block.number + 1); }
            else draw(bytes32(seed));
            if (seed >> 210 & 3 == 0) { vm.prank(A); try m.claimOre(1 + (seed >> 220) % 10_000) {} catch {} }
        }
        vm.prank(C); try m.stopAuto() {} catch {}
        for (uint256 j; j < 3; ++j) {
            if (ethOf(w[j]) != 0) { vm.prank(w[j]); m.claimEth(); }
            if (rawOf(w[j]) + refOf(w[j]) != 0) { vm.prank(w[j]); m.claimOre(10_000); }
        }
        require(address(m).balance >= m.treasury() + m.adminFees(), "eth short");
        eq(t.balanceOf(address(m)), m.held());
        require(m.held() >= m.motherlode() + m.rewardPool(), "ore short");
        near(m.held(), m.motherlode() + m.rewardPool(), 200);
        near(address(m).balance, m.treasury() + m.adminFees(), 20_000);
    }
}
