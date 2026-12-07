import { DEFAULT_GOVERNOR_ADDRESS, GOVERNOR_ABI, wagmiConfig } from '@/config';
import { parseWeb3Error } from '@/lib/errors';
import { verifyProposalCreated } from '@/lib/verify-proposal-created';
import { buildProposeArgs } from '@/lib/write-actions';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useId, useRef } from 'react';
import { toast } from 'sonner';
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from 'wagmi';
import type { Proposal } from './use-simulation-results';

const HIGH_GAS_LIMIT = BigInt(10000000); // 10M gas limit for complex governance operations

/**
 * Hook for creating a new proposal
 */
export function useWriteProposeNew(reviewed: Proposal | undefined) {
  const toastId = useId();
  const visibleProposal = useRef<Proposal | undefined>(undefined);
  useEffect(() => {
    visibleProposal.current = reviewed;
    return () => {
      visibleProposal.current = undefined;
    };
  }, [reviewed]);
  const chain = wagmiConfig.chains[0];
  const publicClient = usePublicClient({ chainId: chain.id });
  const { address, chainId: walletChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync, isPending: isPendingConfirmation } = useWriteContract();

  // Use the same network for submission and receipt links.
  const getExplorerTxUrl = (hash: string) => {
    const baseUrl = chain?.blockExplorers?.default?.url || 'https://etherscan.io';
    return `${baseUrl}/tx/${hash}`;
  };

  const mutation = useMutation({
    mutationFn: async (proposalData: Proposal) => {
      if (!publicClient) throw new Error('Public client not found');
      if (!address) throw new Error('Wallet not connected');

      if (walletChainId !== chain.id) {
        toast.loading(`Switch to ${chain.name} in your wallet...`, { id: toastId });
        await switchChainAsync({ chainId: chain.id });
      }
      toast.loading('Waiting for wallet signature...', { id: toastId });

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
        id: toastId,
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
      return {
        warning,
        transactionUrl: getExplorerTxUrl(receipt.transactionHash),
        blockNumber: receipt.blockNumber,
      };
    },
    onSuccess: (result, submitted) => {
      if (visibleProposal.current === submitted) {
        toast.dismiss(toastId);
        return;
      }
      const notify = result.warning ? toast.error : toast.success;
      notify(result.warning ?? 'Created proposal matches your review', {
        id: toastId,
        richColors: Boolean(result.warning),
        duration: result.warning ? Number.POSITIVE_INFINITY : 8000,
        action: {
          label: 'View transaction',
          onClick: () => window.open(result.transactionUrl, '_blank', 'noopener,noreferrer'),
        },
      });
    },
    onError: (error) => {
      toast.error('Transaction failed', {
        id: toastId,
        description: parseWeb3Error(error as Error),
      });
    },
  });

  return {
    ...mutation,
    isPendingConfirmation,
  };
}
