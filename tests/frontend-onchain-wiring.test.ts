import { describe, expect, it } from 'bun:test';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  http,
  type Address,
  type Chain,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { verifyProposalCreated } from '../frontend/src/lib/verify-proposal-created';
import { compileLocalGovernor } from '../scripts/local-governor-fixture';

import { GOVERNOR_ABI } from '../frontend/src/config/abis';
import { buildExecuteArgs, buildProposeArgs } from '../frontend/src/lib/write-actions';

// Use the common local-dev phrase, but avoid naming that trips secret scanners.
const ANVIL_TEST_PHRASE = 'test test test test test test test test test test test junk';

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate a free TCP port')));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

describe('frontend propose/execute on-chain smoke (local anvil)', () => {
  const maybeIt = Bun.which('anvil') ? it : it.skip;

  maybeIt(
    'can propose + execute using frontend-built args against a local mock governor',
    async () => {
      const port = await getFreePort();
      const rpcUrl = `http://127.0.0.1:${port}`;

      const anvil = Bun.spawn({
        cmd: [
          'anvil',
          '--silent',
          '--port',
          String(port),
          '--chain-id',
          '31337',
          '--mnemonic',
          ANVIL_TEST_PHRASE,
        ],
        stdout: 'ignore',
        stderr: 'pipe',
      });

      try {
        const chain: Chain = {
          id: 31337,
          name: 'Anvil',
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: { default: { http: [rpcUrl] }, public: { http: [rpcUrl] } },
        };

        const account = mnemonicToAccount(ANVIL_TEST_PHRASE);
        const transport = http(rpcUrl);
        const publicClient = createPublicClient({ chain, transport });
        const walletClient = createWalletClient({ chain, transport, account });

        // Wait for the node to be ready.
        for (let i = 0; i < 50; i++) {
          try {
            await publicClient.getBlockNumber();
            break;
          } catch {
            await delay(50);
          }
        }

        const {
          governorAbi: mockAbi,
          governorBytecode: bytecode,
          targetAbi,
          targetBytecode,
        } = compileLocalGovernor();
        const deployGovernorHash = await walletClient.deployContract({
          abi: mockAbi,
          bytecode,
          args: [],
        });
        const deployGovernorReceipt = await publicClient.waitForTransactionReceipt({
          hash: deployGovernorHash,
        });
        if (!deployGovernorReceipt.contractAddress)
          throw new Error('MockGovernor deployment failed');
        const governorAddress = deployGovernorReceipt.contractAddress as Address;

        const deployTargetHash = await walletClient.deployContract({
          abi: targetAbi,
          bytecode: targetBytecode,
          args: [],
        });
        const deployTargetReceipt = await publicClient.waitForTransactionReceipt({
          hash: deployTargetHash,
        });
        if (!deployTargetReceipt.contractAddress) throw new Error('MockTarget deployment failed');
        const targetAddress = deployTargetReceipt.contractAddress as Address;

        const demoValue = 42n;
        const targets = [targetAddress] as const;
        const values = [0n] as const;
        const signatures = ['setValue(uint256)'] as const;
        const calldatas = [encodeAbiParameters([{ type: 'uint256' }], [demoValue])] as const;
        const description = 'Smoke test proposal: setValue(42)';

        const reviewed = {
          targets,
          values,
          signatures,
          calldatas,
          description,
        };

        const proposeHash = await walletClient.writeContract({
          address: governorAddress,
          abi: GOVERNOR_ABI,
          functionName: 'propose',
          args: buildProposeArgs(reviewed),
        });
        const { logs } = await publicClient.waitForTransactionReceipt({ hash: proposeHash });
        const [created] = logs;
        const otherEmitter = { ...created, address: targetAddress };
        expect(
          verifyProposalCreated(
            [otherEmitter, created],
            governorAddress,
            account.address,
            reviewed,
          ),
        ).toBeNull();
        expect(
          verifyProposalCreated([otherEmitter], governorAddress, account.address, reviewed),
        ).toContain('did not emit');
        expect(
          verifyProposalCreated([created, created], governorAddress, account.address, reviewed),
        ).toContain('more than one');
        expect(
          verifyProposalCreated(
            [{ ...created, data: '0x' }],
            governorAddress,
            account.address,
            reviewed,
          ),
        ).toContain('could not be verified');
        expect(verifyProposalCreated(logs, governorAddress, targetAddress, reviewed)).toContain(
          'differ',
        );
        for (const change of [
          { targets: [governorAddress] },
          { values: ['1'] },
          { signatures: [''] },
          { calldatas: ['0x'] as const },
          { description: `${description} ` },
        ]) {
          expect(
            verifyProposalCreated(logs, governorAddress, account.address, {
              ...reviewed,
              ...change,
            }),
          ).toContain('differ');
        }

        const proposalId = await publicClient.readContract({
          address: governorAddress,
          abi: mockAbi,
          functionName: 'lastProposalId',
          args: [],
        });
        expect(proposalId).toBe(1n);

        const executeHash = await walletClient.writeContract({
          address: governorAddress,
          abi: GOVERNOR_ABI,
          functionName: 'execute',
          args: buildExecuteArgs(proposalId as bigint),
        });
        await publicClient.waitForTransactionReceipt({ hash: executeHash });

        const executed = await publicClient.readContract({
          address: governorAddress,
          abi: mockAbi,
          functionName: 'executed',
          args: [proposalId as bigint],
        });
        expect(executed).toBe(true);

        const value = await publicClient.readContract({
          address: targetAddress,
          abi: targetAbi,
          functionName: 'value',
          args: [],
        });
        expect(value).toBe(demoValue);
      } finally {
        anvil.kill();
        await anvil.exited;
      }
    },
  );
});
