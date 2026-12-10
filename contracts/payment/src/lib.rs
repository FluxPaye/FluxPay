#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, Address, BytesN, Env, Symbol,
};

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
#[derive(Clone, Debug)]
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
    pub fn init(env: Env, admin: Address) {
        if env.storage().instance().has(&ADMIN) {
            panic!("already initialised");
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&PAUSED, &false);
    }

    /// Initiate a payment from `from` to `to`.
    /// The `from` address must authorise this call.
    pub fn pay(
        env: Env,
        from: Address,
        to: Address,
        token: Address,
        amount: i128,
    ) -> BytesN<32> {
        // Verify contract is not paused.
        let paused: bool = env.storage().instance().get(&PAUSED).unwrap_or(false);
        if paused {
            panic!("contract is paused");
        }

        // Require authorisation from the sender.
        from.require_auth();

        if amount <= 0 {
            panic!("amount must be positive");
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
        ref_bytes[..8].copy_from_slice(&seq.to_be_bytes());
        ref_bytes[8..16].copy_from_slice(&nonce.to_be_bytes());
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

        payment_ref
    }

    /// Query the status of a payment.
    pub fn status(env: Env, payment_ref: BytesN<32>) -> PaymentStatus {
        let payment: Payment = env
            .storage()
            .persistent()
            .get(&DataKey::Payment(payment_ref))
            .expect("payment not found");
        payment.status
    }

    /// Retrieve full payment details.
    pub fn get_payment(env: Env, payment_ref: BytesN<32>) -> Payment {
        env.storage()
            .persistent()
            .get(&DataKey::Payment(payment_ref))
            .expect("payment not found")
    }

    /// Pause the contract (admin only).
    pub fn pause(env: Env) {
        let admin: Address = env.storage().instance().get(&ADMIN).expect("not initialised");
        admin.require_auth();
        env.storage().instance().set(&PAUSED, &true);
    }

    /// Resume the contract (admin only).
    pub fn unpause(env: Env) {
        let admin: Address = env.storage().instance().get(&ADMIN).expect("not initialised");
        admin.require_auth();
        env.storage().instance().set(&PAUSED, &false);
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
        testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Ledger},
        token::{Client as TokenClient, StellarAssetClient},
        Address, Env,
    };

    fn setup() -> (Env, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let sender = Address::generate(&env);
        let recipient = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin.clone());
        let token_address = token_id.address();

        // Mint 1000 tokens to the sender.
        StellarAssetClient::new(&env, &token_address).mint(&sender, &1000);

        let contract_id = env.register(PaymentContract, ());
        let contract_address = contract_id;

        // Initialise the payment contract.
        PaymentContractClient::new(&env, &contract_address).init(&admin);

        (env, contract_address, sender, recipient, token_address)
    }

    #[test]
    fn test_payment_basic_transfer() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);

        let payment_ref = client.pay(&sender, &recipient, &token, &500);

        assert_eq!(client.status(&payment_ref), PaymentStatus::Completed);

        let payment = client.get_payment(&payment_ref);
        assert_eq!(payment.amount, 500);
        assert_eq!(payment.from, sender);
        assert_eq!(payment.to, recipient);
    }

    #[test]
    #[should_panic(expected = "amount must be positive")]
    fn test_payment_zero_amount_rejected() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);
        client.pay(&sender, &recipient, &token, &0);
    }

    #[test]
    #[should_panic(expected = "contract is paused")]
    fn test_payment_paused_rejected() {
        let (env, contract_address, sender, recipient, token) = setup();
        let client = PaymentContractClient::new(&env, &contract_address);
        let admin = client.admin();
        client.pause();
        client.pay(&sender, &recipient, &token, &100);
    }
}
