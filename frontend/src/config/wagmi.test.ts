import { describe, expect, it } from 'bun:test';
import { getChain } from './wagmi';

describe('getChain picks the mainnet RPC URL', () => {
  it('uses /api/rpc when the route is configured and no local override is set', () => {
    expect(
      getChain({
        QUICKNODE_RPC_CONFIGURED: 'true',
        NEXT_PUBLIC_MAINNET_RPC_URL: 'https://mainnet.example.test',
      }).rpcUrl,
    ).toBe('/api/rpc');
  });

  it('uses NEXT_PUBLIC_MAINNET_RPC_URL when the route is not configured', () => {
    expect(
      getChain({
        QUICKNODE_RPC_CONFIGURED: '',
        NEXT_PUBLIC_MAINNET_RPC_URL: 'https://mainnet.example.test',
      }).rpcUrl,
    ).toBe('https://mainnet.example.test');
  });

  it('falls back to the public endpoint when neither the route nor NEXT_PUBLIC_MAINNET_RPC_URL is configured', () => {
    expect(getChain({ QUICKNODE_RPC_CONFIGURED: '' }).rpcUrl).toBe('https://eth.llamarpc.com');
  });

  it('prefers NEXT_PUBLIC_RPC_URL over /api/rpc on mainnet', () => {
    const picked = getChain({
      NEXT_PUBLIC_RPC_URL: 'http://127.0.0.1:8545',
      QUICKNODE_RPC_CONFIGURED: 'true',
    });
    expect(picked.rpcUrl).toBe('http://127.0.0.1:8545');
    expect(picked.chain.id).toBe(1);
  });

  it('prefers NEXT_PUBLIC_RPC_URL over /api/rpc when NEXT_PUBLIC_CHAIN_ID names a local chain', () => {
    const picked = getChain({
      NEXT_PUBLIC_RPC_URL: 'http://127.0.0.1:8545',
      NEXT_PUBLIC_CHAIN_ID: '31337',
      QUICKNODE_RPC_CONFIGURED: 'true',
    });
    expect(picked.rpcUrl).toBe('http://127.0.0.1:8545');
    expect(picked.chain.id).toBe(31337);
  });
});
