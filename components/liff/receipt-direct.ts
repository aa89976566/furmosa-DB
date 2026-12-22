import { takeReceiptLaunch } from './receipt-entry';
import { openCollectedReceipt } from './receipt-document';

const launch = takeReceiptLaunch();
if (launch && !launch.primary) void openCollectedReceipt(launch);
