import solc from 'solc';
import type { Abi } from 'viem';

export function compileLocalGovernor(): {
  governorAbi: Abi;
  governorBytecode: `0x${string}`;
  targetAbi: Abi;
  targetBytecode: `0x${string}`;
} {
  const source = `
// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

contract MockGovernor {
  uint256 public lastProposalId;
  mapping(uint256 => bool) public executed;
  mapping(uint256 => address[]) internal _targets;
  mapping(uint256 => uint256[]) internal _values;
  mapping(uint256 => bytes[]) internal _calldatas;

  event ProposalCreated(uint256 id, address proposer, address[] targets, uint256[] values, string[] signatures, bytes[] calldatas, uint256 startBlock, uint256 endBlock, string description);
  event ProposalExecuted(uint256 id);

  function propose(
    address[] calldata targets,
    uint256[] calldata values,
    string[] calldata signatures,
    bytes[] calldata calldatas,
    string calldata description
  ) external returns (uint256) {
    require(
      targets.length == values.length &&
        targets.length == signatures.length &&
        targets.length == calldatas.length,
      "length mismatch"
    );
    lastProposalId++;
    emit ProposalCreated(lastProposalId, msg.sender, targets, values, signatures, calldatas, block.number + 1, block.number + 2, description);

    for (uint256 i = 0; i < targets.length; i++) {
      bytes memory callData = bytes(signatures[i]).length == 0
        ? calldatas[i]
        : abi.encodePacked(bytes4(keccak256(bytes(signatures[i]))), calldatas[i]);
      _targets[lastProposalId].push(targets[i]);
      _values[lastProposalId].push(values[i]);
      _calldatas[lastProposalId].push(callData);
    }

    return lastProposalId;
  }

  function execute(uint256 proposalId) external payable {
    require(!executed[proposalId], "already executed");
    executed[proposalId] = true;
    address[] storage targets = _targets[proposalId];
    uint256[] storage values = _values[proposalId];
    bytes[] storage calldatas = _calldatas[proposalId];
    for (uint256 i = 0; i < targets.length; i++) {
      (bool ok, ) = targets[i].call{ value: values[i] }(calldatas[i]);
      require(ok, "call failed");
    }
    emit ProposalExecuted(proposalId);
  }
}

contract MockTarget {
  uint256 public value;
  function setValue(uint256 next) external { value = next; }
}
`;

  const input = {
    language: 'Solidity',
    sources: { 'MockGovernor.sol': { content: source } },
    settings: {
      viaIR: true,
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
    },
  };

  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors: Array<{ severity?: string; formattedMessage?: string }> = output.errors ?? [];
  const fatal = errors.filter((e) => e.severity === 'error');
  if (fatal.length > 0) {
    throw new Error(fatal.map((e) => e.formattedMessage).join('\n'));
  }

  const contracts = output.contracts['MockGovernor.sol'];
  const compiledGovernor = contracts?.MockGovernor;
  const compiledTarget = contracts?.MockTarget;
  if (!compiledGovernor?.evm?.bytecode?.object) throw new Error('Failed to compile MockGovernor');
  if (!compiledTarget?.evm?.bytecode?.object) throw new Error('Failed to compile MockTarget');
  return {
    governorAbi: compiledGovernor.abi as Abi,
    governorBytecode: `0x${compiledGovernor.evm.bytecode.object}`,
    targetAbi: compiledTarget.abi as Abi,
    targetBytecode: `0x${compiledTarget.evm.bytecode.object}`,
  };
}
