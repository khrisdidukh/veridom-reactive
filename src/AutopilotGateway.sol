// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { IAutopilotGateway } from "./AutopilotTypes.sol";
import { EscrowVault } from "./EscrowVault.sol";

/// @title Autopilot gateway (callback contract)
/// @notice The only door through which Reactive Network callbacks reach the escrow vault.
///         Every call is checked twice: it must come through the callback proxy, and the reactive contract
///         that requested it must be the vault's own autopilot.
/// @dev Holds only callback fees (topped up by each plan's gas budget), never escrowed money.
contract AutopilotGateway is AbstractCallback, IAutopilotGateway {
    EscrowVault public immutable vault;

    constructor(IPayable callbackProxy_, address autopilot_, EscrowVault vault_)
        AbstractCallback(callbackProxy_, autopilot_)
    {
        vault = vault_;
    }

    function release(address rvm, uint256 planId, uint8 stage, uint256 penalty)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        vault.release(planId, stage, penalty);
    }

    function cancel(address rvm, uint256 planId, uint8 stage)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        vault.cancel(planId, stage);
    }

    function releaseRetention(address rvm, uint256 planId) external onlyServiceProvider onlyCallbackSender(rvm) {
        vault.releaseRetention(planId);
    }

    function flagOverdue(address rvm, uint256 planId, uint8 stage)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        vault.flagOverdue(planId, stage);
    }

    function setFrozen(address rvm, uint256 planId, bool frozen)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        vault.setFrozen(planId, frozen);
    }

    function startWarranty(address rvm, uint256 planId, uint64 endsAt)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        vault.startWarranty(planId, endsAt);
    }

    /// @notice Anyone may settle the gateway's callback debt from its balance and revive it.
    function coverDebt() external {
        _coverDebt();
    }
}
