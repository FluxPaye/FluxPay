#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, contracterror, symbol_short, Address, BytesN, Env,
    Symbol,
};

// ── Ledger TTL constants ─────────────────────────────────────────────────────

/// Bump amount applied when reading a persistent entry so it stays live long
/// enough for callers to act on the result.
const LEDGER_BUMP_AMOUNT: u32 = 100_000;
/// Threshold below which the TTL is bumped; avoids a redundant write when the
/// entry already has plenty of life left.
const LEDGER_BUMP_THRESHOLD: u32 = 50_000;

// ── Contract errors ──────────────────────────────────────────────────────────

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(u32)]
pub enum ContractError {
    /// No settlement record exists for the supplied reference.
    SettlementNotFound = 1,
    /// Contract has already been initialised.
    AlreadyInitialised = 2,
    /// The settlement amount must be greater than zero.
    InvalidAmount = 3,
    /// The settlement cannot transition from its current status.
    InvalidStatusTransition = 4,
}

// ── Storage keys ────────────────────────────────────────────────────────────

const ADMIN: Symbol = symbol_short!("ADMIN");
const OPERATOR: Symbol = symbol_short!("OPERATOR");

// ── Data types ───────────────────────────────────────────────────────────────

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum SettlementStatus {
    Pending,
    Processing,
    Settled,
    Failed,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Settlement {
    pub payment_ref: BytesN<32>,
    pub amount: i128,
    pub currency: Symbol,
    pub status: SettlementStatus,
    pub recorded_at: u64,
    pub settled_at: u64,
}

#[contracttype]
pub enum DataKey {
    Settlement(BytesN<32>),
    SettlementNonce,
}

// ── Contract ─────────────────────────────────────────────────────────────────

#[contract]
pub struct SettlementContract;

#[contractimpl]
impl SettlementContract {
    /// Initialise with an admin and an authorised settlement operator.
    /// Must be called once after deployment.
    pub fn init(env: Env, admin: Address, operator: Address) -> Result<(), ContractError> {
        if env.storage().instance().has(&ADMIN) {
            return Err(ContractError::AlreadyInitialised);
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&OPERATOR, &operator);
        Ok(())
    }

    /// Record a settlement obligation after a confirmed payment.
    ///
    /// Only the authorised settlement operator may call this.
    /// Returns a unique settlement reference that the caller uses for subsequent
    /// `settle()` or `fail()` calls.
    /// Emits a `settlement_recorded` event.
    pub fn record(
        env: Env,
        payment_ref: BytesN<32>,
        amount: i128,
        currency: Symbol,
    ) -> Result<BytesN<32>, ContractError> {
        // ── Authorisation ────────────────────────────────────────────────────
        let operator: Address = env
            .storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised");
        operator.require_auth();

        // ── Validation ───────────────────────────────────────────────────────
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }

        // ── Generate a unique settlement reference ───────────────────────────
        // Composed from: ledger sequence (u32, 4 bytes) + nonce (u64, 8 bytes)
        // + first 8 bytes of payment_ref for extra uniqueness entropy.
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::SettlementNonce)
            .unwrap_or(0u64);
        env.storage()
            .instance()
            .set(&DataKey::SettlementNonce, &(nonce + 1));

        let mut ref_bytes = [0u8; 32];
        let seq = env.ledger().sequence(); // u32
        ref_bytes[..4].copy_from_slice(&seq.to_be_bytes());
        ref_bytes[4..12].copy_from_slice(&nonce.to_be_bytes());
        let pr_bytes = payment_ref.to_array();
        ref_bytes[12..20].copy_from_slice(&pr_bytes[..8]);
        let settlement_ref: BytesN<32> = BytesN::from_array(&env, &ref_bytes);

        // ── Persist ──────────────────────────────────────────────────────────
        let entry = Settlement {
            payment_ref: payment_ref.clone(),
            amount,
            currency: currency.clone(),
            status: SettlementStatus::Pending,
            recorded_at: env.ledger().timestamp(),
            settled_at: 0,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Settlement(settlement_ref.clone()), &entry);

        // ── Event: settlement_recorded ───────────────────────────────────────
        env.events().publish(
            (symbol_short!("stl_rec"), settlement_ref.clone()),
            (payment_ref, amount, currency),
        );

        Ok(settlement_ref)
    }

    /// Mark a settlement obligation as completed.
    ///
    /// Only the authorised settlement operator may call this.
    /// Transitions status from `Pending` or `Processing` → `Settled`.
    /// Emits a `settlement_completed` event.
    pub fn settle(
        env: Env,
        settlement_ref: BytesN<32>,
    ) -> Result<SettlementStatus, ContractError> {
        // ── Authorisation ────────────────────────────────────────────────────
        let operator: Address = env
            .storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised");
        operator.require_auth();

        // ── Load record ──────────────────────────────────────────────────────
        let key = DataKey::Settlement(settlement_ref.clone());

        if !env.storage().persistent().has(&key) {
            return Err(ContractError::SettlementNotFound);
        }

        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_BUMP_THRESHOLD, LEDGER_BUMP_AMOUNT);

        let mut entry: Settlement = env.storage().persistent().get(&key).unwrap();

        // Only Pending or Processing can transition to Settled.
        if entry.status != SettlementStatus::Pending
            && entry.status != SettlementStatus::Processing
        {
            return Err(ContractError::InvalidStatusTransition);
        }

        // ── Transition ───────────────────────────────────────────────────────
        entry.status = SettlementStatus::Settled;
        entry.settled_at = env.ledger().timestamp();
        env.storage().persistent().set(&key, &entry);

        // ── Event: settlement_completed ──────────────────────────────────────
        env.events().publish(
            (symbol_short!("stl_done"), settlement_ref),
            (env.ledger().timestamp(),),
        );

        Ok(SettlementStatus::Settled)
    }

    /// Mark a settlement as failed with a reason code.
    ///
    /// Only the authorised settlement operator may call this.
    /// Emits a `settlement_failed` event.
    pub fn fail(
        env: Env,
        settlement_ref: BytesN<32>,
        reason: Symbol,
    ) -> Result<(), ContractError> {
        // ── Authorisation ────────────────────────────────────────────────────
        let operator: Address = env
            .storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised");
        operator.require_auth();

        // ── Load record ──────────────────────────────────────────────────────
        let key = DataKey::Settlement(settlement_ref.clone());

        if !env.storage().persistent().has(&key) {
            return Err(ContractError::SettlementNotFound);
        }

        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_BUMP_THRESHOLD, LEDGER_BUMP_AMOUNT);

        let mut entry: Settlement = env.storage().persistent().get(&key).unwrap();

        // Any non-terminal status can transition to Failed.
        if entry.status == SettlementStatus::Settled {
            return Err(ContractError::InvalidStatusTransition);
        }

        // ── Transition ───────────────────────────────────────────────────────
        entry.status = SettlementStatus::Failed;
        env.storage().persistent().set(&key, &entry);

        // ── Event: settlement_failed ─────────────────────────────────────────
        env.events().publish(
            (symbol_short!("stl_fail"), settlement_ref),
            (reason,),
        );

        Ok(())
    }

    /// Query settlement status by its reference.
    ///
    /// Returns `ContractError::SettlementNotFound` for unknown references.
    /// Extends TTL on the persistent entry before returning.
    pub fn get_status(
        env: Env,
        settlement_ref: BytesN<32>,
    ) -> Result<SettlementStatus, ContractError> {
        let key = DataKey::Settlement(settlement_ref);

        if !env.storage().persistent().has(&key) {
            return Err(ContractError::SettlementNotFound);
        }

        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_BUMP_THRESHOLD, LEDGER_BUMP_AMOUNT);

        let entry: Settlement = env.storage().persistent().get(&key).unwrap();
        Ok(entry.status)
    }

    /// Retrieve the full settlement record by its reference.
    ///
    /// Returns `ContractError::SettlementNotFound` for unknown references.
    /// Extends TTL on the persistent entry before returning.
    pub fn get_settlement(
        env: Env,
        settlement_ref: BytesN<32>,
    ) -> Result<Settlement, ContractError> {
        let key = DataKey::Settlement(settlement_ref);

        if !env.storage().persistent().has(&key) {
            return Err(ContractError::SettlementNotFound);
        }

        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_BUMP_THRESHOLD, LEDGER_BUMP_AMOUNT);

        let entry: Settlement = env.storage().persistent().get(&key).unwrap();
        Ok(entry)
    }

    /// Return the current operator address.
    pub fn operator(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised")
    }

    /// Update the settlement operator (admin only).
    pub fn set_operator(env: Env, new_operator: Address) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialised");
        admin.require_auth();
        env.storage().instance().set(&OPERATOR, &new_operator);
    }
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{testutils::Address as _, symbol_short, Address, BytesN, Env};

    // ── Helpers ──────────────────────────────────────────────────────────────

    /// Registers the contract, initialises it, and returns
    /// (env, contract_address, admin, operator).
    fn setup() -> (Env, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let operator = Address::generate(&env);

        let contract_address = env.register(SettlementContract, ());

        SettlementContractClient::new(&env, &contract_address).init(&admin, &operator);

        (env, contract_address, admin, operator)
    }

    /// Returns a 32-byte reference that was never written to storage.
    fn unknown_ref(env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &[0xdeu8; 32])
    }

    // ── Happy path: record → settle ──────────────────────────────────────────

    #[test]
    fn test_record_creates_entry_and_returns_ref() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref = BytesN::from_array(&env, &[1u8; 32]);
        let settlement_ref = client.record(&payment_ref, &10_000, &symbol_short!("USDC"));

        // record() must return a non-zero reference.
        assert_ne!(settlement_ref, BytesN::from_array(&env, &[0u8; 32]));

        // The entry must start as Pending.
        assert_eq!(client.get_status(&settlement_ref), SettlementStatus::Pending);

        // All fields must be stored correctly.
        let entry = client.get_settlement(&settlement_ref);
        assert_eq!(entry.payment_ref, payment_ref);
        assert_eq!(entry.amount, 10_000);
        assert_eq!(entry.status, SettlementStatus::Pending);
        assert_eq!(entry.settled_at, 0);
    }

    #[test]
    fn test_record_then_settle_transitions_to_settled() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref = BytesN::from_array(&env, &[1u8; 32]);
        let settlement_ref = client.record(&payment_ref, &10_000, &symbol_short!("USDC"));

        // settle() must return Settled and persist the transition.
        let returned_status = client.settle(&settlement_ref);
        assert_eq!(returned_status, SettlementStatus::Settled);
        assert_eq!(
            client.get_status(&settlement_ref),
            SettlementStatus::Settled
        );

        // settled_at must be set after settle().
        let entry = client.get_settlement(&settlement_ref);
        assert_eq!(entry.settled_at, env.ledger().timestamp());
    }

    // ── Failure path: record → fail ──────────────────────────────────────────

    #[test]
    fn test_record_then_fail_transitions_to_failed() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref = BytesN::from_array(&env, &[2u8; 32]);
        let settlement_ref = client.record(&payment_ref, &5_000, &symbol_short!("USDC"));

        client.fail(&settlement_ref, &symbol_short!("timeout"));
        assert_eq!(
            client.get_status(&settlement_ref),
            SettlementStatus::Failed
        );
    }

    #[test]
    fn test_fail_on_processing_status() {
        let (env, contract_address, _admin, _operator) = setup();
        env.mock_all_auths();

        // Inject a Processing record directly into storage.
        let settlement_ref = BytesN::from_array(&env, &[0x10u8; 32]);
        let key = DataKey::Settlement(settlement_ref.clone());
        let entry = Settlement {
            payment_ref: BytesN::from_array(&env, &[0x01u8; 32]),
            amount: 1_000,
            currency: symbol_short!("USDC"),
            status: SettlementStatus::Processing,
            recorded_at: env.ledger().timestamp(),
            settled_at: 0,
        };
        env.as_contract(&contract_address, || {
            env.storage().persistent().set(&key, &entry);
        });

        let client = SettlementContractClient::new(&env, &contract_address);
        client.fail(&settlement_ref, &symbol_short!("provfail"));
        assert_eq!(
            client.get_status(&settlement_ref),
            SettlementStatus::Failed
        );
    }

    // ── Status transition guard ───────────────────────────────────────────────

    #[test]
    fn test_settle_already_settled_returns_error() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref = BytesN::from_array(&env, &[3u8; 32]);
        let settlement_ref = client.record(&payment_ref, &1_000, &symbol_short!("USDC"));
        client.settle(&settlement_ref);

        // Calling settle() again must be rejected.
        let result = client.try_settle(&settlement_ref);
        assert!(
            matches!(result, Err(Ok(ContractError::InvalidStatusTransition))),
            "expected InvalidStatusTransition, got: {:?}",
            result
        );
    }

    #[test]
    fn test_fail_already_settled_returns_error() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref = BytesN::from_array(&env, &[4u8; 32]);
        let settlement_ref = client.record(&payment_ref, &1_000, &symbol_short!("USDC"));
        client.settle(&settlement_ref);

        // Calling fail() on a Settled record must be rejected.
        let result = client.try_fail(&settlement_ref, &symbol_short!("oops"));
        assert!(
            matches!(result, Err(Ok(ContractError::InvalidStatusTransition))),
            "expected InvalidStatusTransition, got: {:?}",
            result
        );
    }

    // ── Unknown reference errors ─────────────────────────────────────────────

    #[test]
    fn test_settle_unknown_ref_returns_error() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let result = client.try_settle(&unknown_ref(&env));
        assert!(
            matches!(result, Err(Ok(ContractError::SettlementNotFound))),
            "expected SettlementNotFound, got: {:?}",
            result
        );
    }

    #[test]
    fn test_fail_unknown_ref_returns_error() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let result = client.try_fail(&unknown_ref(&env), &symbol_short!("err"));
        assert!(
            matches!(result, Err(Ok(ContractError::SettlementNotFound))),
            "expected SettlementNotFound, got: {:?}",
            result
        );
    }

    #[test]
    fn test_get_status_unknown_ref_returns_error() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let result = client.try_get_status(&unknown_ref(&env));
        assert!(
            matches!(result, Err(Ok(ContractError::SettlementNotFound))),
            "expected SettlementNotFound, got: {:?}",
            result
        );
    }

    // ── Non-operator rejection ────────────────────────────────────────────────

    /// Verify that record(), settle(), and fail() all enforce operator
    /// authorisation.  We set up with mock_all_auths so init/record succeed,
    /// then call mock_auths(&[]) to clear all approvals before the call under
    /// test.  The soroban host returns an auth-failure error which the try_*
    /// client exposes as Err(Err(_)).
    #[test]
    fn test_record_rejects_non_operator() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        // Clear all mock authorisations so the operator's auth is not satisfied.
        env.mock_auths(&[]);

        let payment_ref = BytesN::from_array(&env, &[0x01u8; 32]);
        let result = client.try_record(&payment_ref, &1_000, &symbol_short!("USDC"));

        // Any error (host auth failure) is acceptable; we just need it to fail.
        assert!(result.is_err(), "record() must fail without operator auth");
    }

    #[test]
    fn test_settle_rejects_non_operator() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        // Create a valid settlement while auth is still mocked.
        let payment_ref = BytesN::from_array(&env, &[0x02u8; 32]);
        let settlement_ref = client.record(&payment_ref, &1_000, &symbol_short!("USDC"));

        // Now clear all mock authorisations.
        env.mock_auths(&[]);

        let result = client.try_settle(&settlement_ref);
        assert!(result.is_err(), "settle() must fail without operator auth");
    }

    #[test]
    fn test_fail_rejects_non_operator() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref = BytesN::from_array(&env, &[0x03u8; 32]);
        let settlement_ref = client.record(&payment_ref, &1_000, &symbol_short!("USDC"));

        env.mock_auths(&[]);

        let result = client.try_fail(&settlement_ref, &symbol_short!("deny"));
        assert!(result.is_err(), "fail() must fail without operator auth");
    }

    // ── Validation ───────────────────────────────────────────────────────────

    #[test]
    fn test_zero_amount_rejected() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);
        let payment_ref = BytesN::from_array(&env, &[3u8; 32]);
        let result = client.try_record(&payment_ref, &0, &symbol_short!("USDC"));
        assert!(
            matches!(result, Err(Ok(ContractError::InvalidAmount))),
            "expected InvalidAmount, got: {:?}",
            result
        );
    }

    #[test]
    fn test_negative_amount_rejected() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);
        let payment_ref = BytesN::from_array(&env, &[4u8; 32]);
        let result = client.try_record(&payment_ref, &-100, &symbol_short!("USDC"));
        assert!(
            matches!(result, Err(Ok(ContractError::InvalidAmount))),
            "expected InvalidAmount, got: {:?}",
            result
        );
    }
}
