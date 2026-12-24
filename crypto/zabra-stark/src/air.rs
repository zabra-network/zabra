//! Winterfell 0.13.1 AIR, prover, and verifier for Zabra L1 confidential transfers.
//!
//! Uses **standard Plonky3 Poseidon2-Goldilocks (`t=8, d=7, R_F=8, R_P=22`)** over
//! a **1,024-row trace** with **128 CSPRNG zero-knowledge blinding rows (`896..1023`)**
//! masking every trace column against FRI/LDE query leakage.

use crate::hash::{
    apply_external_linear, apply_external_round, apply_internal_linear, apply_internal_round,
    bytes_to_digest, bytes_to_pair, compute_nullifier_elems, derive_owner_pk_hash_elems,
    digest_to_bytes, merkle_hash_elems, note_commitment_elems, note_domain_elem, sbox, zero_hashes,
    DOMAIN_MERKLE, DOMAIN_NOTE, DOMAIN_NULLIFIER, DOMAIN_PK, GOLDILOCKS_MODULUS, HALF_FULL_ROUNDS,
    MAX_AMOUNT, MAX_AMOUNT_BITS, MAX_ASSET_ID, MERKLE_DEPTH, PARTIAL_ROUNDS, RC_EXTERNAL_FINAL,
    RC_EXTERNAL_INITIAL, RC_INTERNAL, STATE_WIDTH,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use winterfell::{
    crypto::{hashers::Blake3_256, DefaultRandomCoin, MerkleTree},
    math::{fields::f64::BaseElement, FieldElement, ToElements},
    matrix::ColMatrix,
    AcceptableOptions, Air, AirContext, Assertion, AuxRandElements, BatchingMethod,
    CompositionPoly, CompositionPolyTrace, ConstraintCompositionCoefficients,
    DefaultConstraintCommitment, DefaultConstraintEvaluator, DefaultTraceLde, EvaluationFrame,
    FieldExtension, PartitionOptions, Proof, ProofOptions, Prover, StarkDomain, TraceInfo,
    TracePolyTable, TraceTable, TransitionConstraintDegree,
};

pub const TRACE_LEN: usize = 1024;
pub const TRACE_WIDTH: usize = 27;
pub const BLOCK_LEN: usize = 32; // 1 init M_E + 4 ext + 22 int + 4 ext + 1 output/handoff row
pub const ACTIVE_ROWS: usize = 21 * BLOCK_LEN; // 672 rows (0..671)
pub const BLINDING_ROWS: usize = 128;          // rows 896..1023 filled with CSPRNG noise
pub const BLINDING_START: usize = TRACE_LEN - BLINDING_ROWS; // 896
pub const PUB_INPUT_BYTES: usize = 4 * 32 + 8 + 8; // 144 bytes

// Trace column layout
const COL_H: usize = 0; // 0..8
const COL_SK0: usize = 8;
const COL_SK1: usize = 9;
const COL_AMT_IN: usize = 10;
const COL_AMT_OUT1: usize = 11;
const COL_AMT_OUT2: usize = 12;
const COL_PUB_UNSHIELD: usize = 13;
const COL_CM_IN: usize = 14; // 14..18
const COL_MERKLE_BIT: usize = 18;
const COL_BIT: usize = 19; // 19..23
const COL_ACC: usize = 23; // 23..27

// Block endpoints
const ROW_PK_END: usize = 31;
const ROW_CM_IN_START: usize = 32;
const ROW_CM_IN_END: usize = 63;
const ROW_NF_START: usize = 64;
const ROW_NF_END: usize = 95;
const ROW_OUT1_START: usize = 96;
const ROW_OUT1_END: usize = 127;
const ROW_OUT2_START: usize = 128;
const ROW_OUT2_END: usize = 159;
const ROW_MERKLE_START: usize = 160;
const ROW_MERKLE_END: usize = ROW_MERKLE_START + MERKLE_DEPTH * BLOCK_LEN - 1; // 671

const CONJECTURED_SECURITY_BITS: u32 = 96;
const NUM_CONSTRAINTS: usize = 90;

pub type Hasher = Blake3_256<BaseElement>;
pub type RandomCoin = DefaultRandomCoin<Hasher>;
pub type VC = MerkleTree<Hasher>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferPublicInputs {
    pub merkle_root: [BaseElement; 4],
    pub nullifier: [BaseElement; 4],
    pub cm_out1: [BaseElement; 4],
    pub cm_out2: [BaseElement; 4],
    pub public_unshield: BaseElement,
    pub asset_id: BaseElement,
}

impl TransferPublicInputs {
    pub fn to_bytes(&self) -> [u8; PUB_INPUT_BYTES] {
        let mut out = [0u8; PUB_INPUT_BYTES];
        out[0..32].copy_from_slice(&digest_to_bytes(self.merkle_root));
        out[32..64].copy_from_slice(&digest_to_bytes(self.nullifier));
        out[64..96].copy_from_slice(&digest_to_bytes(self.cm_out1));
        out[96..128].copy_from_slice(&digest_to_bytes(self.cm_out2));
        out[128..136].copy_from_slice(&self.public_unshield.as_int().to_le_bytes());
        out[136..144].copy_from_slice(&self.asset_id.as_int().to_le_bytes());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() != PUB_INPUT_BYTES {
            return Err("public inputs must be exactly 144 bytes");
        }
        let merkle_root = bytes_to_digest(bytes[0..32].try_into().unwrap())?;
        let nullifier = bytes_to_digest(bytes[32..64].try_into().unwrap())?;
        let cm_out1 = bytes_to_digest(bytes[64..96].try_into().unwrap())?;
        let cm_out2 = bytes_to_digest(bytes[96..128].try_into().unwrap())?;
        let unshield_u64 = u64::from_le_bytes(bytes[128..136].try_into().unwrap());
        if unshield_u64 > MAX_AMOUNT {
            return Err("public_unshield exceeds 56-bit limit");
        }
        let asset_id_u64 = u64::from_le_bytes(bytes[136..144].try_into().unwrap());
        if asset_id_u64 > MAX_ASSET_ID {
            return Err("asset_id exceeds 52-bit limit");
        }
        Ok(Self {
            merkle_root,
            nullifier,
            cm_out1,
            cm_out2,
            public_unshield: BaseElement::new(unshield_u64),
            asset_id: BaseElement::new(asset_id_u64),
        })
    }
}

impl ToElements<BaseElement> for TransferPublicInputs {
    fn to_elements(&self) -> Vec<BaseElement> {
        let mut elems = Vec::with_capacity(18);
        elems.extend_from_slice(&self.merkle_root);
        elems.extend_from_slice(&self.nullifier);
        elems.extend_from_slice(&self.cm_out1);
        elems.extend_from_slice(&self.cm_out2);
        elems.push(self.public_unshield);
        elems.push(self.asset_id);
        elems
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TransferWitness {
    pub sk16: [u8; 16],
    pub amount_in: u64,
    pub blinding_in16: [u8; 16],
    pub merkle_path: [[u8; 32]; MERKLE_DEPTH],
    pub leaf_index: u64,
    pub amount_out1: u64,
    pub blinding_out1_16: [u8; 16],
    pub recipient1_pk_hash32: [u8; 32],
    pub amount_out2: u64,
    pub blinding_out2_16: [u8; 16],
    pub recipient2_pk_hash32: [u8; 32],
    pub public_unshield: u64,
    /// Canonical 52-bit asset identifier derived from the denom.
    #[serde(default)]
    pub asset_id: u64,
    /// Optional 32-byte CSPRNG seed for the 128 ZK blinding rows (drawn from OS
    /// entropy when omitted on native targets, or WebCrypto in WASM).
    #[serde(default)]
    pub blinding_seed: Option<[u8; 32]>,
}

pub fn default_proof_options() -> ProofOptions {
    ProofOptions::new(
        28,
        16,
        16,
        FieldExtension::Quadratic,
        4,
        31,
        BatchingMethod::Linear,
        BatchingMethod::Linear,
    )
}

pub struct ConfidentialTransferAir {
    context: AirContext<BaseElement>,
    pub_inputs: TransferPublicInputs,
}

impl Air for ConfidentialTransferAir {
    type BaseField = BaseElement;
    type PublicInputs = TransferPublicInputs;

    fn new(trace_info: TraceInfo, pub_inputs: Self::PublicInputs, options: ProofOptions) -> Self {
        let mut degrees = Vec::with_capacity(NUM_CONSTRAINTS);
        // 8 initial external linear layer constraints (r % 32 == 0, active)
        for _ in 0..STATE_WIDTH {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 8 external full-round constraints (r % 32 in 1..=4 or 27..=30, active)
        for _ in 0..STATE_WIDTH {
            degrees.push(TransitionConstraintDegree::with_cycles(7, vec![TRACE_LEN]));
        }
        // 8 internal partial-round constraints (r % 32 in 5..=26, active)
        for _ in 0..STATE_WIDTH {
            degrees.push(TransitionConstraintDegree::with_cycles(7, vec![TRACE_LEN]));
        }
        // 10 constant register constraints gated by is_active (cols 8..18)
        for _ in 0..10 {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 2 row-0 sk binding constraints
        for _ in 0..2 {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 6 row-31 (pk -> cm_in) constraints
        for _ in 0..6 {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 12 row-63 (cm_in lock + -> nullifier) constraints
        for _ in 0..12 {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 2 row-95 (-> cm_out1) constraints
        for _ in 0..2 {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 2 row-127 (-> cm_out2) constraints
        for _ in 0..2 {
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 9 row-159 (Merkle level 0 entry)
        for _ in 0..9 {
            degrees.push(TransitionConstraintDegree::with_cycles(2, vec![TRACE_LEN]));
        }
        // 9 merkle-step (levels 1..15)
        for _ in 0..9 {
            degrees.push(TransitionConstraintDegree::with_cycles(2, vec![TRACE_LEN]));
        }
        // 12 range-check constraints (4 amounts x (bit bool, acc update, row56 eq))
        for _ in 0..4 {
            degrees.push(TransitionConstraintDegree::with_cycles(2, vec![TRACE_LEN]));
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
            degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));
        }
        // 1 global value conservation constraint gated by is_active
        degrees.push(TransitionConstraintDegree::with_cycles(1, vec![TRACE_LEN]));

        debug_assert_eq!(degrees.len(), NUM_CONSTRAINTS);
        let context = AirContext::new(trace_info, degrees, 27, options);
        Self { context, pub_inputs }
    }

    fn context(&self) -> &AirContext<BaseElement> {
        &self.context
    }

    fn get_periodic_column_values(&self) -> Vec<Vec<BaseElement>> {
        // All periodic columns have period TRACE_LEN (1024) so rows 672..1023
        // (including the 128 ZK blinding rows 896..1023) are completely unconstrained.
        let mut cols = Vec::with_capacity(23);

        let mut is_init_me = vec![BaseElement::ZERO; TRACE_LEN];
        let mut is_ext_round = vec![BaseElement::ZERO; TRACE_LEN];
        let mut is_int_round = vec![BaseElement::ZERO; TRACE_LEN];
        let mut rc_ext = vec![vec![BaseElement::ZERO; TRACE_LEN]; STATE_WIDTH];
        let mut rc_int = vec![BaseElement::ZERO; TRACE_LEN];
        let mut merkle_dom_0 = vec![BaseElement::ZERO; TRACE_LEN];
        let mut is_active = vec![BaseElement::ZERO; TRACE_LEN];

        for row in 0..ACTIVE_ROWS {
            is_active[row] = BaseElement::ONE;
            let step = row % BLOCK_LEN;
            if step == 0 {
                is_init_me[row] = BaseElement::ONE;
                if row >= ROW_MERKLE_START {
                    merkle_dom_0[row] = BaseElement::new(DOMAIN_MERKLE);
                }
            } else if step <= HALF_FULL_ROUNDS {
                is_ext_round[row] = BaseElement::ONE;
                let r = step - 1;
                for lane in 0..STATE_WIDTH {
                    rc_ext[lane][row] = BaseElement::new(RC_EXTERNAL_INITIAL[r][lane]);
                }
            } else if step <= HALF_FULL_ROUNDS + PARTIAL_ROUNDS {
                is_int_round[row] = BaseElement::ONE;
                let r = step - 1 - HALF_FULL_ROUNDS;
                rc_int[row] = BaseElement::new(RC_INTERNAL[r]);
            } else if step < BLOCK_LEN - 1 {
                is_ext_round[row] = BaseElement::ONE;
                let r = step - 1 - HALF_FULL_ROUNDS - PARTIAL_ROUNDS;
                for lane in 0..STATE_WIDTH {
                    rc_ext[lane][row] = BaseElement::new(RC_EXTERNAL_FINAL[r][lane]);
                }
            }
        }

        // 0..3: schedule flags
        cols.push(is_init_me);
        cols.push(is_ext_round);
        cols.push(is_int_round);
        // 3..11: rc_ext[0..8]
        for lane in 0..STATE_WIDTH {
            cols.push(rc_ext[lane].clone());
        }
        // 11: rc_int
        cols.push(rc_int);
        // 12: merkle_dom_0
        cols.push(merkle_dom_0);
        // 13: is_active (1 on rows 0..671, 0 on rows 672..1023)
        cols.push(is_active);

        let flag = |idx: usize| {
            let mut v = vec![BaseElement::ZERO; TRACE_LEN];
            v[idx] = BaseElement::ONE;
            v
        };
        // 14..20: block handoff rows
        cols.push(flag(0));
        cols.push(flag(ROW_PK_END));
        cols.push(flag(ROW_CM_IN_END));
        cols.push(flag(ROW_NF_END));
        cols.push(flag(ROW_OUT1_END));
        cols.push(flag(ROW_OUT2_END));

        // 20: is_merkle_step (levels 1..15)
        let mut is_merkle_step = vec![BaseElement::ZERO; TRACE_LEN];
        for lvl in 1..MERKLE_DEPTH {
            is_merkle_step[ROW_MERKLE_START + lvl * BLOCK_LEN - 1] = BaseElement::ONE;
        }
        cols.push(is_merkle_step);

        // 21: is_bit_row (rows 0..55)
        let mut is_bit_row = vec![BaseElement::ZERO; TRACE_LEN];
        for r in 0..MAX_AMOUNT_BITS {
            is_bit_row[r] = BaseElement::ONE;
        }
        cols.push(is_bit_row);

        // 22: is_row56
        cols.push(flag(MAX_AMOUNT_BITS));

        cols
    }

    fn evaluate_transition<E: FieldElement<BaseField = Self::BaseField>>(
        &self,
        frame: &EvaluationFrame<E>,
        p: &[E],
        result: &mut [E],
    ) {
        let cur = frame.current();
        let nxt = frame.next();
        let mut idx = 0usize;

        let is_init_me = p[0];
        let is_ext_round = p[1];
        let is_int_round = p[2];
        let rc_int = p[11];
        let merkle_dom_0 = p[12];
        let is_active = p[13];
        let is_row0 = p[14];
        let is_pk_end = p[15];
        let is_cm_in_end = p[16];
        let is_nf_end = p[17];
        let is_out1_end = p[18];
        let is_out2_end = p[19];
        let is_merkle_step = p[20];
        let is_bit_row = p[21];
        let is_row56 = p[22];

        let one = E::ONE;
        let dom_note = E::from(BaseElement::new(
            (self.pub_inputs.asset_id.as_int() << 8) | DOMAIN_NOTE,
        ));
        let dom_nf = E::from(BaseElement::new(DOMAIN_NULLIFIER));

        // 1. Initial external linear layer (r % 32 == 0) (8)
        let mut init_in = [E::ZERO; STATE_WIDTH];
        for i in 0..STATE_WIDTH {
            init_in[i] = cur[COL_H + i];
        }
        init_in[0] += merkle_dom_0;
        let init_out = apply_external_linear(&init_in);
        for i in 0..STATE_WIDTH {
            result[idx] = is_init_me * (nxt[COL_H + i] - init_out[i]);
            idx += 1;
        }

        // 2. External full rounds (r % 32 in 1..=4 or 27..=30) (8)
        let mut ext_s = [E::ZERO; STATE_WIDTH];
        for i in 0..STATE_WIDTH {
            ext_s[i] = sbox(cur[COL_H + i] + p[3 + i]);
        }
        let ext_out = apply_external_linear(&ext_s);
        for i in 0..STATE_WIDTH {
            result[idx] = is_ext_round * (nxt[COL_H + i] - ext_out[i]);
            idx += 1;
        }

        // 3. Internal partial rounds (r % 32 in 5..=26) (8)
        let mut int_s = [E::ZERO; STATE_WIDTH];
        for i in 0..STATE_WIDTH {
            int_s[i] = cur[COL_H + i];
        }
        int_s[0] = sbox(int_s[0] + rc_int);
        let int_out = apply_internal_linear(&int_s);
        for i in 0..STATE_WIDTH {
            result[idx] = is_int_round * (nxt[COL_H + i] - int_out[i]);
            idx += 1;
        }

        // 4. Constant registers gated by is_active (cols 8..18) (10)
        // Note: rows 672..1023 (incl. 128 ZK blinding rows) are free to hold random noise.
        for col in COL_SK0..(COL_CM_IN + 4) {
            result[idx] = is_active * (nxt[col] - cur[col]);
            idx += 1;
        }

        // 5. Row 0: bind H[1..2] to sk0, sk1 (2)
        result[idx] = is_row0 * (cur[COL_H + 1] - cur[COL_SK0]);
        idx += 1;
        result[idx] = is_row0 * (cur[COL_H + 2] - cur[COL_SK1]);
        idx += 1;

        // 6. Row 31 -> 32: pk -> cm_in (6)
        result[idx] = is_pk_end * (nxt[COL_H] - dom_note);
        idx += 1;
        result[idx] = is_pk_end * (nxt[COL_H + 1] - cur[COL_AMT_IN]);
        idx += 1;
        for i in 0..4 {
            result[idx] = is_pk_end * (nxt[COL_H + 4 + i] - cur[COL_H + i]);
            idx += 1;
        }

        // 7. Row 63 -> 64: lock cm_in register & seed nullifier (12)
        for i in 0..4 {
            result[idx] = is_cm_in_end * (cur[COL_H + i] - cur[COL_CM_IN + i]);
            idx += 1;
        }
        result[idx] = is_cm_in_end * (nxt[COL_H] - dom_nf);
        idx += 1;
        result[idx] = is_cm_in_end * (nxt[COL_H + 1] - cur[COL_SK0]);
        idx += 1;
        result[idx] = is_cm_in_end * (nxt[COL_H + 2] - cur[COL_SK1]);
        idx += 1;
        result[idx] = is_cm_in_end * nxt[COL_H + 3];
        idx += 1;
        for i in 0..4 {
            result[idx] = is_cm_in_end * (nxt[COL_H + 4 + i] - cur[COL_H + i]);
            idx += 1;
        }

        // 8. Row 95 -> 96: cm_out1 (2)
        result[idx] = is_nf_end * (nxt[COL_H] - dom_note);
        idx += 1;
        result[idx] = is_nf_end * (nxt[COL_H + 1] - cur[COL_AMT_OUT1]);
        idx += 1;

        // 9. Row 127 -> 128: cm_out2 (2)
        result[idx] = is_out1_end * (nxt[COL_H] - dom_note);
        idx += 1;
        result[idx] = is_out1_end * (nxt[COL_H + 1] - cur[COL_AMT_OUT2]);
        idx += 1;

        // 10. Row 159 -> 160: Merkle level 0 entry from cm_in (9)
        let bit = cur[COL_MERKLE_BIT];
        result[idx] = is_out2_end * bit * (bit - one);
        idx += 1;
        for i in 0..4 {
            result[idx] = is_out2_end * (one - bit) * (nxt[COL_H + i] - cur[COL_CM_IN + i]);
            idx += 1;
            result[idx] = is_out2_end * bit * (nxt[COL_H + 4 + i] - cur[COL_CM_IN + i]);
            idx += 1;
        }

        // 11. Merkle levels 1..15 (9)
        result[idx] = is_merkle_step * bit * (bit - one);
        idx += 1;
        for i in 0..4 {
            result[idx] = is_merkle_step * (one - bit) * (nxt[COL_H + i] - cur[COL_H + i]);
            idx += 1;
            result[idx] = is_merkle_step * bit * (nxt[COL_H + 4 + i] - cur[COL_H + i]);
            idx += 1;
        }

        // 12. 56-bit range checks for all 4 amounts (12)
        let two = E::from(BaseElement::new(2));
        for k in 0..4 {
            let b = cur[COL_BIT + k];
            let acc = cur[COL_ACC + k];
            let acc_next = nxt[COL_ACC + k];
            let amt = cur[COL_AMT_IN + k];
            result[idx] = is_bit_row * b * (b - one);
            idx += 1;
            result[idx] = is_bit_row * (acc_next - (two * acc + b));
            idx += 1;
            result[idx] = is_row56 * (acc - amt);
            idx += 1;
        }

        // 13. Global value conservation gated by is_active (1)
        result[idx] = is_active
            * (cur[COL_AMT_IN]
                - cur[COL_AMT_OUT1]
                - cur[COL_AMT_OUT2]
                - cur[COL_PUB_UNSHIELD]);
        idx += 1;

        debug_assert_eq!(idx, result.len());
    }

    fn get_assertions(&self) -> Vec<Assertion<BaseElement>> {
        let mut a = Vec::with_capacity(27);
        a.push(Assertion::single(COL_H, 0, BaseElement::new(DOMAIN_PK)));
        for lane in 3..STATE_WIDTH {
            a.push(Assertion::single(COL_H + lane, 0, BaseElement::ZERO));
        }
        for k in 0..4 {
            a.push(Assertion::single(COL_ACC + k, 0, BaseElement::ZERO));
        }
        a.push(Assertion::single(COL_PUB_UNSHIELD, 0, self.pub_inputs.public_unshield));
        for i in 0..4 {
            a.push(Assertion::single(COL_H + i, ROW_NF_END, self.pub_inputs.nullifier[i]));
        }
        for i in 0..4 {
            a.push(Assertion::single(COL_H + i, ROW_OUT1_END, self.pub_inputs.cm_out1[i]));
        }
        for i in 0..4 {
            a.push(Assertion::single(COL_H + i, ROW_OUT2_END, self.pub_inputs.cm_out2[i]));
        }
        for i in 0..4 {
            a.push(Assertion::single(COL_H + i, ROW_MERKLE_END, self.pub_inputs.merkle_root[i]));
        }
        a
    }
}

pub struct ConfidentialTransferProver {
    options: ProofOptions,
    pub_inputs: TransferPublicInputs,
}

impl ConfidentialTransferProver {
    pub fn new(options: ProofOptions, pub_inputs: TransferPublicInputs) -> Self {
        Self { options, pub_inputs }
    }
}

impl Prover for ConfidentialTransferProver {
    type BaseField = BaseElement;
    type Air = ConfidentialTransferAir;
    type Trace = TraceTable<BaseElement>;
    type HashFn = Hasher;
    type VC = VC;
    type RandomCoin = RandomCoin;
    type TraceLde<E: FieldElement<BaseField = Self::BaseField>> = DefaultTraceLde<E, Hasher, VC>;
    type ConstraintEvaluator<'a, E: FieldElement<BaseField = Self::BaseField>> =
        DefaultConstraintEvaluator<'a, ConfidentialTransferAir, E>;
    type ConstraintCommitment<E: FieldElement<BaseField = Self::BaseField>> =
        DefaultConstraintCommitment<E, Hasher, VC>;

    fn get_pub_inputs(&self, _trace: &Self::Trace) -> TransferPublicInputs {
        self.pub_inputs.clone()
    }

    fn options(&self) -> &ProofOptions {
        &self.options
    }

    fn new_trace_lde<E: FieldElement<BaseField = Self::BaseField>>(
        &self,
        trace_info: &TraceInfo,
        main_trace: &ColMatrix<Self::BaseField>,
        domain: &StarkDomain<Self::BaseField>,
        partition_option: PartitionOptions,
    ) -> (Self::TraceLde<E>, TracePolyTable<E>) {
        DefaultTraceLde::new(trace_info, main_trace, domain, partition_option)
    }

    fn new_evaluator<'a, E: FieldElement<BaseField = Self::BaseField>>(
        &self,
        air: &'a Self::Air,
        aux_rand_elements: Option<AuxRandElements<E>>,
        composition_coefficients: ConstraintCompositionCoefficients<E>,
    ) -> Self::ConstraintEvaluator<'a, E> {
        DefaultConstraintEvaluator::new(air, aux_rand_elements, composition_coefficients)
    }

    fn build_constraint_commitment<E: FieldElement<BaseField = Self::BaseField>>(
        &self,
        composition_poly_trace: CompositionPolyTrace<E>,
        num_constraint_composition_columns: usize,
        domain: &StarkDomain<Self::BaseField>,
        partition_options: PartitionOptions,
    ) -> (Self::ConstraintCommitment<E>, CompositionPoly<E>) {
        DefaultConstraintCommitment::new(
            composition_poly_trace,
            num_constraint_composition_columns,
            domain,
            partition_options,
        )
    }
}

fn fill_poseidon2_block(
    rows: &mut [[BaseElement; TRACE_WIDTH]],
    start_row: usize,
    initial: [BaseElement; STATE_WIDTH],
    merkle_domain: bool,
) -> [BaseElement; 4] {
    let mut state = initial;
    // step 0: store raw input (merkle domain offset is added by periodic col in AIR)
    for lane in 0..STATE_WIDTH {
        rows[start_row][COL_H + lane] = state[lane];
    }
    if merkle_domain {
        state[0] += BaseElement::new(DOMAIN_MERKLE);
    }
    state = apply_external_linear(&state);

    // steps 1..=4: initial external full rounds
    for r in 0..HALF_FULL_ROUNDS {
        let row = start_row + 1 + r;
        for lane in 0..STATE_WIDTH {
            rows[row][COL_H + lane] = state[lane];
        }
        state = apply_external_round(&state, &RC_EXTERNAL_INITIAL[r]);
    }
    // steps 5..=26: internal partial rounds
    for r in 0..PARTIAL_ROUNDS {
        let row = start_row + 1 + HALF_FULL_ROUNDS + r;
        for lane in 0..STATE_WIDTH {
            rows[row][COL_H + lane] = state[lane];
        }
        state = apply_internal_round(&state, RC_INTERNAL[r]);
    }
    // steps 27..=30: terminal external full rounds
    for r in 0..HALF_FULL_ROUNDS {
        let row = start_row + 1 + HALF_FULL_ROUNDS + PARTIAL_ROUNDS + r;
        for lane in 0..STATE_WIDTH {
            rows[row][COL_H + lane] = state[lane];
        }
        state = apply_external_round(&state, &RC_EXTERNAL_FINAL[r]);
    }
    // step 31: output row
    for lane in 0..STATE_WIDTH {
        rows[start_row + BLOCK_LEN - 1][COL_H + lane] = state[lane];
    }
    [state[0], state[1], state[2], state[3]]
}

fn draw_blinding_seed(provided: Option<[u8; 32]>) -> [u8; 32] {
    if let Some(seed) = provided {
        return seed;
    }
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let mut seed = [0u8; 32];
            if f.read_exact(&mut seed).is_ok() {
                return seed;
            }
        }
    }
    // Deterministic fallback only on targets without /dev/urandom when caller omits blinding_seed
    // (WASM callers supply WebCrypto CSPRNG via `blinding_seed_hex`).
    let mut h = Sha256::new();
    h.update(b"zabra/stark/zk-blind-fallback/v1");
    h.update((std::ptr::addr_of!(h) as usize as u64).to_le_bytes());
    let d = h.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&d);
    out
}

fn expand_blinding_elem(seed: &[u8; 32], counter: u64) -> BaseElement {
    let mut h = Sha256::new();
    h.update(b"zabra/stark/zk-blind/v1");
    h.update(seed);
    h.update(counter.to_le_bytes());
    let d = h.finalize();
    let raw = u64::from_le_bytes(d[0..8].try_into().unwrap());
    BaseElement::new(raw % GOLDILOCKS_MODULUS)
}

pub fn build_trace(
    w: &TransferWitness,
) -> Result<(TraceTable<BaseElement>, TransferPublicInputs), &'static str> {
    if w.amount_in > MAX_AMOUNT
        || w.amount_out1 > MAX_AMOUNT
        || w.amount_out2 > MAX_AMOUNT
        || w.public_unshield > MAX_AMOUNT
    {
        return Err("amount exceeds 56-bit limit");
    }
    let rhs = w
        .amount_out1
        .checked_add(w.amount_out2)
        .and_then(|s| s.checked_add(w.public_unshield))
        .ok_or("output sum overflow")?;
    if w.amount_in != rhs {
        return Err("value conservation violated: amount_in != out1 + out2 + public_unshield");
    }

    let sk = bytes_to_pair(&w.sk16)?;
    let b_in = bytes_to_pair(&w.blinding_in16)?;
    let b_out1 = bytes_to_pair(&w.blinding_out1_16)?;
    let b_out2 = bytes_to_pair(&w.blinding_out2_16)?;
    let pk1 = bytes_to_digest(&w.recipient1_pk_hash32)?;
    let pk2 = bytes_to_digest(&w.recipient2_pk_hash32)?;
    let mut path = [[BaseElement::ZERO; 4]; MERKLE_DEPTH];
    for lvl in 0..MERKLE_DEPTH {
        path[lvl] = bytes_to_digest(&w.merkle_path[lvl])?;
    }

    let dom_note = note_domain_elem(w.asset_id)?;
    let owner_pk = derive_owner_pk_hash_elems(sk);
    let cm_in = note_commitment_elems(w.asset_id, w.amount_in, b_in, owner_pk)?;
    let nullifier = compute_nullifier_elems(sk, cm_in);
    let cm_out1 = note_commitment_elems(w.asset_id, w.amount_out1, b_out1, pk1)?;
    let cm_out2 = note_commitment_elems(w.asset_id, w.amount_out2, b_out2, pk2)?;

    let mut rows = vec![[BaseElement::ZERO; TRACE_WIDTH]; TRACE_LEN];

    // Constant registers across active rows (0..=672 so row 671 -> 672 stays clean)
    for row in &mut rows[0..=ACTIVE_ROWS] {
        row[COL_SK0] = sk[0];
        row[COL_SK1] = sk[1];
        row[COL_AMT_IN] = BaseElement::new(w.amount_in);
        row[COL_AMT_OUT1] = BaseElement::new(w.amount_out1);
        row[COL_AMT_OUT2] = BaseElement::new(w.amount_out2);
        row[COL_PUB_UNSHIELD] = BaseElement::new(w.public_unshield);
        for i in 0..4 {
            row[COL_CM_IN + i] = cm_in[i];
        }
    }

    // 56-bit MSB-first range decompositions on rows 0..56
    let amounts = [w.amount_in, w.amount_out1, w.amount_out2, w.public_unshield];
    let mut accs = [0u64; 4];
    for r in 0..MAX_AMOUNT_BITS {
        let shift = MAX_AMOUNT_BITS - 1 - r;
        for k in 0..4 {
            let bit = (amounts[k] >> shift) & 1;
            rows[r][COL_BIT + k] = BaseElement::new(bit);
            rows[r][COL_ACC + k] = BaseElement::new(accs[k]);
            accs[k] = (accs[k] << 1) | bit;
        }
    }
    for k in 0..4 {
        rows[MAX_AMOUNT_BITS][COL_ACC + k] = BaseElement::new(accs[k]);
    }

    // Block 0: owner_pk_hash
    let pk_out = fill_poseidon2_block(
        &mut rows,
        0,
        [
            BaseElement::new(DOMAIN_PK),
            sk[0],
            sk[1],
            BaseElement::ZERO,
            BaseElement::ZERO,
            BaseElement::ZERO,
            BaseElement::ZERO,
            BaseElement::ZERO,
        ],
        false,
    );
    debug_assert_eq!(pk_out, owner_pk);

    // Block 1: cm_in
    let cm_in_out = fill_poseidon2_block(
        &mut rows,
        ROW_CM_IN_START,
        [
            dom_note,
            BaseElement::new(w.amount_in),
            b_in[0],
            b_in[1],
            owner_pk[0],
            owner_pk[1],
            owner_pk[2],
            owner_pk[3],
        ],
        false,
    );
    debug_assert_eq!(cm_in_out, cm_in);

    // Block 2: nullifier
    let nf_out = fill_poseidon2_block(
        &mut rows,
        ROW_NF_START,
        [
            BaseElement::new(DOMAIN_NULLIFIER),
            sk[0],
            sk[1],
            BaseElement::ZERO,
            cm_in[0],
            cm_in[1],
            cm_in[2],
            cm_in[3],
        ],
        false,
    );
    debug_assert_eq!(nf_out, nullifier);

    // Block 3: cm_out1
    let out1_res = fill_poseidon2_block(
        &mut rows,
        ROW_OUT1_START,
        [
            dom_note,
            BaseElement::new(w.amount_out1),
            b_out1[0],
            b_out1[1],
            pk1[0],
            pk1[1],
            pk1[2],
            pk1[3],
        ],
        false,
    );
    debug_assert_eq!(out1_res, cm_out1);

    // Block 4: cm_out2
    let out2_res = fill_poseidon2_block(
        &mut rows,
        ROW_OUT2_START,
        [
            dom_note,
            BaseElement::new(w.amount_out2),
            b_out2[0],
            b_out2[1],
            pk2[0],
            pk2[1],
            pk2[2],
            pk2[3],
        ],
        false,
    );
    debug_assert_eq!(out2_res, cm_out2);

    // Blocks 5..20: 16 Merkle levels
    let mut cur_hash = cm_in;
    for lvl in 0..MERKLE_DEPTH {
        let bit = (w.leaf_index >> lvl) & 1;
        let transition_row = ROW_MERKLE_START + lvl * BLOCK_LEN - 1;
        rows[transition_row][COL_MERKLE_BIT] = BaseElement::new(bit);
        let sib = path[lvl];
        let (left, right) = if bit == 0 { (cur_hash, sib) } else { (sib, cur_hash) };
        let initial = [
            left[0], left[1], left[2], left[3], right[0], right[1], right[2], right[3],
        ];
        cur_hash = fill_poseidon2_block(&mut rows, ROW_MERKLE_START + lvl * BLOCK_LEN, initial, true);
        debug_assert_eq!(cur_hash, merkle_hash_elems(left, right));
    }

    // Fill 128 ZK blinding rows (896..1023) across ALL 27 columns with CSPRNG Goldilocks noise.
    // All AIR periodic masks are 0 on rows 672..1023, so these random masks never violate
    // any transition or boundary constraint while randomizing LDE/FRI evaluations.
    let seed = draw_blinding_seed(w.blinding_seed);
    let mut ctr = 0u64;
    for r in BLINDING_START..TRACE_LEN {
        for c in 0..TRACE_WIDTH {
            rows[r][c] = expand_blinding_elem(&seed, ctr);
            ctr += 1;
        }
    }

    let pub_inputs = TransferPublicInputs {
        merkle_root: cur_hash,
        nullifier,
        cm_out1,
        cm_out2,
        public_unshield: BaseElement::new(w.public_unshield),
        asset_id: BaseElement::new(w.asset_id),
    };

    let mut cols = vec![vec![BaseElement::ZERO; TRACE_LEN]; TRACE_WIDTH];
    for r in 0..TRACE_LEN {
        for c in 0..TRACE_WIDTH {
            cols[c][r] = rows[r][c];
        }
    }
    Ok((TraceTable::init(cols), pub_inputs))
}

pub fn prove_transfer(w: &TransferWitness) -> Result<(TransferPublicInputs, Vec<u8>), String> {
    let (trace, pub_inputs) = build_trace(w).map_err(|e| e.to_string())?;
    let prover = ConfidentialTransferProver::new(default_proof_options(), pub_inputs.clone());
    let proof = prover
        .prove(trace)
        .map_err(|e| format!("winterfell prove failed: {e:?}"))?;
    Ok((pub_inputs, proof.to_bytes()))
}

pub fn verify_transfer_bytes(pub_bytes: &[u8], proof_bytes: &[u8]) -> Result<(), String> {
    let pub_inputs = TransferPublicInputs::from_bytes(pub_bytes).map_err(|e| e.to_string())?;
    let proof =
        Proof::from_bytes(proof_bytes).map_err(|e| format!("invalid proof bytes: {e:?}"))?;
    let min_opts = AcceptableOptions::MinConjecturedSecurity(CONJECTURED_SECURITY_BITS);
    winterfell::verify::<ConfidentialTransferAir, Hasher, RandomCoin, VC>(
        proof,
        pub_inputs,
        &min_opts,
    )
    .map_err(|e| format!("STARK verification failed: {e:?}"))
}

pub fn empty_merkle_path() -> [[u8; 32]; MERKLE_DEPTH] {
    let z = zero_hashes();
    let mut path = [[0u8; 32]; MERKLE_DEPTH];
    for lvl in 0..MERKLE_DEPTH {
        path[lvl] = z[lvl];
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hash::{derive_asset_id, derive_owner_pk_hash, merkle_hash, note_commitment};

    fn sample_witness(public_unshield: u64, asset_id: u64, seed: Option<[u8; 32]>) -> TransferWitness {
        let sk_alice = [1u8; 16];
        let sk_bob = [2u8; 16];
        let pk_bob = derive_owner_pk_hash(&sk_bob).unwrap();
        let pk_alice = derive_owner_pk_hash(&sk_alice).unwrap();
        let amount_in = 5_000_000u64;
        let amount_out1 = 3_000_000u64 - public_unshield;
        let amount_out2 = 2_000_000u64;
        TransferWitness {
            sk16: sk_alice,
            amount_in,
            blinding_in16: [10u8; 16],
            merkle_path: empty_merkle_path(),
            leaf_index: 0,
            amount_out1,
            blinding_out1_16: [11u8; 16],
            recipient1_pk_hash32: pk_bob,
            amount_out2,
            blinding_out2_16: [12u8; 16],
            recipient2_pk_hash32: pk_alice,
            public_unshield,
            asset_id,
            blinding_seed: seed,
        }
    }

    #[test]
    fn valid_transfer_and_unshield_prove_and_verify() {
        let uzbr_id = derive_asset_id("uzbr");
        for unshield in [0u64, 2_000_000u64] {
            let w = sample_witness(unshield, uzbr_id, Some([0x33; 32]));
            let (pub_inputs, proof_bytes) = prove_transfer(&w).expect("prove must succeed");
            let pub_bytes = pub_inputs.to_bytes();
            verify_transfer_bytes(&pub_bytes, &proof_bytes).expect("verify must succeed");

            let pk = derive_owner_pk_hash(&w.sk16).unwrap();
            let mut h = note_commitment(w.asset_id, w.amount_in, &w.blinding_in16, &pk).unwrap();
            for lvl in 0..MERKLE_DEPTH {
                h = merkle_hash(&h, &w.merkle_path[lvl]).unwrap();
            }
            assert_eq!(digest_to_bytes(pub_inputs.merkle_root), h);

            let mut bad_proof = proof_bytes.clone();
            let mid = bad_proof.len() / 2;
            bad_proof[mid] ^= 0x01;
            assert!(verify_transfer_bytes(&pub_bytes, &bad_proof).is_err());

            let mut bad_pub = pub_bytes;
            bad_pub[0] ^= 0x01;
            assert!(verify_transfer_bytes(&bad_pub, &proof_bytes).is_err());
        }
    }

    #[test]
    fn cross_asset_proof_replay_is_rejected() {
        let uusdc_id = derive_asset_id("uusdc");
        let uzbr_id = derive_asset_id("uzbr");
        let w = sample_witness(0, uusdc_id, Some([0x44; 32]));
        let (pub_inputs, proof_bytes) = prove_transfer(&w).expect("prove uusdc");
        let pub_bytes = pub_inputs.to_bytes();
        verify_transfer_bytes(&pub_bytes, &proof_bytes).expect("verify uusdc");

        let mut spoofed_pub = pub_bytes;
        spoofed_pub[136..144].copy_from_slice(&uzbr_id.to_le_bytes());
        assert!(
            verify_transfer_bytes(&spoofed_pub, &proof_bytes).is_err(),
            "uusdc STARK proof MUST be rejected when replayed under uzbr asset_id"
        );
    }

    #[test]
    fn zk_blinding_produces_distinct_unlinkable_proofs() {
        let uzbr_id = derive_asset_id("uzbr");
        let w1 = sample_witness(0, uzbr_id, Some([0x11; 32]));
        let w2 = sample_witness(0, uzbr_id, Some([0x22; 32]));
        let (p1, b1) = prove_transfer(&w1).expect("prove 1");
        let (p2, b2) = prove_transfer(&w2).expect("prove 2");
        assert_eq!(p1, p2, "same witness must produce identical public inputs");
        assert_ne!(b1, b2, "fresh ZK blinding seeds must randomize proofs");
        verify_transfer_bytes(&p1.to_bytes(), &b1).expect("verify 1");
        verify_transfer_bytes(&p2.to_bytes(), &b2).expect("verify 2");
    }

    #[test]
    fn rejects_unbalanced_and_out_of_range_amounts() {
        let uzbr_id = derive_asset_id("uzbr");
        let mut unbalanced = sample_witness(0, uzbr_id, None);
        unbalanced.amount_out1 += 1;
        assert!(prove_transfer(&unbalanced).is_err());

        let mut overflow = sample_witness(0, uzbr_id, None);
        overflow.amount_in = MAX_AMOUNT + 1;
        assert!(prove_transfer(&overflow).is_err());
    }
}
