#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, BytesN, Env, Symbol,
};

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
#[derive(Clone, Debug)]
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
    pub fn init(env: Env, admin: Address, operator: Address) {
        if env.storage().instance().has(&ADMIN) {
            panic!("already initialised");
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&OPERATOR, &operator);
    }

    /// Record a settlement obligation. Only the settlement operator may call this.
    pub fn record(
        env: Env,
        payment_ref: BytesN<32>,
        amount: i128,
        currency: Symbol,
    ) -> BytesN<32> {
        let operator: Address = env
            .storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised");
        operator.require_auth();

        if amount <= 0 {
            panic!("amount must be positive");
        }

        // Generate a unique settlement reference.
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::SettlementNonce)
            .unwrap_or(0u64);
        env.storage()
            .instance()
            .set(&DataKey::SettlementNonce, &(nonce + 1));

        let mut ref_bytes = [0u8; 32];
        let seq = env.ledger().sequence();
        ref_bytes[..8].copy_from_slice(&seq.to_be_bytes());
        ref_bytes[8..16].copy_from_slice(&nonce.to_be_bytes());
        // Mix in payment_ref bytes for uniqueness.
        let pr_bytes = payment_ref.to_array();
        ref_bytes[16..24].copy_from_slice(&pr_bytes[..8]);
        let settlement_ref: BytesN<32> = BytesN::from_array(&env, &ref_bytes);

        let record = Settlement {
            payment_ref: payment_ref.clone(),
            amount,
            currency: currency.clone(),
            status: SettlementStatus::Pending,
            recorded_at: env.ledger().timestamp(),
            settled_at: 0,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Settlement(settlement_ref.clone()), &record);

        env.events().publish(
            (symbol_short!("stl_rec"), settlement_ref.clone()),
            (payment_ref, amount, currency),
        );

        settlement_ref
    }

    /// Mark a settlement as completed. Only the settlement operator may call this.
    pub fn settle(env: Env, settlement_ref: BytesN<32>) -> SettlementStatus {
        let operator: Address = env
            .storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised");
        operator.require_auth();

        let mut record: Settlement = env
            .storage()
            .persistent()
            .get(&DataKey::Settlement(settlement_ref.clone()))
            .expect("settlement not found");

        if record.status != SettlementStatus::Pending
            && record.status != SettlementStatus::Processing
        {
            panic!("settlement cannot be completed from its current status");
        }

        record.status = SettlementStatus::Settled;
        record.settled_at = env.ledger().timestamp();
        env.storage()
            .persistent()
            .set(&DataKey::Settlement(settlement_ref.clone()), &record);

        env.events().publish(
            (symbol_short!("stl_done"), settlement_ref),
            (env.ledger().timestamp(),),
        );

        SettlementStatus::Settled
    }

    /// Mark a settlement as failed. Only the settlement operator may call this.
    pub fn fail(env: Env, settlement_ref: BytesN<32>, reason: Symbol) {
        let operator: Address = env
            .storage()
            .instance()
            .get(&OPERATOR)
            .expect("not initialised");
        operator.require_auth();

        let mut record: Settlement = env
            .storage()
            .persistent()
            .get(&DataKey::Settlement(settlement_ref.clone()))
            .expect("settlement not found");

        record.status = SettlementStatus::Failed;
        env.storage()
            .persistent()
            .set(&DataKey::Settlement(settlement_ref.clone()), &record);

        env.events().publish(
            (symbol_short!("stl_fail"), settlement_ref),
            (reason,),
        );
    }

    /// Query settlement status.
    pub fn get_status(env: Env, settlement_ref: BytesN<32>) -> SettlementStatus {
        let record: Settlement = env
            .storage()
            .persistent()
            .get(&DataKey::Settlement(settlement_ref))
            .expect("settlement not found");
        record.status
    }

    /// Retrieve full settlement record.
    pub fn get_settlement(env: Env, settlement_ref: BytesN<32>) -> Settlement {
        env.storage()
            .persistent()
            .get(&DataKey::Settlement(settlement_ref))
            .expect("settlement not found")
    }

    /// Return the current operator address.
    pub fn operator(env: Env) -> Address {
        env.storage().instance().get(&OPERATOR).expect("not initialised")
    }

    /// Update the settlement operator (admin only).
    pub fn set_operator(env: Env, new_operator: Address) {
        let admin: Address = env.storage().instance().get(&ADMIN).expect("not initialised");
        admin.require_auth();
        env.storage().instance().set(&OPERATOR, &new_operator);
    }
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{testutils::Address as _, symbol_short, Address, BytesN, Env};

    fn setup() -> (Env, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let operator = Address::generate(&env);

        let contract_id = env.register(SettlementContract, ());
        let contract_address = contract_id;

        SettlementContractClient::new(&env, &contract_address).init(&admin, &operator);

        (env, contract_address, admin, operator)
    }

    #[test]
    fn test_record_and_settle() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref: BytesN<32> = BytesN::from_array(&env, &[1u8; 32]);
        let settlement_ref = client.record(&payment_ref, &10000, &symbol_short!("USDC"));

        assert_eq!(client.get_status(&settlement_ref), SettlementStatus::Pending);

        let status = client.settle(&settlement_ref);
        assert_eq!(status, SettlementStatus::Settled);
    }

    #[test]
    fn test_record_and_fail() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);

        let payment_ref: BytesN<32> = BytesN::from_array(&env, &[2u8; 32]);
        let settlement_ref = client.record(&payment_ref, &5000, &symbol_short!("USDC"));

        client.fail(&settlement_ref, &symbol_short!("timeout"));
        assert_eq!(client.get_status(&settlement_ref), SettlementStatus::Failed);
    }

    #[test]
    #[should_panic(expected = "amount must be positive")]
    fn test_zero_amount_rejected() {
        let (env, contract_address, _admin, _operator) = setup();
        let client = SettlementContractClient::new(&env, &contract_address);
        let payment_ref: BytesN<32> = BytesN::from_array(&env, &[3u8; 32]);
        client.record(&payment_ref, &0, &symbol_short!("USDC"));
    }
}
