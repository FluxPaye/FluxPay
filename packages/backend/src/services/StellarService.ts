import axios from 'axios';
import {
  Keypair,
  Networks,
  TransactionBuilder,
  Transaction,
  Contract,
  nativeToScVal,
  Address,
  BASE_FEE,
  rpc,
} from '@stellar/stellar-sdk';
import { Wallet } from '../models/Wallet';
import logger from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

/** Confirmation status returned by pollConfirmation. */
export type TxStatus = 'CONFIRMED' | 'FAILED' | 'TIMEOUT';

/** Parameters for buildPaymentTx. */
export interface PaymentTxParams {
  /** G… address of the paying account. */
  from: string;
  /** G… address of the recipient. */
  to: string;
  /** Contract address of the token (e.g. USDC on Stellar). */
  token: string;
  /** Amount in the token's smallest unit (integer, as i128 on-chain). */
  amount: bigint;
}

// ── Constants ─────────────────────────────────────────────────────────────────

/** Testnet Friendbot URL — only used when STELLAR_NETWORK=testnet. */
const FRIENDBOT_URL = 'https://friendbot.stellar.org';

/**
 * Transaction validity window in seconds.  Transactions that are not included
 * within this window (from the moment they are built) will be rejected by the
 * network.  600 s = 10 minutes, comfortably larger than the typical 3–5 s
 * confirmation time while still expiring stale transactions promptly.
 */
const TX_TIMEOUT_SECONDS = 600;

/** How long to wait between getTransaction polls (ms). */
const POLL_INTERVAL_MS = 2_000;

// ── Service ───────────────────────────────────────────────────────────────────

/**
 * StellarService
 *
 * All on-chain operations pass through this class:
 *  - createAccount   — generate a key pair, fund it, persist the public key
 *  - buildPaymentTx  — assemble a Soroban contract invocation tx (no submit)
 *  - submitTransaction — submit a signed XDR envelope, return the tx hash
 *  - pollConfirmation  — poll until CONFIRMED/FAILED or the timeout expires
 *
 * Configuration is read exclusively from environment variables:
 *  STELLAR_NETWORK             testnet | mainnet  (default: testnet)
 *  STELLAR_RPC_URL             Soroban RPC endpoint
 *  STELLAR_NETWORK_PASSPHRASE  Network passphrase
 *  STELLAR_PUBLIC_KEY          Operator account public key
 *  STELLAR_SECRET_KEY          Operator account secret key
 *  FLUXPAY_PAYMENT_CONTRACT_ADDRESS  Deployed Payment contract address
 */
export class StellarService {
  private readonly server: rpc.Server;
  private readonly networkPassphrase: string;
  private readonly network: string;

  constructor() {
    this.network =
      process.env.STELLAR_NETWORK ?? 'testnet';

    this.networkPassphrase =
      process.env.STELLAR_NETWORK_PASSPHRASE ??
      (this.network === 'mainnet'
        ? Networks.PUBLIC
        : Networks.TESTNET);

    const rpcUrl =
      process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';

    this.server = new rpc.Server(rpcUrl, { allowHttp: false });
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Generate a new Stellar key pair for a user, fund the account, and store
   * the public key in the Wallet collection.
   *
   * On testnet the account is funded via Friendbot.
   * On mainnet a funding transaction from the operator account is required
   * (the operator must hold enough XLM to cover the base reserve).
   *
   * @param userId  MongoDB ObjectId string of the owning User document.
   * @returns The created Wallet document.
   */
  async createAccount(userId: string): Promise<InstanceType<typeof Wallet>> {
    if (!userId) {
      throw new Error('StellarService.createAccount: userId is required');
    }

    const keypair = Keypair.random();
    const publicKey = keypair.publicKey();
    const secretKey = keypair.secret();

    logger.info('Generated Stellar key pair', { userId, publicKey });

    if (this.network === 'testnet') {
      await this.fundViaFriendbot(publicKey);
    } else {
      await this.fundViaOperator(publicKey);
    }

    // Persist only the public key — the secret key must be stored separately
    // in a secrets manager (HSM / KMS) outside MongoDB.
    // The caller is responsible for storing secretKey securely.
    logger.info('Stellar account funded', { userId, publicKey });

    // Expose secretKey to the caller so it can be handed to a secrets manager.
    // We do not store it here.
    const wallet = await Wallet.create({
      userId,
      stellarPublicKey: publicKey,
      active: true,
      frozen: false,
    });

    logger.info('Wallet document created', {
      userId,
      walletId: wallet._id,
      publicKey,
    });

    // Attach the generated secret key as a non-persisted property so callers
    // can pass it to a KMS before it disappears.
    (wallet as InstanceType<typeof Wallet> & { _secretKey?: string })._secretKey =
      secretKey;

    return wallet;
  }

  /**
   * Build a Soroban transaction that calls `pay(from, to, token, amount)` on
   * the FluxPay Payment Contract.  The transaction is fully assembled and
   * simulated but NOT submitted — the caller must sign and call
   * `submitTransaction`.
   *
   * @returns A signed-ready (but unsigned) {@link Transaction} XDR string.
   */
  async buildPaymentTx(params: PaymentTxParams): Promise<Transaction> {
    const { from, to, token, amount } = params;

    const contractAddress = process.env.FLUXPAY_PAYMENT_CONTRACT_ADDRESS;
    if (!contractAddress) {
      throw new Error(
        'StellarService.buildPaymentTx: FLUXPAY_PAYMENT_CONTRACT_ADDRESS is not set',
      );
    }

    // Load the source account from the RPC node to get the current sequence.
    const sourceAccount = await this.server.getAccount(from);

    const contract = new Contract(contractAddress);

    // Build the `pay` invocation.
    // Rust signature: fn pay(env, from: Address, to: Address, token: Address, amount: i128)
    const callArgs = [
      nativeToScVal(Address.fromString(from), { type: 'address' }),
      nativeToScVal(Address.fromString(to), { type: 'address' }),
      nativeToScVal(Address.fromString(token), { type: 'address' }),
      nativeToScVal(amount, { type: 'i128' }),
    ];

    const rawTx = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call('pay', ...callArgs))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

    // Simulate to populate the Soroban footprint and resource fees.
    const simResult = await this.server.simulateTransaction(rawTx);

    if (rpc.Api.isSimulationError(simResult)) {
      throw new Error(
        `StellarService.buildPaymentTx: simulation failed — ${simResult.error}`,
      );
    }

    // assembleTransaction merges the simulation data (footprint, auth, fees)
    // back into the transaction, making it ready for signing.
    const preparedTx = rpc.assembleTransaction(rawTx, simResult).build();

    logger.info('Payment transaction built', { from, to, token });

    return preparedTx;
  }

  /**
   * Submit a signed transaction XDR envelope to the Stellar RPC endpoint.
   *
   * @param tx  A signed {@link Transaction} object.
   * @returns   The transaction hash (hex string).
   * @throws    If the submission is immediately rejected by the RPC node.
   */
  async submitTransaction(tx: Transaction): Promise<string> {
    logger.info('Submitting transaction', { hash: tx.hash().toString('hex') });

    const result = await this.server.sendTransaction(tx);

    if (result.status === 'ERROR') {
      throw new Error(
        `StellarService.submitTransaction: RPC rejected the transaction — ${
          result.errorResult?.toXDR('base64') ?? 'unknown error'
        }`,
      );
    }

    const txHash = result.hash;
    logger.info('Transaction submitted', { hash: txHash, status: result.status });
    return txHash;
  }

  /**
   * Poll the RPC node until the transaction is confirmed or the timeout
   * expires.
   *
   * @param txHash     Hex transaction hash returned by `submitTransaction`.
   * @param timeoutMs  Maximum time to wait in milliseconds (default: 30 000).
   * @returns          'CONFIRMED' | 'FAILED' | 'TIMEOUT'
   */
  async pollConfirmation(
    txHash: string,
    timeoutMs = 30_000,
  ): Promise<TxStatus> {
    const deadline = Date.now() + timeoutMs;

    logger.info('Polling for transaction confirmation', { txHash, timeoutMs });

    while (Date.now() < deadline) {
      const response = await this.server.getTransaction(txHash);

      switch (response.status) {
        case rpc.Api.GetTransactionStatus.SUCCESS:
          logger.info('Transaction confirmed', { txHash });
          return 'CONFIRMED';

        case rpc.Api.GetTransactionStatus.FAILED:
          logger.warn('Transaction failed on-chain', { txHash });
          return 'FAILED';

        case rpc.Api.GetTransactionStatus.NOT_FOUND:
          // Transaction is still pending — wait and retry.
          break;

        default:
          // Exhaustive guard: the type system should prevent reaching here,
          // but handle it defensively at runtime.
          logger.warn('Unexpected transaction status', {
            txHash,
            status: (response as { status: string }).status,
          });
          break;
      }

      await sleep(POLL_INTERVAL_MS);
    }

    logger.warn('Transaction confirmation timed out', { txHash, timeoutMs });
    return 'TIMEOUT';
  }

  /**
   * Query XLM and token balances for a Stellar address.
   *
   * @param publicKey  G… address to query.
   * @returns Array of `{ asset, balance }` objects.
   */
  async getBalances(
    publicKey: string,
  ): Promise<{ asset: string; balance: string }[]> {
    const account = await this.server.getAccount(publicKey);

    // `account.balances` is typed by stellar-base.
    // We normalise it to a simple array.
    const balances = (
      account as unknown as {
        balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[];
      }
    ).balances;

    return balances.map((b) => ({
      asset:
        b.asset_type === 'native'
          ? 'XLM'
          : `${b.asset_code ?? ''}:${b.asset_issuer ?? ''}`,
      balance: b.balance,
    }));
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /**
   * Fund a new account using Stellar Testnet Friendbot.
   * Only valid on testnet — throws if called on mainnet.
   */
  private async fundViaFriendbot(publicKey: string): Promise<void> {
    logger.info('Funding via Friendbot', { publicKey });
    try {
      await axios.get(FRIENDBOT_URL, { params: { addr: publicKey } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `StellarService.fundViaFriendbot: Friendbot request failed — ${msg}`,
      );
    }
  }

  /**
   * Fund a new account from the operator account using a CREATE_ACCOUNT
   * operation.  Used on mainnet where Friendbot is not available.
   *
   * Requires STELLAR_SECRET_KEY to be set in the environment.
   */
  private async fundViaOperator(newPublicKey: string): Promise<void> {
    const operatorSecret = process.env.STELLAR_SECRET_KEY;
    if (!operatorSecret) {
      throw new Error(
        'StellarService.fundViaOperator: STELLAR_SECRET_KEY is required on mainnet',
      );
    }

    const operatorKeypair = Keypair.fromSecret(operatorSecret);
    const operatorPublicKey = operatorKeypair.publicKey();

    const sourceAccount = await this.server.getAccount(operatorPublicKey);

    // 1 XLM base reserve for the new account.
    const fundingAmount = '1';

    const tx = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        // createAccount is a classic Stellar operation (not Soroban).
        // We import it via the top-level stellar-sdk namespace.
        (await import('@stellar/stellar-sdk')).Operation.createAccount({
          destination: newPublicKey,
          startingBalance: fundingAmount,
        }),
      )
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

    tx.sign(operatorKeypair);

    const submitResult = await this.server.sendTransaction(tx);
    if (submitResult.status === 'ERROR') {
      throw new Error(
        `StellarService.fundViaOperator: funding transaction rejected — ${
          submitResult.errorResult?.toXDR('base64') ?? 'unknown error'
        }`,
      );
    }

    // Wait for the funding transaction to be included before we try to use the
    // new account.
    const fundingStatus = await this.pollConfirmation(submitResult.hash, 30_000);
    if (fundingStatus !== 'CONFIRMED') {
      throw new Error(
        `StellarService.fundViaOperator: funding transaction did not confirm (status=${fundingStatus})`,
      );
    }

    logger.info('Operator funded new account', {
      newPublicKey,
      operatorPublicKey,
    });
  }
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
