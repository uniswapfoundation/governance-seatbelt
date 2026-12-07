import { Button } from '@/components/ui/button';
import { AlertTriangleIcon, ArrowUpRightIcon, CheckCircle2Icon, XIcon } from 'lucide-react';

export function ProposalReceipt({
  warning,
  transactionUrl,
  blockNumber,
  onDismiss,
}: {
  warning: string | null;
  transactionUrl: string;
  blockNumber: bigint;
  onDismiss: () => void;
}) {
  const Icon = warning ? AlertTriangleIcon : CheckCircle2Icon;
  return (
    <div
      className={`rounded-b-xl border-t px-6 py-5 ${warning ? 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950' : 'bg-muted/40'}`}
    >
      <div className="flex items-start gap-3">
        <Icon
          aria-hidden="true"
          className={`mt-0.5 size-5 shrink-0 ${warning ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}`}
        />
        <div className="min-w-0 flex-1">
          <div role={warning ? 'alert' : 'status'}>
            <h3 className={`font-semibold ${warning ? 'text-red-900 dark:text-red-100' : ''}`}>
              {warning ? 'Proposal not verified' : 'Created proposal matches your review'}
            </h3>
            <p className="mt-1 text-sm leading-relaxed">
              {warning ?? `Transaction confirmed in block ${blockNumber.toLocaleString()}.`}
            </p>
          </div>
          <a
            href={transactionUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-1 text-sm font-medium underline underline-offset-4"
          >
            View mined transaction <ArrowUpRightIcon aria-hidden="true" className="size-4" />
          </a>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="-mr-2 -mt-1 size-8 shrink-0"
          aria-label="Dismiss transaction result"
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </div>
  );
}
