import { getDefaultConfig } from '@rainbow-me/rainbowkit';
import { QueryClient } from '@tanstack/react-query';
import { http, type Chain } from 'viem';
import { createConfig } from 'wagmi';
import { mainnet } from 'wagmi/chains';
import { injected } from 'wagmi/connectors';

// Read each variable by its literal name: Next inlines only literal process.env reads into browser code.
// ChainEnv derives its keys from this object, so getChain cannot read a variable it does not bind.
const chainEnv = {
  NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
  NEXT_PUBLIC_CHAIN_ID: process.env.NEXT_PUBLIC_CHAIN_ID,
  NEXT_PUBLIC_MAINNET_RPC_URL: process.env.NEXT_PUBLIC_MAINNET_RPC_URL,
  QUICKNODE_RPC_CONFIGURED: process.env.QUICKNODE_RPC_CONFIGURED,
};

/** The environment values that decide which chain and RPC URL the frontend uses. */
export type ChainEnv = Partial<typeof chainEnv>;

/**
 * Returns the chain and RPC URL for `env`: `NEXT_PUBLIC_RPC_URL` first, then the `/api/rpc` route
 * when the server has `QUICKNODE_RPC_URL`, then `NEXT_PUBLIC_MAINNET_RPC_URL`, then a public endpoint.
 */
export function getChain(env: ChainEnv): { chain: Chain; rpcUrl: string } {
  const overrideRpcUrl = env.NEXT_PUBLIC_RPC_URL;
  const overrideChainId = env.NEXT_PUBLIC_CHAIN_ID ? Number(env.NEXT_PUBLIC_CHAIN_ID) : null;

  if (overrideChainId && overrideChainId !== mainnet.id) {
    if (!overrideRpcUrl) {
      throw new Error('NEXT_PUBLIC_RPC_URL is required when NEXT_PUBLIC_CHAIN_ID is set');
    }

    const localChain: Chain = {
      id: overrideChainId,
      name: 'Local',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: {
        default: { http: [overrideRpcUrl] },
        public: { http: [overrideRpcUrl] },
      },
      blockExplorers: {
        default: { name: 'Explorer', url: overrideRpcUrl },
      },
      testnet: true,
    };

    return { chain: localChain, rpcUrl: overrideRpcUrl };
  }

  const rpcUrl =
    overrideRpcUrl ??
    (env.QUICKNODE_RPC_CONFIGURED === 'true' ? '/api/rpc' : undefined) ??
    env.NEXT_PUBLIC_MAINNET_RPC_URL ??
    'https://eth.llamarpc.com';
  if (!rpcUrl) throw new Error('Mainnet RPC URL is not defined');
  return { chain: mainnet, rpcUrl };
}

const { chain, rpcUrl } = getChain(chainEnv);

export const queryClient = new QueryClient();

const walletConnectProjectId =
  process.env.NEXT_PUBLIC_PROJECT_ID && process.env.NEXT_PUBLIC_PROJECT_ID !== 'demo'
    ? process.env.NEXT_PUBLIC_PROJECT_ID
    : null;

export const projectId = process.env.NEXT_PUBLIC_PROJECT_ID;
export const walletConnectEnabled = walletConnectProjectId !== null;

function createWagmiClientConfig() {
  if (walletConnectProjectId !== null) {
    return getDefaultConfig({
      appName: 'Governance Seatbelt',
      projectId: walletConnectProjectId,
      chains: [chain],
      transports: {
        [chain.id]: http(rpcUrl),
      },
      ssr: true,
    });
  }

  return createConfig({
    chains: [chain],
    transports: {
      [chain.id]: http(rpcUrl),
    },
    connectors: [injected()],
    ssr: true,
  });
}

export const config = createWagmiClientConfig();
