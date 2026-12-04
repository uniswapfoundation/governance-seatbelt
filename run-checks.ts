/**
 * @notice Script to run checks for a specific proposal ID
 */

import { execFileSync } from 'node:child_process';
import { getAddress } from 'viem';
import { mainnet } from 'viem/chains';
import ALL_CHECKS from './checks';
import { generateAndSaveReports } from './presentation/report';
import type {
  AllCheckResults,
  CheckCoverage,
  CoverageData,
  CoverageMetadata,
  Message,
  ProposalData,
  ProposalEvent,
  SimulationConfig,
  SimulationResult,
  TenderlySimulation,
} from './types.d';
import { supportsL2Checks } from './utils/chains/capabilities';
import { mergeAllCheckResults } from './utils/check-results';
import { runChecksWithTimeouts } from './utils/check-runner';
import {
  CHECKS_GLOBAL_TIMEOUT_MS,
  CHECK_TIMEOUT_MS,
  CHECK_TIMEOUT_OVERRIDES_MS,
} from './utils/check-timeout-constants';
import { getChainConfig, getClientForChain, publicClient } from './utils/clients/client';
import { prepareManagedAccess } from './utils/clients/managed-access';
import { handleCrossChainSimulations, simulate } from './utils/clients/tenderly';
import { DAO_NAME, GOVERNOR_ADDRESS, REPORTS_OUTPUT_DIRECTORY } from './utils/constants';
import {
  getGovernor,
  getProposalIds,
  getTimelock,
  inferGovernorType,
} from './utils/contracts/governor';
import { PROPOSAL_STATES } from './utils/contracts/governor-bravo';

/**
 * Patterns that indicate a check skipped execution (for heuristic fallback)
 */
const SKIP_PATTERNS = [
  /^skipped/i,
  /^No .+ detected$/i,
  /^No .+ found$/i,
  /^No .+ to analyze/i,
  /not applicable/i,
  /skipped for L2/i,
  /verification skipped/i,
  /No L2 targets found/i,
  /only the timelock and governor/i,
];

/**
 * Infer if a check was skipped based on info messages (heuristic fallback)
 */
function inferSkipFromInfo(info: Message[]): string | null {
  if (info.length === 0) return null;

  // Only infer a skip if *all* messages look like a skip/not-applicable signal.
  // This avoids false positives for checks that legitimately run but include
  // some "not applicable" informational rows (e.g. EOAs in verification checks).
  const allSkipLike = info.every((msg) => SKIP_PATTERNS.some((pattern) => pattern.test(msg)));
  if (!allSkipLike) return null;

  return info[0] ?? null;
}

/**
 * Get git metadata for coverage tracking
 */
function getGitMetadata(): { commitHash: string; branch: string } {
  try {
    const commitHash = execFileSync('git', ['rev-parse', 'HEAD']).toString().trim();
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD']).toString().trim();
    return { commitHash, branch };
  } catch {
    return { commitHash: 'unknown', branch: 'unknown' };
  }
}

/**
 * Get tool versions for coverage tracking
 */
function getToolVersions(): { solcVersion?: string; slitherVersion?: string } {
  let solcVersion: string | undefined;
  let slitherVersion: string | undefined;

  try {
    const solcOutput = execFileSync('solc', ['--version']).toString();
    solcVersion = solcOutput.match(/Version: ([\d.]+)/)?.[1];
  } catch {
    // solc not available
  }

  try {
    slitherVersion = execFileSync('slither', ['--version']).toString().trim();
  } catch {
    // slither not available
  }

  return { solcVersion, slitherVersion };
}

/**
 * Get runtime versions for coverage tracking
 */
function getRuntimeVersions(): {
  bunVersion?: string;
  nodeVersion?: string;
  pythonVersion?: string;
  runnerOs?: string;
} {
  let bunVersion: string | undefined;
  let nodeVersion: string | undefined = process.version;
  let pythonVersion: string | undefined;

  try {
    bunVersion = execFileSync('bun', ['--version']).toString().trim();
  } catch {
    // bun not available
  }

  try {
    nodeVersion = execFileSync('node', ['--version']).toString().trim();
  } catch {
    // node not available; keep process.version fallback
  }

  try {
    pythonVersion = execFileSync('python3', ['--version']).toString().trim();
  } catch {
    // python not available
  }

  return {
    bunVersion,
    nodeVersion,
    pythonVersion,
    runnerOs: process.env.RUNNER_OS ?? process.platform,
  };
}

/**
 * Build coverage metadata
 */
export function buildCoverageMetadata(): CoverageMetadata {
  const git = getGitMetadata();
  const tools = getToolVersions();
  const runtime = getRuntimeVersions();
  return {
    gitCommitHash: git.commitHash,
    gitBranch: git.branch,
    timestamp: new Date().toISOString(),
    solcVersion: tools.solcVersion,
    slitherVersion: tools.slitherVersion,
    bunVersion: runtime.bunVersion,
    nodeVersion: runtime.nodeVersion,
    pythonVersion: runtime.pythonVersion,
    runnerOs: runtime.runnerOs,
  };
}

/**
 * Build coverage data from check results
 */
export function buildCoverageFromResults(
  results: AllCheckResults,
  metadata: CoverageMetadata,
  chainId?: number,
): CoverageData {
  const checks: CheckCoverage[] = [];
  let ran = 0;
  let skipped = 0;
  let failed = 0;
  let inferredSkips = 0;

  for (const [checkId, check] of Object.entries(results)) {
    const { name, result } = check;
    let status: 'ran' | 'skipped' | 'failed' = 'ran';
    let skipReason: string | undefined;
    let wasInferred = false;

    if (result.skipped) {
      // Explicit skip
      status = 'skipped';
      skipReason = result.skipped.reason;
      skipped++;
    } else if (result.errors.length > 0) {
      // Check failed
      status = 'failed';
      failed++;
    } else {
      // Apply heuristic fallback for non-updated checks
      const inferredSkip = inferSkipFromInfo(result.info);
      if (inferredSkip) {
        status = 'skipped';
        skipReason = inferredSkip;
        wasInferred = true;
        skipped++;
        inferredSkips++;
        console.log(`[Coverage] Inferred skip for ${checkId}: ${inferredSkip}`);
      } else {
        ran++;
      }
    }

    checks.push({
      checkId,
      checkName: name,
      status,
      skipReason,
      wasInferred,
      chainId,
    });
  }

  return {
    metadata,
    checks,
    summary: {
      total: checks.length,
      ran,
      skipped,
      failed,
      inferredSkips,
    },
  };
}

/**
 * Run checks for a specific chain simulation
 */
export async function runChecksForChain(
  proposal: ProposalEvent,
  sim: TenderlySimulation,
  deps: ProposalData,
  chainId: number,
  allL2Simulations?: SimulationResult['destinationJobResults'],
  config?: SimulationConfig,
): Promise<AllCheckResults> {
  const chainConfig = getChainConfig(chainId);

  // Run all checks with chain-specific configuration
  const depsWithConfig = {
    ...deps,
    chainConfig,
  };

  // For L2 checks, pass all L2 simulations
  const l2Simulations =
    chainId !== mainnet.id && allL2Simulations
      ? allL2Simulations.flatMap((jobResult) =>
          jobResult.stepResults
            .filter((step) => step.status === 'success' && step.sim)
            .map((step) => ({ chainId: jobResult.chainId, sim: step.sim! })),
        )
      : undefined;

  const checkGovernorFunding =
    chainId === mainnet.id &&
    config?.governorType === 'bravo' &&
    config.type !== 'executed' &&
    config.governorAddress.toLowerCase() === '0x408ed6354d4973f66138c91495f2f2fcbd8724c3' &&
    proposal.values.some((value) => value > 0n);

  const checksToRun = {
    ...(checkGovernorFunding && { checkValueRequired: ALL_CHECKS.checkValueRequired }),
    checkStateChanges: ALL_CHECKS.checkStateChanges,
    checkLogs: ALL_CHECKS.checkLogs,
    checkProxyResolution: ALL_CHECKS.checkProxyResolution,
    checkPermissionDiff: ALL_CHECKS.checkPermissionDiff,
    checkEthBalanceChanges: ALL_CHECKS.checkEthBalanceChanges,
    checkTreasuryMovement: ALL_CHECKS.checkTreasuryMovement,
    checkDecodeCalldata: ALL_CHECKS.checkDecodeCalldata,
    checkTargetsVerifiedOnBlockExplorer: ALL_CHECKS.checkTargetsVerifiedOnBlockExplorer,
    checkTouchedContractsVerifiedOnBlockExplorer:
      ALL_CHECKS.checkTouchedContractsVerifiedOnBlockExplorer,
    checkTargetsNoSelfdestruct: ALL_CHECKS.checkTargetsNoSelfdestruct,
    checkTouchedContractsNoSelfdestruct: ALL_CHECKS.checkTouchedContractsNoSelfdestruct,
    checkSolc: ALL_CHECKS.checkSolc,
    checkSlither: ALL_CHECKS.checkSlither,
  };

  return await runChecksWithTimeouts(checksToRun, proposal, sim, depsWithConfig, l2Simulations, {
    globalTimeoutMs: CHECKS_GLOBAL_TIMEOUT_MS,
    defaultPerCheckTimeoutMs: CHECK_TIMEOUT_MS,
    perCheckTimeoutOverridesMs: CHECK_TIMEOUT_OVERRIDES_MS,
  });
}

/**
 * @notice Run checks for a specific proposal ID
 */
async function main() {
  // Validate inputs
  if (!GOVERNOR_ADDRESS) throw new Error('Must provide a GOVERNOR_ADDRESS');
  if (!DAO_NAME) throw new Error('Must provide a DAO_NAME');

  await prepareManagedAccess();

  // Get governor type and contract
  const governorType = await inferGovernorType(GOVERNOR_ADDRESS);

  // Set the proposal ID to check - default to latest proposal if no argument provided
  let proposalId: bigint;
  if (process.argv[2]) {
    // If a proposal ID is provided, use it
    proposalId = BigInt(process.argv[2]);
  } else {
    // Get the latest proposal ID
    const latestBlock = await publicClient.getBlock();
    if (!latestBlock.number) throw new Error('Failed to get latest block number');

    const proposalIds = await getProposalIds(governorType, GOVERNOR_ADDRESS, latestBlock.number);
    if (proposalIds.length === 0) {
      throw new Error('No proposals found for this governor');
    }

    // Get the latest proposal ID (highest number)
    proposalId = proposalIds.reduce((latest: bigint, current: bigint) =>
      current > latest ? current : latest,
    );
    console.log(`No proposal ID provided, defaulting to latest proposal: ${proposalId}`);
  }
  const governor = getGovernor(governorType, GOVERNOR_ADDRESS);

  // Get proposal state to determine simulation type
  const state = await governor.read.state([proposalId]);
  const stateStr = String(state) as keyof typeof PROPOSAL_STATES;
  const isExecuted = PROPOSAL_STATES[stateStr] === 'Executed';
  const simType = isExecuted ? 'executed' : 'proposed';

  console.log(
    `Running checks for ${DAO_NAME} proposal ${proposalId} (${PROPOSAL_STATES[stateStr]})...`,
  );

  // Create simulation config
  const config: SimulationConfig = {
    type: simType,
    daoName: DAO_NAME,
    governorAddress: getAddress(GOVERNOR_ADDRESS),
    governorType,
    proposalId,
  };

  // Generate the proposal data and dependencies needed by checks
  const proposalData: ProposalData = {
    governor,
    timelock: await getTimelock(governorType, governor.address),
    publicClient,
    chainConfig: getChainConfig(mainnet.id),
    targets: [], // Will be populated from simulation
    touchedContracts: [], // Will be populated from simulation
  };

  // Run source simulation
  const sourceResult = await simulate(config);

  // Handle cross-chain execution jobs
  const finalResult = await handleCrossChainSimulations(sourceResult);

  // Run checks for source chain
  const sourceChecks = await runChecksForChain(
    finalResult.proposal,
    finalResult.sim,
    proposalData,
    mainnet.id,
    finalResult.destinationJobResults,
    config,
  );

  // Run checks for destination chains if any
  const destinationChecks: Record<number, AllCheckResults> = {};
  if (finalResult.destinationJobResults) {
    for (const destSim of finalResult.destinationJobResults) {
      if (destSim.status !== 'success') continue;

      if (!supportsL2Checks(destSim.chainId)) {
        console.log(
          `[run-checks][L2_CHECK_SKIP] Skipping destination checks for unsupported chain ${destSim.chainId}.`,
        );
        continue;
      }

      try {
        const l2Deps: ProposalData = {
          ...proposalData,
          publicClient: getClientForChain(destSim.chainId),
          chainConfig: getChainConfig(destSim.chainId),
        };
        for (const step of destSim.stepResults) {
          if (step.status !== 'success' || !step.sim) continue;

          const checkResults = await runChecksForChain(
            finalResult.proposal,
            step.sim,
            l2Deps,
            destSim.chainId,
            finalResult.destinationJobResults,
          );
          destinationChecks[destSim.chainId] = destinationChecks[destSim.chainId]
            ? mergeAllCheckResults(destinationChecks[destSim.chainId], checkResults)
            : checkResults;
        }
      } catch (error) {
        console.error(
          `[run-checks][L2_CHECK_FAILURE] Failed to run L2 checks for chain ${destSim.chainId}; continuing without destination checks for this chain.`,
          error,
        );
      }
    }
  }

  // Fetch full block data for start and end blocks
  const [startBlock, endBlock] = await Promise.all([
    finalResult.proposal.startBlock <= (finalResult.latestBlock.number ?? 0n)
      ? publicClient.getBlock({ blockNumber: finalResult.proposal.startBlock })
      : null,
    finalResult.proposal.endBlock <= (finalResult.latestBlock.number ?? 0n)
      ? publicClient.getBlock({ blockNumber: finalResult.proposal.endBlock })
      : null,
  ]);

  // Construct the blocks object
  const blocks = {
    current: finalResult.latestBlock,
    start: startBlock,
    end: endBlock,
  };

  // Build coverage data - include mainnet and all L2 chains
  const coverageMetadata = buildCoverageMetadata();
  const coverage = buildCoverageFromResults(sourceChecks, coverageMetadata, mainnet.id);

  // Merge L2 check coverage into the main coverage
  for (const [chainIdStr, destResults] of Object.entries(destinationChecks)) {
    const chainId = Number(chainIdStr);
    const l2Coverage = buildCoverageFromResults(destResults, coverageMetadata, chainId);

    // Append L2 checks to the main coverage
    coverage.checks.push(...l2Coverage.checks);

    // Aggregate summary totals
    coverage.summary.total += l2Coverage.summary.total;
    coverage.summary.ran += l2Coverage.summary.ran;
    coverage.summary.skipped += l2Coverage.summary.skipped;
    coverage.summary.failed += l2Coverage.summary.failed;
    coverage.summary.inferredSkips += l2Coverage.summary.inferredSkips;
  }

  // Ensure every destination chain appears in coverage, even when checks did not run.
  const coveredChainIds = new Set(Object.keys(destinationChecks).map((id) => Number(id)));
  const simsByChain = new Map<
    number,
    Array<NonNullable<SimulationResult['destinationJobResults']>[number]>
  >();

  for (const destinationSim of finalResult.destinationJobResults ?? []) {
    const list = simsByChain.get(destinationSim.chainId) ?? [];
    list.push(destinationSim);
    simsByChain.set(destinationSim.chainId, list);
  }

  for (const [chainId, chainSims] of simsByChain.entries()) {
    if (coveredChainIds.has(chainId)) continue;

    let status: 'skipped' | 'failed' = 'skipped';
    let skipReason: string | undefined;

    const failures = chainSims.filter((sim) => sim.status === 'failure');
    const skips = chainSims.filter((sim) => sim.status === 'skipped');
    const successes = chainSims.filter((sim) => sim.status === 'success');

    if (failures.length > 0) {
      status = 'failed';
      const reasons = failures.map((sim) => sim.error).filter(Boolean);
      skipReason = reasons.length > 0 ? reasons.join(' | ') : 'Destination simulation failed.';
    } else if (!supportsL2Checks(chainId)) {
      status = 'skipped';
      skipReason = `L2 checks are not supported for chain ${chainId}.`;
    } else if (skips.length > 0) {
      status = 'skipped';
      const reasons = skips.map((sim) => sim.error).filter(Boolean);
      skipReason = reasons.length > 0 ? reasons.join(' | ') : 'Destination job skipped.';
    } else if (successes.length > 0) {
      status = 'failed';
      skipReason = 'Destination job succeeded but no L2 checks were recorded for this chain.';
    } else {
      status = 'skipped';
      skipReason = 'No destination job result was available for this chain.';
    }

    coverage.checks.push({
      checkId: 'crossChainDestination',
      checkName: 'Cross-chain destination execution status',
      status,
      skipReason,
      chainId,
    });

    coverage.summary.total += 1;
    if (status === 'skipped') coverage.summary.skipped += 1;
    else coverage.summary.failed += 1;
  }

  // Log coverage summary
  console.log(
    `[Coverage] Total: ${coverage.summary.total}, Ran: ${coverage.summary.ran}, Skipped: ${coverage.summary.skipped}, Failed: ${coverage.summary.failed}`,
  );
  if (coverage.summary.inferredSkips > 0) {
    console.log(
      `[Coverage] Warning: ${coverage.summary.inferredSkips} skips were inferred via heuristic`,
    );
  }

  // Generate reports
  const dir = `./${REPORTS_OUTPUT_DIRECTORY}/${config.daoName}/${config.governorAddress}`;
  await generateAndSaveReports({
    governorType,
    blocks,
    proposal: finalResult.proposal,
    checks: sourceChecks,
    outputDir: dir,
    governorAddress: config.governorAddress,
    destinationJobResults: finalResult.destinationJobResults,
    destinationChecks,
    executor: finalResult.executor,
    proposalCreatedBlock: finalResult.proposalCreatedBlock,
    proposalExecutedBlock: finalResult.proposalExecutedBlock,
    chainId: proposalData.chainConfig.chainId,
    simulationType: simType,
    simulation: finalResult.sim,
    coverage,
    daoName: config.daoName,
    contracts: finalResult.sim?.contracts,
  });
}

// Only run main if this file is executed directly, not when imported
if (import.meta.main) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
