import { formatEther } from 'viem';
import type { ProposalCheck } from '../types';

export const checkValueRequired: ProposalCheck = {
  name: 'Governor execution funding',
  async checkProposal(proposal, sim, { governor }) {
    const required = proposal.values.reduce((sum, value) => sum + value, 0n);
    const blockNumber = BigInt(sim.simulation.block_number);
    const requiredText = `The proposal requires ${formatEther(required)} ETH.`;
    const snapshot = sim.assetBalances?.find(
      (row) =>
        row.tokenAddress === null && row.address.toLowerCase() === governor.address.toLowerCase(),
    );
    if (snapshot?.before == null) {
      return {
        info: [],
        warnings: [
          `${requiredText} Governor balance at block ${blockNumber} is unknown. Check it before deciding how much ETH to attach.`,
        ],
        errors: [],
      };
    }
    const balance = BigInt(snapshot.before);
    const shortfall = required > balance ? required - balance : 0n;
    const amount = `Attach ${formatEther(shortfall)} ETH to execute.`;
    const message = `${amount} ${requiredText} The Governor started the simulation with ${formatEther(balance)} ETH at block ${blockNumber}. Recheck its balance before execution.`;
    return {
      info: shortfall === 0n ? [message] : [],
      warnings: shortfall > 0n ? [message] : [],
      errors: [],
    };
  },
};
