import { getCreateAssociatedTokenIdempotentInstruction } from '@solana-program/token-2022';
import { Address, Instruction, TransactionSigner } from '@solana/kit';
import { findDevFeeTokenAccountPda } from './generated';

/**
 * Program id of the upstream `solana-program/token-wrap` deployment target. It is not deployed on any
 * public cluster; pass it as `programAddress` to any builder or PDA helper to target it anyway.
 * The default everywhere in this package is the fork on mainnet-beta, `TOKEN_WRAP_PROGRAM_ADDRESS`.
 */
export const UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS =
    'TwRapQCDhWkZRrDaHfZGuHxkZ91gHDRkyuzNqeU5MgR' as Address<'TwRapQCDhWkZRrDaHfZGuHxkZ91gHDRkyuzNqeU5MgR'>;

/** Owner of the dev fee token accounts (`DEV_FEE_AUTHORITY` in `program/src/lib.rs`). */
export const DEV_FEE_AUTHORITY =
    '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth' as Address<'331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'>;

/** Dev fee numerator: 0.1 basis points = 1 / 100,000 of every wrap input and unwrap payout. */
export const DEV_FEE_NUMERATOR = 1n;
/** Dev fee denominator. */
export const DEV_FEE_DENOMINATOR = 100_000n;

/**
 * Dev fee the program takes on `amount` (the unwrapped-side amount: the wrap input, or the gross
 * unwrap payout). Rounds down, so anything under 100,000 raw units pays nothing.
 */
export function calculateDevFee(amount: bigint | number): bigint {
    return (BigInt(amount) * DEV_FEE_NUMERATOR) / DEV_FEE_DENOMINATOR;
}

export interface CreateDevFeeTokenAccountArgs {
    /** Funds the account if it does not exist yet. */
    payer: TransactionSigner;
    unwrappedMint: Address;
    unwrappedTokenProgram: Address;
    /** Derived from `unwrappedMint` and `unwrappedTokenProgram` if not provided. */
    devFeeTokenAccount?: Address;
}

export interface CreateDevFeeTokenAccountResult {
    devFeeTokenAccount: Address;
    ixs: Instruction[];
}

/**
 * Idempotent `CreateAssociatedTokenAccount` for the dev fee token account of `unwrappedMint`.
 * The wrap and unwrap helpers prepend this to their instructions, like the fork's Rust CLI does,
 * so the fee account never has to be pre-created. It is a no-op when the account already exists.
 */
export async function createDevFeeTokenAccount({
    payer,
    unwrappedMint,
    unwrappedTokenProgram,
    devFeeTokenAccount: inputDevFeeTokenAccount,
}: CreateDevFeeTokenAccountArgs): Promise<CreateDevFeeTokenAccountResult> {
    const devFeeTokenAccount =
        inputDevFeeTokenAccount ?? (await findDevFeeTokenAccountPda({ unwrappedMint, unwrappedTokenProgram }))[0];

    const ix = getCreateAssociatedTokenIdempotentInstruction({
        payer,
        ata: devFeeTokenAccount,
        owner: DEV_FEE_AUTHORITY,
        mint: unwrappedMint,
        tokenProgram: unwrappedTokenProgram,
    }) as Instruction;

    return { devFeeTokenAccount, ixs: [ix] };
}
