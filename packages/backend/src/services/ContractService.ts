import {
  Address,
  Contract,
  Keypair,
  Networks,
  rpc,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import logger from '../utils/logger';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Default fee in stroops used as the inclusion-fee floor. */
const BASE_FEE = '100';

/** How long (seconds) the transaction remains valid after construction. */
const TX_TIMEOUT_SECONDS = 30;

/** How many times to poll getTransaction before giving up. */
const POLL_RETRIES = 30;

/** Milliseconds between each getTransaction poll. */
const POLL_INTERVAL_MS = 1_000;

// ── Typed responses ───────────────────────────────────────────────────────────

/** Status values returned by the Payment contract `status()` function. */
export type PaymentStatus = 'Pending' | 'Completed' | 'Failed';

/** Status values returned by the Settlement contract `settle()` function. */
export type SettlementStatus = 'Pending' | 'Processing' | 'Settled' | 'Failed';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Convert a 64-character hex string to the `xdr.ScVal` bytes representation
 * expected by the Soroban `BytesN<32>` type.
 */
function hexToScValBytes(hex: string): xdr.ScVal {
  const buf = Buffer.from(hex, 'hex');
  if (buf.length !== 32) {
    throw new Error(
      `Expected a 32-byte hex string (64 chars), got ${buf.length} bytes`
    );
  }
  return xdr.ScVal.scvBytes(buf);
}

/**
 * Extract the 32-byte payload from a `BytesN<32>` ScVal and encode it as a
 * lowercase hex string.  Used to convert the payment/settlement references
 * returned by the contracts into a stable string key.
 */
function scValBytesToHex(val: xdr.ScVal): string {
  const raw = scValToNative(val) as Buffer | Uint8Array;
  return Buffer.from(raw).toString('hex');
}

// ── Service ───────────────────────────────────────────────────────────────────

/**
 * ContractService
 *
 * Encapsulates all Soroban contract invocations for FluxPay.
 *
 * Environment variables consumed:
 *   FLUXPAY_PAYMENT_CONTRACT_ADDRESS    — C-prefixed Stellar contract ID
 *   FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS — C-prefixed Stellar contract ID
 *   STELLAR_RPC_URL                     — Soroban RPC endpoint
 *   STELLAR_NETWORK_PASSPHRASE          — network passphrase
 *   STELLAR_SECRET_KEY                  — operator keypair used to sign txns
 */
export class ContractService {
  private readonly paymentContract: Contract;
  private readonly settlementContract: Contract;
  private readonly server: rpc.Server;
  private readonly networkPassphrase: string;
  private readonly operatorKeypair: Keypair;

  constructor() {
    const paymentAddress =
      process.env.FLUXPAY_PAYMENT_CONTRACT_ADDRESS ?? '';
    const settlementAddress =
      process.env.FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS ?? '';

    if (!paymentAddress) {
      throw new Error(
        'Missing required env var: FLUXPAY_PAYMENT_CONTRACT_ADDRESS'
      );
    }
    if (!settlementAddress) {
      throw new Error(
        'Missing required env var: FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS'
      );
    }

    const secretKey = process.env.STELLAR_SECRET_KEY ?? '';
    if (!secretKey) {
      throw new Error('Missing required env var: STELLAR_SECRET_KEY');
    }

    this.paymentContract = new Contract(paymentAddress);
    this.settlementContract = new Contract(settlementAddress);

    const rpcUrl =
      process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
    this.server = new rpc.Server(rpcUrl, { allowHttp: false });

    this.networkPassphrase =
      process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;

    this.operatorKeypair = Keypair.fromSecret(secretKey);
  }

  // ── Payment Contract ────────────────────────────────────────────────────────

  /**
   * Invoke `pay()` on the Payment Contract.
   *
   * Transfers `amount` units of `token` from `from` to `to` on-chain.
   * The operator account signs on behalf of the custodial `from` address
   * (source-account authorisation).
   *
   * @param from   - Stellar G-address of the sender
   * @param to     - Stellar G-address of the recipient
   * @param token  - Stellar G-address of the token/asset contract
   * @param amount - Transfer amount in the token's base unit
   * @returns      - 64-character hex payment reference
   */
  async pay(
    from: string,
    to: string,
    token: string,
    amount: bigint
  ): Promise<string> {
    logger.info('ContractService.pay', {
      from,
      to,
      token,
      amount: amount.toString(),
    });

    const args = [
      Address.fromString(from).toScVal(),
      Address.fromString(to).toScVal(),
      Address.fromString(token).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ];

    const retval = await this.invokeContractFunction(
      this.paymentContract,
      'pay',
      args
    );

    const paymentRef = scValBytesToHex(retval);
    logger.info('ContractService.pay succeeded', { paymentRef });
    return paymentRef;
  }

  /**
   * Invoke `status()` on the Payment Contract (read-only simulation).
   *
   * @param paymentRef - 64-character hex payment reference
   * @returns          - `PaymentStatus` string
   */
  async getPaymentStatus(paymentRef: string): Promise<PaymentStatus> {
    logger.info('ContractService.getPaymentStatus', { paymentRef });

    const args = [hexToScValBytes(paymentRef)];

    const retval = await this.simulateContractFunction(
      this.paymentContract,
      'status',
      args
    );

    const status = this.extractEnumVariant(retval) as PaymentStatus;
    logger.info('ContractService.getPaymentStatus succeeded', {
      paymentRef,
      status,
    });
    return status;
  }

  // ── Settlement Contract ─────────────────────────────────────────────────────

  /**
   * Invoke `record()` on the Settlement Contract.
   *
   * Records a settlement obligation after payment confirmation.
   * The operator keypair must be the authorised settlement operator.
   *
   * @param paymentRef - 64-character hex payment reference from `pay()`
   * @param amount     - Settlement amount in the token's base unit
   * @param currency   - ISO-4217 or token currency code, max 10 characters
   * @returns          - 64-character hex settlement reference
   */
  async recordSettlement(
    paymentRef: string,
    amount: bigint,
    currency: string
  ): Promise<string> {
    logger.info('ContractService.recordSettlement', {
      paymentRef,
      amount: amount.toString(),
      currency,
    });

    if (currency.length > 10) {
      throw new Error(
        `currency "${currency}" exceeds the 10-character Soroban Symbol limit`
      );
    }

    const args = [
      hexToScValBytes(paymentRef),
      nativeToScVal(amount, { type: 'i128' }),
      nativeToScVal(currency, { type: 'symbol' }),
    ];

    const retval = await this.invokeContractFunction(
      this.settlementContract,
      'record',
      args
    );

    const settlementRef = scValBytesToHex(retval);
    logger.info('ContractService.recordSettlement succeeded', { settlementRef });
    return settlementRef;
  }

  /**
   * Invoke `settle()` on the Settlement Contract.
   *
   * Marks the settlement obligation as completed on-chain.
   * The operator keypair must be the authorised settlement operator.
   *
   * @param settlementRef - 64-character hex settlement reference
   */
  async settleObligation(settlementRef: string): Promise<void> {
    logger.info('ContractService.settleObligation', { settlementRef });

    const args = [hexToScValBytes(settlementRef)];

    await this.invokeContractFunction(
      this.settlementContract,
      'settle',
      args
    );

    logger.info('ContractService.settleObligation succeeded', { settlementRef });
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /**
   * Build, simulate, sign, submit, and confirm a Soroban transaction that
   * invokes a mutating contract function.
   *
   * @returns The `xdr.ScVal` return value from the confirmed transaction.
   */
  private async invokeContractFunction(
    contract: Contract,
    method: string,
    args: xdr.ScVal[]
  ): Promise<xdr.ScVal> {
    // Load the operator's current sequence number from the network.
    const account = await this.server.getAccount(
      this.operatorKeypair.publicKey()
    );

    // Build the unsigned transaction.
    const unsignedTx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

    // Simulate to get footprint, auth entries, and resource fee.
    const simResult = await this.server.simulateTransaction(unsignedTx);

    if (rpc.Api.isSimulationError(simResult)) {
      throw new Error(
        `Contract simulation failed for ${method}: ${simResult.error}`
      );
    }

    if (rpc.Api.isSimulationRestore(simResult)) {
      // Automatic restoration (Protocol 23+) is handled by assembleTransaction,
      // but log a warning so operators know the archived-entry path was hit.
      logger.warn(
        'ContractService: simulation returned a restore preamble — ' +
          'ledger entries may have been archived',
        { method }
      );
    }

    // Assemble the transaction with the simulated soroban data and auth entries.
    const preparedTx = rpc.assembleTransaction(
      unsignedTx,
      simResult
    ).build();

    // Sign with the operator keypair.
    preparedTx.sign(this.operatorKeypair);

    // Submit to the network.
    const sendResponse = await this.server.sendTransaction(preparedTx);

    if (sendResponse.status === 'ERROR') {
      throw new Error(
        `Transaction submission failed for ${method}: ` +
          `${sendResponse.errorResult?.toXDR('base64') ?? 'unknown error'}`
      );
    }

    // Poll until confirmed.
    const txHash = sendResponse.hash;
    const confirmed = await this.pollTransaction(txHash, method);

    // Extract the return value from the confirmed transaction metadata.
    return this.extractReturnValue(confirmed, method);
  }

  /**
   * Simulate a read-only contract call and return the value from the
   * simulation result without submitting a transaction to the network.
   */
  private async simulateContractFunction(
    contract: Contract,
    method: string,
    args: xdr.ScVal[]
  ): Promise<xdr.ScVal> {
    const account = await this.server.getAccount(
      this.operatorKeypair.publicKey()
    );

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

    const simResult = await this.server.simulateTransaction(tx);

    if (rpc.Api.isSimulationError(simResult)) {
      throw new Error(
        `Contract simulation failed for ${method}: ${simResult.error}`
      );
    }

    const retval = simResult.result?.retval;
    if (!retval) {
      throw new Error(
        `Contract simulation for ${method} returned no value`
      );
    }

    return retval;
  }

  /**
   * Poll `getTransaction` until the transaction reaches a terminal state or
   * the retry budget is exhausted.
   */
  private async pollTransaction(
    hash: string,
    method: string
  ): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
    for (let attempt = 0; attempt < POLL_RETRIES; attempt++) {
      await sleep(POLL_INTERVAL_MS);

      const response = await this.server.getTransaction(hash);

      if (
        response.status === rpc.Api.GetTransactionStatus.SUCCESS
      ) {
        return response as rpc.Api.GetSuccessfulTransactionResponse;
      }

      if (
        response.status === rpc.Api.GetTransactionStatus.FAILED
      ) {
        throw new Error(
          `Transaction failed on-chain for ${method} (hash: ${hash})`
        );
      }

      // NOT_FOUND means the network has not yet processed it — keep polling.
      logger.debug('ContractService: waiting for transaction', {
        hash,
        attempt: attempt + 1,
      });
    }

    throw new Error(
      `Transaction not confirmed after ${POLL_RETRIES} attempts ` +
        `for ${method} (hash: ${hash})`
    );
  }

  /**
   * Pull the Soroban return value out of a confirmed transaction response.
   *
   * The return value lives in the `resultMetaXdr` field of the confirmed
   * transaction. Protocol 23+ uses `v4`; earlier protocols use `v3`.
   */
  private extractReturnValue(
    response: rpc.Api.GetSuccessfulTransactionResponse,
    method: string
  ): xdr.ScVal {
    const meta = response.resultMetaXdr;
    if (!meta) {
      throw new Error(
        `No resultMetaXdr in confirmed transaction for ${method}`
      );
    }

    // The Soroban return value lives inside V3 sorobanMeta.
    const sorobanMeta = meta.v3()?.sorobanMeta();

    if (!sorobanMeta) {
      throw new Error(
        `Transaction for ${method} has no Soroban metadata`
      );
    }

    return sorobanMeta.returnValue();
  }

  /**
   * Extract the enum variant name from a Soroban `ScVal` that represents a
   * `contracttype` enum.
   *
   * Soroban encodes unit enum variants as `scvVec([scvSymbol("VariantName")])`.
   * Falls back to `scValToNative` for data-carrying variants.
   */
  private extractEnumVariant(val: xdr.ScVal): string {
    // Unit enum variants: scvVec with a single scvSymbol element.
    if (val.switch().name === 'scvVec') {
      const items = val.vec();
      if (items && items.length >= 1) {
        const sym = items[0];
        if (sym.switch().name === 'scvSymbol') {
          return sym.sym().toString();
        }
      }
    }

    // Fallback: use scValToNative and pick the first key of the resulting object.
    const native = scValToNative(val);
    if (typeof native === 'string') return native;
    if (native !== null && typeof native === 'object') {
      const keys = Object.keys(native as Record<string, unknown>);
      if (keys.length > 0) return keys[0];
    }

    throw new Error(
      `Could not extract enum variant from ScVal: ${JSON.stringify(native)}`
    );
  }
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
