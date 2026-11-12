// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title Veridom site journal
/// @notice A public, append-only log of what happens on a building site: stage sign-offs,
///         photo inspections, disputes, handover and defects. It holds no money and no rules.
///         Anyone can write to it; the reactive autopilot decides whose entries count for a plan
///         (the plan's supervisor, homeowner, contractor or AI inspector).
contract SiteJournal {
    /// @notice The site supervisor signs off a construction stage.
    event StageConfirmed(
        uint256 indexed planId, uint8 indexed stage, address indexed by, bytes32 evidence, string note
    );
    /// @notice Someone asks the AI inspector to check site photos for a stage.
    event InspectionRequested(
        uint256 indexed planId, uint8 indexed stage, address indexed by, string photoUrl, bytes32 photoHash
    );
    /// @notice The AI inspector posts its verdict for a stage.
    event AiVerdict(
        uint256 indexed planId,
        uint8 indexed stage,
        address indexed inspector,
        bool approved,
        uint16 confidenceBps,
        bytes32 evidence,
        string model
    );
    /// @notice Homeowner or contractor stops all automatic payments until the dispute is resolved.
    event DisputeOpened(uint256 indexed planId, address indexed by, string reason);
    /// @notice The party who opened the dispute, or the supervisor, resolves it.
    event DisputeResolved(uint256 indexed planId, address indexed by, string note);
    /// @notice Homeowner and contractor each sign the handover. Both signatures start the warranty clock.
    event HandoverSigned(uint256 indexed planId, address indexed by);
    /// @notice The homeowner reports a defect during the warranty period; the retention stays held.
    event DefectReported(uint256 indexed planId, address indexed by, bytes32 evidence, string note);
    /// @notice The supervisor (or homeowner) closes a defect.
    event DefectClosed(uint256 indexed planId, address indexed by, string note);

    function confirmStage(uint256 planId, uint8 stage, bytes32 evidence, string calldata note) external {
        emit StageConfirmed(planId, stage, msg.sender, evidence, note);
    }

    function requestInspection(uint256 planId, uint8 stage, string calldata photoUrl, bytes32 photoHash) external {
        emit InspectionRequested(planId, stage, msg.sender, photoUrl, photoHash);
    }

    function postVerdict(
        uint256 planId,
        uint8 stage,
        bool approved,
        uint16 confidenceBps,
        bytes32 evidence,
        string calldata model
    ) external {
        emit AiVerdict(planId, stage, msg.sender, approved, confidenceBps, evidence, model);
    }

    function openDispute(uint256 planId, string calldata reason) external {
        emit DisputeOpened(planId, msg.sender, reason);
    }

    function resolveDispute(uint256 planId, string calldata note) external {
        emit DisputeResolved(planId, msg.sender, note);
    }

    function signHandover(uint256 planId) external {
        emit HandoverSigned(planId, msg.sender);
    }

    function reportDefect(uint256 planId, bytes32 evidence, string calldata note) external {
        emit DefectReported(planId, msg.sender, evidence, note);
    }

    function closeDefect(uint256 planId, string calldata note) external {
        emit DefectClosed(planId, msg.sender, note);
    }
}
