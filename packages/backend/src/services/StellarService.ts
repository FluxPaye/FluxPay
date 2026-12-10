import logger from '../utils/logger';

/**
 * StellarService
 *
 * Handles all communication with the Stellar network:
 * - Account creation and funding (testnet)
 * - Transaction building and submission
 * - Balance queries
 *
 * TODO: Implement using @stellar/stellar-sdk
 */
export class StellarService {
  private readonly rpcUrl: string;
  private readonly networkPassphrase: string;

  constructor() {
    this.rpcUrl = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
    this.networkPassphrase =
      process.env.STELLAR_NETWORK_PASSPHRASE ?? 'Test SDF Network ; September 2015';
  }

  /**
   * Create a new Stellar key pair for a user wallet.
   * Returns the public key; the secret key must be stored securely.
   * TODO: implement key generation and secure storage.
   */
  async createWallet(): Promise<{ publicKey: string; secretKey: string }> {
    logger.info('StellarService.createWallet called (not yet implemented)');
    throw new Error('Not implemented');
  }

  /**
   * Query the XLM and token balances for a Stellar address.
   * TODO: implement using Stellar RPC.
   */
  async getBalances(_publicKey: string): Promise<{ asset: string; balance: string }[]> {
    logger.info('StellarService.getBalances called (not yet implemented)');
    throw new Error('Not implemented');
  }

  /**
   * Submit a pre-built XDR transaction envelope to the Stellar network.
   * Returns the transaction hash on success.
   * TODO: implement using Stellar RPC.
   */
  async submitTransaction(_xdr: string): Promise<string> {
    logger.info('StellarService.submitTransaction called (not yet implemented)');
    throw new Error('Not implemented');
  }
}
