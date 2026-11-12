// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AutopilotTypes } from "./AutopilotTypes.sol";
import { AutopilotGateway } from "./AutopilotGateway.sol";

interface ICallbackProxyDeposit {
    function depositTo(address contract_) external payable;
}

/// @title Veridom escrow vault
/// @notice Holds a homeowner's construction money and pays it out stage by stage.
///         The vault does not decide anything by itself: payouts, refunds and the retention release
///         are ordered by the reactive autopilot on Reactive Network, through the vault's own gateway.
///         The vault only enforces money invariants: a stage is paid once and in order, a penalty never
///         exceeds its cap, and nothing moves while a plan is frozen.
/// @dev The callback fee balance lives in the gateway, never here, so callback fees can never be
///      paid out of escrowed money.
contract EscrowVault {
    using AutopilotTypes for AutopilotTypes.Rules;

    enum Status {
        None,
        Active,
        Cancelled,
        Closed,
        Settled
    }

    struct Plan {
        address homeowner;
        address contractor;
        uint96 retention;
        uint8 stageCount;
        uint8 nextStage;
        Status status;
        bool frozen;
        uint16 penaltyCapBps;
        uint64 warrantyEndsAt;
        uint256 remaining; // wei still held for this plan
    }

    struct Settlement {
        address proposedBy;
        uint256 toContractor;
    }

    error NotGateway();
    error BadRules(string reason);
    error WrongFunding(uint256 expected, uint256 sent);
    error UnknownPlan();
    error PlanNotActive();
    error PlanFrozen();
    error OutOfOrder(uint8 expected, uint8 got);
    error NotAParty();
    error NothingOwed();
    error TooManyActivePlans();

    event PlanCreated(
        uint256 indexed planId, address indexed homeowner, address indexed contractor, AutopilotTypes.Rules rules
    );
    /// @notice Human-readable labels. `aiChecks` describe what a site photo of each stage should show
    ///         (read by the AI inspector; empty when the plan does not use one).
    event PlanLabels(uint256 indexed planId, string name, string[] stageTitles, string[] aiChecks);
    /// @notice Acknowledges a money action. The autopilot listens for it and retries until it arrives.
    event Ack(uint256 indexed planId, uint8 indexed action, uint8 stage);
    event StagePaid(
        uint256 indexed planId, uint8 indexed stage, address contractor, uint256 paid, uint256 penaltyToHomeowner
    );
    event StageOverdue(uint256 indexed planId, uint8 indexed stage);
    event FrozenChanged(uint256 indexed planId, bool frozen);
    event WarrantyStarted(uint256 indexed planId, uint64 endsAt);
    event RetentionReleased(uint256 indexed planId, address contractor, uint256 amount);
    event PlanCancelled(uint256 indexed planId, uint8 atStage, uint256 refunded);
    event SettlementProposed(uint256 indexed planId, address indexed by, uint256 toContractor);
    event Settled(uint256 indexed planId, uint256 toContractor, uint256 toHomeowner);
    event GasBudgetDeposited(uint256 indexed planId, uint256 amount);
    event PaymentDeferred(address indexed to, uint256 amount);

    AutopilotGateway public immutable gateway;
    ICallbackProxyDeposit public immutable callbackProxy;

    /// @notice One autopilot watches at most this many open plans, so every clock tick fits Reactive's gas cap.
    ///         Deploy another vault + autopilot pair to serve more.
    uint256 public constant MAX_ACTIVE_PLANS = 10;

    uint256 public planCount;
    uint256 public activePlans;
    mapping(uint256 => Plan) public plans;
    mapping(uint256 => uint96[]) internal _amounts;
    mapping(uint256 => Settlement) public settlements;
    /// @notice Payments that could not be pushed (e.g. to a contract that rejects ETH); withdraw with `withdrawOwed`.
    mapping(address => uint256) public owed;

    /// @param callbackProxy_ Reactive callback proxy on this chain.
    /// @param autopilot_ The reactive contract on Reactive Network that is allowed to send callbacks.
    constructor(IPayable callbackProxy_, address autopilot_) {
        callbackProxy = ICallbackProxyDeposit(address(callbackProxy_));
        gateway = new AutopilotGateway(callbackProxy_, autopilot_, this);
    }

    modifier onlyGateway() {
        if (msg.sender != address(gateway)) revert NotGateway();
        _;
    }

    // ------------------------------------------------------------------
    // Homeowner: set it once
    // ------------------------------------------------------------------

    /// @notice Funds a plan and arms the autopilot.
    /// @dev `msg.value` = sum of stage amounts + retention + gas budget. The gas budget is deposited with the
    ///      callback proxy for the gateway, so the plan pays for its own callbacks.
    function createPlan(
        AutopilotTypes.Rules calldata rules,
        string calldata name,
        string[] calldata stageTitles,
        string[] calldata aiChecks,
        uint256 gasBudget
    ) external payable returns (uint256 planId) {
        uint256 total = _validate(rules, stageTitles.length);
        if (aiChecks.length != 0 && aiChecks.length != stageTitles.length) revert BadRules("one AI check per stage");
        if (msg.value != total + gasBudget) revert WrongFunding(total + gasBudget, msg.value);

        if (activePlans >= MAX_ACTIVE_PLANS) revert TooManyActivePlans();
        activePlans += 1;
        planId = ++planCount;
        Plan storage p = plans[planId];
        p.homeowner = msg.sender;
        p.contractor = rules.contractor;
        p.retention = rules.retention;
        p.stageCount = uint8(rules.amounts.length);
        p.status = Status.Active;
        p.penaltyCapBps = rules.penaltyCapBps;
        p.remaining = total;
        _amounts[planId] = rules.amounts;

        if (gasBudget > 0) {
            callbackProxy.depositTo{ value: gasBudget }(address(gateway));
            emit GasBudgetDeposited(planId, gasBudget);
        }

        emit PlanCreated(planId, msg.sender, rules.contractor, rules);
        emit PlanLabels(planId, name, stageTitles, aiChecks);
    }

    function _validate(AutopilotTypes.Rules calldata r, uint256 titles) internal view returns (uint256 total) {
        uint256 n = r.amounts.length;
        if (n == 0 || n > AutopilotTypes.MAX_STAGES) revert BadRules("1-12 stages");
        if (r.deadlines.length != n || titles != n) revert BadRules("one deadline and title per stage");
        if (r.contractor == address(0) || r.supervisor == address(0)) revert BadRules("contractor and supervisor");
        if (r.penaltyCapBps > 10_000) revert BadRules("penalty cap > 100%");
        if (r.penaltyBpsPerPeriod > 0 && r.penaltyPeriod == 0) revert BadRules("penalty period");
        if (r.aiInspector != address(0) && r.aiMinConfidenceBps > 10_000) revert BadRules("AI confidence");
        uint64 previous = uint64(block.timestamp);
        for (uint256 i = 0; i < n; ++i) {
            if (r.deadlines[i] <= previous) revert BadRules("deadlines must be in the future and increasing");
            previous = r.deadlines[i];
            total += r.amounts[i];
        }
        total += r.retention;
    }

    // ------------------------------------------------------------------
    // Autopilot actions (only through the gateway, i.e. only from the reactive contract)
    // ------------------------------------------------------------------

    /// @notice Pays stage `stage` to the contractor, minus a late penalty that goes back to the homeowner.
    function release(uint256 planId, uint8 stage, uint256 penalty) external onlyGateway {
        Plan storage p = _active(planId);
        if (stage < p.nextStage) {
            emit Ack(planId, AutopilotTypes.ACT_RELEASE, stage); // already paid: re-acknowledge, move nothing
            return;
        }
        if (p.frozen) revert PlanFrozen();
        if (stage != p.nextStage) revert OutOfOrder(p.nextStage, stage);

        uint256 amount = _amounts[planId][stage];
        uint256 cap = (amount * p.penaltyCapBps) / 10_000;
        if (penalty > cap) penalty = cap;

        p.nextStage = stage + 1;
        p.remaining -= amount;

        _send(p.contractor, amount - penalty);
        if (penalty > 0) _send(p.homeowner, penalty);

        emit StagePaid(planId, stage, p.contractor, amount - penalty, penalty);
        emit Ack(planId, AutopilotTypes.ACT_RELEASE, stage);
    }

    /// @notice A stage missed its deadline and the grace period: everything still held goes back to the homeowner.
    function cancel(uint256 planId, uint8 stage) external onlyGateway {
        Plan storage p = plans[planId];
        if (p.status == Status.Cancelled) {
            emit Ack(planId, AutopilotTypes.ACT_CANCEL, stage);
            return;
        }
        if (p.status != Status.Active) revert PlanNotActive();
        if (p.frozen) revert PlanFrozen();

        uint256 refund = p.remaining;
        p.remaining = 0;
        p.status = Status.Cancelled;
        activePlans -= 1;
        _send(p.homeowner, refund);

        emit PlanCancelled(planId, stage, refund);
        emit Ack(planId, AutopilotTypes.ACT_CANCEL, stage);
    }

    /// @notice The warranty period ended without open defects: the retention goes to the contractor.
    function releaseRetention(uint256 planId) external onlyGateway {
        Plan storage p = plans[planId];
        if (p.status == Status.Closed) {
            emit Ack(planId, AutopilotTypes.ACT_RETENTION, p.stageCount);
            return;
        }
        if (p.status != Status.Active) revert PlanNotActive();
        if (p.frozen) revert PlanFrozen();
        if (p.nextStage != p.stageCount) revert OutOfOrder(p.stageCount, p.nextStage);

        uint256 amount = p.remaining; // only the retention is left at this point
        p.remaining = 0;
        p.status = Status.Closed;
        activePlans -= 1;
        _send(p.contractor, amount);

        emit RetentionReleased(planId, p.contractor, amount);
        emit Ack(planId, AutopilotTypes.ACT_RETENTION, p.stageCount);
    }

    /// @notice Notice only: a stage passed its deadline without sign-off. Penalties start counting.
    function flagOverdue(uint256 planId, uint8 stage) external onlyGateway {
        _known(planId);
        emit StageOverdue(planId, stage);
    }

    /// @notice A dispute was opened or resolved in the site journal.
    function setFrozen(uint256 planId, bool frozen) external onlyGateway {
        Plan storage p = _known(planId);
        p.frozen = frozen;
        emit FrozenChanged(planId, frozen);
    }

    /// @notice Notice only: both parties signed the handover; the warranty clock runs until `endsAt`.
    function startWarranty(uint256 planId, uint64 endsAt) external onlyGateway {
        Plan storage p = _known(planId);
        p.warrantyEndsAt = endsAt;
        emit WarrantyStarted(planId, endsAt);
    }

    // ------------------------------------------------------------------
    // Escape hatch that does not depend on any automation:
    // homeowner and contractor can always agree on a split between themselves.
    // ------------------------------------------------------------------

    function proposeSettlement(uint256 planId, uint256 toContractor) external {
        Plan storage p = _active(planId);
        if (msg.sender != p.homeowner && msg.sender != p.contractor) revert NotAParty();
        if (toContractor > p.remaining) revert BadRules("more than held");
        settlements[planId] = Settlement(msg.sender, toContractor);
        emit SettlementProposed(planId, msg.sender, toContractor);
    }

    function acceptSettlement(uint256 planId, uint256 toContractor) external {
        Plan storage p = _active(planId);
        Settlement memory s = settlements[planId];
        if (msg.sender != p.homeowner && msg.sender != p.contractor) revert NotAParty();
        if (s.proposedBy == address(0) || s.proposedBy == msg.sender || s.toContractor != toContractor) {
            revert NotAParty();
        }
        uint256 toHomeowner = p.remaining - toContractor;
        p.remaining = 0;
        p.status = Status.Settled;
        activePlans -= 1;
        delete settlements[planId];
        _send(p.contractor, toContractor);
        _send(p.homeowner, toHomeowner);
        emit Settled(planId, toContractor, toHomeowner);
        emit Ack(planId, AutopilotTypes.ACT_SETTLED, p.nextStage);
    }

    function withdrawOwed() external {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        (bool ok,) = msg.sender.call{ value: amount }("");
        require(ok, "withdraw failed");
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function stageAmounts(uint256 planId) external view returns (uint96[] memory) {
        return _amounts[planId];
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _known(uint256 planId) internal view returns (Plan storage p) {
        p = plans[planId];
        if (p.status == Status.None) revert UnknownPlan();
    }

    function _active(uint256 planId) internal view returns (Plan storage p) {
        p = _known(planId);
        if (p.status != Status.Active) revert PlanNotActive();
    }

    /// @dev Pushes ETH with a gas stipend; if the recipient rejects it, the amount is kept for `withdrawOwed`.
    function _send(address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = to.call{ value: amount, gas: 50_000 }("");
        if (!ok) {
            owed[to] += amount;
            emit PaymentDeferred(to, amount);
        }
    }
}
