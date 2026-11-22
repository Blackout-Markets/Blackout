// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {CompositeCondition} from "../src/conditions/CompositeCondition.sol";
import {AttestationCondition, DeadlineCondition, TimeCondition} from "../src/conditions/Conditions.sol";
import {ICondition} from "../src/interfaces/ICondition.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {FundingCondition} from "../src/proofs/FundingCondition.sol";
import {FundingVerifier} from "../src/proofs/FundingVerifier.sol";
import {PriceLimitCondition} from "../src/proofs/PriceLimitCondition.sol";
import {ProofCondition} from "../src/proofs/ProofCondition.sol";
import {ProofRegistry} from "../src/proofs/ProofRegistry.sol";
import {IVerifier} from "../src/shielded/TransactVerifier.sol";
import {RootBook} from "./ProofCircuits.t.sol";
import {MockPriceFeed} from "./mocks/MockPriceFeed.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Test} from "forge-std/Test.sol";

contract Reverter is ICondition {
    function isMet(bytes32, bytes calldata) external pure returns (bool) {
        revert("down");
    }
}

/// M4c: composite condition engine (AND / OR / THRESHOLD) and the private price-limit prototype, with the real
/// proofs from contracts/test/fixtures/proofs.json.
contract CompositeConditionTest is Test {
    using stdJson for string;

    bytes32 constant T_FUNDING = keccak256("blackout.proof.funding.v2");
    bytes32 constant T_AUTH = keccak256("blackout.proof.agent-authorization.v1");
    bytes32 constant T_ELIG = keccak256("blackout.proof.eligibility.v1");
    bytes32 constant T_PRICE = keccak256("blackout.proof.price-limit.v1");
    uint8 constant AND = 0;
    uint8 constant OR = 1;
    uint8 constant THRESHOLD = 2;
    uint32 constant MAX_AGE = 5 minutes;

    string json;
    address owner = makeAddr("safe");
    SettlementFactory factory;
    CompositeCondition comp;
    TimeCondition timeC;
    DeadlineCondition deadlineC;
    AttestationCondition attestC;
    Reverter reverter;
    ProofRegistry reg;
    ProofCondition pcond;
    FundingCondition fcond;
    PriceLimitCondition lcond;
    RootBook book;
    IVerifier priceHonk;
    MockPriceFeed feed;

    function setUp() public {
        vm.warp(1_800_000_000);
        json = vm.readFile("test/fixtures/proofs.json");
        factory = new SettlementFactory(owner);
        comp = new CompositeCondition(factory);
        timeC = new TimeCondition();
        deadlineC = new DeadlineCondition();
        attestC = new AttestationCondition();
        reverter = new Reverter();
        book = new RootBook();
        reg = new ProofRegistry(owner);
        pcond = new ProofCondition(reg);
        fcond = new FundingCondition(reg, book);
        lcond = new PriceLimitCondition(reg);
        priceHonk = IVerifier(deployCode("PriceLimitHonk.sol:HonkVerifier"));
        feed = new MockPriceFeed(8);

        vm.startPrank(owner);
        reg.registerProofType(
            T_FUNDING, new FundingVerifier(IVerifier(deployCode("FundingHonk.sol:HonkVerifier")), book)
        );
        reg.registerProofType(T_AUTH, IVerifier(deployCode("AuthorizationHonk.sol:HonkVerifier")));
        reg.registerProofType(T_ELIG, IVerifier(deployCode("EligibilityHonk.sol:HonkVerifier")));
        reg.registerProofType(T_PRICE, priceHonk);
        ICondition[8] memory all = [ICondition(comp), timeC, deadlineC, attestC, reverter, pcond, fcond, lcond];
        for (uint256 i; i < all.length; ++i) {
            factory.setCondition(address(all[i]), true);
        }
        vm.stopPrank();
    }

    // ---------- helpers ----------

    function _proof(string memory k) internal view returns (bytes memory proof, bytes32[] memory pi) {
        proof = json.readBytes(string.concat(".", k, ".proof"));
        pi = json.readBytes32Array(string.concat(".", k, ".publicInputs"));
    }

    function _leaf(ICondition m, bytes memory p) internal pure returns (CompositeCondition.Child memory) {
        return CompositeCondition.Child(m, p);
    }

    function _node(uint8 op, uint8 k, CompositeCondition.Child[] memory cs) internal pure returns (bytes memory) {
        return abi.encode(op, k, cs);
    }

    function _yes() internal view returns (CompositeCondition.Child memory) {
        return _leaf(timeC, abi.encode(uint64(0)));
    }

    function _no() internal view returns (CompositeCondition.Child memory) {
        return _leaf(timeC, abi.encode(type(uint64).max));
    }

    function _three(
        CompositeCondition.Child memory a,
        CompositeCondition.Child memory b,
        CompositeCondition.Child memory c
    ) internal pure returns (CompositeCondition.Child[] memory cs) {
        cs = new CompositeCondition.Child[](3);
        (cs[0], cs[1], cs[2]) = (a, b, c);
    }

    // ---------- boolean semantics ----------

    function test_andOrThreshold() public view {
        CompositeCondition.Child[] memory yyn = _three(_yes(), _yes(), _no());
        assertFalse(comp.isMet(0, _node(AND, 0, yyn)));
        assertTrue(comp.isMet(0, _node(AND, 0, _three(_yes(), _yes(), _yes()))));
        assertTrue(comp.isMet(0, _node(OR, 0, yyn)));
        assertFalse(comp.isMet(0, _node(OR, 0, _three(_no(), _no(), _no()))));
        assertTrue(comp.isMet(0, _node(THRESHOLD, 2, yyn)));
        assertFalse(comp.isMet(0, _node(THRESHOLD, 3, yyn)));

        (bool met, uint256 bits) = comp.explain(0, _node(THRESHOLD, 2, yyn));
        assertTrue(met);
        assertEq(bits, 3);
    }

    function test_nestedAndRevertingLeafCountsFalse() public view {
        // OR(reverting oracle, AND(yes, yes)) holds; AND(reverting, yes) does not.
        CompositeCondition.Child[] memory inner = new CompositeCondition.Child[](2);
        (inner[0], inner[1]) = (_yes(), _yes());
        CompositeCondition.Child[] memory outer = new CompositeCondition.Child[](2);
        (outer[0], outer[1]) = (_leaf(reverter, ""), _leaf(comp, _node(AND, 0, inner)));
        assertTrue(comp.isMet(0, _node(OR, 0, outer)));
        assertFalse(comp.isMet(0, _node(AND, 0, outer)));
    }

    function test_malformedTreesRevert() public {
        CompositeCondition.Child[] memory yyn = _three(_yes(), _yes(), _no());
        vm.expectRevert(CompositeCondition.BadNode.selector);
        comp.isMet(0, _node(THRESHOLD, 0, yyn));
        vm.expectRevert(CompositeCondition.BadNode.selector);
        comp.isMet(0, _node(THRESHOLD, 4, yyn));
        vm.expectRevert(CompositeCondition.BadNode.selector);
        comp.isMet(0, _node(AND, 1, yyn)); // k only for THRESHOLD
        vm.expectRevert(CompositeCondition.BadNode.selector);
        comp.isMet(0, _node(7, 0, yyn));
        vm.expectRevert(CompositeCondition.BadNode.selector);
        comp.isMet(0, _node(AND, 0, new CompositeCondition.Child[](0)));

        bytes memory n = _node(AND, 0, _three(_yes(), _yes(), _yes()));
        for (uint256 i; i < 4; ++i) {
            CompositeCondition.Child[] memory one = new CompositeCondition.Child[](1);
            one[0] = _leaf(comp, n);
            n = _node(AND, 0, one);
        }
        vm.expectRevert(CompositeCondition.TooDeep.selector);
        comp.isMet(0, n); // depth 5
    }

    function test_thresholdNoEarlyFalse() public view {
        // OR / k-of-n must keep scanning after misses while `need` is still reachable
        assertTrue(comp.isMet(0, _node(OR, 0, _three(_no(), _no(), _yes()))));
        CompositeCondition.Child[] memory cs = new CompositeCondition.Child[](5);
        (cs[0], cs[1], cs[2], cs[3], cs[4]) = (_yes(), _yes(), _no(), _no(), _yes());
        assertTrue(comp.isMet(0, _node(THRESHOLD, 3, cs)));
        cs = new CompositeCondition.Child[](4);
        (cs[0], cs[1], cs[2], cs[3]) = (_yes(), _no(), _no(), _yes());
        assertTrue(comp.isMet(0, _node(THRESHOLD, 2, cs)));
    }

    function test_nestedThreeLevelsEvaluates() public view {
        bytes memory n = _node(AND, 0, _three(_yes(), _yes(), _yes()));
        for (uint256 i; i < 2; ++i) {
            CompositeCondition.Child[] memory one = new CompositeCondition.Child[](1);
            one[0] = _leaf(comp, n);
            n = _node(AND, 0, one);
        }
        assertTrue(comp.isMet(0, n)); // depth 3
    }

    function test_validationIsEager() public {
        // a malformed nested node fails even when OR would short-circuit before reaching it
        CompositeCondition.Child[] memory cs = new CompositeCondition.Child[](2);
        (cs[0], cs[1]) = (_yes(), _leaf(comp, _node(THRESHOLD, 0, _three(_yes(), _yes(), _yes()))));
        vm.expectRevert(CompositeCondition.BadNode.selector);
        comp.isMet(0, _node(OR, 0, cs));
        // explain validates too
        TimeCondition rogue = new TimeCondition();
        vm.expectRevert(abi.encodeWithSelector(CompositeCondition.ConditionNotAllowed.selector, address(rogue)));
        comp.explain(0, _node(OR, 0, _three(_yes(), _yes(), _leaf(rogue, abi.encode(uint64(0))))));
    }

    function test_leavesMustBeAllowlisted() public {
        TimeCondition rogue = new TimeCondition();
        CompositeCondition.Child[] memory cs = _three(_yes(), _yes(), _leaf(rogue, abi.encode(uint64(0))));
        vm.expectRevert(abi.encodeWithSelector(CompositeCondition.ConditionNotAllowed.selector, address(rogue)));
        comp.isMet(0, _node(OR, 0, cs));

        vm.prank(owner);
        factory.setCondition(address(timeC), false); // delisting a leaf disables composites using it
        vm.expectRevert(abi.encodeWithSelector(CompositeCondition.ConditionNotAllowed.selector, address(timeC)));
        comp.isMet(0, _node(OR, 0, _three(_yes(), _yes(), _yes())));
    }

    // ---------- private price limit ----------

    function _price() internal view returns (int256) {
        return int256(json.readUint(".price"));
    }

    function _lparams(bytes32[] memory pi) internal view returns (bytes memory) {
        return abi.encode(address(feed), pi[0], uint8(uint256(pi[1])), pi[3], MAX_AGE);
    }

    function test_priceLimitProofHidesLimit() public view {
        (bytes memory p, bytes32[] memory pi) = _proof("priceLimit");
        assertTrue(priceHonk.verify(p, pi));
        assertEq(pi.length, 4);
        assertEq(uint256(pi[2]), uint256(_price())); // only the oracle price is public
        pi[2] = bytes32(uint256(pi[2]) + 6e8); // claim 191.00 also satisfies the hidden limit (it does not)
        try priceHonk.verify(p, pi) returns (bool ok) {
            assertFalse(ok);
        } catch {}
    }

    function test_priceLimitBindsSlightlyOldRound() public {
        (bytes memory p, bytes32[] memory pi) = _proof("priceLimit");
        reg.submit(T_PRICE, p, pi, 0, 0);
        uint80 r = feed.push(_price());
        vm.warp(block.timestamp + 60); // within MAX_AGE
        lcond.bind(pi, IPriceFeed(address(feed)), r, MAX_AGE);
        assertTrue(lcond.isMet(0, _lparams(pi)));
        uint80 r2 = feed.push(_price());
        vm.warp(block.timestamp + MAX_AGE + 1);
        vm.expectRevert(PriceLimitCondition.StaleRound.selector);
        lcond.bind(pi, IPriceFeed(address(feed)), r2, MAX_AGE);
    }

    function test_priceLimitAncientRoundIsStale() public {
        // age is `now - updatedAt`, not anything that is small for very old rounds
        (bytes memory p, bytes32[] memory pi) = _proof("priceLimit");
        reg.submit(T_PRICE, p, pi, 0, 0);
        vm.warp(1000);
        uint80 r = feed.push(_price());
        vm.warp(1_000_000_000); // 1e9 % 1000 == 0
        vm.expectRevert(PriceLimitCondition.StaleRound.selector);
        lcond.bind(pi, IPriceFeed(address(feed)), r, MAX_AGE);
    }

    function test_priceLimitAncientObservationExpires() public {
        (bytes memory p, bytes32[] memory pi) = _proof("priceLimit");
        reg.submit(T_PRICE, p, pi, 0, 0);
        vm.warp(1000);
        lcond.bind(pi, IPriceFeed(address(feed)), feed.push(_price()), MAX_AGE);
        assertTrue(lcond.isMet(0, _lparams(pi)));
        vm.warp(1_000_000_000);
        assertFalse(lcond.isMet(0, _lparams(pi)));
    }

    function test_priceLimitBindLifecycle() public {
        (bytes memory p, bytes32[] memory pi) = _proof("priceLimit");
        bytes memory params = _lparams(pi);
        uint80 wrong = feed.push(_price() + 1);
        uint80 right = feed.push(_price());

        vm.expectRevert(PriceLimitCondition.NotAValidPriceLimitProof.selector);
        lcond.bind(pi, IPriceFeed(address(feed)), right, MAX_AGE); // not in the registry yet

        uint256 g = gasleft();
        reg.submit(T_PRICE, p, pi, 0, 0);
        emit log_named_uint("price-limit submit gas", g - gasleft());

        vm.expectRevert(PriceLimitCondition.PriceMismatch.selector);
        lcond.bind(pi, IPriceFeed(address(feed)), wrong, MAX_AGE);

        assertFalse(lcond.isMet(0, params));
        lcond.bind(pi, IPriceFeed(address(feed)), right, MAX_AGE);
        assertTrue(lcond.isMet(0, params));
        vm.expectRevert(PriceLimitCondition.NotNewer.selector);
        lcond.bind(pi, IPriceFeed(address(feed)), right, MAX_AGE);

        // other side or another feed: not the committed statement
        assertFalse(lcond.isMet(0, abi.encode(address(feed), pi[0], uint8(1), pi[3], MAX_AGE)));
        assertFalse(lcond.isMet(0, abi.encode(address(0xfeed), pi[0], uint8(0), pi[3], MAX_AGE)));

        vm.warp(block.timestamp + MAX_AGE + 1); // the observation ages out
        assertFalse(lcond.isMet(0, params));
        vm.expectRevert(PriceLimitCondition.StaleRound.selector);
        lcond.bind(pi, IPriceFeed(address(feed)), right, MAX_AGE);

        uint80 fresh = feed.push(_price()); // a new round at the same price re-arms it
        lcond.bind(pi, IPriceFeed(address(feed)), fresh, MAX_AGE);
        assertTrue(lcond.isMet(0, params));
    }

    // ---------- brief §10.3 example, end to end ----------

    AgreementEngine engine;
    MockToken usdg;

    function _briefAgreement() internal returns (bytes32 sid, AgreementEngine.Agreement memory a) {
        engine = new AgreementEngine(factory);
        usdg = new MockToken("Test USDG", "USDG", 6);
        vm.startPrank(owner);
        factory.setModule(address(engine), true);
        factory.setAsset(address(usdg), true);
        vm.stopPrank();
        address payer = makeAddr("payer");
        usdg.mint(payer, 250e6);
        vm.prank(payer);
        usdg.approve(address(engine), type(uint256).max);

        (, bytes32[] memory fpi) = _proof("funding");
        (, bytes32[] memory api) = _proof("authorization");
        (, bytes32[] memory epi) = _proof("eligibility");
        (, bytes32[] memory lpi) = _proof("priceLimit");
        CompositeCondition.Child[] memory cs = new CompositeCondition.Child[](5);
        cs[0] = _leaf(fcond, abi.encode(fpi[1], fpi[2], fpi[3]));
        cs[1] = _leaf(pcond, abi.encode(T_ELIG, keccak256(abi.encodePacked(epi))));
        cs[2] = _leaf(pcond, abi.encode(T_AUTH, keccak256(abi.encodePacked(api))));
        cs[3] = _leaf(lcond, _lparams(lpi));
        cs[4] = _leaf(deadlineC, abi.encode(uint64(block.timestamp + 1 hours)));

        AgreementEngine.Condition[] memory conds = new AgreementEngine.Condition[](1);
        conds[0] = AgreementEngine.Condition(comp, _node(AND, 0, cs));
        a = AgreementEngine.Agreement({
            payer: payer,
            payee: makeAddr("payee"),
            asset: address(usdg),
            amount: 250e6,
            deadline: uint64(block.timestamp + 1 days),
            salt: 0,
            conditions: conds
        });
        vm.prank(payer);
        sid = engine.create(a);
    }

    function _submit(bytes32 t, string memory k) internal returns (bytes32[] memory pi) {
        bytes memory p;
        (p, pi) = _proof(k);
        reg.submit(t, p, pi, 0, 0);
    }

    /// AND(funding, eligibility, authorization, price <= hidden limit, now <= deadline) gates one agreement.
    function test_briefExampleSettlesOnlyWhenAllHold() public {
        (bytes32 sid, AgreementEngine.Agreement memory a) = _briefAgreement();

        (, bytes32[] memory fpi) = _proof("funding");
        book.set(fpi[0], true);
        fcond.bind(_submit(T_FUNDING, "funding"));
        _submit(T_ELIG, "eligibility");
        _submit(T_AUTH, "authorization");
        bytes32[] memory lpi = _submit(T_PRICE, "priceLimit");

        // price not observed yet: 4 of 5 hold
        (bool met, uint256 bits) = comp.explain(sid, a.conditions[0].params);
        assertFalse(met);
        assertEq(bits, 0x17);
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(sid, a);

        // oracle above the limit: the proof cannot be bound to that round
        uint80 high = feed.push(_price() + 10e8);
        vm.expectRevert(PriceLimitCondition.PriceMismatch.selector);
        lcond.bind(lpi, IPriceFeed(address(feed)), high, MAX_AGE);

        lcond.bind(lpi, IPriceFeed(address(feed)), feed.push(_price()), MAX_AGE);
        engine.finalize(sid, a);
        assertEq(usdg.balanceOf(a.payee), 250e6);
    }
}
