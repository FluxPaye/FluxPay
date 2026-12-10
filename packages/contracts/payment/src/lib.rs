#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, contracterror, symbol_short, token, Address, BytesN, Env,
    Symbol,
};

// ── Ledger TTL constants ─────────────────────────────────────────────────────

/// Minimum ledger sequence bump applied when reading a persistent entry so the
/// entry stays alive long enough for callers to act on the result.
const LEDGER_BUMP_AMOUNT: u32 = 100_000;
/// Threshold below which the TTL is bumped; avoids a write when TTL is healthy.
const LEDGER_BUMP_THRESHOLD: u32 = 50_000;

// ── Contract errors ──────────────────────────────────────────────────────────

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(u32)]
pub enum ContractError {
    /// No payment record exists for the supplied reference.
    PaymentNotFound = 1,
    /// Contract has already been initialised.
    AlreadyInitialised = 2,
    /// The contract is paused and cannot process payments.
    ContractPaused = 3,
    /// Payment amount must be greater than zero.
    InvalidAmount = 4,
    /// Contract has not been initialised yet.
    NotInitialised = 5,
}

// ── Storage keys ────────────────────────────────────────────────────────────

const ADMIN: Symbol = symbol_short!("ADMIN");
const PAUSED: Symbol = symbol_short!("PAUSED");

// ── Data types ───────────────────────────────────────────────────────────────

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum PaymentStatus {
    Pending,
    Completed,
    Failed,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Payment {
    pub from: Address,
    pub to: Address,
    pub token: Address,
    pub amount: i128,
    pub status: PaymentStatus,
    pub timestamp: u64,
}

#[contracttype]
pub enum DataKey {
    Payment(BytesN<32>),
    PaymentNonce,
}

// ── Contract ─────────────────────────────────────────────────────────────────

#[contract]
pub struct PaymentContract;

#[contractimpl]
impl PaymentContract {
    /// Initialise the contract with an admin address.
    /// Must be called once after deployment.
    pub fn init(env: Env, admin: Address) -> Result<(), ContractError> {
        if env.storage().instance().has(&ADMIN) {
            return Err(ContractError::AlreadyInitialised);
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&PAUSED, &false);
        Ok(())
    }

    /// Alias for `init` — sets the admin address and initialises the paused
    /// flag.  Can only be called once; subsequent calls return
    /// `ContractError::AlreadyInitialised`.
    pub fn initialize(env: Env, admin: Address) -> Result<(), ContractError> {
        Self::init(env, admin)
    }

    /// Initiate a payment from `from` to `to`.
    /// The `from` address must authorise this call.
    pub fn pay(
        env: Env,
        from: Address,
        to: Address,
        token: Address,
        amount: i128,
    ) -> Result<BytesN<32>, ContractError> {
        // Verify contract is not paused.
        let paused: bool = env.storage().instance().get(&PAUSED).unwrap_or(false);
        if paused {
            return Err(ContractError::ContractPaused);
        }

        // Require authorisation from the sender.
        from.require_auth();

        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }

        // Execute the token transfer.
        token::Client::new(&env, &token).transfer(&from, &to, &amount);

        // Generate a unique payment reference from ledger sequence + nonce.
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::PaymentNonce)
            .unwrap_or(0u64);
        env.storage()
            .instance()
            .set(&DataKey::PaymentNonce, &(nonce + 1));

        let mut ref_bytes = [0u8; 32];
        let seq = env.ledger().sequence();
        ref_bytes[..4].copy_from_slice(&seq.to_be_bytes());
        ref_bytes[4..12].copy_from_slice(&nonce.to_be_bytes());
        let payment_ref: BytesN<32> = BytesN::from_array(&env, &ref_bytes);

        // Persist payment record.
        let payment = Payment {
            from: from.clone(),
            to: to.clone(),
            token: token.clone(),
            amount,
            status: PaymentStatus::Completed,
            timestamp: env.ledger().timestamp(),
        };
        env.storage()
            .persistent()
            .set(&DataKey::Payment(payment_ref.clone()), &payment);

        // Emit events.
        env.events().publish(
            (symbol_short!("pay_init"), from.clone(), to.clone()),
            (amount, token, payment_ref.clone()),
        );
        env.events().publish(
            (symbol_short!("pay_done"), payment_ref.clone()),
            (env.ledger().timestamp(),),
        );

        Ok(payment_ref)
    }

    /// Query the status of a payment by its reference.
    ///
    /// Returns `ContractError::PaymentNotFound` when no record exists for the
    /// supplied `payment_ref`.  Extends the ledger entry TTL so the record
    /// remains accessible for the caller to act on.
    pub fn status(env: Env, payment_ref: BytesN<32>) -> Result<PaymentStatus, ContractError> {
        let key = DataKey::Payment(payment_ref);

        if !env.storage().persistent().has(&key) {
            return Err(ContractError::PaymentNotFound);
        }

        // Extend TTL so the entry does not expire between the check and the
        // caller acting on the result.
        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_BUMP_THRESHOLD, LEDGER_BUMP_AMOUNT);

        let payment: Payment = env.storage().persistent().get(&key).unwrap();
        Ok(payment.status)
    }

    /// Retrieve full payment details by its reference.
    ///
    /// Returns `ContractError::PaymentNotFound` when no record exists for the
    /// supplied `payment_ref`.  Extends the ledger entry TTL on each read.
    pub fn get_payment(env: Env, payment_ref: BytesN<32>) -> Result<Payment, ContractError> {
        let key = DataKey::Payment(payment_ref);

        if !env.storage().persistent().has(&key) {
            return Err(ContractError::PaymentNotFound);
        }

        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_BUMP_THRESHOLD, LEDGER_BUMP_AMOUNT);

        let payment: Payment = env.storage().persistent().get(&key).unwrap();
        Ok(payment)
    }

    /// Pause the contract (admin only).
    ///
    /// Sets the paused flag, causing all subsequent `pay()` calls to return
    /// `ContractError::ContractPaused` until `unpause()` is called.
    /// Requires admin authorisation.
    pub fn pause(env: Env) -> Result<(), ContractError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .ok_or(ContractError::NotInitialised)?;
        admin.require_auth();
        env.storage().instance().set(&PAUSED, &true);
        Ok(())
    }

    /// Resume the contract (admin only).
    ///
    /// Clears the paused flag, allowing `pay()` calls to proceed again.
    /// Requires admin authorisation.
    pub fn unpause(env: Env) -> Result<(), ContractError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .ok_or(ContractError::NotInitialised)?;
        admin.require_auth();
        env.storage().instance().set(&PAUSED, &false);
        Ok(())
    }

    /// Return the current admin address.
    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&ADMIN).expect("not initialised")
    }
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _,
        token::StellarAssetClient,
        Address, Env,
    };

    // ── Helpers ──────────────────────────────────────────────────────────────

    fn setup() -> (Env, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let sender = Address::generate(&env);
        let recipient = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin.clone());
        let token_address = token_id.address();

        // Mint 1 000 tokens to the sender.
        StellarAssetClient::new(&env, &token_address).mint(&sender, &1000);

        let contract_id = env.register(PaymentContract, ());
        let contract_address = contract_id;

        // Initialise the payment contract.
        // The generated client's non-try methods panic on error, so calling
        // .init() directly is correct here.
        PaymentContractClient::new(&env, &contract_address).init(&admin);

        (env, contract_address, sender, recipient, token_address)
    }

    /// Returns a 32-byte reference that was never written to storage.
    fn unknown_ref(env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &[0xdeu8; 32])
    }

    // ── Basic transfer ───────────────────────────────────────────────────────

    #[test]
    fn test_payment_basic_transfer() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        // The generated client unwraps Results; a panic here means the call failed.
        let payment_ref = client.pay(&sender, &recipient, &token, &500);

        // status() returns Completed for a successful payment.
        assert_eq!(client.status(&payment_ref), PaymentStatus::Completed);

        // get_payment() returns all fields correctly.
        let payment = client.get_payment(&payment_ref);
        assert_eq!(payment.amount, 500);
        assert_eq!(payment.from, sender);
        assert_eq!(payment.to, recipient);
        assert_eq!(payment.status, PaymentStatus::Completed);
        // Timestamp is stored as returned by the ledger; in the test environment
        // the default value is 0, so we just verify the field is present and
        // matches what was recorded (not a live-network value assertion).
        assert_eq!(payment.timestamp, env.ledger().timestamp());
    }

    // ── Status variants ──────────────────────────────────────────────────────

    /// Payments created by `pay()` are always stored as Completed.
    /// Verify the Pending and Failed variants round-trip through storage
    /// correctly when injected directly (simulates an external status update
    /// or a contract upgrade that can record non-Completed states).
    #[test]
    fn test_status_pending_variant() {
        let (env, contract_address, sender, recipient, token) = setup();
        env.mock_all_auths();

        let payment_ref = BytesN::from_array(&env, &[0x01u8; 32]);
        let key = DataKey::Payment(payment_ref.clone());
        let payment = Payment {
            from: sender.clone(),
            to: recipient.clone(),
            token: token.clone(),
            amount: 100,
            status: PaymentStatus::Pending,
            timestamp: env.ledger().timestamp(),
        };
        env.as_contract(&contract_address, || {
            env.storage().persistent().set(&key, &payment);
        });

        let client = PaymentContractClient::new(&env, &contract_address);
        assert_eq!(client.status(&payment_ref), PaymentStatus::Pending);
        assert_eq!(
            client.get_payment(&payment_ref).status,
            PaymentStatus::Pending
        );
    }

    #[test]
    fn test_status_failed_variant() {
        let (env, contract_address, sender, recipient, token) = setup();
        env.mock_all_auths();

        let payment_ref = BytesN::from_array(&env, &[0x02u8; 32]);
        let key = DataKey::Payment(payment_ref.clone());
        let payment = Payment {
            from: sender.clone(),
            to: recipient.clone(),
            token: token.clone(),
            amount: 200,
            status: PaymentStatus::Failed,
            timestamp: env.ledger().timestamp(),
        };
        env.as_contract(&contract_address, || {
            env.storage().persistent().set(&key, &payment);
        });

        let client = PaymentContractClient::new(&env, &contract_address);
        assert_eq!(client.status(&payment_ref), PaymentStatus::Failed);
        assert_eq!(
            client.get_payment(&payment_ref).status,
            PaymentStatus::Failed
        );
    }

    // ── Unknown payment reference ────────────────────────────────────────────

    /// try_* methods return Result<Result<T, ConversionError>, Result<ContractError, InvokeError>>.
    /// A contract-level error comes back as Err(Ok(ContractError::...)).
    #[test]
    fn test_status_unknown_ref_returns_error() {
        let (env, contract_address, _sender, _recipient, _token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        let result = client.try_status(&unknown_ref(&env));
        assert!(
            matches!(result, Err(Ok(ContractError::PaymentNotFound))),
            "status() must return PaymentNotFound for an unknown reference, got: {:?}",
            result
        );
    }

    #[test]
    fn test_get_payment_unknown_ref_returns_error() {
        let (env, contract_address, _sender, _recipient, _token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        let result = client.try_get_payment(&unknown_ref(&env));
        assert!(
            matches!(result, Err(Ok(ContractError::PaymentNotFound))),
            "get_payment() must return PaymentNotFound for an unknown reference, got: {:?}",
            result
        );
    }

    // ── No state mutation in query functions ─────────────────────────────────

    #[test]
    fn test_query_functions_do_not_mutate_state() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        let payment_ref = client.pay(&sender, &recipient, &token, &300);

        // Call both queries twice; the payment record must remain identical.
        let first = client.get_payment(&payment_ref);
        let second = client.get_payment(&payment_ref);

        assert_eq!(first.amount, second.amount);
        assert_eq!(first.status, second.status);
        assert_eq!(first.timestamp, second.timestamp);
        assert_eq!(first.from, second.from);
        assert_eq!(first.to, second.to);

        // Status must also be stable across repeated calls.
        assert_eq!(client.status(&payment_ref), client.status(&payment_ref));
    }

    // ── Error cases for pay() ────────────────────────────────────────────────

    #[test]
    fn test_payment_zero_amount_rejected() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);
        let result = client.try_pay(&sender, &recipient, &token, &0);
        assert!(
            matches!(result, Err(Ok(ContractError::InvalidAmount))),
            "expected InvalidAmount, got: {:?}",
            result
        );
    }

    #[test]
    fn test_payment_negative_amount_rejected() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);
        let result = client.try_pay(&sender, &recipient, &token, &-50);
        assert!(
            matches!(result, Err(Ok(ContractError::InvalidAmount))),
            "expected InvalidAmount, got: {:?}",
            result
        );
    }

    #[test]
    fn test_payment_paused_rejected() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);
        client.pause();
        let result = client.try_pay(&sender, &recipient, &token, &100);
        assert!(
            matches!(result, Err(Ok(ContractError::ContractPaused))),
            "expected ContractPaused, got: {:?}",
            result
        );
    }

    // ── Pause mechanism (issue #5) ───────────────────────────────────────────

    /// initialize() stores the admin and can only be called once.
    #[test]
    fn test_initialize_stores_admin_and_rejects_second_call() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let contract_address = env.register(PaymentContract, ());
        let client = PaymentContractClient::new(&env, &contract_address);

        // First call must succeed.
        client.initialize(&admin);
        assert_eq!(client.admin(), admin);

        // Second call must return AlreadyInitialised.
        let result = client.try_initialize(&admin);
        assert!(
            matches!(result, Err(Ok(ContractError::AlreadyInitialised))),
            "expected AlreadyInitialised on second initialize(), got: {:?}",
            result
        );
    }

    /// pause() blocks pay(), unpause() restores it.
    #[test]
    fn test_pause_blocks_pay_and_unpause_restores_it() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        // Confirm pay() works before pausing.
        client.pay(&sender, &recipient, &token, &100);

        // Pause — pay() must now be rejected.
        client.pause();
        let blocked = client.try_pay(&sender, &recipient, &token, &100);
        assert!(
            matches!(blocked, Err(Ok(ContractError::ContractPaused))),
            "pay() must be blocked while paused, got: {:?}",
            blocked
        );

        // Unpause — pay() must succeed again.
        client.unpause();
        let restored = client.try_pay(&sender, &recipient, &token, &100);
        assert!(
            restored.is_ok(),
            "pay() must succeed after unpause(), got: {:?}",
            restored
        );
    }

    /// Non-admin callers cannot pause or unpause.
    #[test]
    fn test_non_admin_cannot_pause_or_unpause() {
        let (env, contract_address, _sender, _recipient, _token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        // Clear all mock authorisations so no auth is satisfied.
        env.mock_auths(&[]);

        let pause_result = client.try_pause();
        assert!(
            pause_result.is_err(),
            "pause() must fail for non-admin callers"
        );

        let unpause_result = client.try_unpause();
        assert!(
            unpause_result.is_err(),
            "unpause() must fail for non-admin callers"
        );
    }
}
