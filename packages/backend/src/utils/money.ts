/**
 * Amount parsing and unit conversion for user-supplied fiat/token amounts.
 *
 * WhatsApp users type amounts in many shapes — "100", "$100", "1,000.50",
 * "-5", "abc". Every amount that reaches MongoDB or the Stellar network
 * passes through `parseAmount` first, so validation lives in exactly one
 * place.
 */

/** Default ceiling for a single fiat deposit, in whole currency units. */
const DEFAULT_MAX_AMOUNT = 100_000;

/** Decimals used by Stellar token contracts for USDC-style amounts. */
export const STELLAR_TOKEN_DECIMALS = 7;

/**
 * Thrown when a user-supplied amount cannot be accepted. The message is
 * worded for direct display to the user in WhatsApp.
 */
export class InvalidAmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAmountError';
  }
}

/**
 * Validate and normalise a user-supplied amount string.
 *
 * Accepted input: optional currency decoration ("$", "usd"), digit grouping
 * commas, and whitespace — e.g. "$1,000.50" → "1000.50".
 *
 * Rejected input: non-numeric text, negative values, zero, more than two
 * decimal places, and values above the configured maximum.
 *
 * @returns The canonical decimal string with exactly two decimals
 *          (e.g. `"1000.50"`), suitable for storage in MongoDB.
 * @throws  {InvalidAmountError} with a user-facing message on bad input.
 */
export function parseAmount(
  raw: string,
  opts?: { max?: number }
): string {
  const max = opts?.max ?? DEFAULT_MAX_AMOUNT;

  const cleaned = raw
    .trim()
    .replace(/[\s,$]/g, '')
    .replace(/^usd/i, '');

  if (cleaned === '') {
    throw new InvalidAmountError(
      'Please enter an amount, for example 100 or 250.50.'
    );
  }

  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    throw new InvalidAmountError(
      'That does not look like a valid amount. Please enter a number, for example 100.'
    );
  }

  const [intPart, fracPart = ''] = cleaned.replace('-', '').split('.');

  if (fracPart.length > 2) {
    throw new InvalidAmountError(
      'Please enter an amount with at most two decimal places, for example 100.50.'
    );
  }

  const cents =
    Number(intPart) * 100 + Number(fracPart.padEnd(2, '0') || '0');

  if (cents <= 0) {
    throw new InvalidAmountError(
      'The amount must be greater than zero. Please enter a positive amount.'
    );
  }

  if (cents > max * 100) {
    throw new InvalidAmountError(
      `That amount is above the current limit of ${max.toLocaleString('en-US')}. Please enter a smaller amount.`
    );
  }

  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/**
 * Convert a canonical decimal string (as produced by {@link parseAmount})
 * into the integer base-unit `bigint` expected by Soroban `i128` amount
 * arguments (USDC-style tokens use 7 decimals).
 *
 * @param amount    Canonical decimal string, e.g. `"100.50"`.
 * @param decimals  Token decimals (default: 7).
 */
export function toBaseUnits(
  amount: string,
  decimals: number = STELLAR_TOKEN_DECIMALS
): bigint {
  const [intPart, fracPart = ''] = amount.split('.');
  const fraction = fracPart.padEnd(decimals, '0').slice(0, decimals);
  return BigInt(intPart + fraction);
}
