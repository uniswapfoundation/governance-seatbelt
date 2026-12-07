# @uniswap/governance-seatbelt

This repository contains tools that make on-chain governance safer,
including automated scripts that apply checks to live proposals to allow
for better informed voting.

## Quick Start

### 1. Setup

```bash
# Install root + frontend dependencies
bun run setup

```

Team users do not need an `.env` file. The first simulation asks for your Seatbelt
access code once and remembers it privately on your computer. Ask your team for the code.
QuickNode and explorer credentials stay on the managed relay.

### 2. Run a test simulation

```bash
# Run a simple simulation to verify setup
SIM_NAME=uni-transfer bun start
```

To run the Robinhood Chain protocol-fee proposal fixture, use:

```bash
SIM_NAME=robinhood-fee-activation bun start
```

Reports are saved to `reports/` folder.

### QuickNode simulation

Seatbelt uses QuickNode for all simulations, including executed-transaction replay.
By default, requests go through the existing Seatbelt relay using your saved access code.
Simulation logic, checks, reports, and the frontend still run locally. Both workflows stay the same:

```bash
SIM_NAME=my-proposal bun run propose                 # local report, then click Share
bun start --proposal-json proposal.json             # GovKit JSON input
bun upload --publish                               # CLI report link
```

The code is stored with owner-only permissions under `~/.config/seatbelt/` (or
`$XDG_CONFIG_HOME/seatbelt/`). A revoked code prompts again on the next interactive run.
Run once interactively before using the managed service in unattended local scripts.
Operators: see [managed access setup](docs/MANAGED_ACCESS.md).

For your own infrastructure or CI, copy `.env.example` and set `QUICKNODE_RPC_URL`
plus each destination's `*_RPC_URL` and explorer credentials. An explicit Ethereum endpoint
selects direct-provider mode for every chain; missing destinations do not use the relay.
Legacy provider variables are not used.
There is no Tenderly or public-node fallback. A missing endpoint fails that chain explicitly.

Each endpoint must support historical `debug_traceCall`, `debug_traceTransaction`, `callTracer`
with logs, `prestateTracer`, and state/block overrides. Chain availability and these methods
must be checked on your QuickNode account before enabling a destination.

Storage overrides are encoded locally from verified Solidity source and compiler storage
layouts. This requires explorer source access and downloads the exact compiler from Solidity's
official distribution into `cache/compilers/`. For encoding, a recognized Solidity source hash may differ after explorer flattening; executable code and compiler version must still match. Report labels retain strict metadata verification in a separate cache. Unsupported layouts fail explicitly. OZ draft coverage is the 4.7-style timer layout, tested with 4.7.3; other layouts require separate support.

Trace requests are paced at 20 per second per endpoint in each process. HTTP 429 and JSON-RPC -32009 responses receive up to three retries with bounded backoff. Exhausted token probes remain unavailable in the report.

RPC results are cached separately in `cache/rpc-v11/`. Reports retain calls, events, storage changes,
and safety checks. Reverts produce failed reports; reverted call effects are excluded. Native transfers come from committed call traces; standard ERC20 transfers
come from events. Transfers alone are not balance accounting. No detected transfers does not prove balances are unchanged; USD estimates use DefiLlama prices matched by chain and token address.
The treasury check highlights measured treasury changes. A separate asset balance check lists all detected balance changes, with before/after balances and coverage details collapsed in the UI. It lists the account/asset pairs checked, failed reads, and unobserved coverage, and compares token event net amounts with measured deltas. It reads native pre/post state and probes detected tokens with `balanceOf` before and after hypothetical execution, including carried overrides. It reports differences from Transfer events, unavailable reads, and exact decimal amounts. Only observed accounts and detected tokens are covered; rebases affecting unseen holders are not exhaustively enumerated. Token balance snapshots for historical transaction replay remain unavailable because block-level reads cannot prove exact transaction state. Native caller deltas include unsponsored execution fees; supported gas sponsorship is excluded from measured balances. Price quotes must be within one hour of simulation time, have at least 90% source confidence, and match token decimals. Missing or rejected quotes stay unavailable. Treasury decrease and account-increase thresholds warn on priced amounts; incomplete valuations never claim a complete total. Decreases include internal treasury movements and execution fees, not only transfers leaving the treasury.

Unavailable token metadata is shown as raw units. Prices on unmapped chains and Tenderly debugger links are
unavailable. Contract-source overrides are unsupported. Drafts and destination calls preserve the pinned block base fee. Their default gas price equals that base fee (zero priority tip); legacy blocks use the first transaction's gas price and require an explicit price if the block is empty. Explicit gas prices are respected without changing the block base fee. The synthetic governor executor and designated Wormhole receiver executor receive a gas allowance. Clients that debit the gas budget upfront receive exactly that budget for hypothetical destination execution, preserving callers’ EVM-visible balances; unused gas refunds are removed from carried state. OP clients that skip the debit receive no extra funding. See the treasury verification notes below for tested chains and fee-state limits. Other real bridge caller and target balances are not overridden. An allowance cannot supply missing transaction value. Wormhole receiver simulations reject nonzero message value until bridge funding is modeled. Future inclusion fees are not predicted. Existing bridge simulations retain
their authorization and delivery assumptions; an execution success does not prove bridge delivery.

Run local execution coverage or opt into a configured Ethereum endpoint:

```bash
bun test tests/rpc-simulation.integration.test.ts
RUN_RPC_INTEGRATION_TESTS=1 bun test tests/rpc-simulation.live.test.ts
```

### 2a. Run the opt-in live BNB legacy Wormhole validation

```bash
# Load local RPC / explorer env first if your shell has not already done so
set -a; source .env; set +a

# Confirm the legacy BNB Wormhole receiver assumptions still match live chain state
bun run test:wormhole:bnb-legacy:live
```

This check is intentionally opt-in. It validates the BNB authority ownership, confirms the
modern receiver getters still revert, and verifies the legacy sequence storage slot remains
readable onchain.

### 3. View results in the frontend

```bash
# Run simulation and start the frontend UI
SIM_NAME=uni-transfer bun run propose
```

Open http://localhost:3000 to view the simulation results.

### 4. Create your own simulation

Copy `sims/uni-transfer.sim.ts` as a template:

```bash
cp sims/uni-transfer.sim.ts sims/my-proposal.sim.ts
# Edit my-proposal.sim.ts with your proposal details
SIM_NAME=my-proposal bun run propose
```

### 5. Check an existing on-chain proposal

```bash
# Check a specific Uniswap proposal by ID
./run-proposal.sh 94

# Or for other DAOs, set environment variables
DAO_NAME=Compound GOVERNOR_ADDRESS=0xc0Da02939E1441F497fd74F78cE7Decb17B66529 bun run check-proposal 43
```

## Reports

Every few hours a GitHub workflow is run which simulates all proposals for each DAO defined in [`governance-checks.yaml`](https://github.com/Uniswap/governance-seatbelt/blob/main/.github/workflows/governance-checks.yaml).
Reports for each proposal are saved as Markdown files associated with the workflow run.
To view the reports, navigate to this repo's [Actions](https://github.com/Uniswap/governance-seatbelt/actions), select a workflow, and download the attached artifacts.
This will download a zip file containing all reports, where you can find the report you're interested in and open it in your favorite markdown viewer.
Soon, alternative viewing options will be available so you don't need to download the files.

If running the simulations locally, you can find the reports in the `reports` folder.

Some notes on the outputs of reports:

- If a transaction reverts, that will be reported in the state changes section
- State changes and events around the proposal execution process, such as the `ExecuteTransaction` event and `queuedTransactions` state changes, are omitted from reports to reduce noise
- Slither analysis for the timelock, governor proxy, and governor implementation is skipped to reduce noise in the output. Note that skipping analysis for the implementation on historical proposals requires an archive node, and a warning will be shown if archive data is required not available
- Native transfers are reported separately from measured before/after balance changes for observed accounts and detected tokens
- Permission changes (ownership transfers, role grants/revokes, timelock admin changes) are detected and surfaced as warnings, and also emitted as structured data in `structuredReport.permissionsDiff`

## Caching

ABI lookup uses the chain's configured explorer first (normally Etherscan), then Blockscout
where a fallback endpoint is configured, then Sourcify. Blockscout fallback is configured for
Ethereum, Optimism, Arbitrum, Base, Unichain, and Arc; chains already using Blockscout or Tempo
keep their primary provider. Missing verification, provider errors, or invalid responses allow
the next provider to run. Successful ABIs are cached, including their provider for call technical
details. Existing ABI-only caches display no provider until refreshed.

Set `BLOCKSCOUT_API_KEY` to a free [Blockscout PRO API key](https://dev.blockscout.com/)
to use the authenticated Arc endpoint. Arc's public endpoint may return a Cloudflare challenge.
The key is sent only to `api.blockscout.com` in an authorization header. Other chains keep their
public Blockscout endpoints; PRO chain coverage and free-plan availability vary.
For Governance Checks in GitHub Actions, configure the `BLOCKSCOUT_API_KEY` repository secret.

This fallback serves call and event decoding, including proxy implementations. It does not
supply storage-slot labels or change the separate verification-status and contract-name checks.
If no ABI is available, the existing signature/Tenderly decoding and raw-data display remain.

Seatbelt writes a local `cache/` directory to reduce repeated calls to external services (block explorers, Sourcify, etc.). This is used both locally and in CI (the Governance Checks workflow caches `cache/` between runs).

- `cache/abis/`: ABI JSON and its provider; older ABI-only cache files remain readable
- `cache/verification/`: contract verification status (Sourcify / block explorer)
- `cache/contract-names/`: contract names fetched from the block explorer (used when Tenderly metadata is missing)

Cache refresh behavior:
- Verification results are re-checked over time (unverified entries expire after ~24h; verified entries after ~30d)
- Contract-name entries expire after ~30d
- Stale cache entries are deleted opportunistically when read

## Structured Report JSON

When running simulations locally, Seatbelt writes `public/simulation-results.json` for the frontend. The `report.structuredReport` object is a stable, machine-readable representation of the report.

For the full JSON schema (including cross-chain preview fields) and consumer guidance, see `docs/API.md`.

### `structuredReport.permissionsDiff`

If present, this is an array of permission changes detected during the simulation. Each entry has a `kind` plus additional fields:

- `ownership_transferred`: `{ contractAddress, previous?, next, via }`
- `role_granted` / `role_revoked`: `{ contractAddress, role: { id, name }, account, sender }`
- `timelock_admin_changed` / `timelock_pending_admin_changed`: `{ contractAddress, previous?, next, via }`

## Proposing via Frontend

This repository also includes a frontend application that allows you to visualize simulation results and create proposals.

### Running the Frontend

To run the frontend with simulation results:

0. Install dependencies (once per clone):

   ```sh
   bun run setup
   ```

1. Provide simulation results (choose one):

   ```sh
   # Run a real simulation (team access code requested once)
   SIM_NAME=uni-transfer bun run sim
   ```

2. Start the frontend:

   ```sh
   bun run propose
   ```

3. Or do both in one command:

   ```sh
   # Run specific simulation and start frontend
   SIM_NAME=uni-transfer bun run propose
   ```

The frontend will be available at `http://localhost:3000`.

#### Frontend safety limits (artifact hardening)

The frontend reads `frontend/public/simulation-results.json` via `GET /api/simulation-results`.
To avoid accidentally wedging the dev server/browser with oversized artifacts, the API enforces a max file size
(override with `SIMULATION_RESULTS_MAX_BYTES`). By default, the API also omits the markdown payload from the
response (sets `report.markdownReport` to `""`); pass `?includeMarkdown=1` to include it.
If you deploy the frontend publicly, add platform-level rate limiting + error-rate monitoring for `/api/*`.

### Local E2E propose/execute demo (Anvil)

For a quick, deterministic end-to-end demo of the **wallet propose → execute** wiring (without Tenderly):

```sh
bun run e2e:local
```

This will:
- start an Anvil chain on `http://127.0.0.1:8545` (chain id `31337`)
- deploy a mock governor + target contract
- write `frontend/public/simulation-results.json` with a real proposal payload
- start the frontend dev server configured to use that local chain

In the browser:
1. Open `http://localhost:3000/action`
2. In your wallet, switch to **Localhost 31337** (RPC `http://127.0.0.1:8545`)
3. Click **Propose** and confirm the tx
4. In another terminal: `bun run e2e:local:set-proposed`
5. Reload `/action`, then click **Execute**

Notes:
- If port `8545` is already in use, the script will error unless you set `E2E_LOCAL_ALLOW_FALLBACK_PORT=1`.
- WalletConnect options in RainbowKit require `NEXT_PUBLIC_PROJECT_ID`.

### Creating Proposals

The frontend allows you to:

1. View simulation results including state changes, events, and checks the same way reports are visualized
2. Connect your wallet to sign and submit proposals using the proposal data

### Environment setup

The frontend reads the repository-root `.env` and `frontend/.env.local`. A variable set in the shell or in `frontend/.env.local` wins over the same variable in the root `.env`. Create `frontend/.env.local` from the example [.env.local](/frontend/.env.local.example) when you need a value the root `.env` does not give, such as `NEXT_PUBLIC_PROJECT_ID`.

The action pages pick their RPC URL in this order:

1. `NEXT_PUBLIC_RPC_URL`, the local-chain override that `bun run e2e:local` sets, when it is set.
2. `/api/rpc`, the frontend's own server route, when `QUICKNODE_RPC_URL` is set (see [Header-authenticated providers](#header-authenticated-providers)).
3. `NEXT_PUBLIC_MAINNET_RPC_URL`, when it is set.
4. `https://eth.llamarpc.com`.

If the root `.env` sets `QUICKNODE_RPC_URL`, the action pages need no RPC setting in `frontend/.env.local`. Remove any `NEXT_PUBLIC_RPC_URL` from `frontend/.env.local` to use `/api/rpc`.

## Usage

### Adding DAOs to CI

To add a DAO to CI, submit a pull request that adds the desired `DAO_NAME` and `GOVERNOR_ADDRESS`
to the `matrix` section of `.github/workflows/governance-checks.yaml`.

Note that currently only Compound `GovernorBravo` and OpenZeppelin style governors are supported.

### Direct-provider Environment Setup

Only when supplying your own infrastructure or running CI, create `.env` with:

```sh
# Etherscan API Key, used when running Slither.
ETHERSCAN_API_KEY=yourEtherscanApiKey

# URL to your Ethereum mainnet RPC (required).
QUICKNODE_RPC_URL=yourMainnetRpcUrl

# URL to your Arbitrum mainnet RPC (required for cross-chain).
ARBITRUM_RPC_URL=yourArbitrumRpcUrl
ROBINHOOD_RPC_URL=yourRobinhoodRpcUrl

# Define the DAO name and the address of its governor.
DAO_NAME=Uniswap
GOVERNOR_ADDRESS=0x408ED6354d4973f66138C91495F2f2FCbd8724C3
```

#### Header-authenticated providers

Some providers authenticate by a request header instead of the URL. Set `RPC_HEADERS` in the same `.env` to a JSON array of `"name: value"` strings. It uses the format of Foundry's `FOUNDRY_ETH_RPC_HEADERS`, so you can copy that value across:

```sh
RPC_HEADERS='["x-api-key: yourApiKey"]'
```

If a value contains a literal `$`, write it as the JSON escape `\u0024`. The CLI's loader, Bun, expands `$NAME` in `.env` values even inside single quotes, and the frontend's loader does not, so a raw `$` can give the CLI and the frontend different headers.

The CLI sends these headers with every request to each configured `*_RPC_URL`, and with no request to the managed relay. A request that carries them follows no redirect, so the headers never reach a host other than the configured URL's: if a configured URL redirects, use the URL it redirects to. If `RPC_HEADERS` is malformed, or names a header name or value that HTTP does not allow, the CLI stops before its first RPC request with an error that names `RPC_HEADERS` and leaves out its value.

The frontend reads the same root `.env`: its server route `/api/rpc` forwards each request from the action pages to `QUICKNODE_RPC_URL` with the headers in `RPC_HEADERS`, and the browser receives neither value. [Environment setup](#environment-setup) gives the order in which the action pages pick their RPC URL.

### Publishing simulation artifacts (`bun upload`)

After running a simulation to generate `frontend/public/simulation-results.json` (see **Running Simulations** below), use the managed relay by default (no local Vercel setup required):

```bash
# Validate artifact only (no publish)
bun upload --validate-only

# Validate + publish via managed relay (default)
bun upload --publish
```

A successful publish returns relay response URLs (`publishId`, `deploymentUrl`, `artifactUrl`, `metadataUrl`, and `viewerUrl` when configured).

For share links, use:

- `<viewerUrl>/p/<publishId>` (preferred)
- `<viewerUrl>?artifact=<artifactUrl>` (automatic fallback if publish lookup is unavailable)

Notes:
- `artifactUrl` points to the published `simulation-results.json`.
- `deploymentUrl` (and its `/`) is the artifact deployment root and may render a publish landing page, not the canonical frontend viewer.

For complete publish docs (custom artifact paths, relay override, troubleshooting, and fallback guidance), see:

- `docs/PUBLISH_QUICKSTART.md` (primary user guide)
- `docs/PUBLISH_CONTRACT.md` (publish contract)
- `docs/PUBLISH_RELAY_OPS.md` (relay runtime/ops)

### Running Simulations

There are two modes of operation:

1. Run `bun start` to simulate and run checks on all Governor proposals.
2. Alternatively, create a file called `<analysisName>.sim.ts` and run a specific simulation with `SIM_NAME=analysisName bun start`. See the `*.sim.ts` files in the `sims` folder for examples.

When running either of those two modes locally, reports will be saved into a `reports/` folder in the root of the repository.
The specific path will be `./reports/${daoName}/${governorAddress}/${proposalId}.${extension}`.
The `reports/` folder is gitignored, so when searching for reports in this directory your editor may hide the files by default.

### Running Tests

To run the tests:

```sh
cd checks
bun test
```

Or to run a specific test file:

```sh
cd checks
bun test tests/check-eth-balance-changes.test.ts
```

Currently, there is a test for the ETH balance changes check, which verifies that the check correctly identifies and reports ETH transfers. As new checks are added or existing checks are modified, corresponding tests should be added to ensure their functionality. The test framework is set up to use Bun's built-in testing capabilities and can be extended to cover additional checks in the future.

## Using Seatbelt for Other DAOs

Seatbelt supports any Governor Bravo or OpenZeppelin Governor contract, making it suitable for governance safety analysis across the ecosystem.

### Setup for Other DAOs

To use Seatbelt with a different DAO:

1. **Fork this repository** to your organization
2. **Update environment variables** in your `.env` file:
   ```bash
   DAO_NAME=YourDAO
   GOVERNOR_ADDRESS=0x... # Your governor contract address
   ```
3. **Test the setup** with a known proposal:
   ```bash
   bun start
   ```

### Supported Governor Types

- **Governor Bravo**: Used by Compound, Uniswap, and many others
- **OpenZeppelin Governor**: Modern governor standard

The system automatically detects the governor type, so no manual configuration is needed.

### Example Configurations

**Compound:**
```bash
DAO_NAME=Compound
GOVERNOR_ADDRESS=0xc0Da02939E1441F497fd74F78cE7Decb17B66529

# Check all proposals
bun start

# Check specific proposal
bun run check-proposal 43
```

**Custom DAO:**
```bash
DAO_NAME=YourDAO
GOVERNOR_ADDRESS=0x... # Your governor address
bun start
```

### Custom Simulations

For hypothetical or new proposals, create a simulation file in `sims/`:

```typescript
// sims/my-proposal.sim.ts
export const config = {
  type: 'proposed', // or 'executed'
  daoName: 'Compound',
  governorAddress: '0xc0Da02939E1441F497fd74F78cE7Decb17B66529',
  governorType: 'bravo',
  // ... proposal details
};
```

Then run: `SIM_NAME=my-proposal bun start`

### GovKit JSON Exports

For proposal JSON exported from GovKit, pass the file directly:

```bash
bun run index.ts --proposal-json ./proposal.json
```

GovKit JSON is parsed as a new proposal simulation. Large wei values must be decimal strings so JavaScript does not lose precision:

```json
"values": ["0", "1000000000000000000"]
```

Small safe JSON numbers like `0` are accepted for compatibility, but unsafe large JSON numbers are rejected.

### Testing Setup

To verify your setup works:
```bash
# Test with existing simulation
SIM_NAME=compound-43 bun start
```

## Security

### Pre-commit Hooks

This repository uses Husky to run secretlint before each commit, preventing accidental secret leaks. Hooks install automatically when you run `bun install`.

### Reporting Vulnerabilities

See [SECURITY.md](SECURITY.md) for our security policy and vulnerability reporting process.

### Treasury and chain balances

Uniswap treasury checks use chain-specific governance accounts and protocol-fee TokenJars. See [verified treasury addresses](docs/uniswap-treasuries.md) for sources and limitations. Unknown chains are explicitly unconfigured. Configured accounts are measured at the pinned simulation state even if untouched, for native currency and detected tokens. This does not discover every token held by a treasury.

Arc's native USDC uses the DefiLlama USDC market quote, not a fixed $1 peg. Its ERC-20 interface is the same balance and is counted once. Arc trace calls refund gas without an upfront debit; Seatbelt removes that artificial refund and excludes synthetic gas funding. Verify against the real Arc RPC with `RUN_ARC_RPC_TESTS=1 bun test tests/rpc-arc.live.test.ts` (read-only simulations; requires `ARC_RPC_URL`).
