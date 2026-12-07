import { DEFAULT_GOVERNOR_ADDRESS, GOVERNOR_ABI, wagmiConfig } from '@/config';
import { parseWeb3Error } from '@/lib/errors';
import { verifyProposalCreated } from '@/lib/verify-proposal-created';
import { buildProposeArgs } from '@/lib/write-actions';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from 'wagmi';
import { useSimulationResults } from './use-simulation-results';

const HIGH_GAS_LIMIT = BigInt(10000000); // 10M gas limit for complex governance operations
const TOAST_ID = 'proposal-tx'; // Consistent toast ID for updates

/**
 * Hook for creating a new proposal
 */
export function useWriteProposeNew() {
  const chain = wagmiConfig.chains[0];
  const publicClient = usePublicClient({ chainId: chain.id });
  const { address, chainId: walletChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { data: simulationData } = useSimulationResults();
  const { writeContractAsync, isPending: isPendingConfirmation } = useWriteContract();

  // Use the same network for submission and receipt links.
  const getExplorerTxUrl = (hash: string) => {
    const baseUrl = chain?.blockExplorers?.default?.url || 'https://etherscan.io';
    return `${baseUrl}/tx/${hash}`;
  };

  const mutation = useMutation({
    mutationFn: async () => {
      if (!publicClient) throw new Error('Public client not found');
      if (!simulationData) throw new Error('Simulation data not found');
      if (!address) throw new Error('Wallet not connected');

      const { proposalData } = simulationData;

      // Clear any existing toasts and show initial state
      toast.dismiss();
      if (walletChainId !== chain.id) {
        toast.loading(`Switch to ${chain.name} in your wallet...`, { id: TOAST_ID });
        await switchChainAsync({ chainId: chain.id });
      }
      toast.loading('Waiting for wallet signature...', { id: TOAST_ID });

      const hash = await writeContractAsync({
        account: address,
        address: DEFAULT_GOVERNOR_ADDRESS,
        chainId: chain.id,
        abi: GOVERNOR_ABI,
        functionName: 'propose',
        args: buildProposeArgs(proposalData),
        gas: HIGH_GAS_LIMIT,
      });

      // Update toast for transaction confirmation
      toast.loading('Transaction submitted - waiting for confirmation...', {
        id: TOAST_ID,
        description: `Transaction hash: ${hash}`,
      });

      const receipt = await publicClient.waitForTransactionReceipt({ hash });

      // Check if transaction was successful
      if (receipt.status === 'reverted') {
        throw new Error('Transaction reverted', { cause: receipt });
      }

      const warning = verifyProposalCreated(
        receipt.logs,
        DEFAULT_GOVERNOR_ADDRESS,
        address,
        proposalData,
      );
      return { receipt, warning };
    },
    onSuccess: (data) => {
      const explorerUrl = getExplorerTxUrl(data.receipt.transactionHash);
      const explorerName = chain?.blockExplorers?.default?.name || 'Explorer';
      const action = {
        label: `View on ${explorerName}`,
        onClick: () => window.open(explorerUrl, '_blank', 'noopener,noreferrer'),
      };
      if (data.warning) {
        toast.error('Transaction mined. Proposal not verified.', {
          id: TOAST_ID,
          description: data.warning,
          richColors: true,
          duration: Number.POSITIVE_INFINITY,
          action,
        });
        return;
      }
      toast.success('Created proposal matches your review', {
        id: TOAST_ID,
        description: `Transaction confirmed in block ${data.receipt.blockNumber}.`,
        duration: 8000, // Show success for 8 seconds to give time to click the link
        action,
      });
    },
    onError: (error) => {
      toast.error('Transaction failed', {
        id: TOAST_ID,
        description: parseWeb3Error(error as Error),
      });
    },
  });

  return {
    ...mutation,
    isPendingConfirmation,
  };
}
