// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title Shared vocabulary of Veridom Autopilot
/// @notice Used by the site journal (origin), the escrow vault (origin + destination)
///         and the reactive autopilot on Reactive Network.
library AutopilotTypes {
    uint256 internal constant MAX_STAGES = 12;

    /// @notice The rules a homeowner sets once, when the plan is funded.
    struct Rules {
        address contractor; // who builds and gets paid
        address supervisor; // who confirms that a stage is done (site supervisor, "Bauaufsicht")
        address aiInspector; // optional photo-checking model that must also approve a stage (0 = off)
        uint16 aiMinConfidenceBps; // minimum model confidence that counts as an approval
        uint96[] amounts; // what each stage pays the contractor, in wei
        uint64[] deadlines; // unix time by which each stage must be confirmed
        uint96 retention; // held back until the warranty period ends ("Haftruecklass"), in wei
        uint64 warrantyDuration; // seconds from handover to the release of the retention
        uint16 penaltyBpsPerPeriod; // late penalty per started period, in basis points of the stage amount
        uint64 penaltyPeriod; // length of a penalty period in seconds (86400 = per day)
        uint16 penaltyCapBps; // maximum penalty per stage, in basis points
        uint64 cancelGrace; // seconds after a missed deadline before the plan is cancelled (0 = never)
    }

    // Money actions. The vault acknowledges each one with an `Ack` event,
    // and the autopilot keeps retrying until it sees that acknowledgement.
    uint8 internal constant ACT_NONE = 0;
    uint8 internal constant ACT_RELEASE = 1;
    uint8 internal constant ACT_CANCEL = 2;
    uint8 internal constant ACT_RETENTION = 3;
    uint8 internal constant ACT_SETTLED = 4; // homeowner and contractor settled directly on the vault
}

/// @notice Callbacks the autopilot sends to the destination chain.
/// @dev The first argument of every callback is overwritten by Reactive Network with the
///      address of the reactive contract that requested it.
interface IAutopilotGateway {
    function release(address rvm, uint256 planId, uint8 stage, uint256 penalty) external;
    function cancel(address rvm, uint256 planId, uint8 stage) external;
    function releaseRetention(address rvm, uint256 planId) external;
    function flagOverdue(address rvm, uint256 planId, uint8 stage) external;
    function setFrozen(address rvm, uint256 planId, bool frozen) external;
    function startWarranty(address rvm, uint256 planId, uint64 endsAt) external;
}
