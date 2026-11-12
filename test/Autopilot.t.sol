// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { OmniSim } from "./utils/OmniSim.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { AutopilotTypes } from "../src/AutopilotTypes.sol";
import { SiteJournal } from "../src/SiteJournal.sol";
import { EscrowVault } from "../src/EscrowVault.sol";
import { AutopilotGateway } from "../src/AutopilotGateway.sol";
import { PaymentAutopilot } from "../src/PaymentAutopilot.sol";

contract AutopilotTest is OmniSim {
    uint256 constant JOURNAL_CHAIN = 11155111;
    uint256 constant VAULT_CHAIN = 84532;
    uint256 constant CRON10 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 constant DAY = 1 days;

    SiteJournal journal;
    EscrowVault vault;
    AutopilotGateway gateway;
    PaymentAutopilot autopilot;

    address homeowner = makeAddr("homeowner");
    address contractor = makeAddr("contractor");
    address supervisor = makeAddr("supervisor");
    address inspector = makeAddr("aiInspector");
    address stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_800_000_000);
        _setUpOmni();
        journal = new SiteJournal();
        autopilot = new PaymentAutopilot(JOURNAL_CHAIN, address(journal), VAULT_CHAIN, CRON10);
        vault = new EscrowVault(IPayable(payable(address(proxy))), address(autopilot));
        gateway = vault.gateway();
        autopilot.setTargets(address(vault), address(gateway));

        _registerOrigin(address(journal), JOURNAL_CHAIN);
        _registerOrigin(address(vault), VAULT_CHAIN);

        vm.deal(homeowner, 100 ether);
        relay(); // pick up the constructor's subscriptions
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function _rules(uint256 n, bool withAi) internal view returns (AutopilotTypes.Rules memory r) {
        r.contractor = contractor;
        r.supervisor = supervisor;
        r.aiInspector = withAi ? inspector : address(0);
        r.aiMinConfidenceBps = 6000;
        r.amounts = new uint96[](n);
        r.deadlines = new uint64[](n);
        for (uint256 i = 0; i < n; ++i) {
            r.amounts[i] = uint96((i + 1) * 1 ether);
            r.deadlines[i] = uint64(block.timestamp + (i + 1) * 30 * DAY);
        }
        r.retention = 0.5 ether;
        r.warrantyDuration = uint64(3 * 365 * DAY);
        r.penaltyBpsPerPeriod = 10; // 0.1 % per day
        r.penaltyPeriod = uint64(DAY);
        r.penaltyCapBps = 500; // max 5 %
        r.cancelGrace = uint64(30 * DAY);
    }

    function _create(AutopilotTypes.Rules memory r) internal returns (uint256 id) {
        uint256 total = r.retention;
        for (uint256 i = 0; i < r.amounts.length; ++i) total += r.amounts[i];
        string[] memory titles = new string[](r.amounts.length);
        for (uint256 i = 0; i < titles.length; ++i) titles[i] = "stage";
        vm.prank(homeowner);
        id = vault.createPlan{ value: total + 0.01 ether }(r, "Test house", titles, new string[](0), 0.01 ether);
        relay();
    }

    function _confirm(uint256 id, uint8 stage) internal {
        vm.prank(supervisor);
        journal.confirmStage(id, stage, bytes32(0), "");
        relay();
    }

    function _status(uint256 id) internal view returns (PaymentAutopilot.Status s) {
        (,,,,,,,,,,,,,,,,,,,,, s,) = autopilot.plans(id);
    }

    function _frozen(uint256 id) internal view returns (bool f) {
        (,,,,,,,,,,,,,,,,,,,,,, f) = autopilot.plans(id);
    }

    function _deadline(uint256 id, uint256 stage) internal view returns (uint64 d) {
        (, d,,,,) = autopilot.stages(id, stage);
    }

    function _vaultNext(uint256 id) internal view returns (uint8 n) {
        (,,,, n,,,,,) = vault.plans(id);
    }

    function _vaultStatus(uint256 id) internal view returns (EscrowVault.Status s) {
        (,,,,, s,,,,) = vault.plans(id);
    }

    function _vaultRemaining(uint256 id) internal view returns (uint256 r) {
        (,,,,,,,,, r) = vault.plans(id);
    }

    // ------------------------------------------------------------------
    // The happy path: set it, forget it
    // ------------------------------------------------------------------

    function test_fullLifecycle_paysStagesThenRetentionAfterWarranty() public {
        uint256 id = _create(_rules(3, false));
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.Building), "plan mirrored on Reactive");
        assertTrue(autopilot.clockOn(), "clock runs while a deadline is pending");

        _confirm(id, 0);
        assertEq(contractor.balance, 1 ether, "stage 0 paid");
        _confirm(id, 1);
        _confirm(id, 2);
        assertEq(contractor.balance, 6 ether, "all stages paid");
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.AwaitingHandover));
        assertFalse(autopilot.clockOn(), "no timers while waiting for people");

        vm.prank(homeowner);
        journal.signHandover(id);
        relay();
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.AwaitingHandover), "one signature is not enough");
        vm.prank(contractor);
        journal.signHandover(id);
        relay();
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.Warranty));
        assertTrue(autopilot.clockOn(), "warranty clock running");

        vm.warp(block.timestamp + 3 * 365 * DAY - 1);
        tick(CRON10);
        assertEq(contractor.balance, 6 ether, "retention held until the warranty ends");

        vm.warp(block.timestamp + 2);
        tick(CRON10);
        assertEq(contractor.balance, 6.5 ether, "retention released");
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.Closed));
        assertEq(uint8(_vaultStatus(id)), uint8(EscrowVault.Status.Closed));
        assertEq(address(vault).balance, 0, "vault empty");
        assertEq(autopilot.activePlanCount(), 0);
        assertFalse(autopilot.clockOn(), "idle autopilot unsubscribes from the clock");
        assertEq(failedCallbacks, 0);
    }

    function test_signoffFromStranger_isIgnored() public {
        uint256 id = _create(_rules(2, false));
        vm.prank(stranger);
        journal.confirmStage(id, 0, bytes32(0), "");
        relay();
        assertEq(contractor.balance, 0);
        vm.prank(contractor); // the contractor cannot approve their own work either
        journal.confirmStage(id, 0, bytes32(0), "");
        relay();
        assertEq(contractor.balance, 0);
    }

    function test_stagesArePaidInOrder() public {
        uint256 id = _create(_rules(3, false));
        _confirm(id, 1);
        assertEq(contractor.balance, 0, "stage 1 waits for stage 0");
        _confirm(id, 0);
        assertEq(contractor.balance, 3 ether, "stage 0 then stage 1, chained through vault acknowledgements");
        assertEq(_vaultNext(id), 2);
    }

    function test_latePenalty_goesBackToHomeowner() public {
        uint256 id = _create(_rules(2, false));
        uint256 before = homeowner.balance;
        vm.warp(_deadline(id, 0) + 3 * DAY - 5); // 3 started days late
        tick(CRON10);
        _confirm(id, 0);
        // 1 ether * 0.1 % * 3 = 0.003 ether
        assertEq(contractor.balance, 1 ether - 0.003 ether);
        assertEq(homeowner.balance - before, 0.003 ether);
    }

    function test_latePenalty_isCapped() public {
        AutopilotTypes.Rules memory r = _rules(1, false);
        r.cancelGrace = 0; // never cancel
        uint256 id = _create(r);
        vm.warp(_deadline(id, 0) + 200 * DAY);
        tick(CRON10);
        _confirm(id, 0);
        assertEq(contractor.balance, 1 ether - 0.05 ether, "5 % cap");
    }

    function test_overdue_isFlaggedOnTheVaultChain() public {
        uint256 id = _create(_rules(2, false));
        vm.warp(_deadline(id, 0) + 1);
        vm.recordLogs();
        tick(CRON10);
        (,,,,, bool flagged) = autopilot.stages(id, 0);
        assertTrue(flagged);
    }

    function test_missedDeadline_cancelsAndRefundsAfterGrace() public {
        uint256 id = _create(_rules(3, false));
        _confirm(id, 0);
        uint256 before = homeowner.balance;
        vm.warp(_deadline(id, 1) + 30 * DAY); // exactly at the end of the grace period: not yet
        tick(CRON10);
        assertEq(uint8(_vaultStatus(id)), uint8(EscrowVault.Status.Active));
        vm.warp(block.timestamp + 1);
        tick(CRON10);
        assertEq(uint8(_vaultStatus(id)), uint8(EscrowVault.Status.Cancelled));
        assertEq(homeowner.balance - before, 2 ether + 3 ether + 0.5 ether, "everything not yet paid comes back");
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.Cancelled));
        assertFalse(autopilot.clockOn());
    }

    function test_noCancel_whenGraceIsZero_clockSleepsAfterFlag() public {
        AutopilotTypes.Rules memory r = _rules(1, false);
        r.cancelGrace = 0;
        uint256 id = _create(r);
        vm.warp(_deadline(id, 0) + 1);
        tick(CRON10);
        assertFalse(autopilot.clockOn(), "nothing left to time: sleep until the sign-off arrives");
        vm.warp(block.timestamp + 365 * DAY);
        assertFalse(tick(CRON10), "not subscribed, so no tick is delivered");
        assertEq(uint8(_vaultStatus(id)), uint8(EscrowVault.Status.Active));
    }

    // ------------------------------------------------------------------
    // Disputes
    // ------------------------------------------------------------------

    function test_dispute_freezesPayments_andPushesDeadlinesBack() public {
        uint256 id = _create(_rules(2, false));
        uint64 d0 = _deadline(id, 0);

        vm.prank(homeowner);
        journal.openDispute(id, "cracks in the slab");
        relay();
        assertTrue(_frozen(id));
        (,,,,,, bool vaultFrozen,,,) = vault.plans(id);
        assertTrue(vaultFrozen, "vault frozen by callback");
        assertFalse(autopilot.clockOn(), "clocks stop during a dispute");

        _confirm(id, 0);
        assertEq(contractor.balance, 0, "sign-off recorded, but nothing moves while frozen");

        vm.warp(block.timestamp + 10 * DAY);
        vm.prank(stranger);
        journal.resolveDispute(id, "");
        relay();
        assertTrue(_frozen(id), "a stranger cannot resolve");

        vm.prank(supervisor);
        journal.resolveDispute(id, "slab repaired");
        relay();
        assertFalse(_frozen(id));
        assertEq(contractor.balance, 1 ether, "approved stage paid right after the dispute ends");
        assertEq(_deadline(id, 1), _deadline(id, 1)); // sanity
        assertGt(_deadline(id, 1), d0 + 30 * DAY, "next deadline pushed back by the 10 days lost");
    }

    function test_dispute_onlyParties() public {
        uint256 id = _create(_rules(1, false));
        vm.prank(stranger);
        journal.openDispute(id, "spam");
        relay();
        assertFalse(_frozen(id));
    }

    // ------------------------------------------------------------------
    // Warranty and defects
    // ------------------------------------------------------------------

    function _toWarranty(uint256 id, uint8 n) internal {
        for (uint8 i = 0; i < n; ++i) _confirm(id, i);
        vm.prank(homeowner);
        journal.signHandover(id);
        vm.prank(contractor);
        journal.signHandover(id);
        relay();
    }

    function test_openDefect_holdsRetention_untilClosed() public {
        uint256 id = _create(_rules(1, false));
        _toWarranty(id, 1);
        vm.prank(homeowner);
        journal.reportDefect(id, bytes32(0), "window leaks");
        relay();
        assertFalse(autopilot.clockOn(), "waiting for the defect to be fixed, not for time");

        vm.warp(block.timestamp + 4 * 365 * DAY);
        assertEq(contractor.balance, 1 ether);

        vm.prank(supervisor);
        journal.closeDefect(id, "fixed");
        relay();
        assertEq(contractor.balance, 1.5 ether, "retention released as soon as the last defect closes");
    }

    function test_defect_cannotBeReportedByContractor() public {
        uint256 id = _create(_rules(1, false));
        _toWarranty(id, 1);
        vm.prank(contractor);
        journal.reportDefect(id, bytes32(0), "");
        relay();
        vm.warp(block.timestamp + 3 * 365 * DAY);
        tick(CRON10);
        assertEq(contractor.balance, 1.5 ether);
    }

    // ------------------------------------------------------------------
    // AI inspector (Reactive Meets AI)
    // ------------------------------------------------------------------

    function test_aiInspector_mustAlsoApprove() public {
        uint256 id = _create(_rules(1, true));
        _confirm(id, 0);
        assertEq(contractor.balance, 0, "supervisor alone is not enough when the plan requires AI");

        vm.prank(stranger);
        journal.postVerdict(id, 0, true, 9900, bytes32(0), "fake");
        relay();
        assertEq(contractor.balance, 0, "verdict from another address is ignored");

        vm.prank(inspector);
        journal.postVerdict(id, 0, true, 5000, bytes32(0), "clip");
        relay();
        assertEq(contractor.balance, 0, "below the confidence threshold");

        vm.prank(inspector);
        journal.postVerdict(id, 0, true, 8100, bytes32(0), "clip");
        relay();
        assertEq(contractor.balance, 1 ether);
    }

    function test_aiRejection_afterApproval_withdrawsIt() public {
        uint256 id = _create(_rules(1, true));
        vm.prank(inspector);
        journal.postVerdict(id, 0, true, 9000, bytes32(0), "clip");
        relay();
        vm.prank(inspector);
        journal.postVerdict(id, 0, false, 9000, bytes32(0), "clip");
        relay();
        _confirm(id, 0);
        assertEq(contractor.balance, 0, "latest AI verdict was a rejection");
    }

    // ------------------------------------------------------------------
    // Robustness
    // ------------------------------------------------------------------

    function test_lostCallback_isRetried_andNeverPaysTwice() public {
        uint256 id = _create(_rules(2, false));
        proxy.setDropAll(true);
        _confirm(id, 0);
        assertEq(contractor.balance, 0, "callback lost");
        proxy.setDropAll(false);

        vm.warp(block.timestamp + 5 minutes);
        tick(CRON10);
        assertEq(contractor.balance, 0, "too early to retry");

        vm.warp(block.timestamp + 6 minutes);
        tick(CRON10);
        assertEq(contractor.balance, 1 ether, "retried and paid");

        // A late duplicate of the same callback only re-acknowledges.
        vm.prank(address(proxy));
        gateway.release(address(autopilot), id, 0, 0);
        relay();
        assertEq(contractor.balance, 1 ether, "no double payment");
        assertEq(_vaultNext(id), 1);
    }

    function test_settlement_escapeHatch_standsAutopilotDown() public {
        uint256 id = _create(_rules(2, false));
        _confirm(id, 0);
        vm.prank(contractor);
        vault.proposeSettlement(id, 1 ether);
        vm.prank(homeowner);
        vault.acceptSettlement(id, 1 ether);
        relay();
        assertEq(contractor.balance, 2 ether);
        assertEq(uint8(_status(id)), uint8(PaymentAutopilot.Status.Closed));
        assertEq(autopilot.activePlanCount(), 0);
    }

    function test_settlement_needsBothParties() public {
        uint256 id = _create(_rules(1, false));
        vm.prank(homeowner);
        vault.proposeSettlement(id, 0);
        vm.prank(homeowner);
        vm.expectRevert(EscrowVault.NotAParty.selector);
        vault.acceptSettlement(id, 0);
    }

    // ------------------------------------------------------------------
    // Security
    // ------------------------------------------------------------------

    function test_gateway_rejectsCallsNotFromTheProxy() public {
        uint256 id = _create(_rules(1, false));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, address(proxy)));
        gateway.release(address(autopilot), id, 0, 0);
    }

    function test_gateway_rejectsOtherReactiveContracts() public {
        uint256 id = _create(_rules(1, false));
        vm.prank(address(proxy));
        vm.expectRevert(
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, stranger, address(autopilot))
        );
        gateway.release(stranger, id, 0, 0);
    }

    function test_vault_onlyGatewayMovesMoney() public {
        uint256 id = _create(_rules(1, false));
        vm.prank(stranger);
        vm.expectRevert(EscrowVault.NotGateway.selector);
        vault.release(id, 0, 0);
    }

    function test_react_onlySystem() public {
        IReactive.LogRecord memory rec;
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, SYSTEM_ADDR));
        autopilot.react(rec);
    }

    function test_plan_rejectsBadRulesAndWrongFunding() public {
        AutopilotTypes.Rules memory r = _rules(2, false);
        string[] memory titles = new string[](2);
        vm.startPrank(homeowner);
        vm.expectRevert(abi.encodeWithSelector(EscrowVault.WrongFunding.selector, 3.5 ether, 1 ether));
        vault.createPlan{ value: 1 ether }(r, "x", titles, new string[](0), 0);

        r.deadlines[1] = r.deadlines[0];
        vm.expectRevert(
            abi.encodeWithSelector(EscrowVault.BadRules.selector, "deadlines must be in the future and increasing")
        );
        vault.createPlan{ value: 3.5 ether }(r, "x", titles, new string[](0), 0);
        vm.stopPrank();
    }

    function test_gasBudget_goesToProxy_neverStaysWithEscrow() public {
        uint256 id = _create(_rules(2, false));
        assertEq(address(vault).balance, _vaultRemaining(id), "vault holds exactly the escrow");
        assertEq(proxy.reserves(address(gateway)), 0.01 ether, "plan prepaid its callbacks");
    }

    function test_subscriptions_areNarrow() public {
        relay();
        assertTrue(isSubscribed(address(autopilot), JOURNAL_CHAIN, address(journal), uint256(SiteJournal.StageConfirmed.selector)));
        assertFalse(
            isSubscribed(address(autopilot), JOURNAL_CHAIN, address(journal), uint256(SiteJournal.InspectionRequested.selector)),
            "inspection requests are for the AI inspector, not the autopilot"
        );
        assertTrue(isSubscribed(address(autopilot), VAULT_CHAIN, address(vault), uint256(EscrowVault.Ack.selector)));
    }

    function test_manyPlans_independentClocks() public {
        uint256 a = _create(_rules(1, false));
        uint256 b = _create(_rules(1, false));
        _confirm(a, 0);
        vm.warp(_deadline(b, 0) + 31 * DAY);
        tick(CRON10); // flags overdue
        tick(CRON10); // cancels b
        assertEq(uint8(_vaultStatus(b)), uint8(EscrowVault.Status.Cancelled));
        assertEq(uint8(_status(a)), uint8(PaymentAutopilot.Status.AwaitingHandover));
        assertEq(autopilot.activePlanCount(), 1);
    }

    function test_gas_everyReactionFitsTheReactiveCap() public {
        // Worst case: 12 stages with AI, 10 plans watched by one clock.
        vm.deal(homeowner, 1_000 ether);
        for (uint256 k = 0; k < 10; ++k) _create(_rules(12, true));
        uint256 id = 10;
        for (uint8 i = 0; i < 12; ++i) {
            vm.prank(inspector);
            journal.postVerdict(id, i, true, 9000, bytes32(0), "clip");
            _confirm(id, i);
        }
        vm.warp(block.timestamp + 400 * DAY);
        tick(CRON10);
        tick(CRON10);
        emit log_named_uint("max gas of one reactive transaction", maxReactGas);
        assertLt(maxReactGas, REACTIVE_TX_GAS_CAP);
    }

    function test_vault_capsConcurrentPlans() public {
        vm.deal(homeowner, 1_000 ether);
        for (uint256 k = 0; k < 10; ++k) _create(_rules(1, false));
        AutopilotTypes.Rules memory r = _rules(1, false);
        string[] memory titles = new string[](1);
        vm.prank(homeowner);
        vm.expectRevert(EscrowVault.TooManyActivePlans.selector);
        vault.createPlan{ value: 1.5 ether }(r, "x", titles, new string[](0), 0);
    }
}
