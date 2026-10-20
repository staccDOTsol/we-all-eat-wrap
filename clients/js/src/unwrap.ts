import { findAssociatedTokenPda, getTokenDecoder } from '@solana-program/token-2022';
import {
    Address,
    appendTransactionMessageInstructions,
    Blockhash,
    createTransactionMessage,
    fetchEncodedAccount,
    GetAccountInfoApi,
    Instruction,
    pipe,
    Rpc,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    TransactionMessage,
    TransactionMessageWithBlockhashLifetime,
    TransactionMessageWithFeePayerSigner,
    TransactionSigner,
} from '@solana/kit';
import { createDevFeeTokenAccount } from './dev-fee';
import {
    findDevFeeTokenAccountPda,
    findWrappedMintAuthorityPda,
    getUnwrapInstruction,
    TOKEN_WRAP_PROGRAM_ADDRESS,
    UnwrapInput,
} from './generated';
import { getMintFromTokenAccount, getOwnerFromAccount } from './utilities';

export interface SingleSignerUnwrapArgs {
    rpc: Rpc<GetAccountInfoApi>;
    payer: TransactionSigner; // Fee payer and default transfer authority
    wrappedTokenAccount: Address;
    amount: bigint | number;
    recipientUnwrappedToken: Address;
    // Optional arguments below (will be derived/defaulted if not provided)
    transferAuthority?: Address | TransactionSigner; // Defaults to payer
    unwrappedMint?: Address; // Will derive from unwrappedEscrow if not provided
    wrappedTokenProgram?: Address; // Will derive from wrappedTokenAccount if not provided
    unwrappedTokenProgram?: Address; // Will derive from unwrappedEscrow if not provided
    programAddress?: Address; // Defaults to TOKEN_WRAP_PROGRAM_ADDRESS (the fork on mainnet-beta)
}

async function resolveUnwrapAddrs({
    rpc,
    payer,
    wrappedTokenAccount,
    recipientUnwrappedToken,
    inputUnwrappedMint,
    inputTransferAuthority,
    inputWrappedTokenProgram,
    inputUnwrappedTokenProgram,
    programAddress,
}: {
    rpc: Rpc<GetAccountInfoApi>;
    payer: TransactionSigner;
    wrappedTokenAccount: Address;
    recipientUnwrappedToken: Address;
    inputUnwrappedMint?: Address;
    inputTransferAuthority?: Address | TransactionSigner;
    inputWrappedTokenProgram?: Address;
    inputUnwrappedTokenProgram?: Address;
    programAddress: Address;
}) {
    const wrappedTokenProgram = inputWrappedTokenProgram ?? (await getOwnerFromAccount(rpc, wrappedTokenAccount));
    const unwrappedTokenProgram =
        inputUnwrappedTokenProgram ?? (await getOwnerFromAccount(rpc, recipientUnwrappedToken));
    const unwrappedMint = inputUnwrappedMint ?? (await getMintFromTokenAccount(rpc, recipientUnwrappedToken));

    // Get wrapped mint from the token account being burned
    const wrappedAccountInfo = await fetchEncodedAccount(rpc, wrappedTokenAccount);
    if (!wrappedAccountInfo.exists) {
        throw new Error(`Wrapped token account ${wrappedTokenAccount} not found.`);
    }
    const wrappedMint = getTokenDecoder().decode(wrappedAccountInfo.data).mint;

    const [wrappedMintAuthority] = await findWrappedMintAuthorityPda({ wrappedMint }, { programAddress });
    const [devFeeTokenAccount] = await findDevFeeTokenAccountPda({ unwrappedMint, unwrappedTokenProgram });

    // Default transfer authority to payer if not provided
    const transferAuthority = inputTransferAuthority ?? payer;

    return {
        unwrappedMint,
        wrappedMint,
        wrappedMintAuthority,
        devFeeTokenAccount,
        transferAuthority,
        wrappedTokenProgram,
        unwrappedTokenProgram,
    };
}

interface UnwrapTxBuilderArgs {
    wrappedTokenAccount: Address;
    amount: bigint | number;
    wrappedMint: Address;
    wrappedMintAuthority: Address;
    unwrappedMint: Address;
    recipientUnwrappedToken: Address;
    unwrappedTokenProgram: Address;
    wrappedTokenProgram: Address;
    transferAuthority: Address | TransactionSigner;
    multiSigners?: TransactionSigner[];
    /** Account 8 of `Unwrap`. Derived from `unwrappedMint` and `unwrappedTokenProgram` if not provided. */
    devFeeTokenAccount?: Address;
    /** Token wrap program to target. Defaults to the fork on mainnet-beta (`TOKEN_WRAP_PROGRAM_ADDRESS`). */
    programAddress?: Address;
}

async function buildUnwrapTransaction({
    recipientUnwrappedToken,
    wrappedMintAuthority,
    unwrappedMint,
    wrappedTokenProgram,
    unwrappedTokenProgram,
    wrappedTokenAccount,
    wrappedMint,
    transferAuthority,
    amount,
    multiSigners = [],
    devFeeTokenAccount: inputDevFeeTokenAccount,
    programAddress = TOKEN_WRAP_PROGRAM_ADDRESS,
}: UnwrapTxBuilderArgs): Promise<Instruction> {
    const [unwrappedEscrow] = await findAssociatedTokenPda({
        owner: wrappedMintAuthority,
        mint: unwrappedMint,
        tokenProgram: unwrappedTokenProgram,
    });
    const devFeeTokenAccount =
        inputDevFeeTokenAccount ?? (await findDevFeeTokenAccountPda({ unwrappedMint, unwrappedTokenProgram }))[0];

    const unwrapInstructionInput: UnwrapInput = {
        unwrappedEscrow,
        recipientUnwrappedToken,
        wrappedMintAuthority,
        unwrappedMint,
        wrappedTokenProgram,
        unwrappedTokenProgram,
        wrappedTokenAccount,
        wrappedMint,
        devFeeTokenAccount,
        transferAuthority,
        amount: BigInt(amount),
        multiSigners,
    };

    return getUnwrapInstruction(unwrapInstructionInput, { programAddress });
}

export interface SingleSignerUnwrapResult {
    /** Idempotent dev fee token account creation followed by the `Unwrap` instruction. */
    ixs: Instruction[];
    recipientUnwrappedToken: Address;
    devFeeTokenAccount: Address;
    amount: bigint;
}

/**
 * Builds the instructions for an unwrap by a single signer (or the default authority).
 * Derives necessary PDAs and default accounts if not provided.
 */
export async function singleSignerUnwrap({
    rpc,
    payer,
    wrappedTokenAccount,
    amount,
    recipientUnwrappedToken,
    transferAuthority: inputTransferAuthority,
    unwrappedMint: inputUnwrappedMint,
    wrappedTokenProgram: inputWrappedTokenProgram,
    unwrappedTokenProgram: inputUnwrappedTokenProgram,
    programAddress = TOKEN_WRAP_PROGRAM_ADDRESS,
}: SingleSignerUnwrapArgs): Promise<SingleSignerUnwrapResult> {
    const {
        wrappedMint,
        wrappedMintAuthority,
        devFeeTokenAccount,
        transferAuthority,
        unwrappedTokenProgram,
        unwrappedMint,
        wrappedTokenProgram,
    } = await resolveUnwrapAddrs({
        rpc,
        payer,
        wrappedTokenAccount,
        recipientUnwrappedToken,
        inputUnwrappedMint,
        inputTransferAuthority,
        inputWrappedTokenProgram,
        inputUnwrappedTokenProgram,
        programAddress,
    });

    const { ixs: createDevFeeIxs } = await createDevFeeTokenAccount({
        payer,
        unwrappedMint,
        unwrappedTokenProgram,
        devFeeTokenAccount,
    });

    const ix = await buildUnwrapTransaction({
        recipientUnwrappedToken,
        wrappedMintAuthority,
        unwrappedMint,
        wrappedTokenProgram,
        unwrappedTokenProgram,
        wrappedTokenAccount,
        wrappedMint,
        transferAuthority,
        amount,
        devFeeTokenAccount,
        programAddress,
    });

    return {
        recipientUnwrappedToken,
        devFeeTokenAccount,
        amount: BigInt(amount),
        ixs: [...createDevFeeIxs, ix],
    };
}

export interface MultiSignerUnWrapTxBuilderArgs extends UnwrapTxBuilderArgs {
    payer: TransactionSigner;
    blockhash: {
        blockhash: Blockhash;
        lastValidBlockHeight: bigint;
    };
    multiSigners: TransactionSigner[];
}

// Used to collect signatures. The message holds two instructions: the idempotent creation of the
// dev fee token account (paid by `payer`) and the `Unwrap` itself.
export async function multisigOfflineSignUnwrap(
    args: MultiSignerUnWrapTxBuilderArgs,
): Promise<TransactionMessage & TransactionMessageWithBlockhashLifetime & TransactionMessageWithFeePayerSigner> {
    const { ixs: createDevFeeIxs } = await createDevFeeTokenAccount({
        payer: args.payer,
        unwrappedMint: args.unwrappedMint,
        unwrappedTokenProgram: args.unwrappedTokenProgram,
        devFeeTokenAccount: args.devFeeTokenAccount,
    });
    const unwrapIx = await buildUnwrapTransaction(args);

    return pipe(
        createTransactionMessage({ version: 0 }),
        tx => setTransactionMessageFeePayerSigner(args.payer, tx),
        tx => setTransactionMessageLifetimeUsingBlockhash(args.blockhash, tx),
        tx => appendTransactionMessageInstructions([...createDevFeeIxs, unwrapIx], tx),
    );
}
