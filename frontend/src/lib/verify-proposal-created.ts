import {
  type Address,
  type Log,
  decodeEventLog,
  encodeAbiParameters,
  getAbiItem,
  isAddressEqual,
  toEventSelector,
} from 'viem';
import { GOVERNOR_ABI } from '../config/abis';
import type { ProposeLike } from './write-actions';

const createdEvent = getAbiItem({ abi: GOVERNOR_ABI, name: 'ProposalCreated' });
const createdTopic = toEventSelector(createdEvent);

export function verifyProposalCreated(
  logs: readonly Pick<Log, 'address' | 'topics' | 'data'>[],
  governor: Address,
  proposer: Address,
  reviewed: ProposeLike,
) {
  const events = logs.filter(
    (log) => isAddressEqual(log.address, governor) && log.topics[0] === createdTopic,
  );
  if (!events.length) return 'The governor did not emit a ProposalCreated event.';
  if (events.length > 1) return 'The governor emitted more than one ProposalCreated event.';

  try {
    const [event] = events;
    const { args } = decodeEventLog({ abi: [createdEvent], ...event });
    const expected = encodeAbiParameters(createdEvent.inputs, [
      args.id,
      proposer,
      reviewed.targets,
      reviewed.values.map(BigInt),
      reviewed.signatures,
      reviewed.calldatas,
      args.startBlock,
      args.endBlock,
      reviewed.description,
    ]);
    if (expected.toLowerCase() === event.data.toLowerCase()) return null;
    return 'The proposer or proposal details differ from what you reviewed.';
  } catch {
    return 'The governor’s ProposalCreated event could not be verified.';
  }
}
