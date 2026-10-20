import { findAssociatedTokenPda } from '@solana-program/token-2022';
import {
    Address,
    appendTransactionMessageInstructions,
    Blockhash,
    createTransactionMessage,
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
    findWrappedMintPda,
    getWrapInstruction,
    TOKEN_WRAP_PROGRAM_ADDRESS,
    WrapInput,
} from './generated';
import { getMintFromTokenAccount, getOwnerFromAccount } from './utilities';

interface IxBuilderArgs {
    unwrappedTokenAccount: Address;
    wrappedTokenProgram: Address;
    amount: bigint | number;
    wrappedMint: Address;
    wrappedMintAuthority: Address;
    transferAuthority: Address | TransactionSigner;
    unwrappedMint: Address;
    recipientWrappedTokenAccount: Address;
    unwrappedTokenProgram: Address;
    multiSigners?: TransactionSigner[];
    /** Account 8 of `Wrap`. Derived from `unwrappedMint` and `unwrappedTokenProgram` if not provided. */
    devFeeTokenAccount?: Address;
    /** Token wrap program to target. Defaults to the fork on mainnet-beta (`TOKEN_WRAP_PROGRAM_ADDRESS`). */
    programAddress?: Address;
}

export interface MultiSignerWrapIxBuilderArgs extends IxBuilderArgs {
    payer: TransactionSigner;
    blockhash: {
        blockhash: Blockhash;
        lastValidBlockHeight: bigint;
    };
    multiSigners: TransactionSigner[];
}

// Used to collect signatures. The message holds two instructions: the idempotent creation of the
// dev fee token account (paid by `payer`) and the `Wrap` itself.
export async function multisigOfflineSignWrap(
    args: MultiSignerWrapIxBuilderArgs,
): Promise<TransactionMessage & TransactionMessageWithBlockhashLifetime & TransactionMessageWithFeePayerSigner> {
    const { ixs: createDevFeeIxs } = await createDevFeeTokenAccount({
        payer: args.payer,
        unwrappedMint: args.unwrappedMint,
        unwrappedTokenProgram: args.unwrappedTokenProgram,
        devFeeTokenAccount: args.devFeeTokenAccount,
    });
    const wrapIx = await buildWrapIx(args);

    return pipe(
        createTransactionMessage({ version: 0 }),
        tx => setTransactionMessageFeePayerSigner(args.payer, tx),
        tx => setTransactionMessageLifetimeUsingBlockhash(args.blockhash, tx),
        tx => appendTransactionMessageInstructions([...createDevFeeIxs, wrapIx], tx),
    );
}

export interface SingleSignerWrapArgs {
    rpc: Rpc<GetAccountInfoApi>;
    payer: TransactionSigner; // Fee payer and default transfer authority
    unwrappedTokenAccount: Address;
    wrappedTokenProgram: Address;
    amount: bigint | number;
    transferAuthority?: Address | TransactionSigner; // Defaults to payer if not provided
    unwrappedMint?: Address; // Will fetch from unwrappedTokenAccount if not provided
    recipientWrappedTokenAccount?: Address; // Defaults to payer's ATA if not provided
    unwrappedTokenProgram?: Address; // Will fetch from unwrappedTokenAccount owner if not provided
    programAddress?: Address; // Defaults to TOKEN_WRAP_PROGRAM_ADDRESS (the fork on mainnet-beta)
}

export interface SingleSignerWrapResult {
    /** Idempotent dev fee token account creation followed by the `Wrap` instruction. */
    ixs: Instruction[];
    recipientWrappedTokenAccount: Address;
    escrowAccount: Address;
    devFeeTokenAccount: Address;
    amount: bigint;
}

export async function singleSignerWrap({
    rpc,
    payer,
    unwrappedTokenAccount,
    wrappedTokenProgram,
    amount,
    transferAuthority: inputTransferAuthority,
    unwrappedMint: inputUnwrappedMint,
    recipientWrappedTokenAccount: inputRecipientTokenAccount,
    unwrappedTokenProgram: inputUnwrappedTokenProgram,
    programAddress = TOKEN_WRAP_PROGRAM_ADDRESS,
}: SingleSignerWrapArgs): Promise<SingleSignerWrapResult> {
    const {
        unwrappedMint,
        unwrappedTokenProgram,
        wrappedMint,
        wrappedMintAuthority,
        recipientWrappedTokenAccount,
        transferAuthority,
        unwrappedEscrow,
        devFeeTokenAccount,
    } = await resolveAddrs({
        rpc,
        payer,
        inputTransferAuthority,
        inputUnwrappedMint,
        unwrappedTokenAccount,
        inputUnwrappedTokenProgram,
        wrappedTokenProgram,
        inputRecipientTokenAccount,
        programAddress,
    });

    const { ixs: createDevFeeIxs } = await createDevFeeTokenAccount({
        payer,
        unwrappedMint,
        unwrappedTokenProgram,
        devFeeTokenAccount,
    });

    const ix = await buildWrapIx({
        unwrappedTokenAccount,
        wrappedTokenProgram,
        amount,
        transferAuthority,
        unwrappedMint,
        wrappedMint,
        wrappedMintAuthority,
        recipientWrappedTokenAccount,
        unwrappedTokenProgram,
        devFeeTokenAccount,
        programAddress,
    });

    return {
        ixs: [...createDevFeeIxs, ix],
        recipientWrappedTokenAccount,
        escrowAccount: unwrappedEscrow,
        devFeeTokenAccount,
        amount: BigInt(amount),
    };
}

// Meant to handle all of the potential default values
async function resolveAddrs({
    rpc,
    payer,
    unwrappedTokenAccount,
    wrappedTokenProgram,
    inputTransferAuthority,
    inputUnwrappedMint,
    inputRecipientTokenAccount,
    inputUnwrappedTokenProgram,
    programAddress,
}: {
    rpc: Rpc<GetAccountInfoApi>;
    payer: TransactionSigner;
    unwrappedTokenAccount: Address;
    wrappedTokenProgram: Address;
    inputTransferAuthority?: Address | TransactionSigner;
    inputUnwrappedMint?: Address;
    inputRecipientTokenAccount?: Address;
    inputUnwrappedTokenProgram?: Address;
    programAddress: Address;
}) {
    const unwrappedMint = inputUnwrappedMint ?? (await getMintFromTokenAccount(rpc, unwrappedTokenAccount));
    const unwrappedTokenProgram = inputUnwrappedTokenProgram ?? (await getOwnerFromAccount(rpc, unwrappedTokenAccount));
    const [wrappedMint] = await findWrappedMintPda({ unwrappedMint, wrappedTokenProgram }, { programAddress });
    const [wrappedMintAuthority] = await findWrappedMintAuthorityPda({ wrappedMint }, { programAddress });
    const recipientWrappedTokenAccount =
        inputRecipientTokenAccount ??
        (
            await findAssociatedTokenPda({
                owner: payer.address,
                mint: wrappedMint,
                tokenProgram: wrappedTokenProgram,
            })
        )[0];
    const [unwrappedEscrow] = await findAssociatedTokenPda({
        owner: wrappedMintAuthority,
        mint: unwrappedMint,
        tokenProgram: unwrappedTokenProgram,
    });
    const [devFeeTokenAccount] = await findDevFeeTokenAccountPda({ unwrappedMint, unwrappedTokenProgram });

    const transferAuthority = inputTransferAuthority ?? payer;

    return {
        unwrappedEscrow,
        devFeeTokenAccount,
        transferAuthority,
        unwrappedMint,
        unwrappedTokenProgram,
        wrappedMint,
        wrappedMintAuthority,
        recipientWrappedTokenAccount,
    };
}

async function buildWrapIx({
    unwrappedTokenAccount,
    wrappedTokenProgram,
    amount,
    transferAuthority,
    unwrappedMint,
    recipientWrappedTokenAccount,
    unwrappedTokenProgram,
    wrappedMint,
    wrappedMintAuthority,
    multiSigners = [],
    devFeeTokenAccount: inputDevFeeTokenAccount,
    programAddress = TOKEN_WRAP_PROGRAM_ADDRESS,
}: IxBuilderArgs): Promise<Instruction> {
    const [unwrappedEscrow] = await findAssociatedTokenPda({
        owner: wrappedMintAuthority,
        mint: unwrappedMint,
        tokenProgram: unwrappedTokenProgram,
    });
    const devFeeTokenAccount =
        inputDevFeeTokenAccount ?? (await findDevFeeTokenAccountPda({ unwrappedMint, unwrappedTokenProgram }))[0];

    const wrapInstructionInput: WrapInput = {
        recipientWrappedTokenAccount,
        wrappedMint,
        wrappedMintAuthority,
        unwrappedTokenProgram,
        wrappedTokenProgram,
        unwrappedTokenAccount,
        unwrappedMint,
        unwrappedEscrow,
        devFeeTokenAccount,
        transferAuthority,
        amount: BigInt(amount),
        multiSigners,
    };

    return getWrapInstruction(wrapInstructionInput, { programAddress });
}
