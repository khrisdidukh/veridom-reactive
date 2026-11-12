// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test, Vm } from "forge-std/Test.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Stand-in for the Reactive Omni system contract at 0x8888...8888.
///         Like the real one, it only emits events; the test harness plays the network.
contract MockSystem {
    event Subscribe(
        address indexed subscriber,
        uint256 indexed chainId,
        address indexed contractAddress,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event Unsubscribe(
        address indexed subscriber,
        uint256 indexed chainId,
        address indexed contractAddress,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event CallbackRequest(
        uint256 indexed chainId,
        address indexed sender,
        address indexed recipient,
        ISystemContract.CallbackVersion version,
        bytes configuration
    );

    receive() external payable { }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function subscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        emit Subscribe(msg.sender, c, a, t0, t1, t2, t3);
    }

    function unsubscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        emit Unsubscribe(msg.sender, c, a, t0, t1, t2, t3);
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        emit CallbackRequest(
            config.chainId, msg.sender, config.recipient, ISystemContract.CallbackVersion.V_1_0, abi.encode(config)
        );
    }
}

/// @notice Stand-in for a destination-chain callback proxy. Injects the requesting reactive contract
///         into the first 160 bits of the payload, like Reactive Network does, and never reverts on failure.
contract MockCallbackProxy {
    event CallbackFailure(address indexed target, bytes payload);

    mapping(address => uint256) public reserves;
    bool public dropAll; // simulate an outage: callbacks are lost

    receive() external payable { }

    function setDropAll(bool v) external {
        dropAll = v;
    }

    function depositTo(address c) external payable {
        reserves[c] += msg.value;
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function deliver(address rvm, address recipient, bytes memory payload) external returns (bool ok) {
        if (dropAll) return false;
        assembly {
            mstore(add(payload, 36), rvm) // [length 32][selector 4][arg0 32]: arg0 starts at offset 36
        }
        (ok,) = recipient.call(payload);
        if (!ok) emit CallbackFailure(recipient, payload);
    }
}

/// @notice Test base that plays Reactive Network: tracks subscriptions from system events, forwards
///         matching origin logs to `react()`, delivers requested callbacks through the proxy, and repeats
///         until the system is quiet.
abstract contract OmniSim is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 internal constant REACTIVE_TX_GAS_CAP = 900_000;

    struct Sub {
        address subscriber;
        uint256 chainId;
        address contract_;
        uint256[4] topics;
        bool active;
    }

    struct Request {
        address sender;
        address recipient;
        bytes payload;
    }

    MockSystem internal sys;
    MockCallbackProxy internal proxy;
    mapping(address => uint256) internal chainOf;
    Sub[] internal subs;
    Request[] internal queue;
    uint256 internal txCounter;

    uint256 internal reactCount;
    uint256 internal callbackCount;
    uint256 internal failedCallbacks;
    uint256 internal maxReactGas;

    function _setUpOmni() internal {
        MockSystem impl = new MockSystem();
        vm.etch(SYSTEM_ADDR, address(impl).code);
        sys = MockSystem(payable(SYSTEM_ADDR));
        proxy = new MockCallbackProxy();
        vm.recordLogs();
    }

    function _registerOrigin(address emitter, uint256 chainId) internal {
        chainOf[emitter] = chainId;
    }

    /// @dev Processes recorded logs and callbacks until nothing new happens.
    function relay() internal {
        for (uint256 round = 0; round < 64; ++round) {
            Vm.Log[] memory logs = vm.getRecordedLogs();
            bool any;
            for (uint256 i = 0; i < logs.length; ++i) {
                if (logs[i].emitter == SYSTEM_ADDR) {
                    _onSystemLog(logs[i]);
                    continue;
                }
                uint256 c = chainOf[logs[i].emitter];
                if (c == 0) continue;
                any = _dispatch(_record(c, logs[i])) || any;
            }
            any = _deliverCallbacks() || any;
            if (!any) return;
        }
        revert("relay did not settle");
    }

    /// @dev Emits one cron tick on Reactive Network. Returns false if nobody was subscribed to it.
    function tick(uint256 cronTopic) internal returns (bool delivered) {
        relay();
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = CRON_SOURCE;
        rec.topic0 = cronTopic;
        rec.data = abi.encode(block.number);
        rec.opCode = 1;
        rec.txHash = ++txCounter;
        delivered = _dispatch(rec);
        relay();
    }

    function isSubscribed(address subscriber, uint256 chainId, address c, uint256 topic0) internal view returns (bool) {
        for (uint256 i = 0; i < subs.length; ++i) {
            Sub storage s = subs[i];
            if (s.active && s.subscriber == subscriber && s.chainId == chainId && s.contract_ == c && s.topics[0] == topic0) {
                return true;
            }
        }
        return false;
    }

    function _onSystemLog(Vm.Log memory l) internal {
        bytes32 t = l.topics[0];
        if (t == MockSystem.Subscribe.selector || t == MockSystem.Unsubscribe.selector) {
            address subscriber = address(uint160(uint256(l.topics[1])));
            uint256 chainId = uint256(l.topics[2]);
            address c = address(uint160(uint256(l.topics[3])));
            (uint256 t0, uint256 t1, uint256 t2, uint256 t3) = abi.decode(l.data, (uint256, uint256, uint256, uint256));
            if (t == MockSystem.Subscribe.selector) {
                subs.push(Sub(subscriber, chainId, c, [t0, t1, t2, t3], true));
            } else {
                for (uint256 i = 0; i < subs.length; ++i) {
                    Sub storage s = subs[i];
                    if (
                        s.active && s.subscriber == subscriber && s.chainId == chainId && s.contract_ == c
                            && s.topics[0] == t0 && s.topics[1] == t1 && s.topics[2] == t2 && s.topics[3] == t3
                    ) s.active = false;
                }
            }
        } else if (t == MockSystem.CallbackRequest.selector) {
            (, bytes memory configuration) = abi.decode(l.data, (ISystemContract.CallbackVersion, bytes));
            ISystemContract.CallbackConfiguration_V_1_0 memory config =
                abi.decode(configuration, (ISystemContract.CallbackConfiguration_V_1_0));
            assertGe(config.gasLimit, 100_000, "Reactive ignores callbacks below 100k gas");
            queue.push(Request(address(uint160(uint256(l.topics[2]))), config.recipient, config.payload));
        }
    }

    function _record(uint256 chainId, Vm.Log memory l) internal returns (IReactive.LogRecord memory rec) {
        rec.chainId = chainId;
        rec.contractAddress = l.emitter;
        rec.opCode = l.topics.length;
        if (l.topics.length > 0) rec.topic0 = uint256(l.topics[0]);
        if (l.topics.length > 1) rec.topic1 = uint256(l.topics[1]);
        if (l.topics.length > 2) rec.topic2 = uint256(l.topics[2]);
        if (l.topics.length > 3) rec.topic3 = uint256(l.topics[3]);
        rec.data = l.data;
        rec.blockNumber = block.number;
        rec.txHash = ++txCounter;
    }

    function _dispatch(IReactive.LogRecord memory rec) internal returns (bool any) {
        address[] memory targets = _matching(rec);
        for (uint256 r = 0; r < targets.length; ++r) {
            vm.prank(SYSTEM_ADDR);
            uint256 g = gasleft();
            IReactive(payable(targets[r])).react(rec);
            uint256 used = g - gasleft();
            if (used > maxReactGas) maxReactGas = used;
            reactCount++;
            any = true;
        }
    }

    /// @dev One delivery per subscriber, however many of its subscriptions match.
    function _matching(IReactive.LogRecord memory rec) internal view returns (address[] memory out) {
        address[] memory tmp = new address[](subs.length);
        uint256 n;
        for (uint256 i = 0; i < subs.length; ++i) {
            Sub storage s = subs[i];
            if (!s.active) continue;
            if (s.chainId != 0 && s.chainId != rec.chainId) continue;
            if (s.contract_ != address(0) && s.contract_ != rec.contractAddress) continue;
            if (s.topics[0] != REACTIVE_IGNORE && s.topics[0] != rec.topic0) continue;
            if (s.topics[1] != REACTIVE_IGNORE && s.topics[1] != rec.topic1) continue;
            if (s.topics[2] != REACTIVE_IGNORE && s.topics[2] != rec.topic2) continue;
            if (s.topics[3] != REACTIVE_IGNORE && s.topics[3] != rec.topic3) continue;
            bool seen;
            for (uint256 k = 0; k < n; ++k) if (tmp[k] == s.subscriber) seen = true;
            if (!seen) tmp[n++] = s.subscriber;
        }
        out = new address[](n);
        for (uint256 k = 0; k < n; ++k) out[k] = tmp[k];
    }

    function _deliverCallbacks() internal returns (bool any) {
        Request[] memory q = queue;
        delete queue;
        for (uint256 i = 0; i < q.length; ++i) {
            any = true;
            bool ok = proxy.deliver(q[i].sender, q[i].recipient, q[i].payload);
            callbackCount++;
            if (!ok) failedCallbacks++;
        }
    }
}
