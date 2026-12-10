import logger from '../utils/logger';

/**
 * ContractService
 *
 * Builds and submits Soroban contract invocations for the
 * FluxPay Payment and Settlement contracts.
 *
 * Contract addresses are read from environment variables:
 *   FLUXPAY_PAYMENT_CONTRACT_ADDRESS
 *   FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS
 *
 * TODO: Implement using @stellar/stellar-sdk SorobanRpc client.
 */
export class ContractService {
  private readonly paymentContractAddress: string;
  private readonly settlementContractAddress: string;

  constructor() {
    this.paymentContractAddress =
      process.env.FLUXPAY_PAYMENT_CONTRACT_ADDRESS ?? '';
    this.settlementContractAddress =
      process.env.FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS ?? '';
  }

  /**
   * Invoke the Payment contract `pay()` function.
   * Returns the on-chain payment reference.
   * TODO: build Soroban invocation transaction and submit.
   */
  async pay(params: {
    from: string;
    to: string;
    token: string;
    amount: bigint;
  }): Promise<string> {
    logger.info('ContractService.pay called (not yet implemented)', params);
    throw new Error('Not implemented');
  }

  /**
   * Query payment status from the Payment contract.
   * TODO: implement read-only Soroban simulation.
   */
  async getPaymentStatus(_paymentRef: string): Promise<string> {
    logger.info('ContractService.getPaymentStatus called (not yet implemented)');
    throw new Error('Not implemented');
  }

  /**
   * Invoke the Settlement contract `record()` function.
   * Returns the on-chain settlement reference.
   * TODO: implement.
   */
  async recordSettlement(params: {
    paymentRef: string;
    amount: bigint;
    currency: string;
  }): Promise<string> {
    logger.info('ContractService.recordSettlement called (not yet implemented)', params);
    throw new Error('Not implemented');
  }

  /**
   * Invoke the Settlement contract `settle()` function.
   * TODO: implement.
   */
  async settle(_settlementRef: string): Promise<void> {
    logger.info('ContractService.settle called (not yet implemented)');
    throw new Error('Not implemented');
  }
}
