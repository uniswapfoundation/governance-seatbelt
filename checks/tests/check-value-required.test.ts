import { expect, test } from 'bun:test';
import { parseEther, zeroAddress } from 'viem';
import type { ProposalData, ProposalEvent } from '../../types';
import { checkValueRequired } from '../check-value-required';
import { createMockSimulation } from './test-utils';

function check(before: string | null) {
  const proposal = { values: [parseEther('0.01'), parseEther('0.02')] } as ProposalEvent;
  const simulation = createMockSimulation([]);
  const native = { tokenAddress: null, symbol: 'ETH', decimals: 18, after: '0' };
  const other = '0x0000000000000000000000000000000000000001';
  simulation.assetBalances = [
    { ...native, address: other, before: parseEther('1').toString() },
    { ...native, address: zeroAddress, tokenAddress: other, before: parseEther('1').toString() },
    { ...native, address: zeroAddress, before },
  ];
  const deps = { governor: { address: zeroAddress } } as ProposalData;
  return checkValueRequired.checkProposal(proposal, simulation, deps);
}

test('quotes only the missing ETH using the Governor native balance before execution', async () => {
  const result = await check(parseEther('0.007').toString());
  expect(result.warnings[0]).toContain('Attach 0.023 ETH to execute.');
});

test('a funded Governor needs zero additional ETH', async () => {
  const result = await check(parseEther('0.04').toString());
  expect(result.warnings).toEqual([]);
  expect(result.info[0]).toContain('Attach 0 ETH to execute.');
});

test('a missing snapshot leaves the required contribution unknown', async () => {
  const result = await check(null);
  expect(result.warnings).toEqual([
    'The proposal requires 0.03 ETH. Governor balance at block 18000000 is unknown. Check it before deciding how much ETH to attach.',
  ]);
});
