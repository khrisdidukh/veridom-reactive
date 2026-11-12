// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";
import { AutopilotTypes, IAutopilotGateway } from "./AutopilotTypes.sol";
import { SiteJournal } from "./SiteJournal.sol";
import { EscrowVault } from "./EscrowVault.sol";

/// @title Veridom Autopilot (reactive contract, runs on Reactive Network)
/// @notice The brain of a homeowner's construction payments. It mirrors each plan's rules from the vault,
///         listens to the site journal, keeps the clock, and orders the vault to pay, refund, freeze or
///         release the retention. Nobody has to press a button and no server is involved.
///
///         What it reacts to:
///         - vault `PlanCreated`: mirror the rules and arm the plan
///         - journal `StageConfirmed` / `AiVerdict`: collect the required sign-offs, then pay the stage
///           (minus a late penalty computed from the deadline)
///         - journal `DisputeOpened` / `DisputeResolved`: freeze everything, then unfreeze and push all
///           deadlines back by the time lost
///         - journal `HandoverSigned` (both parties): start the warranty clock
///         - journal `DefectReported` / `DefectClosed`: hold the retention while a defect is open
///         - vault `Ack`: confirm that a money action landed, advance to the next stage
///         - Reactive Network `Cron` ticks: flag overdue stages, cancel and refund after the grace period,
///           release the retention when the warranty ends, retry unacknowledged actions
///
///         The clock is subscribed only while some plan has a timer running, so an idle autopilot costs nothing.
contract PaymentAutopilot is AbstractReactive {
    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    enum Status {
        None,
        Building, // stages are being built and paid
        AwaitingHandover, // all stages paid, waiting for both handover signatures
        Warranty, // warranty clock running, retention held
        Cancelled,
        Closed
    }

    enum StageState {
        Waiting,
        Approved,
        Requested,
        Paid
    }

    struct Stage {
        uint96 amount;
        uint64 deadline;
        uint64 approvedAt;
        uint8 approvals; // bit 0: supervisor, bit 1: AI inspector
        StageState state;
        bool overdueFlagged;
    }

    struct Plan {
        address homeowner;
        address contractor;
        address supervisor;
        address aiInspector;
        address disputeBy;
        uint96 retention;
        uint16 aiMinConfidenceBps;
        uint16 penaltyBpsPerPeriod;
        uint16 penaltyCapBps;
        uint16 openDefects;
        uint64 penaltyPeriod;
        uint64 cancelGrace;
        uint64 warrantyDuration;
        uint64 warrantyEnds;
        uint64 frozenAt;
        uint64 pendingSince;
        uint8 stageCount;
        uint8 current;
        uint8 handover; // bit 0: homeowner signed, bit 1: contractor signed
        uint8 pendingAction; // AutopilotTypes.ACT_*
        uint8 pendingStage;
        Status status;
        bool frozen;
    }

    // What the autopilot decided, and why. Every decision carries the origin chain and transaction
    // that caused it, so the full loop origin -> reactive -> callback can be traced from the explorer.
    uint8 public constant D_PLAN_ARMED = 1;
    uint8 public constant D_SIGNOFF = 2;
    uint8 public constant D_STAGE_APPROVED = 3;
    uint8 public constant D_PAY_REQUESTED = 4;
    uint8 public constant D_PAID = 5;
    uint8 public constant D_OVERDUE = 6;
    uint8 public constant D_CANCEL_REQUESTED = 7;
    uint8 public constant D_CANCELLED = 8;
    uint8 public constant D_FROZEN = 9;
    uint8 public constant D_UNFROZEN = 10;
    uint8 public constant D_HANDOVER_SIGNED = 11;
    uint8 public constant D_WARRANTY_STARTED = 12;
    uint8 public constant D_DEFECT_OPENED = 13;
    uint8 public constant D_DEFECT_CLOSED = 14;
    uint8 public constant D_RETENTION_REQUESTED = 15;
    uint8 public constant D_CLOSED = 16;
    uint8 public constant D_IGNORED = 17;
    uint8 public constant D_AI_REJECTED = 18;
    uint8 public constant D_RETRY = 19;
    uint8 public constant D_SETTLED = 20;
    uint8 public constant D_BUILD_COMPLETE = 21;

    event Decision(
        uint256 indexed planId,
        uint8 indexed what,
        uint8 stage,
        uint256 amount,
        uint256 originChainId,
        uint256 originTx,
        string why
    );
    event Clock(bool on, uint256 cronTopic);
    event TargetsSet(address vault, address gateway);

    error OnlyOwner();
    error AlreadySet();

    // ------------------------------------------------------------------
    // Configuration
    // ------------------------------------------------------------------

    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint64 public constant CALLBACK_GAS = 1_000_000;
    /// @notice An unacknowledged money action is sent again after this long.
    uint64 public constant RETRY_AFTER = 10 minutes;
    uint8 internal constant SIGNOFF_SUPERVISOR = 1;
    uint8 internal constant SIGNOFF_AI = 2;

    uint256 internal immutable T_STAGE_CONFIRMED = uint256(SiteJournal.StageConfirmed.selector);
    uint256 internal immutable T_AI_VERDICT = uint256(SiteJournal.AiVerdict.selector);
    uint256 internal immutable T_DISPUTE_OPENED = uint256(SiteJournal.DisputeOpened.selector);
    uint256 internal immutable T_DISPUTE_RESOLVED = uint256(SiteJournal.DisputeResolved.selector);
    uint256 internal immutable T_HANDOVER_SIGNED = uint256(SiteJournal.HandoverSigned.selector);
    uint256 internal immutable T_DEFECT_REPORTED = uint256(SiteJournal.DefectReported.selector);
    uint256 internal immutable T_DEFECT_CLOSED = uint256(SiteJournal.DefectClosed.selector);
    uint256 internal immutable T_PLAN_CREATED = uint256(EscrowVault.PlanCreated.selector);
    uint256 internal immutable T_ACK = uint256(EscrowVault.Ack.selector);

    address public immutable owner;
    uint256 public immutable journalChainId;
    address public immutable journal;
    uint256 public immutable vaultChainId;
    address public vault;
    address public gateway;
    uint256 public cronTopic;
    bool public clockOn;

    mapping(uint256 => Plan) public plans;
    mapping(uint256 => mapping(uint256 => Stage)) public stages;
    uint256[] public activePlans;
    mapping(uint256 => uint256) internal _activeIndex; // planId => index + 1

    // Origin of the reactive transaction being processed (for the Decision trail).
    uint256 private _originChain;
    uint256 private _originTx;

    /// @param journalChainId_ Chain of the site journal (origin).
    /// @param journal_ Site journal address.
    /// @param vaultChainId_ Chain of the escrow vault (origin of plans and acks, destination of callbacks).
    /// @param cronTopic_ Which Reactive Network cron to use as the clock (e.g. Cron10 for demos, Cron1000 in production).
    constructor(uint256 journalChainId_, address journal_, uint256 vaultChainId_, uint256 cronTopic_) payable {
        owner = msg.sender;
        journalChainId = journalChainId_;
        journal = journal_;
        vaultChainId = vaultChainId_;
        cronTopic = cronTopic_;

        uint256[7] memory topics = [
            T_STAGE_CONFIRMED,
            T_AI_VERDICT,
            T_DISPUTE_OPENED,
            T_DISPUTE_RESOLVED,
            T_HANDOVER_SIGNED,
            T_DEFECT_REPORTED,
            T_DEFECT_CLOSED
        ];
        for (uint256 i = 0; i < topics.length; ++i) {
            SYSTEM.subscribe(journalChainId_, journal_, topics[i], REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    /// @notice Connects the vault (deployed after this contract, because it needs this address) and its gateway.
    function setTargets(address vault_, address gateway_) external onlyOwner {
        if (vault != address(0)) revert AlreadySet();
        vault = vault_;
        gateway = gateway_;
        SYSTEM.subscribe(vaultChainId, vault_, T_PLAN_CREATED, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(vaultChainId, vault_, T_ACK, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit TargetsSet(vault_, gateway_);
    }

    /// @notice Switches the clock to another cron interval.
    function setCron(uint256 cronTopic_) external onlyOwner {
        if (clockOn) _clock(false);
        cronTopic = cronTopic_;
        _syncClock();
    }

    /// @notice Anyone may settle this contract's debt from its balance and revive it.
    function coverDebt() external {
        _coverDebt();
    }

    function withdraw(uint256 amount) external onlyOwner {
        _pay(payable(owner), amount);
    }

    // ------------------------------------------------------------------
    // Entry point
    // ------------------------------------------------------------------

    /// @inheritdoc IReactive
    function react(LogRecord calldata log) external onlySystem {
        _originChain = log.chainId;
        _originTx = log.txHash;

        if (log.chainId == block.chainid && log.contractAddress == CRON_SOURCE) {
            if (log.topic0 == cronTopic) _tick();
        } else if (log.chainId == vaultChainId && log.contractAddress == vault) {
            if (log.topic0 == T_PLAN_CREATED) _onPlanCreated(log);
            else if (log.topic0 == T_ACK) _onAck(log);
        } else if (log.chainId == journalChainId && log.contractAddress == journal) {
            _onJournal(log);
        }
        // Anything else falls through: reverting would still be billed.

        _syncClock();
    }

    // ------------------------------------------------------------------
    // Vault events
    // ------------------------------------------------------------------

    function _onPlanCreated(LogRecord calldata log) internal {
        uint256 id = log.topic1;
        Plan storage p = plans[id];
        if (p.status != Status.None) return; // already mirrored

        AutopilotTypes.Rules memory r = abi.decode(log.data, (AutopilotTypes.Rules));
        p.homeowner = address(uint160(log.topic2));
        p.contractor = r.contractor;
        p.supervisor = r.supervisor;
        p.aiInspector = r.aiInspector;
        p.aiMinConfidenceBps = r.aiMinConfidenceBps;
        p.retention = r.retention;
        p.warrantyDuration = r.warrantyDuration;
        p.penaltyBpsPerPeriod = r.penaltyBpsPerPeriod;
        p.penaltyPeriod = r.penaltyPeriod;
        p.penaltyCapBps = r.penaltyCapBps;
        p.cancelGrace = r.cancelGrace;
        p.stageCount = uint8(r.amounts.length);
        p.status = Status.Building;

        uint256 total = r.retention;
        for (uint256 i = 0; i < r.amounts.length; ++i) {
            stages[id][i] = Stage({
                amount: r.amounts[i],
                deadline: r.deadlines[i],
                approvedAt: 0,
                approvals: 0,
                state: StageState.Waiting,
                overdueFlagged: false
            });
            total += r.amounts[i];
        }

        _activeIndex[id] = activePlans.length + 1;
        activePlans.push(id);
        _decide(id, D_PLAN_ARMED, 0, total, "rules mirrored, autopilot armed");
    }

    function _onAck(LogRecord calldata log) internal {
        uint256 id = log.topic1;
        uint8 action = uint8(log.topic2);
        uint8 stage = abi.decode(log.data, (uint8));
        Plan storage p = plans[id];
        if (p.status == Status.None || p.status == Status.Cancelled || p.status == Status.Closed) return;

        if (p.pendingAction == action && p.pendingStage == stage) {
            p.pendingAction = AutopilotTypes.ACT_NONE;
        }

        if (action == AutopilotTypes.ACT_RELEASE) {
            Stage storage s = stages[id][stage];
            if (s.state == StageState.Paid) return; // duplicate acknowledgement
            s.state = StageState.Paid;
            _decide(id, D_PAID, stage, s.amount, "vault confirmed the payout");
            p.current = stage + 1;
            if (p.current == p.stageCount) {
                p.status = Status.AwaitingHandover;
                _decide(id, D_BUILD_COMPLETE, stage, p.retention, "all stages paid; waiting for handover signatures");
                _maybeStartWarranty(id);
            } else {
                _advance(id);
            }
        } else if (action == AutopilotTypes.ACT_CANCEL) {
            p.status = Status.Cancelled;
            _retire(id);
            _decide(id, D_CANCELLED, stage, 0, "vault refunded the homeowner");
        } else if (action == AutopilotTypes.ACT_RETENTION) {
            p.status = Status.Closed;
            _retire(id);
            _decide(id, D_CLOSED, stage, p.retention, "retention paid; plan closed");
        } else if (action == AutopilotTypes.ACT_SETTLED) {
            p.status = Status.Closed;
            p.pendingAction = AutopilotTypes.ACT_NONE;
            _retire(id);
            _decide(id, D_SETTLED, stage, 0, "parties settled directly; autopilot stands down");
        }
    }

    // ------------------------------------------------------------------
    // Journal events
    // ------------------------------------------------------------------

    function _onJournal(LogRecord calldata log) internal {
        uint256 id = log.topic1;
        Plan storage p = plans[id];
        if (p.status == Status.None || p.status == Status.Cancelled || p.status == Status.Closed) return;

        uint256 t = log.topic0;
        if (t == T_STAGE_CONFIRMED) {
            _onStageConfirmed(id, uint8(log.topic2), address(uint160(log.topic3)));
        } else if (t == T_AI_VERDICT) {
            (bool approved, uint16 confidence,,) = abi.decode(log.data, (bool, uint16, bytes32, string));
            _onAiVerdict(id, uint8(log.topic2), address(uint160(log.topic3)), approved, confidence);
        } else if (t == T_DISPUTE_OPENED) {
            _onDisputeOpened(id, address(uint160(log.topic2)));
        } else if (t == T_DISPUTE_RESOLVED) {
            _onDisputeResolved(id, address(uint160(log.topic2)));
        } else if (t == T_HANDOVER_SIGNED) {
            _onHandoverSigned(id, address(uint160(log.topic2)));
        } else if (t == T_DEFECT_REPORTED) {
            _onDefectReported(id, address(uint160(log.topic2)));
        } else if (t == T_DEFECT_CLOSED) {
            _onDefectClosed(id, address(uint160(log.topic2)));
        }
    }

    function _onStageConfirmed(uint256 id, uint8 stage, address by) internal {
        Plan storage p = plans[id];
        if (by != p.supervisor) return _decide(id, D_IGNORED, stage, 0, "sign-off not from the supervisor");
        if (stage >= p.stageCount) return _decide(id, D_IGNORED, stage, 0, "no such stage");
        Stage storage s = stages[id][stage];
        if (s.state != StageState.Waiting) return _decide(id, D_IGNORED, stage, 0, "stage already approved");

        s.approvals |= SIGNOFF_SUPERVISOR;
        _decide(id, D_SIGNOFF, stage, s.amount, "supervisor signed off");
        _checkApproved(id, stage);
    }

    function _onAiVerdict(uint256 id, uint8 stage, address inspector, bool approved, uint16 confidence) internal {
        Plan storage p = plans[id];
        if (p.aiInspector == address(0) || inspector != p.aiInspector) {
            return _decide(id, D_IGNORED, stage, 0, "verdict not from the plan's AI inspector");
        }
        if (stage >= p.stageCount) return _decide(id, D_IGNORED, stage, 0, "no such stage");
        Stage storage s = stages[id][stage];
        if (s.state != StageState.Waiting) return _decide(id, D_IGNORED, stage, 0, "stage already approved");

        if (approved && confidence >= p.aiMinConfidenceBps) {
            s.approvals |= SIGNOFF_AI;
            _decide(id, D_SIGNOFF, stage, confidence, "AI inspector approved the photos");
            _checkApproved(id, stage);
        } else {
            s.approvals &= ~SIGNOFF_AI;
            _decide(id, D_AI_REJECTED, stage, confidence, "AI inspector did not approve; waiting for new photos");
        }
    }

    function _onDisputeOpened(uint256 id, address by) internal {
        Plan storage p = plans[id];
        if (by != p.homeowner && by != p.contractor) return _decide(id, D_IGNORED, 0, 0, "only a party can dispute");
        if (p.frozen) return _decide(id, D_IGNORED, 0, 0, "already frozen");
        p.frozen = true;
        p.frozenAt = uint64(block.timestamp);
        p.disputeBy = by;
        _notify(abi.encodeCall(IAutopilotGateway.setFrozen, (address(0), id, true)));
        _decide(id, D_FROZEN, p.current, 0, "dispute opened: all payments frozen");
    }

    function _onDisputeResolved(uint256 id, address by) internal {
        Plan storage p = plans[id];
        if (!p.frozen) return _decide(id, D_IGNORED, 0, 0, "not frozen");
        if (by != p.disputeBy && by != p.supervisor) {
            return _decide(id, D_IGNORED, 0, 0, "only the opener or the supervisor can resolve");
        }
        uint64 lost = uint64(block.timestamp) - p.frozenAt;
        // Time spent in a dispute does not count against the contractor: push every open deadline back.
        for (uint256 i = p.current; i < p.stageCount; ++i) {
            Stage storage s = stages[id][i];
            if (s.state == StageState.Waiting) s.deadline += lost;
        }
        if (p.status == Status.Warranty) p.warrantyEnds += lost;
        p.frozen = false;
        p.disputeBy = address(0);
        _notify(abi.encodeCall(IAutopilotGateway.setFrozen, (address(0), id, false)));
        _decide(id, D_UNFROZEN, p.current, lost, "dispute resolved: deadlines pushed back by the time lost");

        if (p.pendingAction != AutopilotTypes.ACT_NONE) _resend(id); // the vault may have refused it while frozen
        _advance(id);
        _maybeStartWarranty(id);
        _maybeReleaseRetention(id);
    }

    function _onHandoverSigned(uint256 id, address by) internal {
        Plan storage p = plans[id];
        uint8 bit = by == p.homeowner ? 1 : (by == p.contractor ? 2 : 0);
        if (bit == 0) return _decide(id, D_IGNORED, 0, 0, "only homeowner and contractor sign the handover");
        if (p.handover & bit != 0) return _decide(id, D_IGNORED, 0, 0, "already signed");
        p.handover |= bit;
        _decide(id, D_HANDOVER_SIGNED, 0, bit, bit == 1 ? "homeowner signed handover" : "contractor signed handover");
        _maybeStartWarranty(id);
    }

    function _onDefectReported(uint256 id, address by) internal {
        Plan storage p = plans[id];
        if (by != p.homeowner) return _decide(id, D_IGNORED, 0, 0, "only the homeowner reports defects");
        if (p.status != Status.AwaitingHandover && p.status != Status.Warranty) {
            return _decide(id, D_IGNORED, 0, 0, "defects are reported after the build");
        }
        p.openDefects += 1;
        _decide(id, D_DEFECT_OPENED, 0, p.openDefects, "defect reported: retention held");
    }

    function _onDefectClosed(uint256 id, address by) internal {
        Plan storage p = plans[id];
        if (by != p.supervisor && by != p.homeowner) {
            return _decide(id, D_IGNORED, 0, 0, "only supervisor or homeowner close defects");
        }
        if (p.openDefects == 0) return _decide(id, D_IGNORED, 0, 0, "no open defects");
        p.openDefects -= 1;
        _decide(id, D_DEFECT_CLOSED, 0, p.openDefects, "defect closed");
        _maybeReleaseRetention(id);
    }

    // ------------------------------------------------------------------
    // The clock
    // ------------------------------------------------------------------

    function _tick() internal {
        uint256 n = activePlans.length;
        // Walk backwards: a plan may retire itself from the list while we iterate.
        for (uint256 k = n; k > 0; --k) {
            uint256 id = activePlans[k - 1];
            _checkTimers(id);
        }
    }

    function _checkTimers(uint256 id) internal {
        Plan storage p = plans[id];
        if (p.frozen) return; // a dispute stops every clock

        uint64 nowTs = uint64(block.timestamp);

        if (p.pendingAction != AutopilotTypes.ACT_NONE) {
            if (nowTs >= p.pendingSince + RETRY_AFTER) {
                _decide(id, D_RETRY, p.pendingStage, p.pendingAction, "no acknowledgement yet: sending again");
                _resend(id);
            }
            return;
        }

        if (p.status == Status.Building) {
            Stage storage s = stages[id][p.current];
            if (s.state != StageState.Waiting || nowTs <= s.deadline) return;
            if (!s.overdueFlagged) {
                s.overdueFlagged = true;
                _notify(abi.encodeCall(IAutopilotGateway.flagOverdue, (address(0), id, p.current)));
                _decide(id, D_OVERDUE, p.current, s.amount, "deadline passed without sign-off: penalty clock started");
            }
            if (p.cancelGrace != 0 && nowTs > s.deadline + p.cancelGrace) {
                _request(id, AutopilotTypes.ACT_CANCEL, p.current);
                _decide(id, D_CANCEL_REQUESTED, p.current, 0, "grace period over: cancel and refund the homeowner");
            }
        } else if (p.status == Status.Warranty) {
            _maybeReleaseRetention(id);
        }
    }

    /// @dev Subscribes to the cron only while some plan has a timer running.
    function _syncClock() internal {
        bool want;
        uint256 n = activePlans.length;
        for (uint256 k = 0; k < n && !want; ++k) {
            want = _wantsClock(activePlans[k]);
        }
        if (want != clockOn) _clock(want);
    }

    function _wantsClock(uint256 id) internal view returns (bool) {
        Plan storage p = plans[id];
        if (p.frozen) return false; // waiting for people, not for time
        if (p.pendingAction != AutopilotTypes.ACT_NONE) return true; // watch for the acknowledgement
        if (p.status == Status.Building) {
            Stage storage s = stages[id][p.current];
            return s.state == StageState.Waiting && (!s.overdueFlagged || p.cancelGrace != 0);
        }
        return p.status == Status.Warranty && p.openDefects == 0;
    }

    function _clock(bool on) internal {
        if (on) {
            SYSTEM.subscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        } else {
            SYSTEM.unsubscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
        clockOn = on;
        emit Clock(on, cronTopic);
    }

    // ------------------------------------------------------------------
    // Decisions
    // ------------------------------------------------------------------

    function _checkApproved(uint256 id, uint8 stage) internal {
        Plan storage p = plans[id];
        Stage storage s = stages[id][stage];
        uint8 required = p.aiInspector == address(0) ? SIGNOFF_SUPERVISOR : SIGNOFF_SUPERVISOR | SIGNOFF_AI;
        if (s.approvals & required != required) return;
        s.state = StageState.Approved;
        s.approvedAt = uint64(block.timestamp);
        _decide(id, D_STAGE_APPROVED, stage, penaltyOf(id, stage), "all sign-offs collected");
        _advance(id);
    }

    /// @dev Pays the current stage if it is approved and nothing else is in flight. Stages are paid in order.
    function _advance(uint256 id) internal {
        Plan storage p = plans[id];
        if (p.status != Status.Building || p.frozen || p.pendingAction != AutopilotTypes.ACT_NONE) return;
        Stage storage s = stages[id][p.current];
        if (s.state != StageState.Approved) return;
        s.state = StageState.Requested;
        uint256 penalty = penaltyOf(id, p.current);
        _request(id, AutopilotTypes.ACT_RELEASE, p.current);
        _decide(id, D_PAY_REQUESTED, p.current, s.amount - penalty, "paying the contractor");
    }

    function _maybeStartWarranty(uint256 id) internal {
        Plan storage p = plans[id];
        if (p.status != Status.AwaitingHandover || p.handover != 3 || p.frozen) return;
        p.status = Status.Warranty;
        p.warrantyEnds = uint64(block.timestamp) + p.warrantyDuration;
        _notify(abi.encodeCall(IAutopilotGateway.startWarranty, (address(0), id, p.warrantyEnds)));
        _decide(id, D_WARRANTY_STARTED, 0, p.warrantyEnds, "both signed the handover: warranty clock started");
        _maybeReleaseRetention(id);
    }

    function _maybeReleaseRetention(uint256 id) internal {
        Plan storage p = plans[id];
        if (p.status != Status.Warranty || p.frozen || p.openDefects != 0) return;
        if (p.pendingAction != AutopilotTypes.ACT_NONE || block.timestamp < p.warrantyEnds) return;
        _request(id, AutopilotTypes.ACT_RETENTION, p.stageCount);
        _decide(id, D_RETENTION_REQUESTED, p.stageCount, p.retention, "warranty over, no open defects: release retention");
    }

    /// @notice Late penalty for a stage, from its approval time and deadline.
    function penaltyOf(uint256 id, uint256 stage) public view returns (uint256) {
        Plan storage p = plans[id];
        Stage storage s = stages[id][stage];
        uint64 doneAt = s.approvedAt == 0 ? uint64(block.timestamp) : s.approvedAt;
        if (doneAt <= s.deadline || p.penaltyBpsPerPeriod == 0) return 0;
        uint256 periods = (doneAt - s.deadline + p.penaltyPeriod - 1) / p.penaltyPeriod;
        uint256 bps = periods * p.penaltyBpsPerPeriod;
        if (bps > p.penaltyCapBps) bps = p.penaltyCapBps;
        return (uint256(s.amount) * bps) / 10_000;
    }

    // ------------------------------------------------------------------
    // Callbacks
    // ------------------------------------------------------------------

    function _request(uint256 id, uint8 action, uint8 stage) internal {
        Plan storage p = plans[id];
        p.pendingAction = action;
        p.pendingStage = stage;
        p.pendingSince = uint64(block.timestamp);
        _send(_moneyPayload(id, action, stage));
    }

    function _resend(uint256 id) internal {
        Plan storage p = plans[id];
        p.pendingSince = uint64(block.timestamp);
        _send(_moneyPayload(id, p.pendingAction, p.pendingStage));
    }

    function _moneyPayload(uint256 id, uint8 action, uint8 stage) internal view returns (bytes memory) {
        if (action == AutopilotTypes.ACT_RELEASE) {
            return abi.encodeCall(IAutopilotGateway.release, (address(0), id, stage, penaltyOf(id, stage)));
        }
        if (action == AutopilotTypes.ACT_CANCEL) {
            return abi.encodeCall(IAutopilotGateway.cancel, (address(0), id, stage));
        }
        return abi.encodeCall(IAutopilotGateway.releaseRetention, (address(0), id));
    }

    function _notify(bytes memory payload) internal {
        _send(payload);
    }

    function _send(bytes memory payload) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: vaultChainId, recipient: gateway, gasLimit: CALLBACK_GAS, payload: payload
            })
        );
    }

    // ------------------------------------------------------------------
    // Bookkeeping
    // ------------------------------------------------------------------

    function _retire(uint256 id) internal {
        uint256 idx = _activeIndex[id];
        if (idx == 0) return;
        uint256 last = activePlans[activePlans.length - 1];
        activePlans[idx - 1] = last;
        _activeIndex[last] = idx;
        activePlans.pop();
        delete _activeIndex[id];
    }

    function _decide(uint256 id, uint8 what, uint256 stage, uint256 amount, string memory why) internal {
        emit Decision(id, what, uint8(stage), amount, _originChain, _originTx, why);
    }

    function activePlanCount() external view returns (uint256) {
        return activePlans.length;
    }
}
