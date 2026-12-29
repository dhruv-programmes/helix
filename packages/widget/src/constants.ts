import type {
  INGEST_KEY_HEADER as ContractHeader,
  INGEST_LIMITS as ContractLimits,
  INGEST_PREFIX as ContractPrefix,
} from "@helix/contracts";

// Copies of the protocol constants. Importing the values would pull zod into every customer's page;
// test/build.test.ts proves they match the contract.
export const INGEST_PREFIX: typeof ContractPrefix = "/ingest/v1";
export const INGEST_KEY_HEADER: typeof ContractHeader = "x-helix-key";
export const INGEST_LIMITS: typeof ContractLimits = {
  screenshotBytes: 8 * 1024 * 1024,
  fileBytes: 10 * 1024 * 1024,
  files: 5,
  recordingBytes: 12 * 1024 * 1024,
  payloadBytes: 1024 * 1024,
  diagnostics: 500,
};

/** Marks everything the widget draws, so diagnostics and recordings leave it out. */
export const WIDGET_ATTRIBUTE = "data-helix-widget";
